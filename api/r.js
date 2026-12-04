import { getRedis, unpackLink, validateHttpUrl } from "./_redis.js";

const SHORT_CODE_RE = /^[0-9A-Za-z_-]{1,32}$/;

export default async function handler(request, response) {
  const { shortCode } = request.query || {};
  if (!shortCode || typeof shortCode !== "string" || !SHORT_CODE_RE.test(shortCode)) {
    return response.status(400).send("Invalid short code");
  }

  try {
    const redis = await getRedis();
    const redisKey = `link:${shortCode}`;

    const raw = await redis.get(redisKey);
    if (!raw) {
      return response.status(404).send("Link not found");
    }

    const link = unpackLink(shortCode, raw);
    const check = link ? validateHttpUrl(link.original_url) : { valid: false };
    if (!check.valid) {
      return response.status(404).send("Link not found");
    }

    // Atomic click increment awaited before response ends (serverless-safe) + TTL sync
    try {
      const clickKey = `clicks:${shortCode}`;
      const [newCount, linkTtl] = await Promise.all([
        redis.incr(clickKey),
        redis.ttl(redisKey),
      ]);
      if (newCount === 1 && linkTtl > 0) {
        await redis.expire(clickKey, linkTtl);
      }
    } catch (_) {
      // Non-fatal: do not block redirect if counter increment fails
    }

    response.setHeader("Cache-Control", "private, max-age=0, no-cache");
    return response.redirect(307, check.url);
  } catch (error) {
    console.error("Redirect Handler Error:", error.message || "internal error");
    return response.status(500).send("Server error");
  }
}
