'use strict';
// יצירה ועריכת תמונות: Cloudflare (Flux 2) או Gemini (למי שהגדיר מפתח אישי ואפשרות Pro)
const C = require('./config');
const U = require('./util');
const S = require('./store');
const core = require('./core');
const gem = require('./gemini');
const files = require('./files');
const ai = require('./ai');
const { sendMail } = require('./mail');

const RATIOS = [{ r: '1:1', v: 1 }, { r: '2:3', v: 2 / 3 }, { r: '3:2', v: 3 / 2 }, { r: '3:4', v: 3 / 4 }, { r: '4:3', v: 4 / 3 }, { r: '9:16', v: 9 / 16 }, { r: '16:9', v: 16 / 9 }, { r: '21:9', v: 21 / 9 }];
function ratioOf(w, h) {
  const rv = w / h;
  const r = RATIOS.slice().sort((a, b) => Math.abs(a.v - rv) - Math.abs(b.v - rv))[0].r;
  const mx = Math.max(w, h);
  return { ratio: r, imageSize: mx > 2048 ? '4K' : (mx > 1024 ? '2K' : '1K') };
}

function parseSize(text) {
  text = String(text || '');
  let w = 1024, h = 1024, clean = text, m;
  const pre = '(?:ב?גודל(?:\\s+של)?|ברזולוציה(?:\\s+של)?|size|resolution)?[\\s:]*';
  const unit = '(?:\\s*(?:פיקסלים|פיקסל|px))?';
  if ((m = text.match(new RegExp(pre + '(\\d{3,4})\\s*(?:[x×*]|על|by)\\s*(\\d{3,4})' + unit, 'i')))) { w = +m[1]; h = +m[2]; clean = text.replace(m[0], ' '); }
  else if ((m = text.match(/(?:ב?גודל(?:\s+של)?|ברזולוציה(?:\s+של)?|size)\s*(\d{3,4})(?!\d)(?:\s*(?:פיקסלים|פיקסל|px))?/i)) || (m = text.match(/(\d{3,4})\s*(?:פיקסלים|פיקסל|px)/i))) { w = h = +m[1]; clean = text.replace(m[0], ' '); }
  else if ((m = text.match(/(?:^|[^\d])(1:1|2:3|3:2|3:4|4:3|9:16|16:9|21:9)(?!\d)/))) {
    const p = m[1].split(':').map(Number), k0 = 1280 / Math.max(p[0], p[1]);
    w = p[0] * k0; h = p[1] * k0; clean = text.replace(m[1], ' ');
  } else if (/נוף|רוחב|לרוחב|landscape/i.test(text)) { w = 1536; h = 864; }
  else if (/דיוקן|אנכי|לאורך|portrait/i.test(text)) { w = 864; h = 1536; }
  let k = Math.min(1, 1920 / Math.max(w, h)); w *= k; h *= k;
  k = Math.max(1, 256 / Math.min(w, h)); w *= k; h *= k;
  w = U.round16(w, 1024, 1920); h = U.round16(h, 1024, 1920);
  return Object.assign({ width: w, height: h, clean: clean.replace(/\s{2,}/g, ' ').trim() }, ratioOf(w, h));
}

function dimsFromSize(size) {
  const w = Number(size && size.w), h = Number(size && size.h);
  if (!(w >= 100 && h >= 100 && w <= 8000 && h <= 8000)) return null;
  let k = Math.min(1, 1920 / Math.max(w, h)), gw = w * k, gh = h * k;
  k = Math.max(1, 256 / Math.min(gw, gh)); gw *= k; gh *= k;
  gw = U.round16(gw, 1024, 1920); gh = U.round16(gh, 1024, 1920);
  return Object.assign({ width: gw, height: gh }, ratioOf(gw, gh));
}

function glossary(text) {
  let s = String(text || '');
  C.GLOSSARY.forEach(g => { s = s.replace(g[0], ' ' + g[1] + ' '); });
  return s.replace(/\s+/g, ' ').trim();
}

function cfCreds(own) {
  return { acct: own ? own.id : S.prop('CF_ACCOUNT_ID').trim(), tok: own ? own.token : S.prop('CF_API_TOKEN').trim() };
}

async function cfLlm(system, userText, own) {
  const c = cfCreds(own);
  const res = await fetch('https://api.cloudflare.com/client/v4/accounts/' + c.acct + '/ai/run/' + C.CF_LLM_MODEL, {
    method: 'POST', headers: { Authorization: 'Bearer ' + c.tok, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'system', content: system }, { role: 'user', content: userText }], max_tokens: 600 })
  });
  if (res.status !== 200) throw new Error('llm ' + res.status);
  const j = await res.json();
  return String((j.result && j.result.response) || '');
}

async function enPrompt(text, prev, own, jobId) {
  const ascii = !/[^\x00-\x7F]/.test(text);
  if (ascii && !prev) return { prompt: text, same: false };
  try {
    await core.prog(jobId, 'מתרגם ומשפר את הבקשה...');
    const sys = 'You convert image requests written in any language into one detailed, vivid English prompt for an image generator. ' +
      'Output ONLY compact JSON: {"prompt":"...","same_seed":true|false}. ' +
      'If a previous prompt is given and the new request modifies that image, return the FULL updated prompt, changing only what was requested, with same_seed=true. ' +
      'Otherwise write a fresh prompt and same_seed=false. Keep every detail the user specified. ' +
      'Keep any English description already in the request exactly as written. Never replace Jewish holy places or objects with churches, crosses, mosques or any other religion\'s buildings.';
    const out = await cfLlm(sys, (prev ? 'Previous prompt: ' + prev + '\n' : '') + 'User request: ' + text, own);
    const m = out.match(/\{[\s\S]*\}/);
    if (m) { const o = JSON.parse(m[0]); if (o && typeof o.prompt === 'string' && o.prompt.trim()) return { prompt: o.prompt.trim().slice(0, 1500), same: o.same_seed === true }; }
  } catch (e) { if (String(e.message) === 'CANCELLED') throw e; }
  return { prompt: text, same: false };
}

function cfResetText() {
  const n = new Date();
  return U.fmtDM_HM(new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate() + 1)));
}

// יצירה (בלי תמונת מקור) או עריכה/יצירה לפי רפרנס. imgs ריק = יצירה מטקסט
async function generateCloudflare(prompt, imgs, seed, own, jobId, isEdit, dims) {
  const c = cfCreds(own);
  const url = 'https://api.cloudflare.com/client/v4/accounts/' + c.acct + '/ai/run/' + C.CF_EDIT_MODEL;
  let full = prompt;
  if (imgs.length) {
    full = isEdit
      ? 'Edit the provided image: ' + prompt + '. Preserve the original composition, faces, identity and every detail that was not requested to change.'
      : 'Use the provided reference image(s) for the identity, face and appearance of the subject. Keep faces identical to the reference. ' + prompt;
  }
  if (C.IMAGE_EXTRA_RULES) full += '. ' + C.IMAGE_EXTRA_RULES;
  full = full.slice(0, 2000);

  let code = 0, txt = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    await core.prog(jobId, attempt ? 'מנסה שוב...' : (imgs.length ? (isEdit ? 'עורך את התמונה...' : 'יוצר תמונה לפי תמונתך...') : 'יוצר תמונה בגודל המבוקש...'));
    const fd = new FormData();
    fd.append('prompt', full); fd.append('width', String(dims.width)); fd.append('height', String(dims.height));
    if (!imgs.length && seed) fd.append('seed', String(seed));
    try {
      imgs.slice(0, C.MAX_IMGS).forEach((im, i) => fd.append('input_image_' + i, new Blob([Buffer.from(im.data, 'base64')], { type: im.mime }), 'ref' + i + '.jpg'));
    } catch (e) { return { error: 'התמונה המצורפת לא תקינה.' }; }
    try {
      const res = await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer ' + c.tok }, body: fd, signal: AbortSignal.timeout(120000) });
      code = res.status; txt = await res.text();
    } catch (e) { code = 0; txt = String((e && e.message) || e); }
    if (code === 200) break;
    if (code >= 500 && attempt === 0) { await S.sleep(1500); continue; }
    break;
  }
  let j = {}; try { j = JSON.parse(txt); } catch (e) {}
  if (code === 200) {
    const b64 = (j.result && j.result.image) || j.image;
    if (b64) return { img: { mime: 'image/jpeg', data: b64 } };
    return { error: 'Cloudflare לא החזירה תמונה (ייתכן שהבקשה נחסמה). נסה לנסח אחרת.' };
  }
  const msg = (((j.errors || [])[0]) || {}).message || String(txt).slice(0, 150);
  if (code === 0) return { error: 'Cloudflare לא ענתה בזמן (' + msg.slice(0, 80) + '). נסה שוב בעוד רגע.' };
  if (code === 429 || /neuron|allocation|daily|quota/i.test(msg)) return { error: 'מכסת Cloudflare החינמית נגמרה להיום. היא מתאפסת בערך ב-' + cfResetText() + ' (שעון ישראל).' };
  if (code === 401 || code === 403) return { error: own ? 'פרטי Cloudflare האישיים שלך נדחו. בדוק אותם בהגדרות (⚙️).' : 'פרטי Cloudflare לא תקינים או שאין הרשאת Workers AI.' };
  if (code >= 500) return { error: 'Cloudflare עמוסה כרגע ולא הצליחה ליצור את התמונה. נסה שוב בעוד רגע.' };
  return { error: 'Cloudflare לא הצליחה לעבד את התמונה (' + code + '): ' + msg };
}

async function generateGemini(prompt, key, imgs, jobId, t0, dims) {
  const parts = [];
  (imgs || []).forEach(im => parts.push({ inlineData: { mimeType: im.mime, data: im.data } }));
  parts.push({ text: prompt });
  const hasImgs = !!(imgs && imgs.length);
  let last = null;
  for (let m = 0; m < C.GEM_IMAGE_MODELS.length; m++) {
    const model = C.GEM_IMAGE_MODELS[m];
    let useCfg = !hasImgs && !!dims;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (Date.now() - t0 > C.IMAGE_DEADLINE_MS) { last = { code: 0, message: 'timeout' }; m = C.GEM_IMAGE_MODELS.length; break; }
      await core.prog(jobId, hasImgs ? 'מעבד את התמונה...' : 'יוצר תמונה...');
      const gc = { responseModalities: ['TEXT', 'IMAGE'] };
      if (useCfg) { gc.imageConfig = { aspectRatio: dims.ratio }; if (/pro/i.test(model)) gc.imageConfig.imageSize = dims.imageSize; }
      const { code, txt } = await gem.post(C.GEMINI_URL + model + ':generateContent', { 'x-goog-api-key': key }, { contents: [{ role: 'user', parts }], generationConfig: gc });
      if (code === 200) {
        let j = {}; try { j = JSON.parse(txt); } catch (e) {}
        const ps = (((j.candidates || [])[0] || {}).content || {}).parts || [];
        for (const p of ps) { const d = p.inlineData || p.inline_data; if (d && d.data) return { img: { mime: d.mimeType || d.mime_type || 'image/png', data: d.data } }; }
        last = { code: 200, message: 'no image' }; break;
      }
      const err = gem.parseErr(code, txt); last = err;
      if (code === 400 && useCfg && /imageConfig|aspect|imageSize|image_size/i.test(err.message)) { useCfg = false; continue; }
      if (code === 401 || code === 403 || (code === 400 && /api key/i.test(err.message))) m = C.GEM_IMAGE_MODELS.length;
      break;
    }
  }
  const e = last || { code: 0, message: '' };
  if (e.code === 200) return { error: 'לא התקבלה תמונה (ייתכן שהבקשה נחסמה). נסה לנסח אחרת.' };
  if (e.code === 429) return { error: 'מכסת יצירת התמונות של המפתח שלך נגמרה. ' + gem.googleText(e) };
  if (e.code === 401 || e.code === 403 || (e.code === 400 && /api key/i.test(e.message))) return { error: 'המפתח שלך נדחה או שאין לו הרשאה ליצירת תמונות (לרוב נדרש פרויקט עם חיוב מופעל). בדוק בהגדרות (⚙️).' };
  if (e.code === 0) return { error: 'יצירת התמונה לא הסתיימה בזמן. נסה שוב בעוד רגע.' };
  if (e.code === 404) return { error: 'דגם יצירת התמונות לא זמין. עדכן את GEM_IMAGE_MODELS ב-lib/config.js.' };
  if (e.code >= 500) return { error: 'השרת עמוס כרגע ולא הצליח ליצור את התמונה. נסה שוב בעוד רגע.' };
  return { error: 'יצירת התמונה נכשלה (' + e.code + '): ' + String(e.message).slice(0, 150) };
}

async function mailImages(to, imgs, requestText, name) {
  const inlineImages = {}, attachments = [];
  let html = '';
  imgs.forEach((img, i) => {
    const ext = (img.mime.split('/')[1] || 'png').replace('jpeg', 'jpg');
    const bytes = Buffer.from(img.data, 'base64'), fname = 'image-' + Date.now() + '-' + (i + 1) + '.' + ext;
    inlineImages['genimg' + i] = { filename: fname, content: bytes, contentType: img.mime };
    attachments.push({ filename: fname, content: bytes, contentType: img.mime });
    html += (imgs.length > 1 ? '<p style="margin:8px 0 4px;font-weight:bold">אפשרות ' + (i + 1) + '</p>' : '') +
      '<div style="text-align:center;margin:0 0 16px"><img src="cid:genimg' + i + '" alt="התמונה שנוצרה" style="max-width:100%;height:auto;border-radius:14px;border:1px solid #e2e4e8"></div>';
  });
  const inner = '<p style="margin:0 0 12px">' + (name ? 'שלום ' + U.esc(name) + ',' : 'שלום,') + ' ' + (imgs.length > 1 ? 'התמונות' : 'התמונה') + ' שביקשת ' + (imgs.length > 1 ? 'מוכנות' : 'מוכנה') + ':</p>' + html +
    '<div style="background:#f1f5ff;border-radius:12px;padding:12px 14px;font-size:14px;color:#3b4560"><b>הבקשה:</b> ' + U.esc(requestText) + '</div>' +
    '<p style="margin:14px 0 0;color:#5b6477;font-size:13px">הקבצים מצורפים גם להורדה.</p>';
  await sendMail(to, 'התמונה שלך מוכנה', 'התמונה שלך מוכנה 🎨', inner, 'הבקשה: ' + requestText + '\n\nהתמונות מצורפות.', null, { inlineImages, attachments });
}

function coverPrompt(withTitle) {
  const layouts = ['illustrations framing all four edges', 'illustrations grouped in the corners', 'a circular wreath of illustrations', 'a top and bottom illustrated band'];
  const styles = ['watercolor', 'flat colorful vector', 'hand-drawn colored pencil', 'soft 3D'];
  const pick = a => a[Math.floor(Math.random() * a.length)];
  return 'A5 portrait school notebook cover, ' + pick(layouts) + ', ' + pick(styles) + ' style. ' +
    'Show varied objects clearly related to the notebook topic. No women, girls over age 6, or any part of them. ' +
    (withTitle
      ? 'Write only the notebook topic as a large centered Hebrew title, spelled exactly as in the request.'
      : 'Leave a large clean empty area in the center for a title. No text or letters.');
}

async function apiImage(token, req, jobId) {
  try { return await run(token, req, jobId); }
  catch (e) {
    const m = String((e && e.message) || e);
    if (/SESSION|CANCELLED/.test(m)) throw e;
    throw new Error(U.neutral(m));
  }
}

async function run(token, req, jobId) {
  jobId = U.validJob(jobId);
  const t0 = Date.now();
  const user = await core.authWrite(token);
  req = req || {};
  const fin = async o => { if (o && o.error) o.error = U.neutral(o.error); return core.finishJob(jobId, user, o); };

  const rawText = String(req.text || '').trim().slice(0, 1500);
  if (!rawText) throw new Error('בקשת תמונה ריקה');
  if (await core.isBlocked(rawText)) return fin({ error: 'אסור לי לייצר תמונה זו.' });

  const ps = parseSize(rawText);
  let dims = ps;
  const text = ps.clean || rawText;
  const fromMenu = dimsFromSize(req.size);
  if (fromMenu) dims = fromMenu;

  const gtext = glossary(text);
  const keys = await core.userKeys(user.email);
  const pro = !!keys.pro && !!keys.gem;
  const own = (keys.cf && keys.cfId) ? { id: keys.cfId, token: keys.cf } : null;
  if (C.REQUIRE_OWN_KEY && !user.admin && !own && !pro) throw new Error('כדי ליצור תמונות יש להגדיר מפתח תמונות אישי בהגדרות.');
  const st = await core.buildStatus(user, keys);
  if (st.imgBlock) return fin({ error: 'הגעת למכסת התמונות ' + (st.imgBlock.by === 'week' ? 'השבועית' : 'היומית') + '. אפשר ליצור שוב ' + st.imgBlock.until + '.', status: st });

  const isEdit = !!req.isEdit;
  const sent = ai.cleanImgs(req.imgs);
  let imgs = sent, extraHint = '';
  if (isEdit) {
    if (!U.validFileId(req.editId)) throw new Error('לא נמצא מזהה של תמונת המקור.');
    const original = await files.getFile(user.email, req.editId);
    if (!original || !/^image\/(jpeg|png|webp)$/.test(original.mime)) throw new Error('לא ניתן לטעון את תמונת המקור מהאחסון.');
    imgs = [{ mime: original.mime, data: original.data, w: 512, h: 512 }].concat(sent.slice(0, 2));
    if (sent.length) extraHint = ' The additional attached image(s) are references to use for this change; the first image is the one to edit.';
  }

  const prevPrompt = (!isEdit && !imgs.length) ? String(req.prevPrompt || '').slice(0, 1500) : '';
  let seed = (Number.isInteger(req.prevSeed) && req.prevSeed > 0 && req.prevSeed < 2147483647) ? req.prevSeed : 0;
  const isCover = !isEdit && (req.style === 'notebook' || /שער\s+(?:ל|של\s+)מחברת/.test(rawText));
  if (isCover) dims = Object.assign({ width: 1360, height: 1920 }, ratioOf(1360, 1920));
  const bg = C.IMAGE_BG[String(req.bg || '')];
  const extraTxt = isEdit ? '' : (isCover
    ? coverPrompt(pro) + ' Background: ' + (bg || 'pure white')
    : [C.IMAGE_STYLES[String(req.style || '')], bg].filter(Boolean).join(', '));
  const n = (!isEdit && Number(req.count) === 2) ? 2 : 1;
  let allowed = n;
  if (!user.admin && n > 1) allowed = Math.max(1, Math.min(n, Math.min(st.di[1] - st.di[0], st.wi[1] - st.wi[0])));

  let usedPrompt = text, genFn;
  if (pro) {
    await core.prog(jobId, isEdit ? 'עורך את התמונה...' : 'יוצר תמונה...');
    let gp = text;
    if (imgs.length) {
      gp = (isEdit ? 'Edit the first attached image according to this request, and keep everything else exactly the same: '
        : 'Use the attached image(s) as the reference. Keep the faces, identity and key details identical to the reference. Request: ') + text;
    } else if (prevPrompt) gp = 'Previous image description: ' + prevPrompt + '\nNew request (modify the previous image only if the request asks for that): ' + text;
    if (extraTxt) gp += '. Style and background: ' + extraTxt;
    gp += extraHint;
    if (C.IMAGE_EXTRA_RULES) gp += '. ' + C.IMAGE_EXTRA_RULES;
    usedPrompt = text + (extraTxt ? ', ' + extraTxt : '');
    genFn = () => generateGemini(gp, keys.gem, imgs, jobId, t0, dims);
  } else {
    await core.prog(jobId, 'מכין את הבקשה...');
    const en = await enPrompt(gtext, prevPrompt, own, jobId);
    if (await core.isBlocked(rawText, en.prompt)) return fin({ error: 'אני לא יכול לייצר תמונה כזו.', status: st });
    usedPrompt = en.prompt + (extraTxt ? ', ' + extraTxt : '');
    const sendP = usedPrompt + extraHint;
    if (!(en.same && seed)) seed = 1 + Math.floor(Math.random() * 2147483646);
    genFn = sd => generateCloudflare(sendP, imgs, sd, own, jobId, isEdit, dims);
  }

  const results = [];
  for (let k = 0; k < allowed; k++) {
    if (k > 0 && Date.now() - t0 > C.IMAGE_DEADLINE_MS - 40000) break;
    const sd = k === 0 ? seed : 1 + Math.floor(Math.random() * 2147483646);
    if (allowed > 1) await core.prog(jobId, 'יוצר תמונה ' + (k + 1) + ' מתוך ' + allowed + '...');
    const ir = await genFn(sd);
    if (ir.error) { if (k === 0) return fin({ error: ir.error, status: st }); break; }
    results.push({ img: ir.img, seed: sd });
    await core.addUsage(user.email, 'i');
  }

  const outs = [];
  for (const r of results) {
    const o = { s: r.seed || 1, g: '' };
    const canSave = user.admin || (await core.countStored(user.email)).imgs < user.limits.si;
    if (canSave) {
      await core.prog(jobId, 'שומר את התמונה...');
      try { o.g = await files.saveImageFile(user.email, r.img); }
      catch (e) { o.saveError = String((e && e.message) || e).slice(0, 120); o.image = 'data:' + r.img.mime + ';base64,' + r.img.data; }
    } else { o.noSpace = true; o.image = 'data:' + r.img.mime + ';base64,' + r.img.data; }
    outs.push(o);
  }

  const out = outs[0];
  out.p = String(usedPrompt).slice(0, 1500);
  if (outs[1]) out.second = outs[1];
  if (results.length < n) out.partial = true;

  await core.prog(jobId, 'שולח למייל...');
  try { await mailImages(user.dest, results.map(r => r.img), text, user.name); out.mailed = true; }
  catch (e) { out.mailed = false; out.mailError = String((e && e.message) || e).slice(0, 150); }
  out.status = await core.buildStatus(user, keys);
  return fin(out);
}

module.exports = { apiImage };
