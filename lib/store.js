'use strict';
// שכבת אחסון: Upstash Redis (מחליפה את Sheets / CacheService / PropertiesService / LockService)
const { Redis } = require('@upstash/redis');
const crypto = require('crypto');

const redis = new Redis({
  url: process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL,
  token: process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN,
  automaticDeserialization: false
});

const sleep = ms => new Promise(r => setTimeout(r, ms));
const rid = n => crypto.randomBytes(n).toString('hex');

async function cget(k) { const v = await redis.get(k); return v == null ? null : String(v); }
async function cput(k, v, ttl) { return ttl ? redis.set(k, String(v), { ex: Math.max(1, Math.floor(ttl)) }) : redis.set(k, String(v)); }
async function cdel(k) { return redis.del(k); }
async function jget(k) { const v = await cget(k); if (v == null) return null; try { return JSON.parse(v); } catch (e) { return null; } }
async function jput(k, o, ttl) { return cput(k, JSON.stringify(o), ttl); }

async function withLock(name, fn, waitMs) {
  const k = 'lock:' + name, id = rid(8), t0 = Date.now();
  for (;;) {
    const ok = await redis.set(k, id, { nx: true, ex: 30 });
    if (ok) break;
    if (Date.now() - t0 > (waitMs || 15000)) throw new Error('המערכת עסוקה. נסה שוב בעוד רגע.');
    await sleep(120);
  }
  try { return await fn(); }
  finally { try { if ((await cget(k)) === id) await redis.del(k); } catch (e) {} }
}

function prop(k) {
  const v = process.env[k];
  if (!v) throw new Error('חסר משתנה סביבה: ' + k);
  return v;
}

module.exports = { redis, sleep, rid, cget, cput, cdel, jget, jput, withLock, prop };
