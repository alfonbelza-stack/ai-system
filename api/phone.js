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

// ===== הנוסח שמושמע אחרי כל תשובה =====
const AFTER = 'לשליחת תגובה על הודעה זו הקש 1 לסיום הקש 2';
const MAX_SPOKEN = 1800;

// להקראה נשארים רק אותיות, ספרות ורווחים. סימן שחשוב למשמעות נאמר במילה
function clean(t) {
  return String(t || '').replace(/https?:\/\/\S+/g, ' ')
    .replace(/(?<![\d.,])\d{1,3}(,\d{3})+(?!\d)/g, n => n.replace(/,/g, ''))   // 1,000 -> 1000
    .replace(/(?<=\d)\.(?=\d)/g, ' נקודה ')                                     // 5.4
    .replace(/(?<=\d),(?=\d)/g, ' פסיק ')                                       // 5,4
    .replace(/(?<=[A-Za-z0-9])\.(?=[A-Za-z])/g, ' נקודה ')                       // gmail.com
    .replace(/%/g, ' אחוז ').replace(/₪/g, ' שקלים ')
    .replace(/(?<=[א-ת])["'״׳](?=[א-ת])/g, '')                                   // ש"ח -> שח
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
}
const say = t => 'id_list_message=t-' + clean(t) + '&go_to_folder=hangup';
const reply = t => 'read=t-' + clean(t).slice(0, MAX_SPOKEN) + ' ' + AFTER + '=add_confirm,,1,1,4,Digits,yes,yes,,12,,,,,no';
const ask = n => 'read=t-הקלד את הבקשה=typed_' + n + ',,500,1,15,HebrewKeyboard';
const last = v => String([].concat(v || '').pop() || '').trim();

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
  return r.text;
}

async function handle(p) {
  if (!sameKey(p.key)) return say('אין הרשאה');
  if (p.hangup === 'yes') return 'ok';
  const email = emailOf(String(p.ApiPhone || ''));
  const user = email ? await core.findUser(email) : null;
  if (!user) return say('המספר שלך אינו רשום במערכת');
  if (!user.ver) return say('יש להגדיר תחילה סיסמה באתר');
  // מצב השיחה נשמר לפי מזהה השיחה: באיזה סבב אנחנו ומה ממתין
  const key = 'phst:' + String(p.ApiCallId || '');
  const st0 = (await S.jget(key)) || { turn: 0, wait: '' };
  let text;
  if (st0.wait === 'confirm') {
    if (last(p.add_confirm) !== '1') return say('להתראות');
    await S.jput(key, { turn: st0.turn, wait: 'typed' }, 3600);
    return ask(st0.turn);
  }
  if (st0.wait === 'typed') text = last(p['typed_' + st0.turn]);
  else text = last(p.text) || last(p['typed_' + st0.turn]);
  text = text.slice(0, 1500);
  if (!text) { await S.jput(key, { turn: st0.turn, wait: 'typed' }, 3600); return ask(st0.turn); }
  const next = out => S.jput(key, { turn: st0.turn + 1, wait: 'confirm' }, 3600).then(() => reply(out));
  const mode = Number(p.mode) || 1;
  const token = core.makeToken(user);

  // מונע ביצוע כפול אם ימות שולחים שוב את אותה פנייה
  const once = 'ph:' + crypto.createHash('sha256').update(p.ApiCallId + '|' + st0.turn).digest('hex');
  if (!(await S.redis.set(once, '1', { nx: true, ex: 600 }))) return say('הבקשה כבר בטיפול');

  if (mode === 2) {
    const st = await core.buildStatus(user);
    if (st.imgBlock) return say('הגעת למכסת התמונות');
    if (await core.isBlocked(text)) return say('אני לא יכול לייצר תמונה כזו');
    waitUntil(doImage(token, email, text).catch(e => console.error('phone image', e)));
    return next('הבקשה התקבלה, התמונה תישלח אליך למייל');
  }
  return next(await doText(token, email, text, mode === 3 ? 3 : 1));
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
