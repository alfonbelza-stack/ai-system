'use strict';
// שליחת מייל חיצונית דרך SMTP (Brevo / Resend SMTP / Gmail עם סיסמת אפליקציה / כל ספק אחר)
const nodemailer = require('nodemailer');
const { esc } = require('./util');

let transporter = null;
function tx() {
  if (transporter) return transporter;
  if (!process.env.SMTP_HOST) throw new Error('חסר משתנה סביבה SMTP_HOST (הגדרת שליחת מייל).');
  const port = Number(process.env.SMTP_PORT || 587);
  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST, port, secure: port === 465,
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined
  });
  return transporter;
}

function emailShell(title, inner, btn) {
  const b = btn
    ? '<tr><td align="center" style="padding:6px 28px 26px"><a href="' + esc(btn.url) +
      '" style="display:inline-block;background:#2f6fed;color:#ffffff;text-decoration:none;font-weight:bold;padding:13px 30px;border-radius:12px;font-size:16px">' + esc(btn.text) + '</a></td></tr>'
    : '';
  return '<!DOCTYPE html><html dir="rtl" lang="he"><body style="margin:0;padding:0;background:#f1f3f7">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f3f7;padding:24px 10px"><tr><td align="center">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:18px;overflow:hidden;font-family:Arial,Helvetica,sans-serif;direction:rtl;text-align:right">' +
    '<tr><td style="background:#2f6fed;background-image:linear-gradient(135deg,#2f6fed,#6a4cff);padding:26px 28px;color:#ffffff">' +
    '<div style="font-size:13px;opacity:.85">צ׳אט AI</div>' +
    '<div style="font-size:24px;font-weight:bold;margin-top:4px">' + esc(title) + '</div></td></tr>' +
    '<tr><td style="padding:26px 28px 14px;color:#1d2330;font-size:16px;line-height:1.7">' + inner + '</td></tr>' + b +
    '<tr><td style="padding:16px 28px;background:#f7f8fa;color:#8a92a3;font-size:12px;text-align:center">הודעה אוטומטית ממערכת הצ׳אט</td></tr>' +
    '</table></td></tr></table></body></html>';
}

// extra: { attachments:[{filename,content:Buffer,contentType}], inlineImages:{cid:{filename,content,contentType}} }
async function sendMail(to, subject, title, inner, plain, btn, extra) {
  extra = extra || {};
  const attachments = (extra.attachments || []).slice();
  Object.keys(extra.inlineImages || {}).forEach(cid => {
    const f = extra.inlineImages[cid];
    attachments.push({ filename: f.filename, content: f.content, contentType: f.contentType, cid: cid, contentDisposition: 'inline' });
  });
  await tx().sendMail({
    from: process.env.MAIL_FROM || process.env.SMTP_USER,
    to, subject,
    text: plain || title,
    html: emailShell(title, inner, btn),
    attachments
  });
}

function codeBox(code) {
  return '<div style="background:#f1f5ff;border:1px dashed #2f6fed;border-radius:14px;padding:16px;text-align:center;font-size:34px;letter-spacing:8px;font-weight:bold;color:#2f6fed;direction:ltr">' + esc(code) + '</div>';
}

module.exports = { sendMail, codeBox, emailShell };
