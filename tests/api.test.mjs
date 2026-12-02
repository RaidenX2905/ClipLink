import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  validateHttpUrl,
  packLink,
  unpackLink,
  generateShortCode,
} from "../api/_redis.js";

test("validateHttpUrl accepts valid http/https URLs", () => {
  const res1 = validateHttpUrl("https://example.com/path?a=1");
  assert.equal(res1.valid, true);
  assert.equal(res1.url, "https://example.com/path?a=1");

  const res2 = validateHttpUrl("http://example.org");
  assert.equal(res2.valid, true);
});

test("validateHttpUrl rejects dangerous schemes and malformed inputs", () => {
  for (const bad of [
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "file:///etc/passwd",
    "ftp://example.com/file",
    "",
    "   ",
    "not-a-url",
    "https://example.com/" + "a".repeat(2050),
    "https://example.com/\x00test",
  ]) {
    const res = validateHttpUrl(bad);
    assert.equal(res.valid, false, `Expected invalid for: ${bad}`);
  }
});

test("packLink and unpackLink preserve compact and legacy JSON formats", () => {
  const packed = packLink("https://example.com", 42, 1700000000000);
  const unpacked = unpackLink("abc12", packed);
  assert.equal(unpacked.short_code, "abc12");
  assert.equal(unpacked.original_url, "https://example.com");
  assert.equal(unpacked.clicks, 42);

  const legacy = JSON.stringify({
    id: "xyz99",
    original_url: "https://legacy.example.com",
    short_code: "xyz99",
    clicks: 7,
    created_at: "2025-01-01T00:00:00.000Z",
  });
  const unpackedLegacy = unpackLink("xyz99", legacy);
  assert.equal(unpackedLegacy.original_url, "https://legacy.example.com");
  assert.equal(unpackedLegacy.clicks, 7);
});

test("generateShortCode produces Base62 codes of requested length", () => {
  const codes = new Set();
  for (let i = 0; i < 50; i++) {
    const c = generateShortCode(5);
    assert.match(c, /^[0-9A-Za-z]{5}$/);
    codes.add(c);
  }
  assert.equal(codes.size, 50);
});

test("api/ contains no destructive flushDb or blocking keys() calls", () => {
  const apiDir = path.resolve("api");
  for (const file of fs.readdirSync(apiDir)) {
    if (!file.endsWith(".js")) continue;
    const content = fs.readFileSync(path.join(apiDir, file), "utf8");
    assert.equal(/flushDb|FLUSHDB/i.test(content), false, `${file} must not call flushDb`);
    assert.equal(/\.keys\s*\(/.test(content), false, `${file} must not call blocking redis.keys()`);
  }
});
