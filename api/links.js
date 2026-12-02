import {
  getRedis,
  packLink,
  unpackLink,
  generateShortCode,
  checkStorageCapacity,
  validateHttpUrl,
  checkRateLimit,
} from "./_redis.js";

const SHORT_CODE_RE = /^[0-9A-Za-z_-]{1,32}$/;
const ALLOWED_TTL_DAYS = new Set([0, 7, 30, 90, 365]);

function applyCors(request, response) {
  const origin = request.headers?.origin || "";
  const allowedEnv = process.env.ALLOWED_ORIGIN || "";
  const host = request.headers?.host || "";

  let allowOrigin = "";
  if (allowedEnv && origin === allowedEnv) {
    allowOrigin = origin;
  } else if (origin && host && (origin === `https://${host}` || origin === `http://${host}`)) {
    allowOrigin = origin;
  } else if (origin && /^https?:\/\/localhost(:\d+)?$/.test(origin)) {
    allowOrigin = origin;
  }

  if (allowOrigin) {
    response.setHeader("Access-Control-Allow-Origin", allowOrigin);
    response.setHeader("Vary", "Origin");
  }
  response.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  response.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

export default async function handler(request, response) {
  applyCors(request, response);

  if (request.method === "OPTIONS") {
    return response.status(204).end();
  }

  try {
    const redis = await getRedis();

    // GET /api/links?codes=abc,def - returns stats ONLY for caller's own codes
    if (request.method === "GET") {
      const rawCodes = typeof request.query?.codes === "string" ? request.query.codes : "";
      if (!rawCodes.trim()) {
        return response.status(200).json({ links: [] });
      }

      const codes = [...new Set(rawCodes.split(",").map((c) => c.trim()).filter((c) => SHORT_CODE_RE.test(c)))].slice(0, 50);
      if (codes.length === 0) {
        return response.status(200).json({ links: [] });
      }

      const linkKeys = codes.map((c) => `link:${c}`);
      const clickKeys = codes.map((c) => `clicks:${c}`);
      const [rawLinks, rawClicks] = await Promise.all([
        redis.mGet(linkKeys),
        redis.mGet(clickKeys),
      ]);

      const links = [];
      for (let i = 0; i < codes.length; i++) {
        const val = rawLinks[i];
        if (val) {
          const parsed = unpackLink(codes[i], val);
          const atomicClicks = parseInt(rawClicks[i] || "0", 10) || 0;
          parsed.clicks = (parsed.clicks || 0) + atomicClicks;
          links.push(parsed);
        }
      }

      return response.status(200).json({ links });
    }

    // POST /api/links - create new shortened link
    if (request.method === "POST") {
      const clientIp = request.headers?.["x-forwarded-for"]?.split(",")[0]?.trim() || request.socket?.remoteAddress || "unknown";
      const rl = await checkRateLimit(redis, clientIp, 30, 60);
      if (!rl.allowed) {
        return response.status(429).json({ error: "Rate limit exceeded. Please try again in a minute." });
      }

      const { originalUrl, ttlDays = 0 } = request.body || {};
      const urlCheck = validateHttpUrl(originalUrl);
      if (!urlCheck.valid) {
        return response.status(400).json({ error: urlCheck.error });
      }

      const parsedTtl = Number(ttlDays) || 0;
      const ttl = ALLOWED_TTL_DAYS.has(parsedTtl) ? parsedTtl : 0;
      const ttlSeconds = ttl > 0 ? ttl * 86400 : null;

      const capacity = await checkStorageCapacity(redis);
      if (!capacity.ok) {
        return response.status(507).json({ error: "Service storage capacity reached. Please try again later." });
      }

      const now = Date.now();
      let shortCode = "";
      let created = false;

      for (let attempt = 0; attempt < 5; attempt++) {
        shortCode = generateShortCode(5);
        const packed = packLink(urlCheck.url, 0, now);
        const setOpts = ttlSeconds ? { NX: true, EX: ttlSeconds } : { NX: true };

        try {
          const setRes = await redis.set(`link:${shortCode}`, packed, setOpts);
          if (setRes === "OK" || setRes === true) {
            created = true;
            break;
          }
        } catch (setErr) {
          if (setErr.message && setErr.message.includes("OOM")) {
            return response.status(507).json({ error: "Service storage capacity reached. Please try again later." });
          }
          throw setErr;
        }
      }

      if (!created) {
        return response.status(500).json({ error: "Failed to generate unique short link. Please retry." });
      }

      const link = {
        id: shortCode,
        original_url: urlCheck.url,
        short_code: shortCode,
        clicks: 0,
        created_at: new Date(now).toISOString(),
        expires_in_days: ttl > 0 ? ttl : null,
      };

      return response.status(201).json({ link });
    }

    return response.status(405).json({ error: "Method not allowed" });
  } catch (error) {
    console.error("Link Handler Error:", error.message || "internal error");
    return response.status(500).json({ error: "Internal server error" });
  }
}
