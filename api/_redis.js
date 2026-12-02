// api/_redis.js - Shared Redis singleton, validation, capacity guard, and serialization
import { createHash } from "node:crypto";
import { createClient } from "redis";

let client = null;
let connectingPromise = null;
let lastCapacityCheckTime = 0;
let lastCapacityResult = { ok: true };

const MAX_MEMORY_BYTES = 28 * 1024 * 1024; // 28 MB soft cap for 30 MB free tier
const MAX_KEYS_SOFT_CAP = 200000;
const CAPACITY_CHECK_INTERVAL_MS = 60000;

export async function getRedis() {
  if (client && client.isOpen) {
    return client;
  }
  if (connectingPromise) {
    return connectingPromise;
  }

  const redisUrl = process.env.REDIS_URL || process.env.KV_URL;
  if (!redisUrl) {
    throw new Error("Missing REDIS_URL or KV_URL environment variable");
  }

  const newClient = createClient({
    url: redisUrl,
    socket: {
      connectTimeout: 5000,
      reconnectStrategy: (retries) => {
        if (retries > 3) return new Error("Redis reconnection limit reached");
        return Math.min(retries * 50, 500);
      },
    },
  });

  newClient.on("error", (err) => {
    console.error("Redis Socket Error:", err.message || "connection error");
  });

  connectingPromise = newClient
    .connect()
    .then(() => {
      client = newClient;
      connectingPromise = null;
      return client;
    })
    .catch((err) => {
      connectingPromise = null;
      throw err;
    });

  return connectingPromise;
}

/**
 * Non-destructive Free-Tier Capacity Check:
 * Never flushes or deletes existing links. Returns { ok: false } when full.
 */
export async function checkStorageCapacity(redisInstance) {
  const now = Date.now();
  if (now - lastCapacityCheckTime < CAPACITY_CHECK_INTERVAL_MS) {
    return lastCapacityResult;
  }
  lastCapacityCheckTime = now;

  try {
    try {
      const info = await redisInstance.info("memory");
      const match = info.match(/used_memory:(\d+)/);
      if (match) {
        const usedBytes = parseInt(match[1], 10);
        if (usedBytes >= MAX_MEMORY_BYTES) {
          lastCapacityResult = { ok: false, usedBytes, reason: "Storage capacity reached" };
          return lastCapacityResult;
        }
        lastCapacityResult = { ok: true, usedBytes };
        return lastCapacityResult;
      }
    } catch (_) {
      const totalKeys = await redisInstance.dbSize();
      if (totalKeys >= MAX_KEYS_SOFT_CAP) {
        lastCapacityResult = { ok: false, totalKeys, reason: "Key capacity reached" };
        return lastCapacityResult;
      }
    }
    lastCapacityResult = { ok: true };
    return lastCapacityResult;
  } catch (_) {
    lastCapacityResult = { ok: true };
    return lastCapacityResult;
  }
}

/**
 * Strict HTTP/HTTPS URL validator.
 */
export function validateHttpUrl(rawUrl, maxLength = 2048) {
  if (typeof rawUrl !== "string") {
    return { valid: false, error: "URL must be a string." };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: false, error: "URL is required." };
  }
  if (trimmed.length > maxLength) {
    return { valid: false, error: `URL exceeds maximum length of ${maxLength} characters.` };
  }
  if (/[\x00-\x1f\x7f]/.test(trimmed)) {
    return { valid: false, error: "URL contains invalid control characters." };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch (_) {
    return { valid: false, error: "Invalid URL format." };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { valid: false, error: "Only HTTP and HTTPS URLs are allowed." };
  }
  if (!parsed.hostname) {
    return { valid: false, error: "URL must include a valid hostname." };
  }

  return { valid: true, url: parsed.toString() };
}

/**
 * Privacy-safe per-IP rate limiter using SHA-256 hashed IP.
 */
export async function checkRateLimit(redisInstance, ip, limit = 30, windowSec = 60) {
  try {
    const ipHash = createHash("sha256").update(String(ip || "unknown")).digest("hex").slice(0, 16);
    const key = `rl:${ipHash}`;
    const count = await redisInstance.incr(key);
    if (count === 1) {
      await redisInstance.expire(key, windowSec);
    }
    return { allowed: count <= limit, count, limit };
  } catch (_) {
    return { allowed: true, count: 0, limit };
  }
}

/**
 * Compact Serialization Protocol:
 * Compact Format: "<clicks>|<created_ms>|<original_url>"
 * Legacy Format: JSON string '{"id":..., "original_url":..., "short_code":..., "clicks":...}'
 */
export function packLink(originalUrl, clicks = 0, createdAt = Date.now()) {
  const ts = typeof createdAt === "number" ? createdAt : new Date(createdAt).getTime() || Date.now();
  return `${clicks}|${ts}|${originalUrl}`;
}

export function unpackLink(shortCode, raw) {
  if (!raw) return null;

  if (typeof raw === "string" && raw.charCodeAt(0) === 123) {
    try {
      const obj = JSON.parse(raw);
      return {
        id: obj.id || shortCode,
        original_url: obj.original_url || "",
        short_code: obj.short_code || shortCode,
        clicks: typeof obj.clicks === "number" ? obj.clicks : 0,
        created_at: obj.created_at || new Date().toISOString(),
      };
    } catch (_) {}
  }

  const firstPipe = raw.indexOf("|");
  if (firstPipe !== -1) {
    const secondPipe = raw.indexOf("|", firstPipe + 1);
    if (secondPipe !== -1) {
      const clicksStr = raw.substring(0, firstPipe);
      const tsStr = raw.substring(firstPipe + 1, secondPipe);
      const url = raw.substring(secondPipe + 1);
      const tsNum = parseInt(tsStr, 10);
      return {
        id: shortCode,
        original_url: url,
        short_code: shortCode,
        clicks: parseInt(clicksStr, 10) || 0,
        created_at: !isNaN(tsNum) ? new Date(tsNum).toISOString() : new Date().toISOString(),
      };
    }
  }

  return {
    id: shortCode,
    original_url: raw,
    short_code: shortCode,
    clicks: 0,
    created_at: new Date().toISOString(),
  };
}

const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

export function generateShortCode(length = 5) {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  let code = "";
  for (let i = 0; i < length; i++) {
    code += ALPHABET[bytes[i] % 62];
  }
  return code;
}
