import crypto from "crypto";
import { prop, SESSION_DAYS, PW_ROUNDS } from "./config";

function secret() {
  return prop("TOKEN_SECRET");
}

function base64UrlEncode(value) {
  return Buffer.from(value).toString("base64url");
}

function base64UrlDecode(value) {
  return Buffer.from(value, "base64url").toString("utf8");
}

export function sign(value) {
  return crypto
    .createHmac("sha256", secret())
    .update(value)
    .digest("base64url");
}

export function safeEqual(a, b) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));

  return x.length === y.length &&
    crypto.timingSafeEqual(x, y);
}

export function makeToken(user, by = "") {
  const expires =
    Date.now() +
    (by ? 8 * 60 * 60 * 1000 : SESSION_DAYS * 86400000);

  const payload = base64UrlEncode(
    [
      user.email,
      expires,
      user.ver,
      by
    ].join("|")
  );

  return `${payload}.${sign(payload)}`;
}

export function readToken(token) {
  try {
    const parts = String(token || "").split(".");
    if (parts.length !== 2) return null;

    if (!safeEqual(sign(parts[0]), parts[1])) {
      return null;
    }

    const data = base64UrlDecode(parts[0]).split("|");

    if (data.length < 3 || data.length > 4) {
      return null;
    }

    if (Number(data[1]) < Date.now()) {
      return null;
    }

    return {
      email: data[0],
      ver: data[2],
      by: data[3] || ""
    };
  } catch {
    return null;
  }
}

export function makeApproveToken(email) {
  const payload = base64UrlEncode(
    `${email}|${Date.now() + 7 * 86400000}`
  );

  return `${payload}.${sign("ap|" + payload)}`;
}

export function readApproveToken(token) {
  try {
    const parts = String(token || "").split(".");
    if (parts.length !== 2) return "";

    if (!safeEqual(sign("ap|" + parts[0]), parts[1])) {
      return "";
    }

    const data = base64UrlDecode(parts[0]).split("|");

    if (data.length !== 2 || Number(data[1]) < Date.now()) {
      return "";
    }

    return data[0];
  } catch {
    return "";
  }
}

export function hashPassword(password, salt) {
  let hash = `${salt}|${password}`;

  for (let i = 0; i < PW_ROUNDS; i++) {
    hash = crypto
      .createHash("sha256")
      .update(hash + salt)
      .digest("base64");
  }

  return hash;
}

export function makePassword(password) {
  const salt = crypto.randomBytes(8).toString("hex");
  return `${salt}$${hashPassword(password, salt)}`;
}

export function checkPassword(password, stored) {
  const parts = String(stored || "").split("$");

  if (parts.length !== 2) return false;

  return safeEqual(
    hashPassword(String(password || ""), parts[0]),
    parts[1]
  );
}
