'use strict';
// היסטוריית שיחות: chat:<id> (JSON) + chats:<email> (zset לפי זמן עדכון)
const C = require('./config');
const U = require('./util');
const S = require('./store');
const core = require('./core');
const files = require('./files');

const redis = S.redis;

async function loadChat(id) { return S.jget('chat:' + id); }
async function saveChat(c) {
  await S.jput('chat:' + c.id, c);
  await redis.zadd('chats:' + c.o, { score: c.updated, member: c.id });
}

async function listChats(u) {
  const ids = await redis.zrange('chats:' + u.email, 0, 99, { rev: true });
  if (!ids.length) return [];
  const raw = await redis.mget(...ids.map(i => 'chat:' + i));
  const out = [];
  raw.forEach(v => {
    if (!v) return;
    try { const c = JSON.parse(v); out.push({ id: c.id, title: c.title, updated: c.updated, kind: U.cleanKind(c.kind) }); } catch (e) {}
  });
  return out;
}

async function apiOpenChat(token, chatId) {
  const u = await core.authUser(token);
  if (!U.validId(chatId)) return { kind: 'chat', msgs: [] };
  const c = await loadChat(chatId);
  if (!c) return { kind: 'chat', msgs: [] };
  if (String(c.o).toLowerCase() !== u.email) throw new Error('אין הרשאה');
  return { kind: U.cleanKind(c.kind), msgs: c.msgs || [] };
}

function cleanMsg(m, role) {
  m = m || {};
  const full = String(m.t || '');
  const o = { r: role, t: full.length > C.MAX_MSG_CHARS ? full.slice(0, C.MAX_MSG_CHARS) + '\n…[הטקסט נחתך בהיסטוריה. לקבלת הכול בקש "שלח לי כקובץ למייל"]' : full };
  if (m.g && U.validFileId(m.g)) o.g = String(m.g);
  if (m.g2 && U.validFileId(m.g2)) o.g2 = String(m.g2);
  if (m.m) o.m = 1;
  if (m.p) o.p = String(m.p).slice(0, 1500);
  if (Number.isInteger(m.s) && m.s > 0) o.s = m.s;
  if (m.ni) o.ni = Math.min(Number(m.ni) || 0, 9);
  if (m.i) o.i = 1;
  if (Array.isArray(m.f)) {
    o.f = m.f.filter(x => x && U.validFileId(x.id)).slice(0, 8).map(x => ({ n: String(x.n || '').slice(0, 60), id: String(x.id) }));
  }
  return o;
}

function fileIdsOf(m) {
  const ids = [];
  if (m.g) ids.push(m.g);
  if (m.g2) ids.push(m.g2);
  (m.f || []).forEach(x => ids.push(x.id));
  return ids;
}

async function makeTitle(firstText) {
  let title = firstText.slice(0, 40) || 'שיחה חדשה';
  if (firstText.length > 5) {
    try {
      const gem = require('./gemini');
      const r = await gem.callGemini(['gemini-3.5-flash-lite'], {
        contents: [{ role: 'user', parts: [{ text: 'סכם את נושא הבקשה הבאה בכותרת קצרה מאוד של 2 עד 4 מילים בלבד, בלי מרכאות ובלי הסברים:\n\n' + firstText }] }],
        generationConfig: { maxOutputTokens: 20 }
      }, S.prop('GEMINI_KEY'), null, Date.now(), null);
      if (r.ok) {
        const pt = ((((r.data.candidates || [])[0] || {}).content || {}).parts || [])[0] || {};
        if (pt.text) { const t = pt.text.replace(/["'«»]/g, '').trim().slice(0, 40); if (t) title = t; }
      }
    } catch (e) {}
  }
  return title;
}

async function apiSave(token, chatId, userMsg, aiMsg, kind) {
  const u = await core.authWrite(token);
  if (!U.validId(chatId)) throw new Error('מזהה שיחה לא תקין');
  kind = U.cleanKind(kind);

  const storedF = []; let skipped = 0;
  const fl = Array.isArray(userMsg && userMsg.files) ? userMsg.files.slice(0, 8) : [];
  if (fl.length) {
    let room = u.admin ? C.UNLIMITED : Math.max(0, u.limits.sf - (await core.countStored(u.email)).files);
    for (const f of fl) {
      if (room <= 0) { skipped++; continue; }
      try { storedF.push({ n: U.cleanName(f && f.name), id: await files.saveTextFile(u.email, f && f.name, f && f.text) }); room--; }
      catch (e) { skipped++; }
    }
  }
  const userRec = cleanMsg(userMsg, 'u');
  if (storedF.length) userRec.f = storedF;
  const aiRec = cleanMsg(aiMsg, 'a');

  const now = Date.now(), removed = [];
  let title = '';
  const existing = await loadChat(chatId);
  if (existing && String(existing.o).toLowerCase() !== u.email) throw new Error('אין הרשאה');
  title = existing ? existing.title : await makeTitle(String((userMsg && userMsg.t) || '').trim());

  await S.withLock('chat:' + chatId, async () => {
    const c = (await loadChat(chatId)) || { id: chatId, o: u.email, title, kind, msgs: [] };
    c.msgs.push(userRec, aiRec);
    let json = JSON.stringify(c.msgs);
    while (json.length > C.MAX_STORED_CHARS && c.msgs.length > 2) {
      c.msgs.splice(0, 2).forEach(m => fileIdsOf(m).forEach(i => removed.push(i)));
      json = JSON.stringify(c.msgs);
    }
    c.title = c.title || title; c.updated = now; title = c.title;
    await saveChat(c);
  });
  for (const id of removed) await files.deleteFile(u.email, id);
  return { id: chatId, title, updated: now, f: storedF, skipped, status: await core.buildStatus(u) };
}

async function apiTruncate(token, chatId, n) {
  const u = await core.authWrite(token);
  n = Math.max(0, Math.floor(Number(n) || 0));
  const ids = []; let deleted = false;
  await S.withLock('chat:' + chatId, async () => {
    const c = await loadChat(chatId);
    if (!c) return;
    if (String(c.o).toLowerCase() !== u.email) throw new Error('אין הרשאה');
    n = Math.min(n, c.msgs.length);
    c.msgs.splice(c.msgs.length - n, n).forEach(m => fileIdsOf(m).forEach(i => ids.push(i)));
    if (!c.msgs.length) { await S.cdel('chat:' + chatId); await redis.zrem('chats:' + u.email, chatId); deleted = true; }
    else { c.updated = Date.now(); await saveChat(c); }
  });
  for (const id of ids) await files.deleteFile(u.email, id);
  return { deleted, status: await core.buildStatus(u) };
}

async function apiRenameChat(token, chatId, title) {
  const u = await core.authWrite(token);
  title = U.cleanTitle(title).slice(0, 60);
  if (!title) throw new Error('השם לא יכול להיות ריק');
  await S.withLock('chat:' + chatId, async () => {
    const c = await loadChat(chatId);
    if (!c) throw new Error('השיחה לא נמצאה');
    if (String(c.o).toLowerCase() !== u.email) throw new Error('אין הרשאה');
    c.title = title; await saveChat(c);
  });
  return title;
}

async function apiDeleteChat(token, chatId) {
  const u = await core.authWrite(token);
  const ids = [];
  await S.withLock('chat:' + chatId, async () => {
    const c = await loadChat(chatId);
    if (!c) return;
    if (String(c.o).toLowerCase() !== u.email) throw new Error('אין הרשאה');
    (c.msgs || []).forEach(m => fileIdsOf(m).forEach(i => ids.push(i)));
    await S.cdel('chat:' + chatId); await redis.zrem('chats:' + u.email, chatId);
  });
  for (const id of ids) await files.deleteFile(u.email, id);
  return core.buildStatus(u);
}

async function apiSearchChats(token, q) {
  const u = await core.authUser(token);
  q = String(q || '').trim().toLowerCase().slice(0, 60);
  if (q.length < 2) return [];
  const ids = await redis.zrange('chats:' + u.email, 0, 199, { rev: true });
  if (!ids.length) return [];
  const raw = await redis.mget(...ids.map(i => 'chat:' + i));
  const out = [];
  raw.forEach(v => {
    if (!v) return;
    let c; try { c = JSON.parse(v); } catch (e) { return; }
    let snip = '';
    for (const m of (c.msgs || [])) {
      const tx = String(m.t || ''), p = tx.toLowerCase().indexOf(q);
      if (p >= 0) { snip = tx.slice(Math.max(0, p - 25), p + q.length + 45).replace(/\s+/g, ' '); break; }
    }
    if (String(c.title).toLowerCase().indexOf(q) >= 0 || snip) out.push({ id: c.id, title: c.title, snip, updated: c.updated, kind: U.cleanKind(c.kind) });
  });
  out.sort((a, b) => b.updated - a.updated);
  return out.slice(0, 30);
}

module.exports = { listChats, apiOpenChat, apiSave, apiTruncate, apiRenameChat, apiDeleteChat, apiSearchChats };
