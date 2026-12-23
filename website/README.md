# אתר ההורדה של Tali

אתר סטטי פשוט: לוגו, שם גדול, כפתור הורדה אחד, ו"מה חדש" (שלוש הגרסאות האחרונות) מתחת. הרקע הוא אותם גלים רכים כמו במסך הבית של האפליקציה, עם כניסה עדינה של הלוגו והשם. אין JavaScript, ו־`prefers-reduced-motion` מכבה את כל התנועה.

## פיתוח מקומי

- הקבצים ב־`website/`; הלוגו ב־`website/assets/logo.png`.
- פתחו `website/index.html` בדפדפן, או: `python -m http.server 8080 --directory website`.
- **עדכון "מה חדש" וגרסה:** אחרי שמוסיפים גרסה ל־`CHANGELOG.md` מריצים `npm run site:notes`. הסקריפט (`tools/site-notes.js`) כותב מחדש את הקטעים שבין `NOTES:START` ל־`NOTES:END` ואת מספר הגרסה בין `VERSION:START` ל־`VERSION:END`. נקודות פנימיות של פיתוח (נבדק, רקע, ערוץ פיתוח וכו') מדולגות, ורק המשפט הראשון של כל נקודה מוצג. אפשר לשנות את הכללים בראש הסקריפט.

## ענפי Git ו-Netlify

- `main`: הענף שעובדים ושומרים בו. כל push אליו יוצר גרסת בדיקה בכתובת `main--taliwrite.netlify.app`.
- `production`: הענף שממנו Netlify מפרסם את הכתובת הרגילה, `taliwrite.netlify.app`. כל פרסום עולה 15 קרדיטים, ולכן מעדכנים אותו רק כשהמשתמש מבקש לפרסם: `git fetch origin` ואז `git push origin origin/main:production`.
- הגדרת Netlify: Production branch = `production`, Branch deploys = `main` בלבד, בלי Deploy Previews.

## כפתור ההורדה

הכפתור הוא קישור ל־`https://github.com/ofeketz99-sketch/Tali/releases/latest`. **המאגר פרטי**, ולכן רק מי שיש לו גישה למאגר יצליח להוריד. כשיהיה קישור ציבורי ישיר למתקין (מאגר/מראה ציבוריים), מחליפים רק את ה־`href` של `a.download-button` ב־`website/index.html`. אסור להטמיע token בקוד האתר.
