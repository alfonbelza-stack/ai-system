'use strict';
// משתמשים, התחברות, מפתחות אישיים, מכסות, התקדמות ועבודות
const crypto = require('crypto');
const C = require('./config');
const U = require('./util');
const S = require('./store');
const { sendMail, codeBox } = require('./mail');

const redis = S.redis;

// ---------- אסימונים וסיסמאות ----------
function secret() { return S.prop('TOKEN_SECRET'); }
function b64u(buf) { return Buffer.from(buf).toString('base64url'); }
function sign(str) { return crypto.createHmac('sha256', secret()).update(str).digest('base64url'); }
function safeEq(a, b) { a = Buffer.from(String(a)); b = Buffer.from(String(b)); return a.length === b.length && crypto.timingSafeEqual(a, b); }

function makeToken(u, by) {
  const exp = Date.now() + (by ? 8 * 3600000 : C.SESSION_DAYS * 86400000);
  const payload = b64u(u.email + '|' + exp + '|' + u.ver + (by ? '|' + by : ''));
  return payload + '.' + sign(payload);
}
function readToken(token) {
  try {
    const p = String(token || '').split('.');
    if (p.length !== 2 || !safeEq(sign(p[0]), p[1])) return null;
    const parts = Buffer.from(p[0], 'base64url').toString('utf8').split('|');
    if (parts.length < 3 || parts.length > 4 || Number(parts[1]) < Date.now()) return null;
    return { email: parts[0], ver: parts[2], by: parts[3] || '' };
  } catch (e) { return null; }
}
function makeApproveToken(email) {
  const payload = b64u(email + '|' + (Date.now() + 7 * 86400000));
  return payload + '.' + sign('ap|' + payload);
}
function readApproveToken(k) {
  try {
    const p = String(k || '').split('.');
    if (p.length !== 2 || !safeEq(sign('ap|' + p[0]), p[1])) return '';
    const parts = Buffer.from(p[0], 'base64url').toString('utf8').split('|');
    if (parts.length !== 2 || Number(parts[1]) < Date.now()) return '';
    return parts[0];
  } catch (e) { return ''; }
}

function hashPw(pw, salt) { return crypto.pbkdf2Sync(String(pw), salt, 120000, 32, 'sha256').toString('base64'); }
function checkPw(pw, stored) {
  const p = String(stored).split('$');
  return p.length === 2 && safeEq(hashPw(pw, p[0]), p[1]);
}

// ---------- משתמשים (hash בשם users) ----------
function isAdmin(email) { return C.ADMIN_EMAILS.indexOf(String(email || '').trim().toLowerCase()) >= 0; }
function isApproved(v) { v = String(v || '').trim().toLowerCase(); return v === 'כן' || v === 'yes' || v === 'true' || v === 'approved' || v === '1'; }

async function getRec(email) {
  const v = await redis.hget('users', email);
  if (!v) return null;
  try { return JSON.parse(v); } catch (e) { return null; }
}
async function putRec(rec) { await redis.hset('users', { [rec.email]: JSON.stringify(rec) }); }

function toUser(email, rec) {
  const admin = isAdmin(email);
  rec = rec || {};
  if (!admin && !isApproved(rec.ok)) return null;
  const stored = String(rec.pw || '');
  const hasPw = stored.indexOf('$') > 0;
  return {
    email, admin,
    name: String(rec.name || '').trim(),
    dest: String(rec.dest || '').trim() || email,
    pw: hasPw ? stored : '',
    ver: hasPw ? stored.split('$')[1].replace(/[^A-Za-z0-9]/g, '').slice(0, 12) : '',
    limits: admin
      ? { dm: C.UNLIMITED, wm: C.UNLIMITED, di: C.UNLIMITED, wi: C.UNLIMITED, si: C.UNLIMITED, sf: C.UNLIMITED }
      : {
          dm: U.num(rec.dm, C.DEFAULT_LIMITS.dm), wm: U.num(rec.wm, C.DEFAULT_LIMITS.wm),
          di: U.num(rec.di, C.DEFAULT_LIMITS.di), wi: U.num(rec.wi, C.DEFAULT_LIMITS.wi),
          si: U.num(rec.si, C.DEFAULT_SAVED_IMGS), sf: U.num(rec.sf, C.DEFAULT_SAVED_FILES)
        }
  };
}
async function findUser(email) {
  email = String(email || '').trim().toLowerCase();
  if (!email) return null;
  return toUser(email, await getRec(email));
}

async function authUser(token) {
  const t = readToken(token);
  const u = t ? await findUser(t.email) : null;
  if (!u || !u.ver || u.ver !== t.ver) throw new Error('SESSION');
  if (t.by) { if (!isAdmin(t.by)) throw new Error('SESSION'); u.by = t.by; }
  return u;
}
async function authWrite(token) {
  const u = await authUser(token);
  if (u.by) throw new Error('מצב צפייה בלבד: אי אפשר לבצע פעולה זו כשנכנסים כמשתמש אחר.');
  return u;
}

// ---------- מפתחות אישיים (מוצפנים) ----------
function uid(email) { return crypto.createHash('sha256').update('u|' + email).digest('base64url').slice(0, 22); }
function encKey() { return crypto.createHash('sha256').update('enc|' + secret()).digest(); }
function enc(txt) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', encKey(), iv);
  const d = Buffer.concat([c.update(String(txt), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), d]).toString('base64');
}
function dec(s) {
  try {
    const b = Buffer.from(String(s), 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', encKey(), b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  } catch (e) { return ''; }
}
async function readKey(kind, email) { const v = await S.cget('key:' + kind + ':' + uid(email)); return v ? dec(v) : ''; }
async function writeKey(kind, email, val) { await S.cput('key:' + kind + ':' + uid(email), enc(val)); }
async function delKey(kind, email) { await S.cdel('key:' + kind + ':' + uid(email)); }

async function userKeys(email) {
  const r = await Promise.all(['kg', 'ki', 'kc', 'kp', 'ko', 'kq'].map(k => readKey(k, email)));
  return { gem: r[0], cfId: r[1], cf: r[2], pro: !!r[3], oai: r[4], useOai: !!r[5] };
}
function mask(v) { return v ? '••••' + String(v).slice(-4) : ''; }

// ---------- מכסות ----------
async function readUsage(email) {
  const all = (await redis.hgetall('use:' + email)) || {};
  const today = U.ymd(new Date()), days = U.weekDays();
  const u = { dm: 0, di: 0, wm: 0, wi: 0 };
  days.forEach(d => {
    const m = Number(all[d + ':m']) || 0, i = Number(all[d + ':i']) || 0;
    u.wm += m; u.wi += i;
    if (d === today) { u.dm = m; u.di = i; }
  });
  return u;
}
async function addUsage(email, type) {
  await redis.hincrby('use:' + email, U.ymd(new Date()) + ':' + (type === 'm' ? 'm' : 'i'), 1);
  if (Math.random() < 0.02) cleanupUsage(email).catch(() => {});
}
async function cleanupUsage(email) {
  const limit = U.ymd(U.dateOffset(-14));
  const all = (await redis.hgetall('use:' + email)) || {};
  const del = Object.keys(all).filter(k => k.split(':')[0] < limit);
  if (del.length) await redis.hdel('use:' + email, ...del);
}
function blockInfo(dayHit, weekHit) {
  if (weekHit) return { by: 'week', until: U.weekResetText() };
  if (dayHit) return { by: 'day', until: U.dayResetText() };
  return null;
}

// ---------- ספירת קבצים שמורים ----------
async function countStored(email) {
  const h = (await redis.hgetall('cnt:' + email)) || {};
  return { imgs: Math.max(0, Number(h.imgs) || 0), files: Math.max(0, Number(h.files) || 0) };
}
async function bumpStored(email, kind, d) { await redis.hincrby('cnt:' + email, kind, d); }

async function buildStatus(user, keys) {
  keys = keys || await userKeys(user.email);
  const [u, sc] = await Promise.all([readUsage(user.email), countStored(user.email)]);
  const L = user.limits, adm = !!user.admin;
  return {
    dm: [u.dm, L.dm], wm: [u.wm, L.wm], di: [u.di, L.di], wi: [u.wi, L.wi],
    si: [sc.imgs, L.si], sf: [sc.files, L.sf], ad: adm,
    nm: user.name || '', pro: !!keys.pro,
    ownG: !!keys.gem || !!(keys.oai && keys.useOai),
    msgBlock: adm ? null : blockInfo(u.dm >= L.dm, u.wm >= L.wm),
    imgBlock: adm ? null : blockInfo(u.di >= L.di, u.wi >= L.wi)
  };
}
function limitBanner(b, what) {
  return { kind: 'limit', title: 'חסום: הגעת למכסת ' + what + ' ה' + (b.by === 'week' ? 'שבועית' : 'יומית'), detail: 'אפשר לחזור לעבוד ' + b.until };
}

// ---------- התקדמות ועבודות ----------
async function prog(jobId, text) {
  if (!jobId) return;
  if (await S.cget('cx:' + jobId)) throw new Error('CANCELLED');
  try { await S.jput('prog:' + jobId, { s: U.neutral(text), t: Date.now() }, 300); } catch (e) {}
}
async function finishJob(jobId, user, out) {
  if (jobId) {
    try { const s = JSON.stringify({ o: user.email, r: out }); if (s.length < 900000) await S.cput('res:' + jobId, s, 600); } catch (e) {}
  }
  return out;
}
async function apiProgress(token, jobId) {
  jobId = U.validJob(jobId);
  if (!jobId || !readToken(token)) return null;
  return S.jget('prog:' + jobId);
}
async function apiJobResult(token, jobId) {
  const t = readToken(token); jobId = U.validJob(jobId);
  if (!t || !jobId) return null;
  const o = await S.jget('res:' + jobId);
  return o && o.o === t.email ? o.r : null;
}
async function apiCancelJob(token, jobId) {
  const t = readToken(token); jobId = U.validJob(jobId);
  if (!t || !jobId) return false;
  await S.cput('cx:' + jobId, '1', 600);
  return true;
}

// ---------- נושאים אסורים ----------
async function getBlocked() { const a = await S.jget('BLOCKED_TERMS'); return Array.isArray(a) ? a : []; }
function normBlk(s) {
  return String(s || '').toLowerCase().replace(/[\u0591-\u05C7]/g, '').replace(/[\s"'׳״.,!?\-_]+/g, ' ').trim();
}
async function isBlocked(...texts) {
  const list = await getBlocked();
  if (!list.length) return false;
  const hay = texts.map(normBlk).join(' | ');
  return list.some(t => { const n = normBlk(t); return n.length >= 2 && hay.indexOf(n) >= 0; });
}

// ---------- כניסה ----------
async function apiLogin(email, password) {
  email = String(email || '').trim().toLowerCase();
  const fk = 'fail:' + email, fails = Number(await S.cget(fk) || 0);
  if (fails >= 5) throw new Error('יותר מדי ניסיונות שגויים. נסה שוב בעוד 15 דקות, או בחר "שכחתי סיסמה".');
  const u = await findUser(email);
  if (!u || !u.pw || !checkPw(password, u.pw)) {
    await S.cput(fk, fails + 1, 900);
    if (u && !u.pw) throw new Error('עדיין לא הוגדרה סיסמה. לחץ "כניסה ראשונה / שכחתי סיסמה".');
    throw new Error('מייל או סיסמה שגויים, או שהגישה עדיין לא אושרה');
  }
  await S.cdel(fk);
  const chats = require('./chats');
  return { token: makeToken(u), email: u.email, status: await buildStatus(u), chats: await chats.listChats(u) };
}

async function apiRequestCode(email) {
  email = String(email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+$/.test(email)) throw new Error('כתובת מייל לא תקינה');
  if (await S.cget('codewait:' + email)) throw new Error('כבר נשלח קוד. המתן דקה ונסה שוב.');
  await S.cput('codewait:' + email, '1', 60);
  const u = await findUser(email);
  if (u) {
    const code = U.genCode();
    await S.cput('code:' + email, code, 600);
    await S.cdel('codetries:' + email);
    try {
      await sendMail(email, 'קוד אימות למערכת הצ׳אט', 'קוד האימות שלך',
        '<p style="margin:0 0 14px">הזן את הקוד הבא במסך ההתחברות:</p>' + codeBox(code) +
        '<p style="margin:14px 0 0;color:#5b6477;font-size:14px">הקוד תקף ל-10 דקות. אם לא ביקשת קוד, אפשר להתעלם מהמייל.</p>',
        'קוד האימות שלך: ' + code);
    } catch (e) { throw new Error('שליחת המייל נכשלה: ' + String(e.message || e).slice(0, 120)); }
  }
  return true;
}

async function apiSetPassword(email, code, password) {
  email = String(email || '').trim().toLowerCase();
  password = String(password || '');
  if (password.length < 8) throw new Error('הסיסמה חייבת להכיל לפחות 8 תווים');
  const tk = 'codetries:' + email, tries = Number(await S.cget(tk) || 0), real = await S.cget('code:' + email);
  if (!real) throw new Error('הקוד פג תוקף או לא נשלח. בקש קוד חדש.');
  if (tries >= 5) { await S.cdel('code:' + email); throw new Error('יותר מדי ניסיונות. בקש קוד חדש.'); }
  if (!safeEq(String(code || '').trim(), real)) { await S.cput(tk, tries + 1, 600); throw new Error('קוד שגוי'); }
  if (!(await findUser(email))) throw new Error('המייל לא מאושר');

  const salt = crypto.randomBytes(12).toString('hex');
  const stored = salt + '$' + hashPw(password, salt);
  await S.withLock('users', async () => {
    const rec = (await getRec(email)) || { email, ok: isAdmin(email) ? 'כן' : '' };
    rec.pw = stored;
    await putRec(rec);
  });
  await S.cdel('code:' + email); await S.cdel(tk); await S.cdel('fail:' + email);
  const nu = await findUser(email), chats = require('./chats');
  return { token: makeToken(nu), email: nu.email, status: await buildStatus(nu), chats: await chats.listChats(nu) };
}

async function apiInit(token) {
  const u = await authUser(token), chats = require('./chats');
  return { email: u.email, by: u.by || '', status: await buildStatus(u), chats: await chats.listChats(u) };
}

// ---------- בקשת גישה ואישור ----------
function appUrl() {
  return String(process.env.APP_URL || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? 'https://' + process.env.VERCEL_PROJECT_PRODUCTION_URL : '')).replace(/\/$/, '');
}
function ownerEmail() { return (process.env.OWNER_EMAIL || C.ADMIN_EMAIL || '').trim(); }

async function notifyOwner(email) {
  const to = ownerEmail();
  if (!to) return;
  try {
    const url = appUrl() + '/approve.html?k=' + encodeURIComponent(makeApproveToken(email));
    const inner =
      '<p style="margin:0 0 14px">התקבלה בקשת גישה חדשה למערכת:</p>' +
      '<div style="background:#f1f5ff;border-radius:12px;padding:14px 16px;font-size:18px;direction:ltr;text-align:center;font-weight:bold">' + U.esc(email) + '</div>' +
      '<p style="color:#5b6477;font-size:14px;margin:14px 0 0">נשלח ב-' + U.esc(U.nowIL()) + '.<br>לחיצה על הכפתור פותחת טופס למילוי שם, מייל לקבלת תמונות ומכסות. בשמירה המשתמש מתווסף אוטומטית ומקבל מייל אישור.</p>';
    await sendMail(to, 'בקשת גישה חדשה: ' + email, 'בקשת גישה חדשה', inner, 'המייל ' + email + ' ביקש גישה. לאישור: ' + url, { text: 'הוסף לרשימה', url });
  } catch (e) {}
}

async function apiRequestAccess(email) {
  email = String(email || '').trim().toLowerCase();
  if (!U.validEmail(email)) throw new Error('כתובת מייל לא תקינה');
  if (await S.cget('reqwait:' + email)) throw new Error('הבקשה כבר נשלחה. המתן לאישור.');
  await S.cput('reqwait:' + email, '1', 600);
  let isNew = false;
  await S.withLock('users', async () => {
    if (await getRec(email)) return;
    const all = (await redis.hgetall('users')) || {};
    let pending = 0;
    Object.keys(all).forEach(k => { try { if (JSON.parse(all[k]).pending) pending++; } catch (e) {} });
    if (pending >= C.MAX_PENDING) throw new Error('יש כרגע יותר מדי בקשות ממתינות. נסה שוב מאוחר יותר.');
    await putRec({ email, dest: email, ok: '', pending: true });
    isNew = true;
  });
  if (isNew) await notifyOwner(email);
  return true;
}

async function apiApproveInfo(k) {
  const email = readApproveToken(k);
  return { email, defs: C.DEFAULT_LIMITS, defSi: C.DEFAULT_SAVED_IMGS, defSf: C.DEFAULT_SAVED_FILES };
}

function numOrEmpty(v) { v = String(v == null ? '' : v).trim(); return (v !== '' && !isNaN(Number(v)) && Number(v) >= 0) ? Number(v) : ''; }

async function apiApprove(k, f) {
  const email = readApproveToken(k);
  if (!email) throw new Error('הקישור לא תקף או שפג תוקפו (7 ימים).');
  f = f || {};
  const dest = String(f.dest || '').trim().toLowerCase();
  if (dest && !U.validEmail(dest)) throw new Error('מייל לקבלת תמונות לא תקין');
  const name = U.cleanTitle(f.name).slice(0, 30);
  await S.withLock('users', async () => {
    const rec = (await getRec(email)) || { email };
    Object.assign(rec, { email, dest: dest || email, ok: 'כן', pending: false, name,
      dm: numOrEmpty(f.dm), wm: numOrEmpty(f.wm), di: numOrEmpty(f.di), wi: numOrEmpty(f.wi), si: numOrEmpty(f.si), sf: numOrEmpty(f.sf) });
    await putRec(rec);
  });
  try {
    await sendMail(email, 'הגישה שלך למערכת אושרה', 'הגישה שלך אושרה 🎉',
      '<p style="margin:0 0 12px">' + (name ? 'שלום ' + U.esc(name) + ',' : 'שלום,') + '</p>' +
      '<p style="margin:0 0 12px">הגישה שלך למערכת הצ׳אט אושרה.</p>' +
      '<p style="margin:0;color:#5b6477;font-size:14px">בכניסה הראשונה בחר <b>"כניסה ראשונה / שכחתי סיסמה"</b>, קבל קוד למייל והגדר סיסמה.</p>',
      'הגישה שלך אושרה. היכנס למערכת וצור סיסמה.', { text: 'כניסה למערכת', url: appUrl() });
  } catch (e) {}
  return { ok: true, email };
}

// ---------- הגדרות ופרופיל ----------
async function apiGetSettings(token) {
  const u = await authUser(token), k = await userKeys(u.email);
  return {
    gem: mask(k.gem), cfId: mask(k.cfId), cf: mask(k.cf), pro: !!k.pro,
    oai: mask(k.oai), useOai: !!k.useOai, admin: !!u.admin,
    blocked: u.admin ? (await getBlocked()).join('\n') : '',
    name: u.name || '', dest: u.dest === u.email ? '' : u.dest,
    require: C.REQUIRE_OWN_KEY && !u.admin
  };
}

async function apiSaveSettings(token, s) {
  const u = await authWrite(token); s = s || {};
  const gem = String(s.gem || '').trim(), cfId = String(s.cfId || '').trim(), cf = String(s.cf || '').trim(), oai = String(s.oai || '').trim();
  if (gem) {
    if (!/^[A-Za-z0-9._-]{20,150}$/.test(gem)) throw new Error('מפתח Gemini לא תקין (פורמט).');
    let c = 0;
    try { c = (await fetch(C.GEMINI_LIST, { headers: { 'x-goog-api-key': gem } })).status; } catch (e) {}
    if (c === 400 || c === 401 || c === 403) throw new Error('גוגל דחתה את המפתח. ודא שהעתקת אותו במלואו.');
    await writeKey('kg', u.email, gem);
  }
  if (cfId) {
    if (!/^[0-9a-fA-F]{32}$/.test(cfId)) throw new Error('Account ID של Cloudflare צריך להיות 32 תווים (אותיות a-f וספרות).');
    await writeKey('ki', u.email, cfId);
  }
  if (cf) {
    if (!/^[A-Za-z0-9._-]{20,200}$/.test(cf)) throw new Error('הטוקן של Cloudflare לא תקין (פורמט).');
    await writeKey('kc', u.email, cf);
  }
  if (oai) {
    if (!/^sk-[A-Za-z0-9._-]{20,400}$/.test(oai)) throw new Error('מפתח OpenAI לא תקין (פורמט). הוא מתחיל ב-sk-.');
    let c = 0;
    try { c = (await fetch(C.OPENAI_MODELS_URL, { headers: { Authorization: 'Bearer ' + oai } })).status; } catch (e) {}
    if (c === 401) throw new Error('OpenAI דחתה את המפתח. ודא שהעתקת אותו במלואו.');
    await writeKey('ko', u.email, oai);
  }
  return { set: await apiGetSettings(token), status: await buildStatus(u) };
}

async function apiClearSetting(token, which) {
  const u = await authWrite(token);
  if (which === 'gem') { await delKey('kg', u.email); await delKey('kp', u.email); }
  if (which === 'cf') { await delKey('ki', u.email); await delKey('kc', u.email); }
  if (which === 'oai') { await delKey('ko', u.email); await delKey('kq', u.email); }
  return { set: await apiGetSettings(token), status: await buildStatus(u) };
}

async function apiSetPro(token, on) {
  const u = await authWrite(token);
  if (on) {
    if (!(await readKey('kg', u.email))) throw new Error('להפעלת יצירה ועריכת תמונות ב-Gemini יש להגדיר קודם מפתח Gemini אישי.');
    await writeKey('kp', u.email, '1');
  } else await delKey('kp', u.email);
  return { set: await apiGetSettings(token), status: await buildStatus(u) };
}

async function apiSetProvider(token, provider) {
  const u = await authWrite(token);
  if (provider === 'openai') {
    if (!(await readKey('ko', u.email))) throw new Error('כדי לעבוד עם OpenAI יש להזין ולשמור קודם מפתח OpenAI.');
    await writeKey('kq', u.email, '1');
  } else await delKey('kq', u.email);
  return { set: await apiGetSettings(token), status: await buildStatus(u) };
}

async function apiRequestDestCode(token, dest) {
  const u = await authWrite(token);
  dest = String(dest || '').trim().toLowerCase();
  if (!U.validEmail(dest)) throw new Error('כתובת מייל לא תקינה');
  if (dest === u.email || dest === u.dest) return { same: true };
  if (await S.cget('dwait:' + u.email)) throw new Error('כבר נשלח קוד. המתן דקה ונסה שוב.');
  await S.cput('dwait:' + u.email, '1', 60);
  const code = U.genCode();
  await S.cput('dcode:' + u.email, code + '|' + dest, 600);
  await S.cdel('dtries:' + u.email);
  try {
    await sendMail(dest, 'אימות מייל לקבלת תמונות', 'אימות כתובת המייל',
      '<p style="margin:0 0 14px">התבקשה הוספת כתובת זו לקבלת תמונות ממערכת הצ׳אט. הזן את הקוד במסך ההגדרות:</p>' + codeBox(code) +
      '<p style="margin:14px 0 0;color:#5b6477;font-size:14px">הקוד תקף ל-10 דקות. אם לא ביקשת זאת, אפשר להתעלם מהמייל.</p>', 'קוד האימות: ' + code);
  } catch (e) { throw new Error('שליחת המייל נכשלה: ' + String(e.message || e).slice(0, 120)); }
  return { sent: true };
}

async function apiSaveProfile(token, name, dest, code) {
  const u = await authWrite(token);
  name = U.cleanTitle(name).slice(0, 30);
  dest = String(dest || '').trim().toLowerCase();
  if (dest && !U.validEmail(dest)) throw new Error('כתובת מייל לא תקינה');
  if (dest && dest !== u.email && dest !== u.dest) {
    const real = await S.cget('dcode:' + u.email), tk = 'dtries:' + u.email, tries = Number(await S.cget(tk) || 0);
    if (!real) throw new Error('שינוי מייל דורש אימות. לחץ "שלח קוד", והזן את הקוד שהתקבל במייל החדש.');
    if (tries >= 5) { await S.cdel('dcode:' + u.email); throw new Error('יותר מדי ניסיונות. בקש קוד חדש.'); }
    const parts = real.split('|');
    if (parts[1] !== dest) throw new Error('הקוד נשלח לכתובת אחרת. בקש קוד חדש לכתובת הנוכחית.');
    if (String(code || '').trim() !== parts[0]) { await S.cput(tk, tries + 1, 600); throw new Error('קוד אימות שגוי'); }
    await S.cdel('dcode:' + u.email); await S.cdel(tk);
  }
  await S.withLock('users', async () => {
    const rec = (await getRec(u.email)) || { email: u.email, ok: 'כן' };
    rec.dest = dest || u.email; rec.name = name;
    await putRec(rec);
  });
  return { status: await buildStatus(await findUser(u.email)) };
}

module.exports = {
  makeToken, readToken, authUser, authWrite, isAdmin, findUser, getRec, putRec, numOrEmpty,
  userKeys, readKey, writeKey, delKey, mask,
  addUsage, buildStatus, limitBanner, countStored, bumpStored,
  prog, finishJob, getBlocked, isBlocked, normBlk, appUrl,
  apiProgress, apiJobResult, apiCancelJob,
  apiLogin, apiRequestCode, apiSetPassword, apiInit, apiRequestAccess, apiApproveInfo, apiApprove,
  apiGetSettings, apiSaveSettings, apiClearSetting, apiSetPro, apiSetProvider, apiRequestDestCode, apiSaveProfile
};
