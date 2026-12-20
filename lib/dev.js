'use strict';
// עוזר באגים למנהל. במקום Apps Script API משתמשים ב-GitHub API:
//  טיוטה = ענף draft (Vercel יוצר לו Preview) · פריסה = הזזת main ל-draft · גרסאות = קומיטים · חזרה = איפוס main ל-SHA קודם
const C = require('./config');
const U = require('./util');
const S = require('./store');
const core = require('./core');
const gem = require('./gemini');

const DRAFT = 'draft', MAIN = 'main';
const SRC_RE = /^(api|lib|public)\/.+\.(js|html|css|json|md)$|^(package\.json|vercel\.json)$/;

function repo() { return S.prop('GITHUB_REPO'); }
async function gh(method, path, body) {
  const res = await fetch('https://api.github.com/repos/' + repo() + path, {
    method, headers: { Authorization: 'Bearer ' + S.prop('GITHUB_TOKEN'), Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  const txt = await res.text(); let j = {}; try { j = JSON.parse(txt); } catch (e) {}
  if (res.status < 200 || res.status >= 300) throw new Error('GitHub (' + res.status + '): ' + String(j.message || txt).slice(0, 200));
  return j;
}

async function refSha(branch) { try { return (await gh('GET', '/git/ref/heads/' + branch)).object.sha; } catch (e) { return ''; } }
async function ensureDraft() {
  let s = await refSha(DRAFT);
  if (!s) { const m = await refSha(MAIN); await gh('POST', '/git/refs', { ref: 'refs/heads/' + DRAFT, sha: m }); s = m; }
  return s;
}

async function readFiles(branch) {
  const head = await refSha(branch);
  const commit = await gh('GET', '/git/commits/' + head);
  const tree = await gh('GET', '/git/trees/' + commit.tree.sha + '?recursive=1');
  const list = (tree.tree || []).filter(t => t.type === 'blob' && SRC_RE.test(t.path) && t.size < 400000);
  const files = await Promise.all(list.map(async t => {
    const b = await gh('GET', '/git/blobs/' + t.sha);
    return { path: t.path, source: Buffer.from(b.content, 'base64').toString('utf8') };
  }));
  return { head, tree: commit.tree.sha, files };
}

async function readSource() {
  await ensureDraft();
  const r = await readFiles(DRAFT);
  return r.files.map(f => '=== FILE: ' + f.path + ' ===\n' + f.source).join('\n\n');
}

function applyEdit(src, oldT, newT) {
  const i = src.indexOf(oldT);
  if (i >= 0) { if (src.indexOf(oldT, i + 1) >= 0) return { n: 2 }; return { n: 1, out: src.slice(0, i) + newT + src.slice(i + oldT.length) }; }
  const key = s => s.replace(/[ \t\r]+$/, '');
  const sl = src.split('\n'), ok = oldT.split('\n').map(key);
  let hit = -1, count = 0;
  for (let a = 0; a + ok.length <= sl.length; a++) {
    let m = true;
    for (let b = 0; b < ok.length; b++) if (key(sl[a + b]) !== ok[b]) { m = false; break; }
    if (m) { count++; hit = a; }
  }
  if (count === 0) return { n: 0 };
  if (count > 1) return { n: 2 };
  sl.splice.apply(sl, [hit, ok.length].concat(newT === '' ? [] : newT.split('\n')));
  return { n: 1, out: sl.join('\n') };
}

function syntaxCheck(f) {
  try {
    if (/\.js$/.test(f.path)) new (require('vm').Script)(f.source, { filename: f.path });
    else if (/\.html$/.test(f.path) && f.source.indexOf('<?') < 0) {
      const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi; let m;
      while ((m = re.exec(f.source))) if (m[1].trim()) new (require('vm').Script)(m[1]);
    } else if (/\.json$/.test(f.path)) JSON.parse(f.source);
  } catch (e) { return String((e && e.message) || e); }
  return '';
}

async function devAdmin(token) {
  const u = await core.authWrite(token);
  if (!u.admin) throw new Error('אין הרשאה');
  return u;
}

async function shareCodeCore(email, jobId) {
  await core.prog(jobId, 'קורא את קבצי הקוד מ-GitHub...');
  const src = await readSource();
  await core.prog(jobId, 'שולח את הקוד למודל...');
  let cacheName = '', model = C.ADMIN_ASSIST_GEMINI[0];
  for (const m of C.ADMIN_ASSIST_GEMINI) {
    try {
      const r = await gem.post('https://generativelanguage.googleapis.com/v1beta/cachedContents', { 'x-goog-api-key': S.prop('GEMINI_KEY') }, {
        model: 'models/' + m, systemInstruction: { parts: [{ text: C.DEV_SYS }] },
        contents: [{ role: 'user', parts: [{ text: 'קבצי הפרויקט:\n\n' + src }] }], ttl: '3600s'
      });
      if (r.code === 200) { cacheName = JSON.parse(r.txt).name || ''; model = m; if (cacheName) break; }
    } catch (e) {}
  }
  await S.jput('dev:' + email, { c: cacheName, m: model }, 3500);
  return { cached: !!cacheName, chars: src.length };
}
async function refreshDevCache(email) {
  try { await shareCodeCore(email, ''); return true; } catch (e) { await S.cdel('dev:' + email); return false; }
}

async function apiAdminShareCode(token, jobId) {
  jobId = U.validJob(jobId);
  const user = await devAdmin(token);
  const r = await shareCodeCore(user.email, jobId);
  return core.finishJob(jobId, user, { text: 'קיבלתי את הקוד. מה ברצונך לתקן או לשפר?', cached: r.cached });
}
async function apiAdminDevState(token) {
  const u = await devAdmin(token);
  return { shared: !!(await S.cget('dev:' + u.email)) };
}

async function apiAdminAsk(token, question, hist, jobId) {
  jobId = U.validJob(jobId);
  const t0 = Date.now();
  const user = await devAdmin(token);
  question = String(question || '').trim().slice(0, 90000);
  if (!question) throw new Error('השאלה ריקה');
  const st = await S.jget('dev:' + user.email);
  if (!st) throw new Error('פג תוקף השיתוף של הקוד. לחץ "שיתוף הקוד" ונסה שוב.');

  const contents = [];
  if (!st.c) {
    await core.prog(jobId, 'קורא את קבצי הקוד העדכניים...');
    contents.push({ role: 'user', parts: [{ text: 'קבצי הפרויקט:\n\n' + await readSource() }] });
    contents.push({ role: 'model', parts: [{ text: 'קיבלתי את הקוד.' }] });
  }
  (Array.isArray(hist) ? hist.slice(-10) : []).forEach(h => {
    const q = String((h && h.q) || '').slice(0, 6000), a = String((h && h.a) || '').slice(0, 8000);
    if (!q || !a) return;
    contents.push({ role: 'user', parts: [{ text: q }] }, { role: 'model', parts: [{ text: a }] });
  });
  contents.push({ role: 'user', parts: [{ text: question }] });

  const body = { contents, generationConfig: { maxOutputTokens: 8000, temperature: 0.2 } };
  if (st.c) body.cachedContent = st.c; else body.systemInstruction = { parts: [{ text: C.DEV_SYS }] };
  await core.prog(jobId, 'שואל את המודל...');
  const r = await gem.callGemini(st.c ? [st.m] : C.ADMIN_ASSIST_GEMINI, body, S.prop('GEMINI_KEY'), jobId, t0, 'minimal');
  if (!r.ok) {
    const e = r.err || {};
    if (st.c && (e.code === 400 || e.code === 404 || e.code === 403 || /cache/i.test(String(e.message)))) {
      await S.jput('dev:' + user.email, { c: '', m: st.m }, 3500);
      return apiAdminAsk(token, question, hist, jobId);
    }
    throw new Error('שגיאה (' + e.code + '): ' + String(e.message || '').slice(0, 200));
  }
  const parts = (((r.data.candidates || [])[0] || {}).content || {}).parts || [];
  return core.finishJob(jobId, user, { text: parts.map(p => p.text || '').join('').trim() });
}

// החלה על הענף draft בלבד (קומיט אחד). main והאתר החי לא משתנים
async function apiAdminApply(token, edits, note) {
  const user = await devAdmin(token);
  edits = (Array.isArray(edits) ? edits : []).slice(0, 30);
  if (!edits.length) throw new Error('אין תיקונים להחלה.');
  const res = await S.withLock('dev-git', async () => {
    await ensureDraft();
    const cur = await readFiles(DRAFT);
    const touched = {};
    edits.forEach((e, i) => {
      const label = 'תיקון ' + (i + 1);
      const want = String(e.file || '').trim().replace(/^\.?\//, '').toLowerCase();
      let f = cur.files.filter(x => x.path.toLowerCase() === want)[0];
      if (!f) { const c = cur.files.filter(x => x.path.toLowerCase().replace(/\.(js|html|json|css|md)$/, '') === want.replace(/\.(js|html|json|css|md)$/, '')); if (c.length === 1) f = c[0]; }
      if (!f) throw new Error(label + ': הקובץ "' + e.file + '" לא נמצא בפרויקט.');
      const oldT = String(e.old || '').replace(/\r\n/g, '\n');
      if (!oldT.trim()) throw new Error(label + ': הטקסט להחלפה ריק.');
      const r = applyEdit(f.source.replace(/\r\n/g, '\n'), oldT, String(e['new'] == null ? '' : e['new']).replace(/\r\n/g, '\n'));
      if (r.n === 0) throw new Error(label + ': הטקסט להחלפה לא נמצא ב-' + f.path + '. ייתכן שהקוד השתנה. לחץ "שיתוף מחדש" ובקש תיקון חדש.');
      if (r.n > 1) throw new Error(label + ': הטקסט להחלפה מופיע יותר מפעם אחת ב-' + f.path + '. בקש מהעוזר לכלול יותר שורות הקשר.');
      f.source = r.out; touched[f.path] = f;
    });
    Object.keys(touched).forEach(k => {
      const err = syntaxCheck(touched[k]);
      if (err) throw new Error('אחרי התיקון תהיה שגיאת תחביר ב-' + k + ': ' + err + '. לא בוצע שום שינוי.');
    });
    const items = [];
    for (const k of Object.keys(touched)) {
      const b = await gh('POST', '/git/blobs', { content: touched[k].source, encoding: 'utf-8' });
      items.push({ path: k, mode: '100644', type: 'blob', sha: b.sha });
    }
    const tree = await gh('POST', '/git/trees', { base_tree: cur.tree, tree: items });
    const commit = await gh('POST', '/git/commits', { message: 'draft: ' + (note ? String(note).slice(0, 80) : 'תיקון מעוזר הבאגים'), tree: tree.sha, parents: [cur.head] });
    await gh('PATCH', '/git/refs/heads/' + DRAFT, { sha: commit.sha });
    return { applied: edits.length, backup: cur.head.slice(0, 7), files: Object.keys(touched) };
  });
  res.refreshed = await refreshDevCache(user.email);
  return res;
}

// פריסה: main מועבר לראש draft (Vercel בונה אוטומטית פריסת Production)
async function apiAdminDeploy(token, note) {
  const user = await devAdmin(token);
  const res = await S.withLock('dev-git', async () => {
    const prev = await refSha(MAIN), d = await ensureDraft();
    if (prev === d) throw new Error('אין שינויים בטיוטה ביחס לגרסה החיה.');
    try { await gh('PATCH', '/git/refs/heads/' + MAIN, { sha: d, force: false }); }
    catch (e) { throw new Error('לא ניתן להעביר את main לטיוטה (ייתכן שנוספו קומיטים ישירות ל-main). ' + e.message); }
    return { version: d.slice(0, 7), prev: prev.slice(0, 7) };
  });
  res.refreshed = await refreshDevCache(user.email);
  return res;
}

async function apiAdminRollback(token, v) {
  const user = await devAdmin(token);
  v = String(v || '').trim();
  if (!/^[0-9a-f]{7,40}$/i.test(v)) throw new Error('מזהה גרסה לא תקין');
  const full = (await gh('GET', '/commits/' + v)).sha;
  await S.withLock('dev-git', async () => {
    await gh('PATCH', '/git/refs/heads/' + MAIN, { sha: full, force: true });
    await ensureDraft();
    await gh('PATCH', '/git/refs/heads/' + DRAFT, { sha: full, force: true });
  });
  return { version: v.slice(0, 7), refreshed: await refreshDevCache(user.email) };
}

async function apiAdminVersions(token) {
  await devAdmin(token);
  const list = await gh('GET', '/commits?sha=' + MAIN + '&per_page=25');
  const head = list[0] ? list[0].sha.slice(0, 7) : '';
  return { current: head, versions: list.map(c => ({ n: c.sha.slice(0, 7), d: String(c.commit.message || '').split('\n')[0].slice(0, 90) })) };
}

async function apiAdminDevUrl(token) {
  await devAdmin(token);
  return process.env.DRAFT_URL || ('https://github.com/' + repo() + '/tree/' + DRAFT);
}
async function apiScriptUrl(token) {
  const u = await core.authUser(token);
  if (!u.admin) throw new Error('אין הרשאה');
  return 'https://github.com/' + repo();
}

// ---------- שיחות עוזר הבאגים ----------
const validDevId = id => /^d_[A-Za-z0-9]{10,40}$/.test(String(id || ''));
async function apiDevList(token) {
  await devAdmin(token);
  const ids = await S.redis.zrange('devchats', 0, 99, { rev: true });
  if (!ids.length) return [];
  const raw = await S.redis.mget(...ids.map(i => 'devchat:' + i));
  const out = [];
  raw.forEach(v => { if (!v) return; try { const c = JSON.parse(v); out.push({ id: c.id, title: c.title, updated: c.updated }); } catch (e) {} });
  return out;
}
async function apiDevOpen(token, id) {
  await devAdmin(token);
  if (!validDevId(id)) return [];
  const c = await S.jget('devchat:' + id);
  return c ? c.msgs || [] : [];
}
async function apiDevSave(token, id, msgs) {
  await devAdmin(token);
  if (!validDevId(id)) throw new Error('מזהה שיחה לא תקין');
  const arr = (Array.isArray(msgs) ? msgs : []).slice(-60).map(m => {
    const o = { r: (m && m.r === 'a') ? 'a' : ((m && m.r === 's') ? 's' : 'u'), t: String((m && m.t) || '').slice(0, 14000) };
    if (m && m.ap) o.ap = 1;
    return o;
  });
  let json = JSON.stringify(arr);
  while (json.length > 300000 && arr.length > 2) { arr.splice(0, 2); json = JSON.stringify(arr); }
  const now = Date.now();
  const old = await S.jget('devchat:' + id);
  let title = old ? old.title : '';
  if (!title) {
    const first = arr.filter(x => x.r === 'u')[0];
    const ft = String((first && first.t) || '').replace(/\s+/g, ' ').replace(/^[=+\-@\s]+/, '').trim();
    title = ft.slice(0, 40) || 'שיחה חדשה';
    if (ft.length > 5) {
      try {
        const r = await gem.callGemini(['gemini-3.5-flash-lite'], { contents: [{ role: 'user', parts: [{ text: 'סכם את נושא הבקשה הבאה בכותרת קצרה מאוד של 2 עד 4 מילים בלבד, בלי מרכאות ובלי הסברים:\n\n' + ft }] }], generationConfig: { maxOutputTokens: 20 } }, S.prop('GEMINI_KEY'), null, Date.now(), null);
        if (r.ok) { const pt = ((((r.data.candidates || [])[0] || {}).content || {}).parts || [])[0] || {}; if (pt.text) { const t = pt.text.replace(/["'«»]/g, '').trim().slice(0, 40); if (t) title = t; } }
      } catch (e) {}
    }
  }
  await S.jput('devchat:' + id, { id, title, updated: now, msgs: arr });
  await S.redis.zadd('devchats', { score: now, member: id });
  return { id, title, updated: now };
}
async function apiDevRename(token, id, title) {
  await devAdmin(token);
  title = U.cleanTitle(title).slice(0, 60);
  if (!title) throw new Error('השם לא יכול להיות ריק');
  const c = validDevId(id) ? await S.jget('devchat:' + id) : null;
  if (!c) throw new Error('השיחה לא נמצאה');
  c.title = title; await S.jput('devchat:' + id, c);
  return title;
}
async function apiDevDelete(token, id) {
  await devAdmin(token);
  if (validDevId(id)) { await S.cdel('devchat:' + id); await S.redis.zrem('devchats', id); }
  return true;
}

module.exports = {
  apiAdminShareCode, apiAdminDevState, apiAdminAsk, apiAdminApply, apiAdminDeploy, apiAdminRollback, apiAdminVersions, apiAdminDevUrl, apiScriptUrl,
  apiDevList, apiDevOpen, apiDevSave, apiDevRename, apiDevDelete
};
