'use strict';
// ערוץ טלפון: ימות המשיח (שלוחת API). mode: 1 = שיחה כללית, 2 = תמונה, 3 = ניסוח טקסט
const crypto = require('crypto');
const { waitUntil } = require('@vercel/functions');
const core = require('../lib/core');
const chats = require('../lib/chats');
const ai = require('../lib/ai');
const images = require('../lib/images');
const S = require('../lib/store');
const U = require('../lib/util');

// ===== סגנון העטיפה של התשובה: כאן משנים =====
const STYLE = { before: 'התשובה שלך,', after: 'להתראות' };
const MAX_SPOKEN = 1800;

// ימות לא מקבלים בהקראה את התווים . - " ' & | =
function clean(t) {
  return String(t || '').replace(/https?:\/\/\S+/g, ' ').replace(/[*#_`~]/g, ' ')
    .replace(/[.\-"'&|=\r\n]+/g, ', ').replace(/(\s*,)+/g, ',').replace(/\s+/g, ' ').trim();
}
const say = t => 'id_list_message=t-' + clean(t).slice(0, MAX_SPOKEN) + '&go_to_folder=hangup';
const ask = () => 'read=t-הקלד את הבקשה=text,no,500,1,15,HebrewKeyboard';

// PHONE_USERS=0501234567:user@mail.com,0527654321:other@mail.com
function emailOf(phone) {
  const pair = String(process.env.PHONE_USERS || '').split(',')
    .map(x => x.trim().split(':')).find(x => x[0] === phone);
  return pair ? String(pair[1] || '').toLowerCase() : '';
}
function sameKey(a) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(process.env.PHONE_SECRET || ''));
  return y.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
}
// שיחה אחת בהיסטוריה לכל יום ולכל סוג
function chatIdOf(email, mode) {
  const h = crypto.createHash('sha256').update(email).digest('hex').slice(0, 12);
  return 'c_ph' + mode + U.ymd(new Date()).replace(/-/g, '') + h;
}

async function doImage(token, email, text) {
  const r = await images.apiImage(token, { text }, '');
  const note = r.error ? r.error : 'התמונה נוצרה';
  await chats.apiSave(token, chatIdOf(email, 2), { t: text },
    { t: note, g: r.g || '', p: r.p || '', s: r.s || 0, m: r.mailed ? 1 : 0 }, 'image');
}

async function doText(token, email, text, mode) {
  const id = chatIdOf(email, mode);
  const old = await chats.apiOpenChat(token, id);
  const history = old.msgs.slice(-20).map(m => ({ role: m.r === 'a' ? 'assistant' : 'user', content: m.t }));
  const sent = mode === 3 ? 'נסח את הטקסט הבא, והחזר רק את הנוסח: ' + text : text;
  history.push({ role: 'user', content: sent });
  const r = await ai.apiChat(token, history, '', []);
  if (r.blocked) return r.blocked.title + ', ' + r.blocked.detail;
  if (r.error) return r.error;
  await chats.apiSave(token, id, { t: text }, { t: r.text }, 'chat');
  return STYLE.before + ' ' + r.text + ', ' + STYLE.after;
}

async function handle(p) {
  if (!sameKey(p.key)) return say('אין הרשאה');
  if (p.hangup === 'yes') return 'ok';
  const email = emailOf(String(p.ApiPhone || ''));
  const user = email ? await core.findUser(email) : null;
  if (!user) return say('המספר שלך אינו רשום במערכת');
  if (!user.ver) return say('יש להגדיר תחילה סיסמה באתר');
  const text = String([].concat(p.text || '').pop()).trim().slice(0, 1500);
  if (!text) return ask();
  const mode = Number(p.mode) || 1;
  const token = core.makeToken(user);

  // מונע ביצוע כפול אם ימות שולחים שוב את אותה פנייה
  const once = 'ph:' + crypto.createHash('sha256').update(p.ApiCallId + '|' + mode + '|' + text).digest('hex');
  if (!(await S.redis.set(once, '1', { nx: true, ex: 600 }))) return say('הבקשה כבר בטיפול');

  if (mode === 2) {
    const st = await core.buildStatus(user);
    if (st.imgBlock) return say('הגעת למכסת התמונות');
    if (await core.isBlocked(text)) return say('אני לא יכול לייצר תמונה כזו');
    waitUntil(doImage(token, email, text).catch(e => console.error('phone image', e)));
    return say('הבקשה התקבלה, התמונה תישלח אליך למייל');
  }
  return say(await doText(token, email, text, mode === 3 ? 3 : 1));
}

module.exports = async (req, res) => {
  const p = Object.assign({}, req.query, typeof req.body === 'object' ? req.body : {});
  let out;
  try { out = await handle(p); }
  catch (e) { console.error('phone', e); out = say('אירעה תקלה, נסה שוב מאוחר יותר'); }
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).send(out);
};
