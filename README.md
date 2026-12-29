# צ׳אט AI על Vercel

מעבר של המערכת מ-Google Apps Script ל-Vercel. הממשק (`public/index.html`) נשאר כמעט זהה, וכל קריאות `google.script.run` עוברות ל-`/api/rpc` דרך `public/gas-shim.js`.

## מבנה
```
api/rpc.js            נקודת כניסה יחידה (מחליפה את כל פונקציות api* של Code.gs)
lib/config.js         קבועים, פרומפטים, מודלים
lib/store.js          Upstash Redis (מחליף Sheets / Cache / Properties / Lock)
lib/core.js           משתמשים, כניסה, אסימונים, מכסות, הגדרות, אישור גישה
lib/chats.js          היסטוריית שיחות וחיפוש
lib/files.js          תמונות ב-Vercel Blob, קבצי טקסט ב-Redis
lib/gemini.js         קריאות Gemini ושגיאות
lib/ai.js             שיחה (Gemini / OpenAI), חיפוש ברשת, שליחת קבצים למייל
lib/images.js         יצירה ועריכת תמונות
lib/tts.js            הקראה ושליחת WAV
lib/office.js         docx / xlsx / pptx
lib/mail.js           שליחת מייל חיצונית (SMTP)
lib/admin.js          ניהול משתמשים, נושאים אסורים, כניסה כמשתמש
lib/dev.js            עוזר באגים (GitHub במקום Apps Script API)
public/index.html     הממשק הקיים, עם שורה אחת נוספת (ראה למטה)
public/gas-shim.js    שכבת תאימות ל-google.script.run
public/approve.html   דף אישור משתמש חדש
scripts/import-users.js  ייבוא משתמשים מהגיליון
```

## שינוי יחיד ב-index.html
בתוך `<head>`, מיד אחרי `<base target="_top">`, הוסף:
```html
<script src="/gas-shim.js"></script>
```
אופציונלי: למחוק את הפונקציה `ttsNoSys_` (שורה אחת, משתמשת ב-CacheService ואינה בשימוש).

## פריסה
1. העלה את כל הקבצים לריפו GitHub (`alfonbelza-stack/ai-system`), כולל `public/index.html` שלך.
2. ב-Vercel: Add New → Project → בחר את הריפו.
3. Storage → צור **Upstash Redis** (Marketplace) וחבר לפרויקט. Storage → צור **Blob** (Public) וחבר. המשתנים `KV_REST_API_*` ו-`BLOB_READ_WRITE_TOKEN` יתווספו לבד.
4. Settings → Environment Variables: מלא את כל המשתנים מ-`.env.example`.
5. Deploy.

## שליחת מייל חיצונית (SMTP)
הכי פשוט: Brevo (300 מיילים ביום חינם) או Resend (SMTP: host `smtp.resend.com`, user `resend`, pass = מפתח API, ודורש דומיין מאומת). אפשר גם Gmail עם "סיסמת אפליקציה" (`smtp.gmail.com`, 587), אבל מוגבל לכ-500 ליום.
`MAIL_FROM` חייב להיות כתובת מאומתת אצל הספק.

## משתמשים קיימים
- יצוא הלשונית Users ל-CSV והרצה: `node scripts/import-users.js users.csv`.
- סיסמאות לא עוברות (שיטת ההצפנה שונה). כל משתמש לוחץ "כניסה ראשונה / שכחתי סיסמה" ומקבל קוד למייל.
- מנהלים (`ADMIN_EMAILS`) קיימים אוטומטית, גם בלי יבוא.
- שיחות והיסטוריה ישנות בגיליונות Chats / Files לא מועברות.

## עוזר הבאגים
- דורש `GITHUB_TOKEN` (Fine-grained, הרשאת Contents: Read and write על הריפו) ו-`GITHUB_REPO`.
- "החל תיקון" עושה קומיט לענף `draft` (Vercel בונה לו Preview). "בדוק טיוטה" פותח את `DRAFT_URL` (כתובת ה-Preview הקבועה של הענף, אם הגדרת).
- "החל פריסה" מזיז את `main` לראש `draft`, ו-Vercel פורס Production. "גרסאות" וחזרה עובדים לפי קומיטים.

## מגבלות חשובות
- **זמן ריצה**: `vercel.json` מבקש 300 שניות. בחשבון Hobby עם Fluid Compute זה אפשרי; בלי Fluid המקסימום 60 שניות, וההקראות הארוכות ויצירת שתי תמונות עלולות להיחתך.
- **גודל בקשה/תשובה**: 4.5MB ב-Vercel. התמונות המצורפות כבר מוקטנות בלקוח ל-1280px, כך שזה בסדר.
- **תמונות ב-Blob**: כתובות ציבוריות אך אקראיות, והגישה דרך המערכת מוגנת בבדיקת בעלות.
- **מפתחות אישיים** נשמרים ב-Redis מוצפנים (AES-256-GCM, נגזר מ-`TOKEN_SECRET`). החלפת `TOKEN_SECRET` תבטל את כל ההתחברויות והמפתחות השמורים.
- שמות הדגמים ב-`lib/config.js` הועתקו כפי שהיו; עדכן לפי מה שזמין לך.
