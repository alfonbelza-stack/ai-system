'use strict';
// בניית קבצי docx / xlsx / pptx ושליחתם במייל
const JSZip = require('jszip');
const U = require('./util');
const { sendMail } = require('./mail');

const xmlEsc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
function colName(i) { let s = ''; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; }
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

async function buildDocx(text) {
  const rtl = /[\u0590-\u05FF]/.test(text);
  const paras = String(text).split(/\r?\n/).map(line =>
    '<w:p>' + (rtl ? '<w:pPr><w:bidi/></w:pPr>' : '') + '<w:r>' + (rtl ? '<w:rPr><w:rtl/></w:rPr>' : '') + '<w:t xml:space="preserve">' + xmlEsc(line) + '</w:t></w:r></w:p>').join('');
  const z = new JSZip();
  z.file('[Content_Types].xml', HEAD + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  z.file('_rels/.rels', HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  z.file('word/document.xml', HEAD + '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' + paras + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>');
  return z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

function parseCsv(csv) {
  const rows = []; let row = [], cur = '', q = false;
  csv = String(csv).replace(/^\uFEFF/, '');
  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i];
    if (q) {
      if (ch === '"') { if (csv[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && csv[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += ch;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

async function buildXlsx(csv) {
  const rows = parseCsv(csv), rtl = /[\u0590-\u05FF]/.test(csv);
  const data = rows.map((r, ri) => '<row r="' + (ri + 1) + '">' + r.map((v, ci) => {
    v = String(v);
    const ref = colName(ci) + (ri + 1);
    if (/^-?(0|[1-9]\d*)(\.\d+)?$/.test(v)) return '<c r="' + ref + '"><v>' + v + '</v></c>';
    return '<c r="' + ref + '" t="inlineStr"><is><t xml:space="preserve">' + xmlEsc(v) + '</t></is></c>';
  }).join('') + '</row>').join('');
  const z = new JSZip();
  z.file('[Content_Types].xml', HEAD + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>');
  z.file('_rels/.rels', HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
  z.file('xl/workbook.xml', HEAD + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>');
  z.file('xl/_rels/workbook.xml.rels', HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>');
  z.file('xl/worksheets/sheet1.xml', HEAD + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"' + (rtl ? ' rightToLeft="1"' : '') + '/></sheetViews><sheetData>' + data + '</sheetData></worksheet>');
  return z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

async function buildPptx(content) {
  const PptxGenJS = require('pptxgenjs');
  const p = new PptxGenJS();
  p.layout = 'LAYOUT_16x9';
  const rtl = /[\u0590-\u05FF]/.test(content);
  String(content).split(/^\s*---+\s*$/m).map(s => s.trim()).filter(Boolean).forEach(block => {
    const lines = block.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const title = (lines.shift() || '').replace(/^#+\s*/, '');
    const s = p.addSlide();
    s.addText(title, { x: 0.5, y: 0.3, w: 9, h: 1, fontSize: 30, bold: true, color: '2F6FED', align: rtl ? 'right' : 'left', rtlMode: rtl });
    if (lines.length) {
      s.addText(lines.map(l => ({ text: l.replace(/^[-*•]\s*/, ''), options: { bullet: true, breakLine: true } })),
        { x: 0.6, y: 1.4, w: 8.8, h: 3.9, fontSize: 20, color: '1D2330', valign: 'top', align: rtl ? 'right' : 'left', rtlMode: rtl });
    }
  });
  return p.write({ outputType: 'nodebuffer' });
}

async function emailFile(user, a) {
  const fmt = String(a.format || 'txt').toLowerCase();
  let name = String(a.filename || 'file').replace(/[\\\/:*?"<>|]+/g, '_').slice(0, 80) || 'file';
  const content = String(a.content || '');
  if (!content.trim()) throw new Error('התוכן ריק');
  const withExt = e => new RegExp('\\.' + e + '$', 'i').test(name) ? name : name.replace(/\.[^.]*$/, '') + '.' + e;
  const MIME = { txt: 'text/plain', md: 'text/markdown', html: 'text/html', csv: 'text/csv', json: 'application/json' };
  const OFFICE = {
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  };
  let buf, ctype;
  if (fmt === 'docx') { name = withExt('docx'); buf = await buildDocx(content); ctype = OFFICE.docx; }
  else if (fmt === 'xlsx') { name = withExt('xlsx'); buf = await buildXlsx(content); ctype = OFFICE.xlsx; }
  else if (fmt === 'pptx') { name = withExt('pptx'); buf = await buildPptx(content); ctype = OFFICE.pptx; }
  else if (fmt === 'code') {
    if (!/\.[A-Za-z0-9]{1,6}$/.test(name)) name += '.txt';
    buf = Buffer.from(content, 'utf8'); ctype = 'text/plain';
  } else {
    const e = MIME[fmt] ? fmt : 'txt';
    name = withExt(e); ctype = MIME[e];
    buf = Buffer.from((e === 'csv' ? '\uFEFF' : '') + content, 'utf8');
  }
  const kb = Math.max(1, Math.round(buf.length / 1024));
  const binary = ['docx', 'xlsx', 'pptx'].indexOf(fmt) >= 0;
  const prev = binary ? '' :
    '<div dir="auto" style="background:#0f172a;color:#e5e7eb;border-radius:12px;padding:12px 14px;font-family:Consolas,Menlo,monospace;font-size:13px;line-height:1.5;white-space:pre-wrap;text-align:start;margin-top:14px">' +
    U.esc(content.slice(0, 1200)) + (content.length > 1200 ? '\n…' : '') + '</div>';
  const inner =
    '<p style="margin:0 0 12px">' + (user.name ? 'שלום ' + U.esc(user.name) + ',' : 'שלום,') + ' הקובץ שביקשת מצורף למייל זה.</p>' +
    '<div style="background:#f1f5ff;border-radius:12px;padding:14px 16px;font-size:15px"><b>📎 ' + U.esc(name) + '</b><br><span style="color:#5b6477;font-size:13px">' + kb + ' KB</span></div>' + prev;
  await sendMail(user.dest, String(a.subject || '').slice(0, 120) || ('הקובץ שלך: ' + name), 'הקובץ שלך מוכן 📎', inner,
    'הקובץ ' + name + ' מצורף.', null, { attachments: [{ filename: name, content: buf, contentType: ctype }] });
  return { name };
}

module.exports = { emailFile };
