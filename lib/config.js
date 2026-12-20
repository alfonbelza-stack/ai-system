export const TZ = "Asia/Jerusalem";

export const ADMIN_EMAILS = [
  "sh0548534047@gmail.com",
  "kvutsa7676@gmail.com",
  "alfonbelza@gmail.com"
];

export const ADMIN_EMAIL = ADMIN_EMAILS[0];

export const USERS_SHEET = "Users";
export const CHATS_SHEET = "Chats";
export const FILES_SHEET = "Files";

export const DEFAULT_LIMITS = {
  dm: 100,
  wm: 500,
  di: 10,
  wi: 40
};

export const DEFAULT_SAVED_IMGS = 10;
export const DEFAULT_SAVED_FILES = 20;

export const SESSION_DAYS = 30;
export const MAX_PENDING = 30;
export const PW_ROUNDS = 300;
export const CHUNK = 45000;
export const MAX_HISTORY = 40;
export const MAX_STORED_CHARS = 47000;
export const MAX_MSG_CHARS = 16000;
export const MAX_ATT_CHARS = 100000;
export const MAX_IMGS = 6;
export const UNLIMITED = 1000000000;

export function isAdmin(email) {
  return ADMIN_EMAILS.includes(
    String(email || "").trim().toLowerCase()
  );
}

export function prop(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`חסר משתנה סביבה: ${name}`);
  }
  return value;
}
