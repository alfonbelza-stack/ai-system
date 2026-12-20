'use strict';
const C = require('./config');

function ymd(d) { return d.toLocaleDateString('en-CA', { timeZone: C.TZ }); }
function dmy(d) { const p = ymd(d).split('-'); return p[2] + '/' + p[1]; }
function dateOffset(off) {
  const p = ymd(new Date()).split('-').map(Number);
  return new Date(Date.UTC(p[0], p[1] - 1, p[2] + off, 12));
}
function dow0() {
  const w = new Date().toLocaleDateString('en-US', { timeZone: C.TZ, weekday: 'short' });
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(w);
}
function weekDays() { const s = dow0(), out = []; for (let i = 0; i < 7; i++) out.push(ymd(dateOffset(i - s))); return out; }
function dayResetText() { return 'מחר (' + dmy(dateOffset(1)) + ') ב-00:00'; }
function weekResetText() { return 'ביום ראשון (' + dmy(dateOffset(7 - dow0())) + ') ב-00:00'; }
function nowIL() {
  const d = new Date();
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: C.TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(d);
  const g = t => (f.find(x => x.type === t) || {}).value;
  return g('day') + '/' + g('month') + '/' + g('year') + ' ' + g('hour') + ':' + g('minute');
}
function fmtDM_HM(d) {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: C.TZ, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(d);
  const g = t => (f.find(x => x.type === t) || {}).value;
  return g('day') + '/' + g('month') + ' בשעה ' + g('hour') + ':' + g('minute');
}

function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function num(v, def) { if (v === '' || v === null || v === undefined) return def; const n = Number(v); return isNaN(n) ? def : n; }
function validEmail(e) { return e.length <= 100 && /^[a-z0-9][a-z0-9._%+-]*@[a-z0-9.-]+\.[a-z]{2,}$/.test(e); }
function validJob(j) { return /^j_[A-Za-z0-9]{8,40}$/.test(String(j || '')) ? String(j) : ''; }
function validId(id) { return /^c_[A-Za-z0-9]{10,40}$/.test(String(id || '')); }
function validFileId(id) { return /^[A-Za-z0-9_-]{10,100}$/.test(String(id || '')); }
function cleanKind(k) { return k === 'image' ? 'image' : 'chat'; }
function cleanName(n) { return String(n || 'file').replace(/[^\w.\u0590-\u05FF\- ]+/g, '_').slice(0, 60) || 'file'; }
function cleanTitle(s) { return String(s || '').replace(/\s+/g, ' ').replace(/^[=+\-@\s]+/, '').trim(); }
function round16(v, def, max) { v = Number(v) || def; v = Math.round(v / 16) * 16; return Math.max(256, Math.min(max || 1920, v)); }
function genCode() { return String(require('crypto').randomInt(100000, 1000000)); }

function neutral(s) {
  return String(s == null ? '' : s)
    .replace(/הרץ listGeminiModels[^.]*\./g, 'נסה שוב מאוחר יותר.')
    .replace(/Cloudflare עורכת/g, 'המערכת עורכת').replace(/Cloudflare יוצרת/g, 'המערכת יוצרת')
    .replace(/Cloudflare עמוסה/g, 'המערכת עמוסה').replace(/Cloudflare לא/g, 'המערכת לא')
    .replace(/מכסת Cloudflare החינמית/g, 'מכסת התמונות החינמית').replace(/מכסת Cloudflare/g, 'מכסת התמונות')
    .replace(/פרטי (?:ה-)?Cloudflare/g, 'פרטי מנוע התמונות')
    .replace(/\s*ב[-־]Gemini/g, '').replace(/\s*של גוגל/g, '')
    .replace(/Cloudflare|Gemini/gi, 'מנוע התמונות').replace(/גוגל/g, 'השירות');
}

module.exports = { ymd, dmy, dateOffset, dow0, weekDays, dayResetText, weekResetText, nowIL, fmtDM_HM, esc, num, validEmail, validJob, validId, validFileId, cleanKind, cleanName, cleanTitle, round16, genCode, neutral };
