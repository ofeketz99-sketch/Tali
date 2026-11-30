// קבצי JSON של Tali (settings.json, .tali.json): קריאה וכתיבה שלא מאבדות נתונים (13.0).
// עד 12.9 קובץ שלא נקרא (קטוע, נעול) נחשב ריק, והשמירה הבאה דרסה אותו.
// כאן: קובץ חסר הוא ריק; קובץ פגום נשמר כעותק לידו לפני שכותבים מעליו; קובץ נעול הוא שגיאה, ולא נכתב.
const defaultFs = require('fs/promises');
const path = require('path');
const { writeWithBackup, recoverInterruptedSave } = require('./safe-write');

const LOCKED = new Set(['EBUSY', 'EPERM', 'EACCES', 'EAGAIN']);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const isObject = (x) => !!x && typeof x === 'object' && !Array.isArray(x);

async function readText(fs, file, retries, delay) {
  for (let i = 0; ; i++) {
    try { return await fs.readFile(file, 'utf8'); }
    catch (err) {
      if (err.code === 'ENOENT') return null;
      if (i >= retries || !LOCKED.has(err.code)) throw err;
      await wait(delay);
    }
  }
}

// "שם.damaged-<זמן>": התוכן המקורי, מילה במילה. אותו תוכן נשמר פעם אחת.
async function keepDamaged(fs, file, text, now) {
  const dir = path.dirname(file), prefix = path.basename(file) + '.damaged-';
  const name = prefix.startsWith('.') ? prefix : '.' + prefix; // נקודה בהתחלה: העץ, האינדקס וה־watch מדלגים עליו
  for (const f of await fs.readdir(dir)) {
    if (f.startsWith(name) && await fs.readFile(path.join(dir, f), 'utf8').catch(() => null) === text) return path.join(dir, f);
  }
  const stamp = new Date(now()).toISOString().replace(/[:.]/g, '-');
  for (let i = 0; ; i++) {
    const copy = path.join(dir, name + stamp + (i ? '-' + i : ''));
    try { await fs.writeFile(copy, text, { encoding: 'utf8', flag: 'wx' }); return copy; }
    catch (err) { if (err.code !== 'EEXIST') throw err; }
  }
}

function createJsonFile(getFile, { fs = defaultFs, retries = 4, delay = 120, now = Date.now, onDamaged = () => {} } = {}) {
  const told = new Set(); // הודעה אחת לכל עותק
  let queue = Promise.resolve(); // פעולה אחת בכל רגע, כדי ששתי שמירות קרובות לא ידרסו זו את זו
  const inTurn = (fn) => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
  };

  async function readNow(file) {
    await recoverInterruptedSave(file).catch(() => false);
    const text = await readText(fs, file, retries, delay);
    if (text == null) return {};
    const body = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
    try {
      const data = JSON.parse(body);
      if (isObject(data)) return data;
    } catch { /* פגום */ }
    const copy = await keepDamaged(fs, file, text, now);
    if (!told.has(copy)) { told.add(copy); onDamaged(copy); } // אם ההעתקה נכשלת, השגיאה עולה וגם הכתיבה נעצרת
    return {};
  }

  // הנתיב נקבע ברגע הקריאה, ולא בתורו: החלפת כספת באמצע לא מפנה כתיבה לכספת אחרת
  const read = () => { const file = getFile(); return inTurn(() => readNow(file)); };
  const write = (data, indent) => {
    const file = getFile();
    return inTurn(async () => {
      await readNow(file); // מוודא שמה שעומד להידרס נקרא, או שהועתק הצידה
      await writeWithBackup(file, JSON.stringify(data ?? {}, null, indent) + (indent ? '\n' : ''));
    });
  };
  const update = (change) => {
    const file = getFile();
    return inTurn(async () => {
      const data = await readNow(file);
      const next = change(data) || data;
      await writeWithBackup(file, JSON.stringify(next));
      return next;
    });
  };
  return { read, write, update };
}

module.exports = { createJsonFile };
