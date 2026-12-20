'use strict';
// הקראת טקסט (Gemini TTS) ושליחת קובץ WAV במייל
const C = require('./config');
const U = require('./util');
const S = require('./store');
const core = require('./core');
const gem = require('./gemini');
const { sendMail } = require('./mail');

function splitForTts(text, max) {
  max = max || 350;
  const out = []; let cur = '';
  String(text).split(/(?<=[.!?:\n،؛,])\s+/).forEach(s => {
    s = s.trim(); if (!s) return;
    if (s.length > max) {
      s.split(/\s+/).forEach(w => { if (cur && (cur + ' ' + w).length > max) { out.push(cur); cur = w; } else cur = cur ? cur + ' ' + w : w; });
    } else if (cur && (cur + ' ' + s).length > max) { out.push(cur); cur = s; }
    else cur = cur ? cur + ' ' + s : s;
  });
  if (cur) out.push(cur);
  return out;
}

function b64Bytes(s) { const pad = /==$/.test(s) ? 2 : (/=$/.test(s) ? 1 : 0); return Math.floor(s.length * 3 / 4) - pad; }

function wavFromSegs(segs, rate) {
  const pcm = [], gap = Buffer.alloc(Math.round(rate * 0.18) * 2);
  segs.forEach((seg, si) => {
    let cur = Buffer.concat(seg.map(b => Buffer.from(b, 'base64')));
    if (cur.length % 2) cur = cur.subarray(0, cur.length - 1);
    if (si > 0) pcm.push(gap);
    pcm.push(cur);
  });
  const body = Buffer.concat(pcm), len = body.length, h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + len, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(len, 40);
  return { buf: Buffer.concat([h, body]), sec: len / (rate * 2) };
}

function ttsBody(text, voice) {
  return { contents: [{ parts: [{ text }] }], generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } }, maxOutputTokens: 8192 } };
}

function looksFull(text, sec, finish) {
  if (finish && finish !== 'STOP') return false;
  const n = String(text).replace(/\s+/g, '').length;
  if (n < 20) return sec > 0.3;
  return sec >= n / 17 && sec <= n / 3 + 5;
}

function parse(resp, text) {
  if (resp.code !== 200) return { err: gem.parseErr(resp.code, resp.txt) };
  let j = {}; try { j = JSON.parse(resp.txt); } catch (e) {}
  const cand = (j.candidates || [])[0] || {}, ps = (cand.content || {}).parts || [], parts = [];
  let bytes = 0, rate = 24000;
  ps.forEach(p => {
    const d = p.inlineData || p.inline_data;
    if (!d || !d.data) return;
    const b64 = String(d.data).replace(/\s+/g, '');
    parts.push(b64); bytes += b64Bytes(b64);
    const mm = String(d.mimeType || d.mime_type || '').match(/rate=(\d+)/i);
    if (mm) rate = Number(mm[1]);
  });
  if (!parts.length) return { err: { code: 200, message: 'no audio' } };
  const sec = bytes / (rate * 2);
  return { ok: true, segs: [parts], bytes, rate, sec, finish: cand.finishReason || '', good: looksFull(text, sec, cand.finishReason || '') };
}

const call = (text, voice, key, model) => gem.post(C.GEMINI_URL + model + ':generateContent', { 'x-goog-api-key': key }, ttsBody(text, voice));

function splitHalf(t) {
  t = String(t);
  const mid = Math.floor(t.length / 2);
  let i = t.indexOf(' ', mid);
  if (i < 0 || i > t.length - 8) i = t.lastIndexOf(' ', mid);
  if (i <= 0) i = mid;
  return [t.slice(0, i).trim(), t.slice(i).trim()];
}

async function robust(text, voice, key, depth) {
  const order = await gem.orderModels(C.TTS_MODELS);
  let best = null, lastErr = null;
  for (let m = 0; m < order.length; m++) {
    for (let a = 0; a < 2; a++) {
      const r = parse(await call(text, voice, key, order[m]), text);
      if (r.ok) { if (r.good) return r; if (!best || r.sec > best.sec) best = r; continue; }
      lastErr = r.err;
      const c = r.err.code;
      if (c === 404) { await gem.markBad(order[m], 3600); break; }
      if (c === 401 || c === 403) return { err: r.err };
      if (c === 429) {
        if (r.err.perDay || a === 1) break;
        await S.sleep(Math.min(r.err.retry || 8, 20) * 1000); continue;
      }
      if (c === 0 || c === 200 || c >= 500) { await S.sleep(1000); continue; }
      break;
    }
  }
  if (best) {
    if (depth < 2 && String(text).length > 50) {
      const h = splitHalf(text);
      const A = await robust(h[0], voice, key, depth + 1), B = await robust(h[1], voice, key, depth + 1);
      if (A.ok && B.ok) return { ok: true, good: true, segs: A.segs.concat(B.segs), bytes: A.bytes + B.bytes, rate: A.rate, sec: A.sec + B.sec };
    }
    return best;
  }
  return { err: lastErr || { code: 0, message: '' } };
}

function errOut(e, st) {
  if (e.code === 429) return { error: 'מכסת ההקראה נגמרה. ' + gem.googleText(e), status: st };
  if (e.code === 404) return { error: 'דגם ההקראה לא זמין. עדכן את TTS_MODELS ב-lib/config.js.', status: st };
  if (e.code === 401 || e.code === 403) return { error: 'המפתח נדחה או שאין לו הרשאה להקראה.', status: st };
  return { error: 'ההקראה נכשלה (' + e.code + '): ' + String(e.message).slice(0, 150), status: st };
}

async function apiTts(token, req, jobId) {
  jobId = U.validJob(jobId);
  const t0 = Date.now();
  const user = await core.authWrite(token);
  req = req || {};
  const fin = async o => { if (o && o.error) o.error = U.neutral(o.error); return core.finishJob(jobId, user, o); };

  const text = String(req.text || '').trim();
  if (!text) throw new Error('אין טקסט להקראה');
  if (text.length > C.TTS_MAX_CHARS) return fin({ error: 'אפשר להקריא עד ' + C.TTS_MAX_CHARS + ' תווים בכל פעם.' });
  if (await core.isBlocked(text)) return fin({ error: 'זה נושא שאני לא עוסק בו.' });
  const heb = (text.match(/[\u0590-\u05FF]/g) || []).length, lat = (text.match(/[A-Za-z]/g) || []).length;
  if (heb < 3 || lat > heb * 0.3) return fin({ error: 'ההקראה זמינה בעברית בלבד. הסר מהטקסט את האנגלית ונסה שוב.' });

  const keys = await core.userKeys(user.email);
  const st = await core.buildStatus(user, keys);
  if (st.msgBlock) return fin({ error: 'הגעת למכסת ההודעות. אפשר לחזור לעבוד ' + st.msgBlock.until + '.', status: st });

  const voice = /^[A-Z][a-z]{3,14}$/.test(String(req.voice || '')) ? String(req.voice) : 'Charon';
  const key = keys.gem ? keys.gem : S.prop('GEMINI_KEY');
  const factor = C.TTS_SPEED_RATE[String(req.speed || 'normal')] || 1;
  const pieces = splitForTts(text, C.TTS_CHUNK), done = new Array(pieces.length);
  const firstModel = (await gem.orderModels(C.TTS_MODELS))[0];

  for (let i = 0; i < pieces.length; i += C.TTS_PARALLEL) {
    if (Date.now() - t0 > 250000) return fin({ error: 'ההקראה לקחה יותר מדי זמן. נסה טקסט קצר יותר.', status: st });
    const idx = [];
    for (let k = i; k < Math.min(i + C.TTS_PARALLEL, pieces.length); k++) idx.push(k);
    await core.prog(jobId, 'מקריא קטעים ' + (idx[0] + 1) + '-' + (idx[idx.length - 1] + 1) + ' מתוך ' + pieces.length + '...');
    const resps = await Promise.all(idx.map(k => call(pieces[k], voice, key, firstModel)));
    for (let j = 0; j < idx.length; j++) {
      const k = idx[j];
      let r = parse(resps[j], pieces[k]);
      if (!r.ok || !r.good) { await core.prog(jobId, 'משפר את קטע ' + (k + 1) + ' מתוך ' + pieces.length + '...'); r = await robust(pieces[k], voice, key, 0); }
      if (r.err) return fin(errOut(r.err, st));
      done[k] = r;
    }
  }

  await core.prog(jobId, 'מחבר את הקובץ...');
  const segs = []; done.forEach(r => r.segs.forEach(s => segs.push(s)));
  const rate = Math.round((done[0].rate || 24000) * factor);
  let w;
  try { w = wavFromSegs(segs, rate); }
  catch (e) { return fin({ error: 'חיבור קובץ השמע נכשל: ' + String((e && e.message) || e).slice(0, 150), status: st }); }

  await core.prog(jobId, 'שולח למייל...');
  try {
    await sendMail(user.dest, 'קובץ ההקראה שלך', 'קובץ ההקראה מוכן 🔊',
      '<p style="margin:0 0 12px">' + (user.name ? 'שלום ' + U.esc(user.name) + ',' : 'שלום,') + ' קובץ ההקראה שביקשת מצורף למייל זה.</p>' +
      '<div style="background:#f1f5ff;border-radius:12px;padding:14px 16px;font-size:15px"><b>🔊 הקראה.wav</b><br><span style="color:#5b6477;font-size:13px">' + Math.round(w.sec) + ' שניות</span></div>',
      'קובץ ההקראה מצורף.', null, { attachments: [{ filename: 'הקראה.wav', content: w.buf, contentType: 'audio/wav' }] });
  } catch (e) { return fin({ error: 'ההקראה נוצרה אך שליחת המייל נכשלה: ' + String((e && e.message) || e).slice(0, 120), status: st }); }

  await core.addUsage(user.email, 'm');
  return fin({ mailed: true, to: user.dest, sec: Math.round(w.sec), status: await core.buildStatus(user, keys) });
}

module.exports = { apiTts };
