'use strict';
// ניהול משתמשים ונושאים אסורים (מנהל בלבד)
const U = require('./util');
const S = require('./store');
const core = require('./core');
const chats = require('./chats');

async function adminOnly(token) {
  const u = await core.authWrite(token);
  if (!u.admin) throw new Error('אין הרשאה');
  return u;
}

async function apiSaveBlocked(token, text) {
  const u = await core.authUser(token);
  if (!u.admin) throw new Error('אין הרשאה');
  const seen = {}, list = [];
  String(text || '').split(/[\n,;]+/).forEach(x => {
    x = x.replace(/\s+/g, ' ').trim().slice(0, 40);
    const k = core.normBlk(x);
    if (k.length >= 2 && !seen[k] && list.length < 60) { seen[k] = 1; list.push(x); }
  });
  await S.jput('BLOCKED_TERMS', list);
  return list.join('\n');
}

async function apiAdminUsers(token) {
  await adminOnly(token);
  const all = (await S.redis.hgetall('users')) || {};
  const out = [];
  Object.keys(all).forEach(e => {
    let r; try { r = JSON.parse(all[e]); } catch (x) { return; }
    if (e.indexOf('@') < 0) return;
    out.push({
      email: e, name: String(r.name || '').trim(), dest: String(r.dest || '').trim(),
      ok: core.isAdmin(e) || String(r.ok || '').trim() === 'כן', pw: String(r.pw || '').indexOf('$') > 0,
      dm: r.dm, wm: r.wm, di: r.di, wi: r.wi, si: r.si, sf: r.sf
    });
  });
  return out.sort((a, b) => a.email.localeCompare(b.email));
}

async function apiAdminSaveUser(token, f) {
  await adminOnly(token);
  f = f || {};
  const email = String(f.email || '').trim().toLowerCase();
  if (!U.validEmail(email)) throw new Error('כתובת מייל לא תקינה');
  const dest = String(f.dest || '').trim().toLowerCase();
  if (dest && !U.validEmail(dest)) throw new Error('מייל לקבלת תמונות לא תקין');
  const name = U.cleanTitle(f.name).slice(0, 30);
  await S.withLock('users', async () => {
    const rec = (await core.getRec(email)) || { email };
    Object.assign(rec, { email, dest: dest || email, ok: f.ok ? 'כן' : 'לא', pending: false, name,
      dm: core.numOrEmpty(f.dm), wm: core.numOrEmpty(f.wm), di: core.numOrEmpty(f.di), wi: core.numOrEmpty(f.wi), si: core.numOrEmpty(f.si), sf: core.numOrEmpty(f.sf) });
    await core.putRec(rec);
  });
  return apiAdminUsers(token);
}

async function apiAdminImpersonate(token, email) {
  const a = await adminOnly(token);
  const t = await core.findUser(email);
  if (!t) throw new Error('המשתמש לא נמצא או שהגישה שלו לא מאושרת');
  if (t.admin) throw new Error('זה חשבון המנהל');
  if (!t.ver) throw new Error('המשתמש עדיין לא הגדיר סיסמה, ולכן אי אפשר להיכנס כמוהו.');
  return { token: core.makeToken(t, a.email), email: t.email, by: a.email, status: await core.buildStatus(t), chats: await chats.listChats(t) };
}

module.exports = { apiSaveBlocked, apiAdminUsers, apiAdminSaveUser, apiAdminImpersonate };
