'use strict';
const C = require('./config');
const U = require('./util');
const S = require('./store');
const core = require('./core');

async function markBad(model, sec) { try { await S.cput('mbad:' + model, '1', Math.min(sec, 21600)); } catch (e) {} }
async function orderModels(models) {
  const flags = await Promise.all(models.map(m => S.cget('mbad:' + m)));
  const ok = [], bad = [];
  models.forEach((m, i) => (flags[i] ? bad : ok).push(m));
  return ok.concat(bad);
}

function thinkingFor(model, level) {
  level = level || C.THINKING_LEVEL;
  if (!level) return null;
  if (/gemini-2\.5-flash-lite/i.test(model)) return null;
  if (/gemini-2\.5/i.test(model)) {
    const map = { minimal: 0, low: 1024, medium: 4096, high: 8192 };
    return { thinkingBudget: map[level] === undefined ? 1024 : map[level] };
  }
  return { thinkingLevel: level };
}

function parseErr(code, txt) {
  const err = { code, message: String(txt).slice(0, 300), retry: null, perDay: false };
  try {
    const e = JSON.parse(txt).error || {};
    err.message = e.message || err.message;
    (e.details || []).forEach(d => {
      if (d.retryDelay) err.retry = parseInt(d.retryDelay, 10);
      (d.violations || []).forEach(v => { if (/PerDay/i.test(String(v.quotaId || ''))) err.perDay = true; });
    });
  } catch (x) {}
  return err;
}

async function post(url, headers, body) {
  let code = 0, txt = '';
  try {
    const res = await fetch(url, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, headers), body: JSON.stringify(body), signal: AbortSignal.timeout(110000) });
    code = res.status; txt = await res.text();
  } catch (e) { code = 0; txt = String((e && e.message) || e); }
  return { code, txt };
}

async function callGemini(models, body, key, jobId, t0, level) {
  const order = await orderModels(models);
  let first = null;
  for (let m = 0; m < order.length; m++) {
    const model = order[m];
    const b = JSON.parse(JSON.stringify(body));
    b.generationConfig = b.generationConfig || {};
    const th = thinkingFor(model, level);
    if (th) b.generationConfig.thinkingConfig = th;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (Date.now() - t0 > 100000) return { ok: false, err: first || { code: 0, timeout: true, message: 'timeout' } };
      await core.prog(jobId, m === 0 ? (attempt ? 'השרת עמוס, מנסה שוב...' : 'ממתין למענה...') : 'מנסה בדרך חלופית...');
      const { code, txt } = await post(C.GEMINI_URL + model + ':generateContent', { 'x-goog-api-key': key }, b);
      if (code === 200) return { ok: true, data: JSON.parse(txt) };
      const err = parseErr(code, txt);
      if (code === 0) err.timeout = true;
      if (!first) first = err;
      if (code === 400 && b.generationConfig.thinkingConfig && /thinking/i.test(err.message)) { delete b.generationConfig.thinkingConfig; attempt--; continue; }
      if (code === 0) { await markBad(model, 600); break; }
      const transient = code === 500 || code === 502 || code === 503 || code === 504;
      if (transient && attempt === 0) { await S.sleep(1200); continue; }
      if (transient) { await markBad(model, 300); break; }
      if (code === 404) { await markBad(model, 3600); break; }
      if (code === 429) { await markBad(model, 120); break; }
      return { ok: false, err };
    }
  }
  return { ok: false, err: first };
}

function googleResetText() {
  const now = new Date();
  const h = Number(now.toLocaleString('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', hour12: false })) % 24;
  const m = Number(now.toLocaleString('en-US', { timeZone: 'America/Los_Angeles', minute: 'numeric' }));
  return U.fmtDM_HM(new Date(now.getTime() + ((24 - h) * 60 - m) * 60000));
}
function googleText(err) {
  if (/limit:\s*0/i.test(err.message)) return 'אין מכסה לפעולה הזאת בפרויקט של גוגל. כנראה לא מופעל חיוב (Billing).';
  if (err.perDay) return 'המכסה היומית של גוגל נגמרה. היא מתאפסת בערך ב-' + googleResetText() + ' (שעון ישראל).';
  return 'מגבלת קצב זמנית של גוגל. נסה שוב בעוד ' + (err.retry || 30) + ' שניות.';
}

function failOrBlock(err, st, own) {
  err = err || { code: 0, message: '' };
  if (err.code === 429) return { blocked: { kind: 'google', title: own ? 'מכסת Gemini של המפתח האישי שלך' : 'מכסת Gemini של גוגל', detail: googleText(err) }, status: st };
  if (err.timeout || err.code === 0) return { error: 'גוגל לא ענתה בזמן (חריגת זמן). בדרך כלל זה עומס זמני על הדגם. נסה שוב, או נסח שאלה קצרה יותר.' };
  if (err.code >= 500) return { error: 'גוגל עמוסה כרגע (שגיאה ' + err.code + '). זה זמני, נסה שוב בעוד רגע.' };
  if ((err.code === 400 && /api key/i.test(err.message)) || err.code === 401 || err.code === 403) {
    return { error: own ? 'המפתח האישי שלך נדחה על ידי גוגל. בדוק אותו בהגדרות (⚙️).' : 'מפתח ה-Gemini של המערכת נדחה (' + err.code + ').' };
  }
  throw new Error('שגיאת Gemini (' + err.code + '): ' + String(err.message).slice(0, 200));
}

module.exports = { callGemini, parseErr, markBad, orderModels, googleText, failOrBlock, post };
