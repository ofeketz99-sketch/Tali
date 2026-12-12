// 13.5: "הטקסט ממשיך מתחת לתמונה". תמונה חופשית (ולפי ההגדרה גם תיבת טקסט) תופסת שורות: גוש טקסט
// שהיה נופל מאחוריה יורד אל מתחתיה, כמו "מעל ומתחת לטקסט" בוורד. פונקציה טהורה (עם בדיקות), בלי DOM:
// renderer.js מודד את הגושים, page-overlay.js מודד את הישויות, ו־wrap-spacers.js מצייר את הרווח בעורך.
//
// blocks: הגושים העליונים של המסמך לפי הסדר, בקואורדינטות המסך:
//   { pos, n, h, left, right, c, e }
//   n: הראש הטבעי של הגוש, בלי הרווח שלפניו (אבל עם הרווחים של הגושים שלפניו, כפי שהם עכשיו)
//   h: הגובה, left/right: הרוחב, e: כמה הגוש מוזז עכשיו (top - n),
//   c: מה שרווח מוסיף בכל מקרה (המרווחים של שני הגושים כבר לא מתמזגים): min(margin-bottom הקודם, margin-top)
// items: { id, anchor (אינדקס ב־blocks, או -1 = מיקום קבוע בדף), dy (מראש הגוש הטבעי), top (כשאין עוגן), h, left, right }
// gap: רווח בין התמונה לטקסט שמתחתיה.
// מחזיר { spacers: [{ pos, h }], tops: { id: top } } (tops: הראש המוצג של כל ישות; לישות מעוגנת הוא יכול לרדת
// מתחת לגוש שלה, ראו למטה).
export function computeWrap({ blocks = [], items = [], gap = 8 }) {
  const placed = [];
  const tops = {};
  const spacers = [];
  for (const it of items) if (!(it.anchor >= 0)) { placed.push({ ...it }); tops[it.id] = it.top; }
  let shift = 0;
  const across = (b, it) => it.right > b.left + 1 && it.left < b.right - 1;
  blocks.forEach((b, i) => {
    const n = b.n + shift;
    const here = items.filter((it) => it.anchor === i).map((it) => ({ ...it, top: n + it.dy }));
    let t = n;
    // כמה סבבים: אחרי שגוש ירד מתחת לתמונה אחת הוא יכול ליפול מאחורי אחרת
    for (let round = 0; round < 40; round++) {
      let changed = false;
      for (const it of [...placed, ...here]) {
        if (!across(b, it) || !(it.h > 0)) continue;
        // פיקסל של סבולת: שורה שרק נוגעת בקצה התמונה לא זזה
        if (t < it.top + it.h - 1 && t + b.h > it.top + 1) {
          // התמונה מעוגנת לגוש הזה ונמצאת בחצי התחתון שלו: התמונה יורדת אל מתחת לגוש (כמו בוורד: הטקסט
          // של הפסקה שאליה היא מעוגנת נשאר מעליה). אחרת הגוש יורד אל מתחת לתמונה.
          if (here.includes(it) && it.top - t > b.h / 2) it.top = t + b.h + gap;
          else t = it.top + it.h + gap;
          changed = true;
        }
      }
      if (!changed) break;
    }
    for (const it of here) { placed.push(it); tops[it.id] = it.top; }
    const c = Math.max(0, b.c || 0);
    let e = 0;
    if (t > n + 0.5) {
      e = Math.max(t - n, c);
      spacers.push({ pos: b.pos, h: Math.round((e - c) * 10) / 10 });
    }
    shift += e - (b.e || 0);
  });
  return { spacers, tops };
}

// האם שתי רשימות רווחים זהות (כדי לא לצייר מחדש, ולא להיכנס ללולאה של מדידה וציור)
export function sameSpacers(a = [], b = []) {
  if (a.length !== b.length) return false;
  return a.every((s, i) => s.pos === b[i].pos && Math.abs(s.h - b[i].h) < 0.75);
}
