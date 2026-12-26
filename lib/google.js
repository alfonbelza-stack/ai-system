'use strict';
// התחברות באמצעות Google. הקובץ נמצא בתיקייה lib
const crypto = require('crypto');
const core = require('./core');
const chats = require('./chats');
const S = require('./store');

async function apiGoogleConfig() {
  return { clientId: String(process.env.GOOGLE_CLIENT_ID || '').trim(), only: process.env.GOOGLE_ONLY === '1' };
}

// גוגל בודקת את החתימה והתוקף של האסימון, ואנחנו בודקים שהוא נועד לאתר הזה
async function verifyGoogle(credential) {
  const clientId = String(process.env.GOOGLE_CLIENT_ID || '').trim();
  if (!clientId) throw new Error('התחברות באמצעות Google לא הוגדרה.');
  const res = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(String(credential || '')));
  const p = res.ok ? await res.json() : null;
  const ok = p && p.aud === clientId &&
    (p.iss === 'accounts.google.com' || p.iss === 'https://accounts.google.com') &&
    String(p.email_verified) === 'true' && Number(p.exp) * 1000 > Date.now() && p.email;
  if (!ok) throw new Error('ההתחברות עם Google נכשלה. נסה שוב.');
  return String(p.email).trim().toLowerCase();
}

async function apiGoogleLogin(credential) {
  const email = await verifyGoogle(credential);
  let u = await core.findUser(email);
  if (!u) throw new Error('המייל ' + email + ' עדיין לא אושר. לחץ "אין לי גישה? בקש גישה".');
  // המערכת דורשת סיסמה שמורה לכל משתמש מחובר. למי שאין, נשמר ערך אקראי שאף אחד לא יודע
  if (!u.pw) {
    await S.withLock('users', async () => {
      const rec = (await core.getRec(email)) || { email, ok: core.isAdmin(email) ? 'כן' : '' };
      if (String(rec.pw || '').indexOf('$') > 0) return;
      rec.pw = crypto.randomBytes(12).toString('hex') + '$' + crypto.randomBytes(32).toString('base64');
      await core.putRec(rec);
    });
    u = await core.findUser(email);
  }
  return { token: core.makeToken(u), email: u.email, status: await core.buildStatus(u), chats: await chats.listChats(u) };
}

module.exports = { apiGoogleConfig, apiGoogleLogin };
