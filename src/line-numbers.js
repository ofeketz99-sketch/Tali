// 13.5: מספרי שורות בשולי הדף (הגדרות ← כתיבה ודף). שתי צורות:
//   all  - כל שורה נספרת: גם שורה ריקה, וגם השורות שתמונה חופשית תופסת (הרווח שהטקסט יורד מתחתיו, text-wrap.js)
//   text - רק שורות שיש בהן טקסט
// שורה היא שורה כפי שהיא נראית בדף (פסקה ארוכה שנשברת = כמה שורות), כמו מספור שורות בוורד.
// תצוגה בלבד: הקובץ לא משתנה. בלי import, כדי שאפשר יהיה לבדוק את החלק הטהור (tests/text-wrap.test.mjs).

// מלבנים (getClientRects) ← שורות: מלבנים שחופפים לגובה ברובם הם אותה שורה.
// rects: [{ top, bottom, text }]; text = האם יש בשורה טקסט. מחזיר שורות ממוינות.
export function groupLines(rects) {
  const list = rects.filter((r) => r && r.bottom > r.top).map((r) => ({ top: r.top, bottom: r.bottom, text: !!r.text }))
    .sort((a, b) => a.top - b.top || a.bottom - b.bottom);
  const lines = [];
  for (const r of list) {
    const last = lines[lines.length - 1];
    const overlap = last ? Math.min(last.bottom, r.bottom) - Math.max(last.top, r.top) : 0;
    const small = last ? Math.min(last.bottom - last.top, r.bottom - r.top) : 0;
    if (last && overlap >= small * 0.5) {
      last.top = Math.min(last.top, r.top);
      last.bottom = Math.max(last.bottom, r.bottom);
      last.text = last.text || r.text;
    } else lines.push({ ...r });
  }
  return lines;
}

// שורות "ריקות" שתמונה תופסת: כמה שורות בגובה רגיל נכנסות ברווח (לפחות אחת)
export function spacerLines(top, height, lineHeight) {
  if (!(height > 0) || !(lineHeight > 0)) return [];
  const count = Math.max(1, Math.round(height / lineHeight));
  const step = height / count;
  return Array.from({ length: count }, (_, i) => ({ top: top + i * step, bottom: top + (i + 1) * step, text: false }));
}

// המספור עצמו: מחזיר רק את השורות שמקבלות מספר, עם n
export function numberLines(lines, mode) {
  let n = 0;
  const out = [];
  for (const line of lines) {
    if (mode === 'text' && !line.text) continue;
    out.push({ ...line, n: ++n });
  }
  return out;
}

const TEXT_BLOCKS = 'p, h1, h2, h3, h4, h5, h6, pre';

// השכבה שבשולי הדף. page: #page; editorEl: ה־.ProseMirror; mode() -> off | all | text; active() -> האם יש מסמך
// מוצג בתצוגה המעוצבת; side() -> 'right' | 'left' (צד תחילת הטקסט).
export function createLineNumbers({ page, editorEl, mode, active, side }) {
  const layer = document.createElement('div');
  layer.className = 'line-numbers';
  layer.setAttribute('aria-hidden', 'true');
  layer.hidden = true;
  page.append(layer);
  const pool = [];
  let frame = 0;

  function linesOfBlock(el, range) {
    const text = /\S/.test(el.textContent || '');
    range.selectNodeContents(el);
    const rects = [...range.getClientRects()].filter((r) => r.height > 0 && r.width > 0)
      .map((r) => ({ top: r.top, bottom: r.bottom, text }));
    if (rects.length) return rects;
    // פסקה ריקה: אין מלבן לטקסט, אבל היא שורה
    const r = el.getBoundingClientRect();
    if (!(r.height > 0)) return [];
    const cs = getComputedStyle(el);
    const top = r.top + (parseFloat(cs.paddingTop) || 0);
    const lh = parseFloat(cs.lineHeight) || r.height;
    return [{ top, bottom: Math.min(r.bottom, top + lh), text: false }];
  }

  function draw() {
    frame = 0;
    const m = mode();
    if (m !== 'all' && m !== 'text' || !active() || !editorEl.isConnected || !editorEl.offsetParent) {
      layer.hidden = true;
      return;
    }
    const range = document.createRange();
    const rects = [];
    for (const el of editorEl.querySelectorAll(TEXT_BLOCKS)) {
      // תוכן שאינו נערך (הטמעה של מסמך אחר, נוסחה בשורה נפרדת) אינו שורות של המסמך
      if (el.closest('[contenteditable="false"]')) continue;
      // פסקה בתוך פסקה שכבר נספרה (למשל p בתוך pre) - לא קורה בעורך, אבל ליתר ביטחון
      if (el.parentElement?.closest(TEXT_BLOCKS) && editorEl.contains(el.parentElement.closest(TEXT_BLOCKS))) continue;
      rects.push(...linesOfBlock(el, range));
    }
    let lines = groupLines(rects);
    if (m === 'all') {
      const lh = parseFloat(getComputedStyle(editorEl).lineHeight) || 28;
      const extra = [];
      for (const sp of editorEl.querySelectorAll(':scope > .tali-wrap-spacer')) {
        const r = sp.getBoundingClientRect();
        extra.push(...spacerLines(r.top, r.height, lh));
      }
      if (extra.length) lines = [...lines, ...extra].sort((a, b) => a.top - b.top);
    }
    const numbered = numberLines(lines, m);
    const top = page.getBoundingClientRect().top;
    layer.dataset.side = side();
    layer.hidden = false;
    while (pool.length < numbered.length) {
      const s = document.createElement('span');
      s.className = 'ln';
      layer.append(s);
      pool.push(s);
    }
    numbered.forEach((line, i) => {
      const s = pool[i];
      const label = String(line.n);
      if (s.textContent !== label) s.textContent = label;
      const y = Math.round((line.top - top) * 10) / 10 + 'px';
      const h = Math.round((line.bottom - line.top) * 10) / 10 + 'px';
      if (s.style.top !== y) s.style.top = y;
      if (s.style.height !== h) s.style.height = h;
      s.classList.toggle('blank', !line.text);
    });
    // מספרים עודפים (המסמך התקצר, או מסמך קצר יותר) יורדים מהדף. עד 13.6 הם סומנו hidden, אבל display: flex של
    // .ln גבר על זה, והם נשארו מתחת לסוף הטקסט
    while (pool.length > numbered.length) pool.pop().remove();
  }

  const schedule = () => { if (!frame) frame = requestAnimationFrame(draw); };
  new ResizeObserver(schedule).observe(editorEl);
  window.addEventListener('resize', schedule);
  return { schedule };
}
