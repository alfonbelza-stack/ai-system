'use strict';
// שיחה וקוד: Gemini (ברירת מחדל) או OpenAI (למי שהגדיר מפתח)
const C = require('./config');
const U = require('./util');
const S = require('./store');
const core = require('./core');
const gem = require('./gemini');
const files = require('./files');
const { emailFile } = require('./office');

function cleanImgs(arr) {
  return (Array.isArray(arr) ? arr : []).slice(0, C.MAX_IMGS).filter(x =>
    x && /^image\/(jpeg|png|webp)$/.test(String(x.mime)) && /^[A-Za-z0-9+\/=]+$/.test(String(x.data || '').slice(0, 200)) && String(x.data).length < 2500000
  ).map(x => ({ mime: String(x.mime), data: String(x.data), w: Number(x.w) || 0, h: Number(x.h) || 0 }));
}

function pickLevel(history, imgs) {
  const last = (Array.isArray(history) && history.length) ? history[history.length - 1] : null;
  const txt = String((last && last.content) || '');
  const hasAtt = !!(last && Array.isArray(last.att) && last.att.length);
  const hasImg = Array.isArray(imgs) && imgs.length > 0;
  if (hasAtt || hasImg || txt.length > 1200 || txt.indexOf('```') >= 0) return C.THINKING_STRONG;
  return C.THINKING_LEVEL;
}

async function toContents(user, history, imgs) {
  const h = (Array.isArray(history) ? history : []).slice(-C.MAX_HISTORY);
  let budget = C.ATT_BUDGET;
  const attTxt = [];
  for (let i = h.length - 1; i >= 0; i--) {
    const atts = h[i] && Array.isArray(h[i].att) ? h[i].att.slice(0, 8) : [];
    const blocks = [];
    for (let k = 0; k < atts.length && budget > 0; k++) {
      const a = atts[k] || {};
      let txt = null;
      if (typeof a.text === 'string') txt = a.text;
      else if (U.validFileId(a.id)) txt = await files.loadTextFile(user.email, a.id);
      if (txt === null) continue;
      txt = txt.slice(0, Math.min(budget, C.MAX_ATT_CHARS));
      budget -= txt.length;
      blocks.push('--- קובץ מצורף: ' + U.cleanName(a.name) + ' ---\n' + txt + '\n--- סוף הקובץ ---');
    }
    attTxt[i] = blocks.join('\n\n');
  }
  const goodImgs = cleanImgs(imgs), m = [];
  h.forEach((x, i) => {
    const role = x && x.role === 'assistant' ? 'model' : 'user';
    let text = String((x && x.content) || '').slice(0, C.MAX_MSG_CHARS);
    if (attTxt[i]) text += (text ? '\n\n' : '') + attTxt[i];
    const parts = [];
    if (text) parts.push({ text });
    if (i === h.length - 1 && role === 'user') goodImgs.forEach(im => parts.push({ inlineData: { mimeType: im.mime, data: im.data } }));
    if (parts.length) m.push({ role, parts });
  });
  while (m.length && m[0].role !== 'user') m.shift();
  return m;
}

async function realUrl(u) {
  if (!/vertexaisearch\.cloud\.google\.com\/grounding-api-redirect/.test(u)) return u;
  try {
    const res = await fetch(u, { redirect: 'manual' });
    return res.headers.get('location') || u;
  } catch (e) { return u; }
}

async function sendCall(user, out, call) {
  try {
    const sent = await emailFile(user, call);
    out.text = (out.text ? out.text + '\n\n' : '') + '📧 שלחתי את הקובץ ' + sent.name + ' אל ' + user.dest + '.';
  } catch (e) {
    out.text = (out.text ? out.text + '\n\n' : '') + '⚠️ לא הצלחתי לשלוח את הקובץ: ' + String((e && e.message) || e).slice(0, 200);
  }
}

async function apiChat(token, history, jobId, imgs) {
  jobId = U.validJob(jobId);
  const t0 = Date.now();
  const user = await core.authWrite(token);
  await core.prog(jobId, 'מכין את הבקשה...');
  const contents = await toContents(user, history, imgs);
  if (!contents.length) throw new Error('הודעה ריקה');

  const keys = await core.userKeys(user.email);
  const ownChat = !!keys.gem;
  const useOai = !!(keys.oai && keys.useOai);
  if (C.REQUIRE_OWN_KEY && !user.admin && !ownChat) throw new Error('כדי להשתמש במערכת יש להגדיר מפתח Gemini אישי (כפתור ⚙️ הגדרות).');
  const st0 = await core.buildStatus(user, keys);
  if (st0.msgBlock) return core.finishJob(jobId, user, { blocked: core.limitBanner(st0.msgBlock, 'ההודעות'), status: st0 });

  const lastMsg = (Array.isArray(history) && history.length) ? String(history[history.length - 1].content || '') : '';
  if (await core.isBlocked(lastMsg)) return core.finishJob(jobId, user, { text: 'אופס... שמואל לא מסכים לי לדבר איתך על נושא זה.', status: st0 });

  const blockedTopics = await core.getBlocked();
  if (blockedTopics.length && lastMsg) {
    await core.prog(jobId, 'בודק את הבקשה...');
    try {
      const chk = await gem.callGemini(['gemini-3.5-flash-lite'], {
        contents: [{ role: 'user', parts: [{ text: 'האם השאלה הבאה עוסקת באחד מהנושאים האסורים הבאים (גם ברמז או בעקיפין)? ענה אך ורק כן או לא.\n\nנושאים אסורים: ' + blockedTopics.join(', ') + '\n\nשאלה: ' + lastMsg }] }],
        generationConfig: { maxOutputTokens: 5, temperature: 0 }
      }, keys.gem ? keys.gem : S.prop('GEMINI_KEY'), jobId, t0, null);
      if (chk.ok) {
        const ps = (((chk.data.candidates || [])[0] || {}).content || {}).parts || [];
        if (/^כן/i.test(ps.map(p => p.text || '').join('').trim())) return core.finishJob(jobId, user, { text: 'זה נושא שאני לא עוסק בו.', status: st0 });
      }
    } catch (e) { if (String(e.message) === 'CANCELLED') throw e; }
  }

  await core.prog(jobId, 'שולח את השאלה...');
  const needWeb = /שעות פתיחה|פתוח|נפתח|נסגר|מחיר|כמה עולה|עולה כמה|חדשות|היום|עכשיו|כרגע|מזג אוויר|שער|שעה|קישור|לינק|מקור|אתר|כתובת|איפה|מפה|http|www\./i.test(lastMsg);
  const wantsMail = /שלח.*(?:למייל|בדוא["״]ל|לדוא["״]ל|במייל)|תשלח.*(?:למייל|בדוא["״]ל|לדוא["״]ל|במייל)/i.test(lastMsg);
  const key = ownChat ? keys.gem : S.prop('GEMINI_KEY');
  const sysTxt = C.SYSTEM_PROMPT + '\nהתאריך והשעה כרגע בישראל: ' + U.nowIL() + '.';
  if (useOai) return apiChatOpenAi(user, keys, contents, sysTxt, jobId, t0, wantsMail);

  const ask = (models, tools) => gem.callGemini(models, {
    systemInstruction: { parts: [{ text: sysTxt }] }, contents, tools,
    generationConfig: { maxOutputTokens: C.CHAT_MAX_TOKENS, temperature: 0.7 }
  }, key, jobId, t0, pickLevel(history, imgs));

  let r = needWeb ? await ask(C.WEB_MODELS, [{ google_search: {} }]) : await ask(C.CHAT_MODELS, C.EMAIL_TOOL);
  if (needWeb && !r.ok) r = await ask(C.CHAT_MODELS, C.EMAIL_TOOL);
  if (!r.ok) return core.finishJob(jobId, user, gem.failOrBlock(r.err, st0, ownChat));

  await core.prog(jobId, 'מעבד את התשובה...');
  await core.addUsage(user.email, 'm');
  const cand = (r.data.candidates || [])[0] || {};
  const parts = (cand.content || {}).parts || [];
  let text = '', call = null;
  parts.forEach(p => {
    if (p.text) text += p.text;
    if (p.functionCall && p.functionCall.name === 'send_file' && !call) call = p.functionCall.args || {};
  });
  const out = { text: text.trim() };

  if (wantsMail && !call && out.text) call = { format: 'txt', filename: 'response.txt', subject: 'תשובת AI מהצ\'אט', content: out.text };
  else if (call && out.text && (!call.content || call.content.length < 50)) call.content = out.text;

  const gm = cand.groundingMetadata;
  if (gm && gm.groundingChunks && gm.groundingChunks.length) {
    const seen = {}, links = [];
    for (const c of gm.groundingChunks) {
      const w = c.web;
      if (!w || !w.uri || links.length >= 4) continue;
      const real = await realUrl(w.uri);
      if (seen[real]) continue;
      seen[real] = 1;
      links.push('• ' + (w.title || 'מקור') + ': ' + real);
    }
    if (links.length) out.text += '\n\nמקורות:\n' + links.join('\n');
  }
  if (cand.finishReason === 'MAX_TOKENS') out.truncated = true;

  if (call) { await core.prog(jobId, 'יוצר את הקובץ ושולח למייל...'); await sendCall(user, out, call); }
  if (!out.text) out.text = '(לא התקבלה תשובה, נסה שוב)';
  out.status = await core.buildStatus(user, keys);
  return core.finishJob(jobId, user, out);
}

// ===================== OpenAI =====================
function lowerTypes(o) {
  if (Array.isArray(o)) return o.map(lowerTypes);
  if (o && typeof o === 'object') {
    const r = {};
    Object.keys(o).forEach(k => { r[k] = (k === 'type' && typeof o[k] === 'string') ? o[k].toLowerCase() : lowerTypes(o[k]); });
    return r;
  }
  return o;
}
function oaiTools() {
  return C.EMAIL_TOOL[0].functionDeclarations.map(d => ({ type: 'function', function: { name: d.name, description: d.description, parameters: lowerTypes(d.parameters) } }));
}
function toOpenAiMessages(contents, sysTxt) {
  const msgs = [{ role: 'system', content: sysTxt }];
  contents.forEach(c => {
    const role = c.role === 'model' ? 'assistant' : 'user';
    const parts = c.parts || [];
    const text = parts.filter(p => p.text).map(p => p.text).join('\n');
    const imgs = parts.filter(p => p.inlineData);
    if (role === 'user' && imgs.length) {
      const arr = [];
      if (text) arr.push({ type: 'text', text });
      imgs.forEach(p => arr.push({ type: 'image_url', image_url: { url: 'data:' + p.inlineData.mimeType + ';base64,' + p.inlineData.data } }));
      msgs.push({ role, content: arr });
    } else msgs.push({ role, content: text });
  });
  return msgs;
}
function parseOaiErr(code, txt) {
  const err = { code, message: String(txt).slice(0, 300), quota: false, type: '' };
  try {
    const e = JSON.parse(txt).error || {};
    err.message = e.message || err.message;
    err.type = String(e.code || e.type || '');
    if (/insufficient_quota/i.test(err.type) || /exceeded your current quota/i.test(err.message)) err.quota = true;
  } catch (x) {}
  return err;
}
async function callOpenAi(models, messages, tools, key, jobId, t0) {
  const order = await gem.orderModels(models);
  let first = null;
  for (let m = 0; m < order.length; m++) {
    const model = order[m];
    const body = { model, messages, max_completion_tokens: C.OAI_MAX_TOKENS };
    if (tools) body.tools = tools;
    if (/^gpt-5/i.test(model)) body.reasoning_effort = 'minimal';
    for (let attempt = 0; attempt < 2; attempt++) {
      if (Date.now() - t0 > 100000) return { ok: false, err: first || { code: 0, timeout: true, message: 'timeout' } };
      await core.prog(jobId, m === 0 ? (attempt ? 'השרת עמוס, מנסה שוב...' : 'ממתין למענה...') : 'מנסה בדרך חלופית...');
      const { code, txt } = await gem.post(C.OPENAI_URL, { Authorization: 'Bearer ' + key }, body);
      if (code === 200) { let j = {}; try { j = JSON.parse(txt); } catch (e) {} return { ok: true, data: j, model }; }
      const err = parseOaiErr(code, txt);
      if (code === 0) err.timeout = true;
      if (!first) first = err;
      if (code === 400 && body.reasoning_effort && /reasoning_effort/i.test(err.message)) { delete body.reasoning_effort; attempt--; continue; }
      if (code === 0) { await gem.markBad(model, 600); break; }
      const transient = code === 500 || code === 502 || code === 503 || code === 504;
      if (transient && attempt === 0) { await S.sleep(1200); continue; }
      if (transient) { await gem.markBad(model, 300); break; }
      if (code === 404 || (code === 403 && /model/i.test(err.message))) { await gem.markBad(model, 3600); break; }
      if (code === 429 && !err.quota) { await gem.markBad(model, 60); break; }
      return { ok: false, err };
    }
  }
  return { ok: false, err: first };
}
function oaiFail(err, st) {
  err = err || { code: 0, message: '' };
  if (err.code === 401) return { error: 'המפתח של OpenAI נדחה. בדוק אותו בהגדרות (⚙️).' };
  if (err.code === 429) {
    return { blocked: { kind: 'google', title: err.quota ? 'אין קרדיט במפתח OpenAI שלך' : 'מגבלת קצב של OpenAI',
      detail: err.quota ? 'המכסה או הקרדיט נגמרו. בדוק חיוב ויתרה ב-platform.openai.com/settings/organization/billing, או עבור ל-Gemini בהגדרות.' : 'נסה שוב בעוד כמה שניות.' }, status: st };
  }
  if (err.timeout || err.code === 0) return { error: 'OpenAI לא ענתה בזמן. נסה שוב, או נסח שאלה קצרה יותר.' };
  if (err.code >= 500) return { error: 'OpenAI עמוסה כרגע (שגיאה ' + err.code + '). נסה שוב בעוד רגע.' };
  throw new Error('שגיאת OpenAI (' + err.code + '): ' + String(err.message).slice(0, 200));
}
async function apiChatOpenAi(user, keys, contents, sysTxt, jobId, t0, wantsMail) {
  const st0 = await core.buildStatus(user, keys);
  const r = await callOpenAi(C.OAI_MODELS, toOpenAiMessages(contents, sysTxt), oaiTools(), keys.oai, jobId, t0);
  if (!r.ok) return core.finishJob(jobId, user, oaiFail(r.err, st0));
  await core.prog(jobId, 'מעבד את התשובה...');
  await core.addUsage(user.email, 'm');
  const ch = (r.data.choices || [])[0] || {}, msg = ch.message || {};
  const out = { text: (typeof msg.content === 'string' ? msg.content : '').trim() };
  let call = null;
  (msg.tool_calls || []).forEach(tc => {
    if (call || !tc.function || tc.function.name !== 'send_file') return;
    try { call = JSON.parse(tc.function.arguments || '{}'); } catch (e) { call = {}; }
  });
  if (wantsMail && !call && out.text) call = { format: 'txt', filename: 'response.txt', subject: 'תשובת AI מהצ\'אט', content: out.text };
  else if (call && out.text && (!call.content || call.content.length < 50)) call.content = out.text;
  if (ch.finish_reason === 'length') out.truncated = true;
  if (call) { await core.prog(jobId, 'יוצר את הקובץ ושולח למייל...'); await sendCall(user, out, call); }
  if (!out.text) out.text = '(לא התקבלה תשובה, נסה שוב)';
  out.status = await core.buildStatus(user, keys);
  return core.finishJob(jobId, user, out);
}

module.exports = { apiChat, cleanImgs };
