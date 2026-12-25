'use strict';
// נקודת כניסה יחידה: מחליפה את google.script.run. הלקוח שולח {fn, args} ומקבל {ok, r} או {ok:false, e}
const core = require('../lib/core');
const chats = require('../lib/chats');
const files = require('../lib/files');
const ai = require('../lib/ai');
const images = require('../lib/images');
const tts = require('../lib/tts');
const admin = require('../lib/admin');
const dev = require('../lib/dev');

const handlers = Object.assign({}, core, chats, files, ai, images, tts, admin, dev);
const PUBLIC = new Set(['apiLogin', 'apiRequestCode', 'apiSetPassword', 'apiRequestAccess', 'apiApproveInfo', 'apiApprove', 'apiInit', 'apiProgress', 'apiJobResult']);

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'GET') return res.status(200).json({ env: process.env.VERCEL_ENV, url: !!process.env.KV_REST_API_URL, https: String(process.env.KV_REST_API_URL || '').startsWith('https://'), token: !!process.env.KV_REST_API_TOKEN });
  if (req.method !== 'POST') return res.status(405).json({ ok: false, e: 'POST only' });
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  const fn = String((body && body.fn) || '');
  const args = Array.isArray(body && body.args) ? body.args : [];
  const f = handlers[fn];
  if (!/^api[A-Za-z]+$/.test(fn) || typeof f !== 'function') return res.status(404).json({ ok: false, e: 'פעולה לא קיימת: ' + fn });
  try {
    const r = await f.apply(null, args);
    return res.status(200).json({ ok: true, r: r === undefined ? null : r });
  } catch (e) {
    const msg = String((e && e.message) || e);
    if (!/SESSION|CANCELLED/.test(msg) && !PUBLIC.has(fn)) console.error(fn, e);
    return res.status(200).json({ ok: false, e: msg });
  }
};
