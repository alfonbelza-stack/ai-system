import { Resend } from "resend";
import { prop } from "./config";

let resendClient;

function getResend() {
  if (!resendClient) {
    resendClient = new Resend(prop("RESEND_API_KEY"));
  }

  return resendClient;
}

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function emailShell(title, inner, button) {
  const btn = button
    ? `
      <tr>
        <td align="center" style="padding:6px 28px 26px">
          <a href="${esc(button.url)}"
             style="display:inline-block;background:#2f6fed;
             color:#ffffff;text-decoration:none;font-weight:bold;
             padding:13px 30px;border-radius:12px;font-size:16px">
            ${esc(button.text)}
          </a>
        </td>
      </tr>`
    : "";

  return `
  <!DOCTYPE html>
  <html dir="rtl" lang="he">
  <body style="margin:0;padding:0;background:#f1f3f7">
    <table width="100%" cellpadding="0" cellspacing="0"
           style="background:#f1f3f7;padding:24px 10px">
      <tr>
        <td align="center">
          <table width="100%" cellpadding="0" cellspacing="0"
                 style="max-width:560px;background:#ffffff;
                 border-radius:18px;overflow:hidden;
                 font-family:Arial,Helvetica,sans-serif;
                 direction:rtl;text-align:right">
            <tr>
              <td style="background:#2f6fed;padding:26px 28px;color:#fff">
                <div style="font-size:13px">צ׳אט AI</div>
                <div style="font-size:24px;font-weight:bold;margin-top:4px">
                  ${esc(title)}
                </div>
              </td>
            </tr>
            <tr>
              <td style="padding:26px 28px 14px;color:#1d2330;
                         font-size:16px;line-height:1.7">
                ${inner}
              </td>
            </tr>
            ${btn}
            <tr>
              <td style="padding:16px 28px;background:#f7f8fa;
                         color:#8a92a3;font-size:12px;text-align:center">
                הודעה אוטומטית ממערכת הצ׳אט
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
  </html>`;
}

export async function sendMail(to, subject, title, inner, plain, button) {
  const result = await getResend().emails.send({
    from: prop("EMAIL_FROM"),
    to: Array.isArray(to) ? to : [to],
    subject,
    text: plain || title,
    html: emailShell(title, inner, button)
  });

  if (result.error) {
    throw new Error(
      "שליחת המייל נכשלה: " + result.error.message
    );
  }

  return result.data;
}

export function codeBox(code) {
  return `
    <div style="background:#f1f5ff;border:1px dashed #2f6fed;
                border-radius:14px;padding:16px;text-align:center;
                font-size:34px;letter-spacing:8px;font-weight:bold;
                color:#2f6fed;direction:ltr">
      ${esc(code)}
    </div>`;
}
