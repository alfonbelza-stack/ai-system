'use strict';
// קבצים: תמונות ב-Vercel Blob, קבצי טקסט ב-Redis. המטא-דאטה ב-Redis (file:<id>)
const crypto = require('crypto');
const C = require('./config');
const U = require('./util');
const S = require('./store');
const core = require('./core');

function newId() { return 'f_' + crypto.randomBytes(10).toString('hex'); }

async function putFile(email, mime, data) {
  data = String(data || '');
  const id = newId();
  if (/^image\//.test(mime)) {
    const { put } = require('@vercel/blob');
    const ext = (mime.split('/')[1] || 'jpg').replace('jpeg', 'jpg');
    const r = await put('ai/' + id + '.' + ext, Buffer.from(data, 'base64'), { access: 'public', contentType: mime, addRandomSuffix: true });
    await S.jput('file:' + id, { o: email, m: mime, u: r.url });
    await core.bumpStored(email, 'imgs', 1);
  } else {
    await S.jput('file:' + id, { o: email, m: 'text/plain', t: data });
    await core.bumpStored(email, 'files', 1);
  }
  return id;
}

async function getFile(email, id) {
  if (!U.validFileId(id)) return null;
  const m = await S.jget('file:' + id);
  if (!m || String(m.o).toLowerCase() !== email) return null;
  if (m.u) {
    const res = await fetch(m.u);
    if (!res.ok) return null;
    return { mime: m.m, data: Buffer.from(await res.arrayBuffer()).toString('base64') };
  }
  return { mime: m.m, data: m.t || '' };
}

async function deleteFile(email, id) {
  try {
    if (!U.validFileId(id)) return;
    const m = await S.jget('file:' + id);
    if (!m || String(m.o).toLowerCase() !== email) return;
    if (m.u) { const { del } = require('@vercel/blob'); await del(m.u).catch(() => {}); await core.bumpStored(email, 'imgs', -1); }
    else await core.bumpStored(email, 'files', -1);
    await S.cdel('file:' + id);
  } catch (e) {}
}

const saveImageFile = (email, img) => putFile(email, img.mime, img.data);
const saveTextFile = (email, name, text) => putFile(email, 'text/plain', String(text || '').slice(0, C.MAX_ATT_CHARS));
async function loadTextFile(email, id) { const f = await getFile(email, id); return f ? f.data.slice(0, C.MAX_ATT_CHARS) : null; }

async function apiGetImage(token, fileId) {
  const u = await core.authUser(token);
  if (!U.validFileId(fileId)) throw new Error('מזהה קובץ לא תקין');
  const f = await getFile(u.email, fileId);
  if (!f) throw new Error('התמונה לא נמצאה');
  return { mime: /^image\/(jpeg|png|webp)$/.test(f.mime) ? f.mime : 'image/jpeg', data: f.data };
}

module.exports = { putFile, getFile, deleteFile, saveImageFile, saveTextFile, loadTextFile, apiGetImage };
