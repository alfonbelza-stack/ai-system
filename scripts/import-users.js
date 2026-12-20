// ייבוא משתמשים מגיליון Users (ייצוא CSV) ל-Redis. שימוש:
//   KV_REST_API_URL=... KV_REST_API_TOKEN=... node scripts/import-users.js users.csv
// עמודות: A מייל, B מייל לתמונות, C מאושר, D-G מכסות הודעות/תמונות, I-J שמורים, M שם. סיסמאות לא עוברות: כל משתמש בוחר "כניסה ראשונה / שכחתי סיסמה".
const fs = require('fs');
const { Redis } = require('@upstash/redis');
const r = new Redis({ url: process.env.KV_REST_API_URL, token: process.env.KV_REST_API_TOKEN, automaticDeserialization: false });
const rows = fs.readFileSync(process.argv[2], 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean).map(l => l.split(','));
(async () => {
  let n = 0;
  for (const c of rows) {
    const email = String(c[0] || '').trim().toLowerCase();
    if (email.indexOf('@') < 0) continue;
    const ok = /^(כן|yes|true|approved)$/i.test(String(c[2] || '').trim());
    const num = v => (String(v || '').trim() !== '' && !isNaN(Number(v))) ? Number(v) : '';
    const rec = { email, dest: String(c[1] || '').trim() || email, ok: ok ? 'כן' : '', pending: String(c[2] || '').trim() === 'ממתין',
      dm: num(c[3]), wm: num(c[4]), di: num(c[5]), wi: num(c[6]), si: num(c[8]), sf: num(c[9]), name: String(c[12] || '').trim() };
    await r.hset('users', { [email]: JSON.stringify(rec) });
    n++;
  }
  console.log('יובאו ' + n + ' משתמשים');
})();
