// Free-positioned page annotations. SVG vectors and movable text boxes are stored in
// the Markdown trailer managed by overlay-data.js. Never draw over the user's actual text.
//
// Drawing session (6.9, modelled on Excalidraw and tldraw):
// - Tools: select, pen, line, arrow, rectangle, ellipse, eraser. Letters V P L A R O E.
// - Every shape tool takes either a drag, or two clicks (anchor, then the end / the opposite corner,
//   with a live preview between them). Shift: 45° / square / circle. Alt: a box grows from its centre.
//   Esc cancels a shape that is waiting for its second click.
// - After a shape the tool returns to "select" with the shape selected, so it can be edited at once:
//   corner handles resize (Shift keeps the ratio), the ends of a line or arrow move on their own.
// - The pen keeps raw points; when a stroke ends they are simplified (RDP) and drawn as a
//   perfect-freehand outline (stroke-smoothing.js). While drawing only the active stroke is redrawn.
// - "Finish" (or Esc, or a click outside the page) ends the session and returns to writing.
import { icon } from './icons.js';
import { cleanOverlayObjects, groupedSelection, mergeShapes, splitDrawing } from './overlay-data.js';
import { freehandSvgPath, smoothSvgStroke, simplifyStroke } from './stroke-smoothing.js';
import { dragShape, bboxOf, bboxOfMany, resizeBox, fitToBox, moveLineEnd, eraseFromStroke } from './overlay-geometry.js';
import { cleanFormat, visibleRatio } from './image-format.js';
import { renderPicture, pictureToolbar, closeMenus } from './image-format-ui.js';
import { computeWrap } from './text-wrap.js';

const NS = 'http://www.w3.org/2000/svg';
const shapeKinds = ['pen', 'line', 'arrow', 'rect', 'ellipse', 'drawing']; // 11.6: drawing = שרטוט ממוזג (ישות אחת)
const drawTools = ['pen', 'line', 'arrow', 'rect', 'ellipse', 'fill', 'eraser'];
// [tool, label, icon, key (e.code)]
const tools = [
  ['select', 'בחירה ועריכה', 'pointer', 'KeyV', 'V'],
  ['pen', 'עט', 'pen', 'KeyP', 'P'],
  ['line', 'קו', 'line', 'KeyL', 'L'],
  ['arrow', 'חץ', 'arrow', 'KeyA', 'A'],
  ['rect', 'מלבן', 'rect', 'KeyR', 'R'],
  ['ellipse', 'אליפסה', 'ellipse', 'KeyO', 'O'],
  ['fill', 'דלי מילוי', 'fill', 'KeyF', 'F'],
  ['eraser', 'מחק', 'eraser', 'KeyE', 'E'],
];
const HINTS = {
  select: 'לחיצה בוחרת · Shift+לחיצה או גרירה על מקום ריק: בחירה מרובה · Ctrl+D שכפול · Ctrl+G מיזוג',
  many: 'כמה נבחרו: גרירה מזיזה את כולם · Ctrl+G ממזג לישות אחת (קבוע) · Ctrl+D משכפל · Delete מוחק',
  merged: 'שרטוט ממוזג: ישות אחת · לחיצה כפולה פותחת לעריכת החלקים · Ctrl+Shift+G מפרק',
  pen: 'ציור חופשי. הקו מוחלק כשמרימים את העט',
  line: 'לחיצה ועוד לחיצה, או גרירה · Shift: זווית של 45°',
  arrow: 'לחיצה ועוד לחיצה, או גרירה · Shift: זווית של 45°',
  rect: 'לחיצה ועוד לחיצה, או גרירה · Shift: ריבוע · Alt: מהמרכז',
  ellipse: 'לחיצה ועוד לחיצה, או גרירה · Shift: עיגול · Alt: מהמרכז',
  fill: 'דלי מילוי: לוחצים על מלבן, אליפסה או לולאה סגורה קיימת · הצבע והשקיפות נפרדים מצבע הקו',
  eraser: 'גרירה על קו מוחקת אותו',
  eraserPart: 'מחק חלקי: גרירה מוחקת רק את החלק של הקו שנגעת בו',
  editing: 'עריכת שרטוט ממוזג: בוחרים ומשנים חלקים, ומה שמציירים עכשיו מצטרף אליו · Esc או "סיום עריכה" ממזגים בחזרה',
  pending: 'לחיצה נוספת קובעת את הסוף · Esc ביטול',
};
// עט אחד מחזיק עד 2500 נקודות ו־200 משיכות (overlay-data.js). לפני הגבול ממשיכים בישות חדשה
// באותה קבוצה, כך שהציור לא נעצר באמצע ועדיין נבחר ונגרר כיחידה אחת.
const PEN_POINTS = 2400, PEN_STROKES = 190;
const QUICK_COLORS = ['#2a2d33', '#4b80bd', '#d0453f', '#3f9b5a', '#e0a526'];
const WEIGHTS = [[1.5, 'דק'], [3, 'בינוני'], [6, 'עבה']];
const CLICK_SLOP = 5; // פחות מזה בין לחיצה לשחרור: "לחיצה" ולא גרירה, והצורה מחכה ללחיצה השנייה

// מרחק מנקודה לקטע
const segmentDistance = (px, py, ax, ay, bx, by) => {
  const dx = bx - ax, dy = by - ay;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
};
// האם הנקודה (x, y) קרובה לקו שעובר דרך הנקודות pts
const nearPolyline = (pts, x, y, reach) => pts.length === 1
  ? Math.hypot(x - pts[0][0], y - pts[0][1]) <= reach
  : pts.some((pt, i) => i > 0 && segmentDistance(x, y, pts[i - 1][0], pts[i - 1][1], pt[0], pt[1]) <= reach);
const makeId = () => Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 9);
const groupId = () => makeId().replace(/[^a-z0-9_-]/gi, '');
const limit = (number, min, max) => Math.max(min, Math.min(max, number));
const r1 = (n) => Math.round(n * 10) / 10;
const svgEl = (name, attrs = {}) => {
  const element = document.createElementNS(NS, name);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
  return element;
};
const strokesOf = (object) => object.strokes || (object.points ? [object.points] : []);
// דלי על עט ממלא רק לולאה שהמשתמש סגר (או כמעט סגר), ולא כל קשקוש פתוח.
const closedStrokePath = (points, weight = 3) => {
  if (!Array.isArray(points) || points.length < 3) return '';
  const a = points[0], b = points[points.length - 1];
  if (Math.hypot(a[0] - b[0], a[1] - b[1]) > Math.max(18, weight * 6)) return '';
  return `M${points.map(([x, y]) => `${r1(x)} ${r1(y)}`).join(' L')} Z`;
};

// resolveImage(object) -> list of URLs to try for a free image (7.8); onReturnImage(object) puts it back into the text.
// onTextClick(clientX, clientY): a plain click on the text in the select tool returns to writing at that point (8.3).
// 11.6: onConvertToImage({ svg, x, y, w, h, vector }) -> Promise<{ ref, src } | null>: שומר את השרטוטים שנבחרו כתמונה.
// onEditImage(object): 'עריכת הציור' בתמונה חופשית (ציור שמור); isDrawingImage(object): האם להציג את הכפתור.
// 11.8: anchors (renderer.js, optional; TALI Mobile has none): ties every item to the text block above it.
//   blockAt(clientY) -> { pos, top } | null, topOf(pos) -> clientTop | null, keyOf(pos) -> { t, n } | null, find(t, n) -> pos | null
// 13.5: wrap (renderer.js, optional): { mode() -> 'push' | 'over', gap() -> px }. 'push' = free images take up lines:
//   text that would fall behind an image moves below it (text-wrap.js). Needs anchors.measure / setSpacers / naturalTop.
export function createPageOverlay({ page, onChange, resolveImage, onReturnImage, onTextClick, onConvertToImage, onEditImage, isDrawingImage, anchors = null, wrap = null }) {
  let objects = [], mode = null, session = false, enabled = false, drawing = null;
  // 8.3: בחירה מרובה. selection מחזיק מזהים; selected (לתאימות לקוד הקיים) הוא הראשון שבהם, או null.
  let selection = new Set();
  let selected = null;
  const setSelection = (ids) => {
    selection = new Set((ids || []).filter(Boolean));
    selected = selection.size ? [...selection][0] : null;
  };
  const isSelected = (id) => selection.has(id);
  const naturalSizes = new Map(); // 11.6: src -> { w, h } של תמונה חופשית שנטענה
  let marquee = null; // 8.3: מלבן בחירה בגרירה על מקום ריק
  let clip = null; // 8.3: העתקה והדבקה של שרטוטים בתוך הדף (Ctrl+C / Ctrl+V בזמן סשן)
  // 11.6: שרטוט ממוזג שנפתח לעריכה (לחיצה כפולה): המזהים של החלקים, שחוזרים להיות ישות אחת ביציאה
  let editing = null;
  // 11.6: המחק: 'whole' מוחק משיכה או צורה שלמה, 'part' רק את החלק של המשיכה שנגעו בו
  let eraseMode = 'whole';
  try { if (localStorage.getItem('tali:page-eraser') === 'part') eraseMode = 'part'; } catch { /* Storage can be disabled. */ }
  let color = '#4b80bd', weight = 3, dash = false;
  let fillColor = '#4b80bd', fillOpacity = .25; // לדלי בלבד; ציור חדש תמיד מתחיל ללא מילוי
  try {
    const savedColor = localStorage.getItem('tali:page-fill-color');
    const savedOpacityText = localStorage.getItem('tali:page-fill-opacity');
    const savedOpacity = savedOpacityText == null ? NaN : Number(savedOpacityText);
    if (/^#[0-9a-f]{6}$/i.test(savedColor || '')) fillColor = savedColor;
    if (Number.isFinite(savedOpacity) && savedOpacity >= 0 && savedOpacity <= 1) fillOpacity = savedOpacity;
  } catch { /* Nonessential preference. */ }
  const lastToolKey = 'tali:last-page-drawing-tool';
  let lastTool = 'pen';
  try {
    const saved = localStorage.getItem(lastToolKey);
    if (shapeKinds.includes(saved)) lastTool = saved;
  } catch { /* Storage can be disabled. */ }
  let sessionPen = null; // Consecutive freehand strokes are stored in one entity.
  const root = document.createElement('div');
  root.className = 'tali-page-overlay';
  root.hidden = true;
  const svg = svgEl('svg', { 'aria-label': 'שרטוטים על הדף' });
  const defs = svgEl('defs');
  const shapes = svgEl('g');
  const handles = svgEl('g', { class: 'tali-overlay-handles' });
  svg.append(defs, shapes, handles);
  const boxes = document.createElement('div');
  boxes.className = 'tali-overlay-boxes';
  root.append(svg, boxes);
  page.append(root);

  const toolbar = document.createElement('div');
  toolbar.className = 'tali-overlay-toolbar';
  toolbar.hidden = true;
  toolbar.dir = 'rtl';
  toolbar.setAttribute('role', 'toolbar');
  toolbar.setAttribute('aria-label', 'כלי שרטוט ותיבות טקסט');
  toolbar.tabIndex = -1;
  const hint = document.createElement('div');
  hint.className = 'tali-overlay-hint';
  hint.setAttribute('aria-live', 'polite');
  toolbar.append(hint);
  document.body.append(toolbar);

  // ===== ביטול וחזרה לשרטוטים (Ctrl+Z / Ctrl+Y) =====
  // תמונת מצב לפני כל שינוי. הקלדה בתיבת טקסט והזזה בחצים מתאחדות לצעד אחד כל עוד הן ברצף.
  let undoStack = [], redoStack = [], snapshot = '[]', typingUntil = 0;
  let undoButton = null, redoButton = null;
  function updateHistoryButtons() {
    if (undoButton) undoButton.disabled = !undoStack.length;
    if (redoButton) redoButton.disabled = !redoStack.length;
  }
  const resetHistory = () => { undoStack = []; redoStack = []; snapshot = JSON.stringify(objects); updateHistoryButtons(); };
  const notify = ({ typing = false } = {}) => {
    if (!enabled) return;
    reanchorChanged(); // 11.8
    if (wrapping) scheduleRelayout(); // 13.5: תמונה שזזה או שינתה גודל מזיזה את הטקסט שמתחתיה
    const now = JSON.stringify(objects);
    if (now !== snapshot) {
      const merge = typing && Date.now() < typingUntil;
      if (!merge) { undoStack.push(snapshot); if (undoStack.length > 200) undoStack.shift(); }
      redoStack = [];
      snapshot = now;
      typingUntil = typing ? Date.now() + 1200 : 0;
    }
    updateHistoryButtons();
    onChange();
  };
  function restore(from, to) {
    if (!from.length) return false;
    to.push(snapshot);
    snapshot = from.pop();
    objects = JSON.parse(snapshot);
    sessionPen = null; drawing = null; typingUntil = 0;
    if (editing) {
      editing.ids = new Set([...editing.ids].filter((id) => objects.some((o) => o.id === id)));
      if (!editing.ids.size) editing = null;
    }
    setSelection([...selection].filter((id) => objects.some((item) => item.id === id)));
    scheduleRelayout(); // 11.8: העוגנים שבתמונת המצב
    render(); updateHistoryButtons(); onChange();
    return true;
  }
  const undo = () => restore(undoStack, redoStack);
  const redo = () => restore(redoStack, undoStack);

  // כל הישויות שנבחרו, כולל שאר חברי הקבוצה של כל אחת
  const selectedObjects = () => {
    const out = new Set();
    for (const id of selection) for (const o of groupedSelection(objects, id)) out.add(o);
    return objects.filter((o) => out.has(o));
  };
  const selectedShapes = () => selectedObjects().filter((o) => shapeKinds.includes(o.kind));
  // מסגרת של ישות על הדף, לכל סוג (שרטוט, תיבה, תמונה)
  const boundsOf = (o) => (shapeKinds.includes(o.kind) ? bboxOf(o) : { x: o.x, y: o.y, w: o.width || 0, h: o.height || 0 });

  // ===== הסרגל =====
  const group = (cls = '') => {
    const g = document.createElement('div');
    g.className = 'tali-overlay-group ' + cls;
    toolbar.append(g);
    return g;
  };
  const addButton = (parent, { label, iconName, html, tool, action, cls = '' }) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'tali-overlay-tool ' + cls;
    button.dataset.tip = label;
    button.setAttribute('aria-label', label.replace(/\s*\(.*\)$/, ''));
    button.innerHTML = html || icon(iconName, 18);
    if (tool) button.dataset.tool = tool;
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', action);
    parent.append(button);
    return button;
  };

  // סיום: כפתור ברור, ולא X קטן
  const doneGroup = group('tali-overlay-done-group');
  addButton(doneGroup, { label: 'סיום וחזרה לכתיבה (Esc)', html: `${icon('check', 16)}<span>סיום</span>`, cls: 'tali-overlay-done', action: () => endSession() });

  const toolGroup = group();
  for (const [kind, name, ic, , letter] of tools) {
    addButton(toolGroup, { label: `${name} (${letter})`, iconName: ic, tool: kind, action: () => setMode(kind) });
  }

  // מאפייני קו: צבע, עובי וקו מקווקו. מילוי הוא כלי עצמאי ולא ברירת מחדל לציור חדש.
  const styleGroup = group('tali-overlay-style');
  const swatches = document.createElement('span');
  swatches.className = 'tali-overlay-swatches';
  for (const c of QUICK_COLORS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tali-overlay-swatch';
    b.dataset.color = c;
    b.style.setProperty('--swatch', c);
    b.setAttribute('aria-label', 'צבע ' + c);
    b.addEventListener('mousedown', (event) => event.preventDefault());
    b.addEventListener('click', () => applyStyle({ color: c }));
    swatches.append(b);
  }
  // 8.3: טבעת צבעונית עם הצבע הנוכחי באמצע; ה־input של הדפדפן שקוף מעליה (ראו styles.css)
  const pickerWrap = document.createElement('label');
  pickerWrap.className = 'tali-overlay-picker';
  pickerWrap.dataset.tip = 'צבע אחר';
  const picker = document.createElement('input');
  picker.type = 'color';
  picker.value = color;
  picker.setAttribute('aria-label', 'צבע אחר');
  picker.addEventListener('input', () => applyStyle({ color: picker.value }));
  pickerWrap.append(picker);
  swatches.append(pickerWrap);
  styleGroup.append(swatches);
  const weightGroup = document.createElement('span');
  weightGroup.className = 'tali-overlay-weights';
  for (const [w, name] of WEIGHTS) {
    const b = addButton(weightGroup, {
      label: 'עובי ' + name, html: `<span class="tali-overlay-weight-line" style="--w:${w}px"></span>`,
      action: () => applyStyle({ weight: w }),
    });
    b.dataset.weight = String(w);
  }
  styleGroup.append(weightGroup);
  const dashButton = addButton(styleGroup, { label: 'קו מקווקו', iconName: 'dashed', action: () => applyStyle({ dash: !dash }) });

  // 12.1: אפשרויות הדלי מופיעות רק כשהדלי הוא הכלי הפעיל. 0% מסיר מילוי בלחיצה.
  const fillGroup = group('tali-overlay-fill');
  const fillSwatches = document.createElement('span');
  fillSwatches.className = 'tali-overlay-swatches';
  for (const c of QUICK_COLORS) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'tali-overlay-swatch'; b.dataset.fillColor = c;
    b.style.setProperty('--swatch', c); b.setAttribute('aria-label', 'צבע מילוי ' + c);
    b.addEventListener('mousedown', (event) => event.preventDefault());
    b.addEventListener('click', () => setFillOptions({ color: c }));
    fillSwatches.append(b);
  }
  const fillPickerWrap = document.createElement('label');
  fillPickerWrap.className = 'tali-overlay-picker'; fillPickerWrap.dataset.tip = 'צבע מילוי אחר';
  const fillPicker = document.createElement('input');
  fillPicker.type = 'color'; fillPicker.value = fillColor; fillPicker.setAttribute('aria-label', 'צבע מילוי אחר');
  fillPicker.addEventListener('input', () => setFillOptions({ color: fillPicker.value }));
  fillPickerWrap.append(fillPicker); fillSwatches.append(fillPickerWrap);
  const fillRange = document.createElement('input');
  fillRange.className = 'tali-fill-opacity'; fillRange.type = 'range'; fillRange.min = '0'; fillRange.max = '100'; fillRange.step = '5'; fillRange.value = String(Math.round(fillOpacity * 100));
  fillRange.setAttribute('aria-label', 'אטימות המילוי (Opacity)');
  const fillPercent = document.createElement('span');
  fillPercent.className = 'tali-fill-percent';
  fillGroup.append(fillSwatches, fillRange, fillPercent);
  fillRange.addEventListener('input', () => setFillOptions({ opacity: Number(fillRange.value) / 100 }));

  // 11.6: המחק: משיכה שלמה, או רק החלק שנוגעים בו
  const eraserGroup = group();
  for (const [value, label, ic] of [['whole', 'מחיקת קו שלם', 'eraser'], ['part', 'מחק חלקי (רק מה שנוגעים בו)', 'cut']]) {
    const b = addButton(eraserGroup, { label, iconName: ic, action: () => {
      eraseMode = value;
      try { localStorage.setItem('tali:page-eraser', value); } catch { /* Nonessential preference. */ }
      updateToolbar();
    } });
    b.dataset.erase = value;
  }

  // 11.6: עריכת שרטוט ממוזג: כפתור יציאה ברור
  const editingGroup = group('tali-overlay-done-group');
  addButton(editingGroup, { label: 'סיום עריכת השרטוט הממוזג (Esc)', html: `${icon('mergeFixed', 16)}<span>סיום עריכה</span>`, cls: 'tali-overlay-done', action: () => { exitDrawing(); updateToolbar(); } });

  const editGroup = group();
  addButton(editGroup, { label: 'שכפול (Ctrl+D, או Alt+גרירה)', iconName: 'copy', action: () => duplicateSelection() });
  // 8.3 → 11.6: כמה שרטוטים שנבחרו (Shift+לחיצה או גרירת מלבן בחירה) הופכים לישות אחת קבועה, ובחזרה
  const mergeButton = addButton(editGroup, { label: 'מיזוג לישות אחת (Ctrl+G)', iconName: 'mergeFixed', action: () => mergeSelection() });
  const splitButton = addButton(editGroup, { label: 'פירוק לצורות נפרדות (Ctrl+Shift+G)', iconName: 'ungroup', action: () => ungroupSelection() });
  const openButton = addButton(editGroup, { label: 'עריכת החלקים של השרטוט (לחיצה כפולה)', iconName: 'editDrawing', action: () => { const d = selectedShapes()[0]; if (d) enterDrawing(d.id); } });
  // 11.8: צמוד לטקסט (ברירת מחדל) או מיקום קבוע בדף
  const pinButton = addButton(editGroup, { label: 'צמוד לטקסט: זז עם הפסקה שמעליו (לחיצה: מיקום קבוע בדף)', iconName: 'pin', action: () => togglePinned() });
  const toImageButton = addButton(editGroup, { label: 'המרה לתמונה (נשמרת כקובץ PNG; אפשר לחזור לעריכה)', iconName: 'toImage', action: () => convertSelection() });
  addButton(editGroup, { label: 'הבאה לחזית', iconName: 'toFront', action: () => reorderSelection(1) });
  addButton(editGroup, { label: 'שליחה לרקע', iconName: 'toBack', action: () => reorderSelection(-1) });
  addButton(editGroup, { label: 'מחיקה (Delete)', iconName: 'trash', action: () => deleteSelection() });

  const historyGroup = group();
  undoButton = addButton(historyGroup, { label: 'ביטול (Ctrl+Z)', iconName: 'undo', action: undo });
  redoButton = addButton(historyGroup, { label: 'חזרה (Ctrl+Y)', iconName: 'redo', action: redo });
  updateHistoryButtons();

  // 7.7: הדף מתארך לבד בשביל הציור, בלי Enter. גובה מינימלי = התחתית של הטקסט או של השרטוט הנמוך ביותר
  // (או של המשיכה שמציירים עכשיו), ועוד רווח ריק (מ־8.2: תמיד 600px לפחות, ראו למטה). רק min-height של התצוגה:
  // הקובץ לא משתנה, והשרטוטים נשמרים בפיקסלים כמו קודם. בלי שרטוטים ובלי ציור: ה־CSS הרגיל (1050px).
  const BASE_PAGE_HEIGHT = 1050;
  let liveBottom = 0;

  // ===== 8.4: קנה מידה לפי רוחב הדף =====
  // הקואורדינטות נשמרות ביחס לרוחב דף קבוע (refWidth, נשמר בקובץ כ־pageWidth). כשהדף צר או רחב ממנו
  // (חלון לעומת מסך מלא, לוח ההקשר פתוח, פיצול) כל השכבה מוקטנת או מוגדלת יחד (transform: scale),
  // כך שהשרטוטים שומרים על פרופורציות ועל המקום שלהם ביחס לדף, ולא בורחים מהצד. עד 8.3 הם נשארו
  // בפיקסלים קבועים, ובחלון צר יצאו מהדף.
  let refWidth = 0;
  let scale = 1;
  const cssPageWidth = () => {
    const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--page-width'));
    return Number.isFinite(v) && v >= 200 ? Math.round(v) : 820;
  };
  function applyScale() {
    if (!refWidth) refWidth = cssPageWidth();
    const w = page.clientWidth;
    const next = w > 0 ? w / refWidth : 1;
    if (Math.abs(next - scale) > 0.0005 || !root.style.width) {
      scale = next;
      root.style.width = refWidth + 'px';
      root.style.transform = Math.abs(scale - 1) < 0.0005 ? '' : `scale(${scale})`;
    }
    const h = Math.ceil(page.clientHeight / scale);
    if (root.style.height !== h + 'px') root.style.height = h + 'px';
  }
  const PW = () => refWidth || cssPageWidth(); // רוחב הדף בקואורדינטות השכבה
  const PH = () => page.offsetHeight / scale;   // גובה הדף בקואורדינטות השכבה
  new ResizeObserver(() => { if (enabled) { fitPage(); scheduleLinks(); scheduleRelayout(); } }).observe(page);
  function fitPage() {
    applyScale();
    // 8.4: הישויות בקואורדינטות השכבה; הגובה על המסך = כפול קנה המידה
    let bottom = liveBottom * scale;
    for (const o of objects) {
      try {
        const b = o.kind === 'textbox' || o.kind === 'comment' || o.kind === 'image' ? { y: o.y || 0, h: o.height || 0 } : bboxOf(o);
        bottom = Math.max(bottom, (b.y + b.h) * scale);
      } catch { /* ישות לא מוכרת */ }
    }
    // 8.2: ברגע שיש על הדף ישות כלשהי (או בזמן ציור), תמיד יש מתחת לנמוך מבין הטקסט והישויות
    // לפחות 600px או 60% מגובה החלון, כך שאפשר לגלול עוד שורות למטה ולהניח שם דברים. בלי ישויות: כמו קודם.
    if (enabled && (session || objects.length)) {
      const last = page.querySelector('.ProseMirror')?.lastElementChild;
      if (last) bottom = Math.max(bottom, last.getBoundingClientRect().bottom - page.getBoundingClientRect().top);
    }
    const wanted = Math.ceil(bottom + Math.max(600, Math.round(window.innerHeight * 0.6)));
    const next = enabled && wanted > BASE_PAGE_HEIGHT && (session || objects.length) ? wanted + 'px' : '';
    if (page.style.minHeight !== next) page.style.minHeight = next;
  }
  // 8.2: כשהטקסט גדל או קטן (הקלדה, פתיחת מסמך) הרווח מתחת מתעדכן. גובה הטקסט לא תלוי ב־min-height של הדף,
  // ולכן אין כאן לולאה.
  const editorEl = page.querySelector('.ProseMirror');
  if (editorEl) new ResizeObserver(() => { if (enabled && objects.length) { fitPage(); scheduleLinks(); scheduleRelayout(); } }).observe(editorEl);

  // ===== 11.8: צמוד לטקסט =====
  // עד 11.7 המיקום היה רק בפיקסלים של השכבה, שמשתנה עם רוחב הדף (scale), בעוד שהטקסט לא משתנה. לכן בחלון
  // צר או רחב השרטוט זז ביחס לטקסט, ו־Enter מעליו לא הזיז אותו. עכשיו כל ישות (חוץ מהערת שוליים, שמעוגנת
  // לציטוט) קשורה לגוש הטקסט שמעליה: anchor = { t, n, dy } בקובץ (תחילת הטקסט של הגוש, מספר ההופעה, והמרחק
  // בפיקסלים של המסך מראש הגוש), ובזמן העבודה מיקום הגוש במסמך (anchorPos), שעובר עם כל עריכה (mapAnchors).
  // relayout מחשב מחדש את y מהגוש. fixed: true = מיקום קבוע בדף, כמו קודם ("צמוד לטקסט" כבוי).
  const anchorPos = new WeakMap(); // ישות -> מיקום הגוש במסמך
  const laidY = new WeakMap();     // ישות -> y אחרי העיגון או הסידור האחרון (שינוי אחר = המשתמש הזיז)
  const anchorable = (o) => !!anchors && o.kind !== 'comment' && !o.fixed;
  // 13.5: תמונה שהטקסט ממשיך מתחתיה. textWrap בתמונה עצמה גובר על ההגדרה הכללית.
  const wrapping = !!(anchors?.measure && anchors?.setSpacers && wrap);
  const wraps = (o) => wrapping && o.kind === 'image' && (o.textWrap || wrap.mode()) === 'push';
  let pointerDown = false, relayoutWaiting = false, relayoutFrame = 0;
  window.addEventListener('pointerdown', () => { pointerDown = true; }, true);
  window.addEventListener('pointerup', () => { pointerDown = false; if (relayoutWaiting) scheduleRelayout(); }, true);
  window.addEventListener('pointercancel', () => { pointerDown = false; }, true);
  window.addEventListener('resize', () => scheduleRelayout());
  // natural: למדוד מהמקום הטבעי של הגוש גם כשהתמונה לא דוחפת טקסט (במעבר בין המצבים, 13.5: אחרי המעבר הרווח
  // שהיה בגללה נעלם, והגוש חוזר למקומו הטבעי)
  function anchorObject(o, { natural = null } = {}) {
    if (!anchorable(o)) { anchorPos.delete(o); if (!anchors || o.fixed) delete o.anchor; return; }
    const top = page.getBoundingClientRect().top;
    let b;
    try { b = boundsOf(o); } catch { return; }
    const hit = anchors.blockAt(top + b.y * scale);
    if (!hit) return;
    const key = anchors.keyOf(hit.pos) || { t: '', n: 0 };
    anchorPos.set(o, hit.pos);
    // 13.5: תמונה שהטקסט עוקף נמדדת מהמקום הטבעי של הגוש (בלי הרווח שלפניו), כי הרווח הזה קיים בגללה.
    // הגוש עצמו נבחר לפי מה שרואים (blockAt), כדי ששורה שכבר ירדה מתחת לתמונה תישאר שם אחרי הזזה קטנה.
    const base = (natural ?? wraps(o)) && anchors.naturalTop ? (anchors.naturalTop(hit.pos) ?? hit.top) : hit.top;
    o.anchor = { t: key.t, n: key.n, dy: r1(top + o.y * scale - base) };
    laidY.set(o, o.y);
  }
  function resolveAnchor(o) {
    const known = anchorPos.get(o);
    if (known != null && anchors.topOf(known) != null) return known;
    const found = o.anchor ? anchors.find(o.anchor.t, o.anchor.n) : null;
    if (found != null) { anchorPos.set(o, found); return found; }
    anchorPos.delete(o);
    return null;
  }
  function relayout() {
    if (!anchors || !enabled) return;
    if (!objects.length) { if (wrapping) anchors.setSpacers([]); return; }
    if (pointerDown || drawing) { relayoutWaiting = true; return; }
    relayoutWaiting = false;
    applyScale();
    const pageRect = page.getBoundingClientRect();
    const top = pageRect.top;
    const moved = [];
    if (wrapping) layoutWrap(pageRect, moved);
    for (const o of objects) {
      if (!anchorable(o) || wraps(o)) continue;
      const pos = o.anchor ? resolveAnchor(o) : null;
      if (pos == null) { anchorObject(o); continue; }
      const y = r1((anchors.topOf(pos) + o.anchor.dy - top) / scale);
      if (Number.isFinite(y) && Math.abs(y - o.y) > 0.05) { o.y = y; moved.push(o); }
      laidY.set(o, o.y);
    }
    if (!moved.length) return;
    for (const o of moved) {
      if (shapeKinds.includes(o.kind)) {
        shapes.querySelector(`.tali-overlay-shape[data-id="${CSS.escape(o.id)}"]`)?.setAttribute('transform', 'translate(' + o.x + ' ' + o.y + ')');
      } else {
        const el = boxes.querySelector(`[data-id="${CSS.escape(o.id)}"]`);
        if (el) placeBox(o, el);
      }
    }
    drawHandles(); fitPage(); scheduleLinks();
  }
  // 13.5: התמונות שהטקסט עוקף: הרווחים בעורך (wrap-spacers.js) ומיקום התמונות, בחישוב אחד (text-wrap.js).
  // אחרי שהרווחים משתנים העורך משנה גובה, ה־ResizeObserver מפעיל סידור נוסף, והמדידה השנייה כבר זהה: אין לולאה.
  function layoutWrap(pageRect, moved) {
    const list = objects.filter(wraps);
    if (!list.length) { anchors.setSpacers([]); return; }
    const blocks = anchors.measure();
    const index = new Map(blocks.map((b, i) => [b.pos, i]));
    const items = [];
    for (const o of list) {
      let a = -1;
      if (anchorable(o)) {
        if ((o.anchor ? resolveAnchor(o) : null) == null) anchorObject(o);
        const pos = anchorPos.get(o);
        if (o.anchor && pos != null && index.has(pos)) a = index.get(pos);
      }
      items.push({ id: o.id, o, anchor: a, dy: o.anchor?.dy ?? 0, top: pageRect.top + o.y * scale, h: (o.height || 0) * scale,
        left: pageRect.left + o.x * scale, right: pageRect.left + (o.x + (o.width || 0)) * scale });
    }
    const { spacers, tops } = computeWrap({ blocks, items, gap: Math.max(0, Number(wrap.gap()) || 0) });
    for (const it of items) {
      if (it.anchor < 0) continue;
      const y = r1((tops[it.id] - pageRect.top) / scale);
      if (Number.isFinite(y) && Math.abs(y - it.o.y) > 0.05) { it.o.y = y; moved.push(it.o); }
      laidY.set(it.o, it.o.y);
    }
    anchors.setSpacers(spacers);
  }
  function scheduleRelayout() {
    if (!anchors || relayoutFrame) return;
    relayoutFrame = requestAnimationFrame(() => { relayoutFrame = 0; relayout(); });
  }
  // אחרי שינוי שהמשתמש עשה (הזזה, ציור, שינוי גודל): עיגון מחדש של מה שזז
  function reanchorChanged() {
    if (!anchors) return;
    for (const o of objects) {
      if (!anchorable(o)) { if (o.fixed) delete o.anchor; continue; }
      if (!o.anchor || laidY.get(o) !== o.y) anchorObject(o);
    }
  }
  // עריכה במסמך: הגושים זזים במסמך, והעוגנים זזים איתם (ProseMirror mapping)
  function mapAnchors(mapping) {
    if (!anchors) return;
    for (const o of objects) {
      const pos = anchorPos.get(o);
      if (pos == null) continue;
      const r = mapping.mapResult(pos);
      if (r.deleted) anchorPos.delete(o); else anchorPos.set(o, r.pos);
    }
    scheduleRelayout();
  }
  // "צמוד לטקסט" לבחירה: מדליק (עיגון לגוש שמעל) או מכבה (מיקום קבוע בדף)
  function togglePinned() {
    const members = selectedObjects().filter((o) => o.kind !== 'comment');
    if (!members.length || !anchors) return;
    const pin = members.some((o) => o.fixed);
    for (const o of members) {
      if (pin) { delete o.fixed; anchorObject(o); } else { o.fixed = true; delete o.anchor; anchorPos.delete(o); }
    }
    updateToolbar(); notify();
  }
  // מצב הסרגל לפי הכלי והבחירה: מה שלא רלוונטי מוסתר, כדי שהסרגל יהיה קצר
  function updateToolbar() {
    // 7.7: ידית הגרירה של השורות (⋮⋮, block-handle.js) מוסתרת בזמן ציור, כדי שלא תפריע
    document.body.classList.toggle('page-drawing-session', enabled && session);
    if (!drawing) liveBottom = 0;
    fitPage();
    toolbar.hidden = !enabled || !session;
    root.classList.toggle('drawing', drawTools.includes(mode));
    root.dataset.mode = mode || '';
    toolbar.querySelectorAll('button[data-tool]').forEach((b) => {
      const on = b.dataset.tool === (mode || 'select');
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    const sel = selectedObjects();
    // 11.6: שרטוט ממוזג מציג את האפשרויות של החלקים שלו
    const kinds = new Set(mode === 'select' || !mode ? sel.flatMap((o) => (o.kind === 'drawing' ? (o.parts || []).map((p) => p.kind) : [o.kind])) : [mode]);
    const has = (...k) => k.some((x) => kinds.has(x));
    styleGroup.hidden = mode === 'eraser' || mode === 'fill' || (!drawTools.includes(mode) && !sel.length);
    eraserGroup.hidden = mode !== 'eraser';
    fillGroup.hidden = mode !== 'fill';
    eraserGroup.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.erase === eraseMode));
    weightGroup.hidden = !has('pen', 'line', 'arrow', 'rect', 'ellipse');
    dashButton.hidden = !has('line', 'arrow', 'rect', 'ellipse');
    swatches.querySelectorAll('.tali-overlay-swatch').forEach((b) => b.classList.toggle('on', b.dataset.color === color));
    pickerWrap.style.setProperty('--picked', color);
    pickerWrap.classList.toggle('on', !QUICK_COLORS.includes(color));
    weightGroup.querySelectorAll('button').forEach((b) => b.classList.toggle('on', Number(b.dataset.weight) === weight));
    dashButton.classList.toggle('on', dash);
    updateFillControls();
    editGroup.hidden = !sel.length;
    const shapesSel = sel.filter((o) => shapeKinds.includes(o.kind));
    // 8.3 groups (older notes) are offered a real merge too: Ctrl+G turns them into one merged drawing
    mergeButton.hidden = shapesSel.length < 2;
    splitButton.hidden = !shapesSel.some((o) => o.group || o.kind === 'drawing');
    const oneDrawing = shapesSel.length === 1 && shapesSel[0].kind === 'drawing' && sel.length === 1;
    openButton.hidden = !oneDrawing || !!editing;
    toImageButton.hidden = !shapesSel.length || !onConvertToImage || !!editing;
    // 11.8: מצב "צמוד לטקסט" של הבחירה
    const pinnable = sel.filter((o) => o.kind !== 'comment');
    pinButton.hidden = !anchors || !pinnable.length;
    const pinned = pinnable.length && pinnable.every((o) => !o.fixed);
    pinButton.classList.toggle('on', !!pinned);
    pinButton.innerHTML = icon(pinned ? 'pin' : 'pinOff', 18);
    pinButton.dataset.tip = pinned ? 'צמוד לטקסט: זז עם הפסקה שמעליו (לחיצה: מיקום קבוע בדף)' : 'מיקום קבוע בדף (לחיצה: צמוד לטקסט, זז עם הפסקה שמעליו)';
    editingGroup.hidden = !editing;
    const oneGroup = shapesSel.length > 1 && shapesSel.every((o) => o.group && o.group === shapesSel[0].group);
    const many = selectedObjects().length > 1 && !oneGroup;
    const selecting = mode === 'select' || !mode;
    hint.textContent = drawing?.phase === 'click' ? HINTS.pending
      : mode === 'eraser' && eraseMode === 'part' ? HINTS.eraserPart
      : editing && selecting && !sel.length ? HINTS.editing
      : many && selecting ? HINTS.many
      : oneDrawing && selecting ? HINTS.merged : HINTS[mode || 'select'] || '';
  }

  function updateFillControls() {
    fillSwatches.querySelectorAll('.tali-overlay-swatch').forEach((b) => b.classList.toggle('on', b.dataset.fillColor === fillColor));
    fillPicker.value = fillColor;
    fillPickerWrap.style.setProperty('--picked', fillColor);
    fillPickerWrap.classList.toggle('on', !QUICK_COLORS.includes(fillColor));
    const percent = Math.round(fillOpacity * 100);
    fillRange.value = String(percent);
    fillPercent.textContent = percent ? percent + '%' : 'ללא מילוי';
  }

  function setFillOptions({ color: nextColor, opacity } = {}) {
    if (/^#[0-9a-f]{6}$/i.test(nextColor || '')) fillColor = nextColor;
    if (Number.isFinite(opacity)) fillOpacity = limit(opacity, 0, 1);
    try {
      localStorage.setItem('tali:page-fill-color', fillColor);
      localStorage.setItem('tali:page-fill-opacity', String(fillOpacity));
    } catch { /* Nonessential preference. */ }
    updateFillControls();
  }

  function applyStyle(change) {
    if ('color' in change) { color = change.color; picker.value = color; }
    if ('weight' in change) weight = change.weight;
    if ('dash' in change) dash = change.dash;
    // 11.6: בשרטוט ממוזג הסגנון חל על כל החלקים שלו
    const members = selectedObjects().flatMap((o) => (o.kind === 'drawing' ? [o, ...(o.parts || [])] : [o]));
    let changed = false;
    for (const object of members) {
      if ('color' in change) { object.color = color; changed = true; }
      if ('weight' in change && shapeKinds.includes(object.kind)) { object.weight = weight; changed = true; }
      if ('dash' in change && ['line', 'arrow', 'rect', 'ellipse'].includes(object.kind)) {
        if (dash) object.dash = true; else delete object.dash;
        changed = true;
      }
    }
    if (changed) { sessionPen = null; drawShapes(); drawBoxes(); notify(); }
    updateToolbar();
  }
  // בחירת שרטוט מציגה את המאפיינים שלו בסרגל (וכך גם הם ברירת המחדל להמשך, כמו באקסקלידרו)
  function adoptStyle(object) {
    if (!object) return;
    if (object.kind === 'drawing') { adoptStyle(object.parts?.[0]); return; }
    color = object.color || color; picker.value = color;
    if (shapeKinds.includes(object.kind)) weight = object.weight || weight;
    if (['line', 'arrow', 'rect', 'ellipse'].includes(object.kind)) dash = !!object.dash;
  }

  // add: Shift/Ctrl+לחיצה מוסיפה לבחירה או מוציאה ממנה (8.3)
  function select(id, { add = false } = {}) {
    if (add && id) {
      const next = new Set(selection);
      if (next.has(id)) next.delete(id); else next.add(id);
      setSelection([...next]);
    } else setSelection(id ? [id] : []);
    if (id && selection.has(id)) adoptStyle(objects.find((o) => o.id === id));
    drawShapes(); markBoxes(); updateToolbar();
  }
  function deleteSelection() {
    if (!selection.size) return;
    const ids = new Set(selectedObjects().map((item) => item.id));
    objects = objects.filter((item) => !ids.has(item.id));
    setSelection([]); sessionPen = null;
    render(); notify();
  }
  // עותקים של רשימת ישויות: מזהים חדשים, וכל קבוצה מקבלת מזהה קבוצה חדש (כדי שהעותק לא יתחבר למקור)
  function cloneAll(members, offset) {
    const groups = new Map();
    return members.map((m) => {
      const copy = JSON.parse(JSON.stringify(m));
      copy.id = makeId(); copy.x += offset; copy.y += offset;
      if (copy.group) {
        if (!groups.has(copy.group)) groups.set(copy.group, groupId());
        copy.group = groups.get(copy.group);
      }
      return copy;
    });
  }
  function duplicateSelection() {
    const members = selectedObjects();
    if (!members.length) return;
    const copies = cloneAll(members, 16);
    objects.push(...copies);
    sessionPen = null;
    setSelection(copies.map((c) => c.id));
    render(); notify();
  }
  // 8.3: מיזוג כמה שרטוטים לישות אחת (overlay-data.js, mergeShapes) ופירוק בחזרה
  function mergeSelection() {
    const ids = selectedShapes().map((o) => o.id);
    if (ids.length < 2) return;
    const keepOthers = selectedObjects().filter((o) => !shapeKinds.includes(o.kind)).map((o) => o.id);
    objects = mergeShapes(objects, ids, groupId());
    sessionPen = null;
    const alive = ids.filter((id) => objects.some((o) => o.id === id));
    setSelection([...alive, ...keepOthers]);
    render(); notify();
  }
  // פירוק: קבוצה ישנה (8.3) מתפרקת, ושרטוט ממוזג (11.6) חוזר להיות צורות נפרדות במקומן
  function ungroupSelection() {
    const members = selectedShapes().filter((o) => o.group || o.kind === 'drawing');
    if (!members.length) return;
    const keep = selectedObjects().filter((o) => !members.includes(o)).map((o) => o.id);
    const freed = [];
    for (const m of members) {
      if (m.kind === 'drawing') {
        const out = splitDrawing(objects, m.id, makeId);
        objects = out.items; freed.push(...out.ids);
      } else { delete m.group; freed.push(m.id); }
    }
    sessionPen = null;
    setSelection([...keep, ...freed]);
    render(); notify();
  }
  // ===== 11.6: עריכה של שרטוט ממוזג אחרי שצויר =====
  // לחיצה כפולה (או הכפתור): השרטוט נפתח לחלקים, שאפשר לבחור, להזיז, לצבוע, למחוק ולמחוק חלקית;
  // מה שמציירים בזמן העריכה מצטרף אליו. ביציאה (Esc, "סיום עריכה", לחיצה על משהו אחר, סיום הסשן) החלקים
  // שנשארו חוזרים להיות ישות אחת. Ctrl+Z עובד כרגיל לאורך כל העריכה.
  function enterDrawing(id) {
    if (editing) exitDrawing();
    const out = splitDrawing(objects, id, makeId);
    if (!out.ids.length) return;
    objects = out.items;
    editing = { ids: new Set(out.ids), keep: id };
    session = true; mode = 'select'; sessionPen = null;
    setSelection([]);
    render(); notify();
    toolbar.focus({ preventScroll: true });
  }
  // הרשימה כפי שתהיה אחרי היציאה מהעריכה (בלי לשנות את המצב): { items, id }
  function mergedEditing() {
    const ids = [...editing.ids].filter((x) => objects.some((o) => o.id === x));
    if (ids.length < 2) return { items: objects, id: ids[0] || null };
    const before = new Set(objects);
    const items = mergeShapes(objects, ids, groupId());
    const merged = items.find((o) => !before.has(o));
    // השרטוט חוזר עם המזהה המקורי שלו
    if (merged && !items.some((o) => o.id === editing.keep)) merged.id = editing.keep;
    return { items, id: merged ? merged.id : null };
  }
  function exitDrawing({ quiet = false } = {}) {
    if (!editing) return;
    const { items, id } = mergedEditing();
    objects = items;
    editing = null;
    setSelection(id ? [id] : []);
    sessionPen = null;
    if (!quiet) { render(); notify(); }
  }
  const joinEditing = (object) => { if (editing && object) editing.ids.add(object.id); };
  // ===== 11.6: המרה לתמונה =====
  // השרטוטים שנבחרו נשמרים כתמונת PNG (onConvertToImage, ב־renderer.js), ובמקומם תמונה חופשית באותו מקום
  // ובאותו גודל. השרטוט המקורי נשמר בתוך ה־PNG (vector), כך ש"עריכת הציור" מחזירה אותו לשרטוט שאפשר לערוך.
  let converting = false;
  async function convertSelection() {
    if (!onConvertToImage || converting) return;
    if (editing) exitDrawing();
    const list = selectedShapes();
    if (!list.length) return;
    const data = exportShapes(list.map((o) => o.id));
    if (!data) return;
    converting = true;
    try {
      const result = await onConvertToImage(data);
      if (!result) return;
      const ids = new Set(list.map((o) => o.id));
      objects = objects.filter((o) => !ids.has(o.id));
      setSelection([]);
      addImage({ ref: result.ref || 'embed', src: result.src, x: data.x, y: data.y, width: data.w, height: data.h });
    } finally { converting = false; }
  }
  // השרטוט שנשמר בתוך תמונה (vector) חוזר לדף, מותאם לתיבה { x, y, w, h } (קואורדינטות השכבה).
  // כמה צורות חוזרות כשרטוט ממוזג אחד. מחזיר את המזהה, או null.
  function addVector(vector, box) {
    const items = cleanOverlayObjects((vector?.items || []).map((o, i) => ({ ...o, id: 'v' + i })));
    if (!items.length || !(vector.w > 0) || !(vector.h > 0)) return null;
    const from = { x: 0, y: 0, w: vector.w, h: vector.h };
    const to = { x: box.x, y: box.y, w: box.w, h: box.h };
    const placed = items.map((o) => ({ ...fitToBox(o, from, to), id: makeId() }));
    placed.forEach((o) => { delete o.group; });
    objects.push(...placed);
    if (placed.length > 1) objects = mergeShapes(objects, placed.map((o) => o.id), groupId());
    const id = placed[0].id;
    session = true; mode = 'select'; sessionPen = null;
    setSelection([id]);
    render(); notify();
    return id;
  }
  // סדר הציור: לחזית (1) או לרקע (-1). שרטוטים מצוירים לפי הסדר במערך.
  function reorderSelection(direction) {
    const members = selectedObjects();
    if (!members.length) return;
    const rest = objects.filter((o) => !members.includes(o));
    objects = direction > 0 ? [...rest, ...members] : [...members, ...rest];
    render(); notify();
  }
  function copySelection() {
    const members = selectedObjects();
    if (!members.length) return false;
    clip = JSON.parse(JSON.stringify(members));
    return true;
  }
  // הדבקה של מה שהועתק: קצת הצידה מהמקור, וכל הדבקה נוספת עוד קצת
  let pasteCount = 0;
  function pasteClip() {
    if (!clip?.length) return false;
    pasteCount += 1;
    const copies = cloneAll(clip, 16 * pasteCount);
    objects.push(...copies);
    sessionPen = null;
    setSelection(copies.map((c) => c.id));
    render(); notify();
    return true;
  }
  function nudge(dx, dy) {
    const members = selectedObjects();
    if (!members.length) return;
    for (const m of members) {
      m.x += dx; m.y += dy;
      if (m.kind === 'textbox') {
        m.x = limit(m.x, 0, Math.max(0, PW() - m.width));
        m.y = Math.max(0, m.y);
      }
    }
    drawShapes(); drawBoxes(); notify({ typing: true });
  }

  function setMode(next) {
    if (!enabled) return;
    if (drawing?.phase === 'click') cancelPending();
    if (next !== 'pen' || mode !== 'pen') sessionPen = null;
    if (shapeKinds.includes(next)) {
      lastTool = next;
      try { localStorage.setItem(lastToolKey, next); } catch { /* Nonessential preference. */ }
    }
    session = true;
    mode = next || 'select';
    if (mode !== 'select') setSelection([]);
    drawShapes(); markBoxes(); updateToolbar();
    // הפוקוס עובר לסרגל (אחרי שהוא גלוי): אותיות הקיצור והחצים לא נכתבים לתוך המסמך בזמן ציור
    if (!toolbar.contains(document.activeElement) && !boxes.contains(document.activeElement)) toolbar.focus({ preventScroll: true });
  }
  function endSession() {
    if (drawing?.phase === 'click') cancelPending();
    if (editing) { exitDrawing({ quiet: true }); notify(); }
    drawing = null; sessionPen = null; marquee = null;
    mode = null; session = false; setSelection([]);
    drawShapes(); markBoxes(); updateToolbar();
  }
  function openDrawing() {
    if (!enabled) return;
    sessionPen = null;
    setMode(lastTool);
  }
  const point = (event) => {
    const bounds = page.getBoundingClientRect();
    return { x: (event.clientX - bounds.left) / scale, y: (event.clientY - bounds.top) / scale };
  };

  // ===== 11.2: הערות שוליים =====
  // הציטוט מזוהה לפי התוכן (ההופעה הראשונה בטקסט). Range על הטקסט בעורך, או null כשהוא כבר לא שם.
  function quoteRange(quote) {
    const editor = page.querySelector('.ProseMirror');
    if (!editor || !quote) return null;
    const nodes = [];
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    let text = '', node;
    while ((node = walker.nextNode())) { nodes.push({ node, start: text.length, end: text.length + node.data.length }); text += node.data; }
    const at = text.indexOf(quote);
    if (at < 0) return null;
    const first = nodes.find((part) => part.end > at);
    const last = nodes.find((part) => part.end >= at + quote.length);
    if (!first || !last) return null;
    const range = document.createRange();
    range.setStart(first.node, at - first.start);
    range.setEnd(last.node, Math.min(last.node.data.length, at + quote.length - last.start));
    return range;
  }
  const cleanQuote = (quote) => String(quote || '').replace(/\s+/g, ' ').trim().slice(0, 1000);
  const shortQuote = (quote) => `„${quote.slice(0, 64)}${quote.length > 64 ? '…' : ''}“`;
  const NOTE_W = 230, NOTE_H = 130;
  // הטווח האופקי (בקואורדינטות השכבה) שגלוי בחלון: בלי פס הגלילה ובלי לוח ההקשר שבצד הדף.
  // עד 11.1 הערה חדשה נוצרה תמיד 254px משמאל לדף, ובחלון צר היא נחתכה או נעלמה מאחורי לוח ההקשר.
  // top/bottom (על המסך, לא חובה): לוח ההקשר נחשב רק אם הוא בגובה של ההערה
  function visibleSpan(top = -Infinity, bottom = Infinity) {
    const wrap = page.closest('#pageWrap') || page.parentElement;
    const w = wrap.getBoundingClientRect(), b = page.getBoundingClientRect();
    let left = w.left + 8, right = w.left + wrap.clientWidth - 8;
    const ctx = document.getElementById('docCtx');
    const c = ctx?.offsetParent ? ctx.getBoundingClientRect() : null;
    if (c && c.bottom > top && c.top < bottom) {
      if (c.right <= b.left + 40) left = Math.max(left, c.right + 8);
      else if (c.left >= b.right - 40) right = Math.min(right, c.left - 8);
    }
    return { min: (left - b.left) / scale, max: (right - b.left) / scale };
  }
  const fitX = (x, width, top, bottom) => {
    const { min, max } = visibleSpan(top, bottom);
    return Math.round(max - min < width ? min : limit(x, min, max - width));
  };
  // מיקום ההערה ביחס לסמן: הסמן באמצע פס הכותרת שלה, כך שמה שרואים לפני הלחיצה הוא בדיוק מה שנוצר
  function noteSpot(clientX, clientY) {
    const b = page.getBoundingClientRect();
    const px = (clientX - b.left) / scale, py = (clientY - b.top) / scale;
    const y = Math.round(Math.max(0, py - 12));
    return { x: fitX(px - NOTE_W / 2, NOTE_W, b.top + y * scale, b.top + (y + NOTE_H) * scale), y };
  }
  function makeComment({ x, y, quote = '' }) {
    const object = {
      id: makeId(), kind: 'comment', quote: cleanQuote(quote), text: '',
      side: x + NOTE_W / 2 < PW() / 2 ? 'start' : 'end',
      x, y, width: NOTE_W, height: NOTE_H, color, weight,
    };
    objects.push(object);
    // 11.2: הערה לא פותחת את סרגל השרטוט. היא תיבה שכותבים בה, ולא כלי ציור.
    render(); select(object.id); notify();
    requestAnimationFrame(() => boxes.querySelector(`[data-id="${object.id}"] textarea`)?.focus({ preventScroll: true }));
    return object;
  }
  // לחיצה כפולה או תפריט בשוליים: ההערה נוצרת בדיוק שם (גלויה כולה בחלון)
  function addNote(clientX, clientY) {
    if (!enabled) return false;
    stopPlacement(); stopLinking();
    if (session) endSession();
    makeComment(noteSpot(clientX, clientY));
    return true;
  }

  // ===== 11.2: מיקום הערה בלחיצה =====
  // הכפתור "הערת שוליים" (סרגל, "הוספה", תפריט ימני) לא יוצר תיבה מיד: כרטיס שקוף נצמד לעכבר,
  // והלחיצה הבאה בדף או בשוליים קובעת את מקומו. טקסט שהיה מסומן נקשר אליה (ומודגש עד הלחיצה).
  // Esc, לחיצה ימנית או לחיצה מחוץ לאזור הדף: ביטול.
  let placing = null;
  let lastPointer = null;
  window.addEventListener('pointermove', (event) => { lastPointer = { clientX: event.clientX, clientY: event.clientY }; }, { passive: true, capture: true });
  function startPlacement({ quote = '', onDone } = {}) {
    if (!enabled) return false;
    stopPlacement(); stopLinking();
    if (session) endSession();
    const clean = cleanQuote(quote);
    const wrap = page.closest('#pageWrap') || page.parentElement;
    const ghost = document.createElement('div');
    ghost.className = 'tali-note-ghost off';
    ghost.innerHTML = `<div class="tali-note-ghost-head">${icon('comment', 14)}<span></span></div>`
      + '<div class="tali-note-ghost-body">לחיצה כאן ממקמת את ההערה<small>Esc לביטול</small></div>';
    ghost.querySelector('span').textContent = clean ? shortQuote(clean) : 'הערת שוליים';
    document.body.append(ghost);
    document.body.classList.add('tali-placing-note');
    const allowed = (event) => {
      const target = document.elementFromPoint(event.clientX, event.clientY);
      return !!target && wrap.contains(target) && !target.closest('#docCtx, .tali-overlay-toolbar, .tali-overlay-box');
    };
    let last = null, created = false;
    const show = (event) => {
      last = event;
      const b = page.getBoundingClientRect();
      const spot = noteSpot(event.clientX, event.clientY);
      ghost.classList.toggle('off', !allowed(event));
      ghost.style.left = b.left + spot.x * scale + 'px';
      ghost.style.top = b.top + spot.y * scale + 'px';
      ghost.style.width = NOTE_W * scale + 'px';
    };
    const onMove = (event) => show(event);
    const onScroll = () => { if (last) show(last); };
    const blockMenu = (event) => { event.preventDefault(); event.stopImmediatePropagation(); };
    const onDown = (event) => {
      if (event.button === 2) {
        blockMenu(event);
        window.addEventListener('contextmenu', blockMenu, { capture: true, once: true });
        stopPlacement();
        return;
      }
      // 11.5: לחיצה על לוח ההקשר (שיושב בשוליים, בדיוק איפה שמחפשים מקום) לא מבטלת: הכרטיס נשאר ומסביר.
      // עד עכשיו היא ביטלה בשקט ("הוספת ההערה בוטלה"), ובחלון רגיל כמעט לא נשאר מקום משמאל לדף.
      const onRail = document.elementFromPoint(event.clientX, event.clientY)?.closest?.('#docCtx');
      if (event.button === 0 && onRail) {
        event.preventDefault(); event.stopImmediatePropagation();
        ghost.querySelector('.tali-note-ghost-body').firstChild.textContent = 'כאן לוח ההקשר. לחיצה על הדף או ליד הטקסט ממקמת את ההערה';
        return;
      }
      if (event.button !== 0 || !allowed(event)) { stopPlacement(); return; } // הלחיצה ממשיכה כרגיל
      event.preventDefault(); event.stopImmediatePropagation();
      const spot = noteSpot(event.clientX, event.clientY);
      created = true;
      stopPlacement();
      makeComment({ ...spot, quote: clean });
      onDone?.(true);
    };
    const onKey = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault(); event.stopImmediatePropagation();
      stopPlacement();
    };
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    wrap.addEventListener('scroll', onScroll, { passive: true });
    placing = {
      quote: clean,
      stop: () => {
        window.removeEventListener('pointermove', onMove, true);
        window.removeEventListener('pointerdown', onDown, true);
        window.removeEventListener('keydown', onKey, true);
        wrap.removeEventListener('scroll', onScroll);
        ghost.remove();
        document.body.classList.remove('tali-placing-note');
        placing = null;
        drawLinks();
        if (!created) onDone?.(false);
      },
    };
    if (lastPointer) show(lastPointer); else ghost.hidden = true;
    if (!lastPointer) window.addEventListener('pointermove', () => { ghost.hidden = false; }, { once: true, capture: true });
    drawLinks();
    return true;
  }
  function stopPlacement() { placing?.stop(); }

  // ===== 11.2: קישור הערה לציטוט אחרי שנוצרה =====
  // הכפתור בכותרת ההערה: אם יש טקסט מסומן בדף הוא נקשר מיד; אחרת מסמנים עכשיו (תווית ליד העכבר), Esc מבטל.
  let linking = null;
  function editorSelectionText() {
    const editor = page.querySelector('.ProseMirror');
    const sel = window.getSelection();
    if (!editor || !sel || sel.isCollapsed || !editor.contains(sel.anchorNode) || !editor.contains(sel.focusNode)) return '';
    return cleanQuote(sel.toString());
  }
  function setQuote(object, quote) {
    object.quote = quote;
    drawBoxes(); notify();
    if (quote) flashQuote(object);
  }
  function startLinking(id) {
    const object = objects.find((o) => o.id === id && o.kind === 'comment');
    if (!object) return;
    stopPlacement(); stopLinking();
    const now = editorSelectionText();
    if (now) { setQuote(object, now); return; }
    document.body.classList.add('tali-linking-quote');
    const chip = document.createElement('div');
    chip.className = 'tali-link-chip';
    chip.textContent = 'סמנו בדף את הטקסט שההערה מתייחסת אליו · Esc לביטול';
    document.body.append(chip);
    const place = (event) => { chip.style.left = event.clientX + 16 + 'px'; chip.style.top = event.clientY + 20 + 'px'; };
    if (lastPointer) place(lastPointer);
    boxes.querySelector(`[data-id="${CSS.escape(id)}"]`)?.classList.add('linking');
    const check = () => setTimeout(() => {
      const quote = editorSelectionText();
      if (!quote || linking?.id !== id) return;
      stopLinking();
      setQuote(object, quote);
    }, 0);
    const onDown = (event) => {
      // לחיצה על הערה או מחוץ לדף מבטלת. בדף עצמו מסמנים כרגיל.
      if (event.target.closest?.('.tali-overlay-box') || !page.contains(event.target)) stopLinking();
    };
    const onKey = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); stopLinking(); return; }
      if (event.shiftKey) check();
    };
    window.addEventListener('pointermove', place, true);
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('mouseup', check, true);
    window.addEventListener('keyup', onKey, true);
    window.addEventListener('keydown', onKey, true);
    linking = {
      id,
      stop: () => {
        window.removeEventListener('pointermove', place, true);
        window.removeEventListener('pointerdown', onDown, true);
        window.removeEventListener('mouseup', check, true);
        window.removeEventListener('keyup', onKey, true);
        window.removeEventListener('keydown', onKey, true);
        chip.remove();
        document.body.classList.remove('tali-linking-quote');
        boxes.querySelector('.linking')?.classList.remove('linking');
        linking = null;
      },
    };
  }
  function stopLinking() { linking?.stop(); }

  // ===== 11.2: הציטוט בדף: מרקר עדין (CSS Custom Highlight, בלי לגעת בטקסט או בקובץ) וסוגר בשוליים =====
  // עד 11.1 הקו המקווקו נכנס ישר לתוך המילה וחצה את השורה. עכשיו: פס קצר בשולי עמודת הטקסט לגובה
  // השורות של הציטוט, והקו יוצא ממנו אל ההערה, בלי לעבור על הטקסט.
  const links = svgEl('g', { class: 'tali-overlay-links' });
  svg.insertBefore(links, shapes);
  let hoverId = null, flashRange = null, flashTimer = 0;
  const canHighlight = typeof Highlight === 'function' && !!globalThis.CSS?.highlights;
  function drawLinks() {
    const quiet = [], active = [];
    const parts = [];
    if (enabled) {
      const b = page.getBoundingClientRect();
      const er = page.querySelector('.ProseMirror')?.getBoundingClientRect();
      const L = (v) => v / scale;
      for (const object of objects) {
        if (object.kind !== 'comment' || !object.quote) continue;
        const range = quoteRange(object.quote);
        boxes.querySelector(`[data-id="${CSS.escape(object.id)}"]`)?.classList.toggle('missing', !range);
        if (!range) continue;
        const on = isSelected(object.id) || hoverId === object.id;
        (on ? active : quiet).push(range);
        const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
        if (!rects.length || !er) continue;
        const left = object.x + object.width / 2 < L(er.left + er.width / 2 - b.left);
        const ax = L((left ? er.left - 12 : er.right + 12) - b.left);
        const top = L(Math.min(...rects.map((r) => r.top)) - b.top) + 3;
        const bottom = L(Math.max(...rects.map((r) => r.bottom)) - b.top) - 3;
        const ay = (top + bottom) / 2;
        const bracket = svgEl('path', { d: `M${r1(ax)} ${r1(top)} L${r1(ax)} ${r1(bottom)}` });
        bracket.classList.add('tali-note-bracket');
        // ההערה בצד: הקו יוצא אופקית אל פס הכותרת שלה. ההערה מתחת לסוגר או מעליו (חלון צר, בלי שוליים):
        // הקו יורד או עולה אנכית מקצה הסוגר אל שפת ההערה, ולא חוצה את הטקסט.
        let d;
        if (ax <= object.x || ax >= object.x + object.width) {
          const nx = ax <= object.x ? object.x : object.x + object.width, ny = object.y + 13, mid = (ax + nx) / 2;
          d = `M${r1(ax)} ${r1(ay)} C${r1(mid)} ${r1(ay)}, ${r1(mid)} ${r1(ny)}, ${r1(nx)} ${r1(ny)}`;
        } else {
          const below = object.y >= ay;
          const sy = below ? bottom : top, ny = below ? object.y : object.y + object.height, mid = (sy + ny) / 2;
          d = `M${r1(ax)} ${r1(sy)} C${r1(ax)} ${r1(mid)}, ${r1(ax)} ${r1(mid)}, ${r1(ax)} ${r1(ny)}`;
        }
        const line = svgEl('path', { d });
        line.classList.add('tali-comment-connector');
        for (const el of [bracket, line]) {
          // The note-to-quote relationship belongs to the active UI theme, not to
          // the drawing colour that happened to be selected when the note was made.
          el.setAttribute('stroke', 'var(--accent)');
          el.classList.toggle('on', on);
        }
        parts.push(line, bracket);
      }
      if (placing?.quote) { const range = quoteRange(placing.quote); if (range) active.push(range); }
    }
    links.replaceChildren(...parts);
    if (!canHighlight) return;
    CSS.highlights.set('tali-note-quote', new Highlight(...quiet));
    CSS.highlights.set('tali-note-quote-on', new Highlight(...active));
    if (flashRange) CSS.highlights.set('tali-note-quote-flash', new Highlight(flashRange));
    else CSS.highlights.delete('tali-note-quote-flash');
  }
  let linksFrame = 0;
  const scheduleLinks = () => {
    if (linksFrame) return;
    linksFrame = requestAnimationFrame(() => { linksFrame = 0; drawLinks(); });
  };
  // הקו והמרקר זזים עם הטקסט: הקלדה, גלילה פנימית, שינוי רוחב
  if (editorEl) new MutationObserver(() => { if (enabled && objects.some((o) => o.kind === 'comment' && o.quote)) scheduleLinks(); })
    .observe(editorEl, { subtree: true, childList: true, characterData: true });
  window.addEventListener('resize', scheduleLinks);
  // מעבר לציטוט: גלילה אליו והבהוב קצר של המרקר
  function flashQuote(object) {
    const range = quoteRange(object.quote);
    if (!range) return false;
    const el = range.startContainer.parentElement;
    const r = range.getBoundingClientRect();
    const wrap = page.closest('#pageWrap') || page.parentElement;
    const w = wrap.getBoundingClientRect();
    if (r.top < w.top + 40 || r.bottom > w.bottom - 40) el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    flashRange = range;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => { flashRange = null; drawLinks(); }, 1400);
    drawLinks();
    return true;
  }
  function deleteComment(object) {
    objects = objects.filter((o) => o.id !== object.id);
    setSelection([...selection].filter((id) => id !== object.id));
    if (hoverId === object.id) hoverId = null;
    render(); notify();
  }

  // ===== ציור הצורות =====
  const arrowHead = (object) => {
    const angle = Math.atan2(object.dy, object.dx);
    const size = 9 + object.weight * 1.6;
    const p = (a) => `${r1(object.dx + Math.cos(angle + a) * size)} ${r1(object.dy + Math.sin(angle + a) * size)}`;
    return ` M${p(2.65)} L${object.dx} ${object.dy} L${p(-2.65)}`;
  };
  function shapeElement(object) {
    const g = svgEl('g', { transform: 'translate(' + object.x + ' ' + object.y + ')' });
    g.classList.add('tali-overlay-shape');
    g.dataset.id = object.id;
    // 11.6: שרטוט ממוזג: כל חלק מצויר במקומו (יחסית לפינת השרטוט), ואזור הלחיצה של כולם תופס את הישות האחת.
    // לחיצה כפולה פותחת אותו לעריכת החלקים (enterDrawing).
    const hits = object.kind === 'drawing'
      ? (object.parts || []).map((part) => {
        const { geometry, hit } = partElements(part);
        const at = 'translate(' + part.x + ' ' + part.y + ')';
        geometry.setAttribute('transform', at);
        hit.setAttribute('transform', at);
        g.append(geometry);
        return hit;
      })
      : (() => { const { geometry, hit } = partElements(object); g.append(geometry); return [hit]; })();
    for (const hit of hits) {
      g.append(hit);
      hit.addEventListener('pointerdown', (event) => {
        if (!enabled || event.button !== 0) return;
        if (mode === 'fill') {
          event.preventDefault(); event.stopPropagation();
          if (bucketObject(object)) { sessionPen = null; drawShapes(); notify(); }
          toolbar.focus({ preventScroll: true });
          return;
        }
        if (mode && mode !== 'select') return;
        event.preventDefault();
        event.stopPropagation();
        grabObject(object, event);
        toolbar.focus({ preventScroll: true });
      });
      if (object.kind === 'drawing') hit.addEventListener('dblclick', (event) => {
        if (!enabled || (mode && mode !== 'select')) return;
        event.preventDefault(); event.stopPropagation();
        enterDrawing(object.id);
      });
    }
    return g;
  }
  // הצורה עצמה ואזור הלחיצה שלה, בלי מיקום (shapeElement שם אותם במקום)
  function partElements(object) {
    let geometry, hitD = null;
    if (object.kind === 'pen') {
      // כל משיכה היא צורה ממולאת (perfect-freehand). המשיכה הפעילה מצוירת בלי "סוף" עד שמרימים את העט.
      geometry = svgEl('g');
      for (const stroke of strokesOf(object)) {
        const live = drawing?.stroke === stroke;
        const fillPath = !live && object.fill === 'tint' && closedStrokePath(stroke, object.weight);
        if (fillPath) geometry.append(svgEl('path', { d: fillPath, fill: object.fillColor || object.color, 'fill-opacity': Number.isFinite(object.fillOpacity) ? object.fillOpacity : .16, stroke: 'none' }));
        const path = svgEl('path', { d: freehandSvgPath(stroke, object.weight, { last: !live }), fill: object.color });
        if (live) drawing.path = path;
        geometry.append(path);
      }
      hitD = strokesOf(object).map(smoothSvgStroke).filter(Boolean).join(' ');
    } else if (object.kind === 'rect') {
      geometry = svgEl('rect', {
        x: Math.min(0, object.dx), y: Math.min(0, object.dy),
        width: Math.max(1, Math.abs(object.dx)), height: Math.max(1, Math.abs(object.dy)), rx: '3',
      });
    } else if (object.kind === 'ellipse') {
      geometry = svgEl('ellipse', {
        cx: object.dx / 2, cy: object.dy / 2,
        rx: Math.max(.5, Math.abs(object.dx) / 2), ry: Math.max(.5, Math.abs(object.dy) / 2),
      });
    } else {
      geometry = svgEl('path', { d: 'M0 0 L' + object.dx + ' ' + object.dy + (object.kind === 'arrow' ? arrowHead(object) : '') });
    }
    geometry.classList.add('tali-overlay-stroke');
    if (object.kind !== 'pen') {
      const filled = object.fill === 'tint';
      geometry.setAttribute('fill', filled ? (object.fillColor || object.color) : 'none');
      if (filled) geometry.setAttribute('fill-opacity', Number.isFinite(object.fillOpacity) ? object.fillOpacity : .16);
      geometry.setAttribute('stroke', object.color);
      geometry.setAttribute('stroke-width', object.weight);
      geometry.setAttribute('stroke-linecap', 'round');
      geometry.setAttribute('stroke-linejoin', 'round');
      if (object.dash) geometry.setAttribute('stroke-dasharray', `${r1(object.weight * 3 + 2)} ${r1(object.weight * 2.4 + 3)}`);
    }
    // אזור לחיצה רחב ושקוף: קל לתפוס קו דק. צורה ממולאת נתפסת גם מבפנים.
    const hit = hitD != null ? svgEl('path', { d: hitD }) : geometry.cloneNode();
    hit.removeAttribute('class');
    hit.removeAttribute('stroke-dasharray');
    hit.classList.add('tali-overlay-hit');
    hit.setAttribute('fill', object.fill === 'tint' ? 'transparent' : 'none');
    hit.setAttribute('stroke', 'transparent');
    hit.setAttribute('stroke-width', Math.max(14, object.weight + 10));
    hit.setAttribute('stroke-linecap', 'round');
    hit.setAttribute('pointer-events', object.fill === 'tint' ? 'all' : 'stroke');
    return { geometry, hit };
  }
  // 8.3: לחיצה על ישות (שרטוט, תיבה או תמונה). Shift/Ctrl: הוספה לבחירה או הוצאה ממנה.
  // ישות שכבר בתוך בחירה מרובה: הגרירה מזיזה את כל הבחירה. Alt+גרירה: גוררים עותק (המקור נשאר).
  function grabObject(object, event, { drag = true } = {}) {
    // 11.2: הזזת הערת שוליים לא פותחת את סרגל השרטוט
    if (!session && object.kind !== 'comment') { session = true; mode = 'select'; }
    // 11.6: לחיצה על משהו מחוץ לשרטוט שבעריכה: העריכה מסתיימת והוא חוזר להיות ישות אחת
    if (editing && !editing.ids.has(object.id)) exitDrawing();
    if (event.shiftKey || event.ctrlKey || event.metaKey) { select(object.id, { add: true }); return; }
    const inside = selectedObjects().some((o) => o.id === object.id);
    if (!inside) select(object.id);
    if (!drag) return;
    if (event.altKey) {
      const copies = cloneAll(selectedObjects(), 0);
      objects.push(...copies);
      sessionPen = null;
      setSelection(copies.map((c) => c.id));
      render();
    }
    moveDrag(event);
  }
  function drawHandles() {
    handles.replaceChildren();
    if (marquee) {
      const m = svgEl('rect', { x: r1(Math.min(marquee.x1, marquee.x2)), y: r1(Math.min(marquee.y1, marquee.y2)),
        width: r1(Math.abs(marquee.x2 - marquee.x1)), height: r1(Math.abs(marquee.y2 - marquee.y1)) });
      m.classList.add('tali-overlay-marquee');
      handles.append(m);
      return;
    }
    // 11.6: שרטוט ממוזג בעריכה: מסגרת מקווקוות סביב החלקים שלו
    if (editing) {
      const parts = objects.filter((o) => editing.ids.has(o.id));
      const b = parts.length && bboxOfMany(parts);
      if (b) {
        const frame = svgEl('rect', { x: r1(b.x - 10), y: r1(b.y - 10), width: r1(b.w + 20), height: r1(b.h + 20), rx: 6 });
        frame.classList.add('tali-overlay-editing');
        handles.append(frame);
      }
    }
    if (!selection.size || drawing || (mode && mode !== 'select')) return;
    const all = selectedObjects();
    const members = all.filter((o) => shapeKinds.includes(o.kind));
    // 8.3: בחירה מרובה שכוללת תיבות או תמונות: מסגרת סביב הכול, בלי ידיות (הזזה בגרירה של כל אחת מהן)
    if (all.length > members.length) {
      if (all.length < 2) return;
      const boxesOf = all.map(boundsOf);
      const x1 = Math.min(...boxesOf.map((b) => b.x)), y1 = Math.min(...boxesOf.map((b) => b.y));
      const x2 = Math.max(...boxesOf.map((b) => b.x + b.w)), y2 = Math.max(...boxesOf.map((b) => b.y + b.h));
      const frame = svgEl('rect', { x: r1(x1 - 6), y: r1(y1 - 6), width: r1(x2 - x1 + 12), height: r1(y2 - y1 + 12), rx: 3 });
      frame.classList.add('tali-overlay-frame');
      handles.append(frame);
      return;
    }
    if (!members.length) return;
    const handle = (name, x, y, round) => {
      const h = round
        ? svgEl('circle', { cx: r1(x), cy: r1(y), r: 5.5 })
        : svgEl('rect', { x: r1(x - 4.5), y: r1(y - 4.5), width: 9, height: 9, rx: 2 });
      h.classList.add('tali-overlay-handle');
      h.dataset.handle = name;
      if (!round) h.dataset.cursor = name === 'nw' || name === 'se' ? 'nwse' : 'nesw';
      h.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        event.preventDefault(); event.stopPropagation();
        handleDrag(name, event);
      });
      handles.append(h);
    };
    const only = members.length === 1 ? members[0] : null;
    if (only && (only.kind === 'line' || only.kind === 'arrow')) {
      handle('start', only.x, only.y, true);
      handle('end', only.x + only.dx, only.y + only.dy, true);
      return;
    }
    const b = bboxOfMany(members);
    const pad = 5;
    const frame = svgEl('rect', { x: r1(b.x - pad), y: r1(b.y - pad), width: r1(b.w + 2 * pad), height: r1(b.h + 2 * pad), rx: 3 });
    frame.classList.add('tali-overlay-frame');
    handles.append(frame);
    handle('nw', b.x - pad, b.y - pad);
    handle('ne', b.x + b.w + pad, b.y - pad);
    handle('sw', b.x - pad, b.y + b.h + pad);
    handle('se', b.x + b.w + pad, b.y + b.h + pad);
  }
  function drawShapes() {
    shapes.replaceChildren(...objects.filter((object) => shapeKinds.includes(object.kind)).map(shapeElement));
    drawHandles();
  }
  // עדכון של צורה אחת בלבד (בזמן ציור וגרירה): בלי לבנות מחדש את כל השכבה
  function updateShape(object) {
    const old = shapes.querySelector(`.tali-overlay-shape[data-id="${CSS.escape(object.id)}"]`);
    const next = shapeElement(object);
    if (old) old.replaceWith(next); else shapes.append(next);
  }
  let frame = 0;
  const pendingShapes = new Set();
  function scheduleUpdate(...list) {
    list.forEach((o) => pendingShapes.add(o));
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      for (const o of pendingShapes) {
        if (drawing?.object === o && drawing.path && drawing.stroke) {
          drawing.path.setAttribute('d', freehandSvgPath(drawing.stroke, o.weight, { last: false }));
        } else updateShape(o);
      }
      pendingShapes.clear();
      drawHandles();
    });
  }

  function markBoxes() {
    for (const element of boxes.children) {
      element.classList.toggle('selected', isSelected(element.dataset.id));
    }
    drawLinks();
  }
  function placeBox(object, element) {
    element.style.left = object.x + 'px';
    element.style.top = object.y + 'px';
    element.style.width = object.width + 'px';
    element.style.height = object.height + 'px';
  }
  // הזזה: כל מה שנבחר (שרטוטים, תיבות, תמונות) בגרירה. שרטוט זז ב־transform בלבד, בלי ציור מחדש.
  // 8.3: תיבות ותמונות נתחמות לרוחב הדף, ולמעלה (y >= 0); למטה הדף מתארך לבד.
  function moveDrag(event) {
    const members = selectedObjects();
    if (!members.length) return;
    const origins = members.map((item) => ({ item, x: item.x, y: item.y }));
    const start = { x: event.clientX, y: event.clientY };
    const move = (e) => {
      if (e.pointerId !== event.pointerId) return;
      let dx = (e.clientX - start.x) / scale, dy = (e.clientY - start.y) / scale;
      // הבחירה כולה זזה יחד: התחימה של תיבה אחת עוצרת את כולן, כדי שהמרחקים ביניהן לא ישתנו
      for (const p of origins) {
        if (p.item.kind === 'comment') dy = Math.max(dy, -p.y);
        if (p.item.kind === 'textbox' || p.item.kind === 'image') {
          dx = limit(dx, -p.x, Math.max(-p.x, PW() - p.item.width - p.x));
          dy = Math.max(dy, -p.y);
        }
      }
      for (const p of origins) {
        p.item.x = Math.round(p.x + dx); p.item.y = Math.round(p.y + dy);
        if (shapeKinds.includes(p.item.kind)) {
          shapes.querySelector(`.tali-overlay-shape[data-id="${CSS.escape(p.item.id)}"]`)
            ?.setAttribute('transform', 'translate(' + p.item.x + ' ' + p.item.y + ')');
        } else {
          const el = boxes.querySelector(`[data-id="${CSS.escape(p.item.id)}"]`);
          if (el) placeBox(p.item, el);
          if (p.item.kind === 'comment') p.item.side = p.item.x + p.item.width / 2 < PW() / 2 ? 'start' : 'end';
        }
      }
      if (members.some((m) => m.kind === 'comment')) drawLinks();
      drawHandles();
      const bottom = Math.max(...members.map((m) => boundsOf(m).y + boundsOf(m).h));
      if (bottom + 300 > PH()) { liveBottom = bottom; fitPage(); }
    };
    const stop = (e) => {
      if (e.pointerId !== event.pointerId) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
      liveBottom = 0;
      if (origins.some((p) => p.item.x !== p.x || p.item.y !== p.y)) { sessionPen = null; notify(); }
      else if (event.altKey) {
        // Alt+לחיצה בלי גרירה: לא משאירים עותק מיותר על המקור
        const ids = new Set(members.map((m) => m.id));
        objects = objects.filter((o) => !ids.has(o.id));
        setSelection([]);
        render();
      } else fitPage();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  }
  // ידיות: פינות משנות גודל (Shift שומר על היחס), קצוות של קו או חץ זזים לבד
  function handleDrag(name, event) {
    const members = selectedShapes();
    if (!members.length) return;
    const origs = members.map((o) => JSON.parse(JSON.stringify(o)));
    const from = bboxOfMany(origs);
    const start = { x: event.clientX, y: event.clientY };
    let moved = false;
    const move = (e) => {
      if (e.pointerId !== event.pointerId) return;
      const mx = (e.clientX - start.x) / scale, my = (e.clientY - start.y) / scale;
      moved = moved || Math.abs(mx) + Math.abs(my) > 0;
      if (name === 'start' || name === 'end') {
        Object.assign(members[0], moveLineEnd(origs[0], name, mx, my, { shift: e.shiftKey }));
      } else {
        // 8.3: ציור ביד חופשית, קבוצה או כמה שרטוטים שומרים על הפרופורציה כברירת מחדל (Shift: שינוי חופשי).
        // מלבן ואליפסה בודדים: חופשי כברירת מחדל (Shift: שומר יחס), כמו קודם.
        const ratioByDefault = members.length > 1 || members.some((m) => m.kind === 'pen' || m.kind === 'drawing');
        const box = resizeBox(from, name, mx, my, { keepRatio: ratioByDefault ? !e.shiftKey : e.shiftKey });
        members.forEach((m, i) => {
          const next = fitToBox(origs[i], from, box, box);
          if (next.strokes) delete m.points;
          Object.assign(m, next);
        });
      }
      scheduleUpdate(...members);
    };
    const stop = (e) => {
      if (e.pointerId !== event.pointerId) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
      if (moved) { sessionPen = null; drawShapes(); notify(); }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  }
  // תיבות טקסט, הערות שוליים ותמונות: שינוי גודל בידיות. 8.3: שמונה ידיות (ארבע פינות וארבע צלעות),
  // כך שאפשר להגדיל או להקטין לכל כיוון; הצלע או הפינה שמול הידית נשארת במקומה.
  // תמונה: תמיד לפי היחס המקורי (בלי עיוות). תיבת טקסט: נשארת בתוך רוחב הדף.
  const BOX_MIN = { image: [30, 20], textbox: [110, 60], comment: [110, 60] };
  const BOX_MAX = { image: [2000, 3000], textbox: [2000, 600], comment: [900, 600] };
  function boxDrag(object, event, dir, element) {
    const start = { x: event.clientX, y: event.clientY, left: object.x, top: object.y, width: object.width, height: object.height };
    const [minW, minH] = BOX_MIN[object.kind] || [30, 20];
    const [maxW0, maxH] = BOX_MAX[object.kind] || [2000, 3000];
    const ratio = start.width / Math.max(1, start.height);
    const right = start.left + start.width, bottom = start.top + start.height;
    const move = (e) => {
      if (e.pointerId !== event.pointerId) return;
      const dx = (e.clientX - start.x) / scale, dy = (e.clientY - start.y) / scale;
      const west = dir.includes('w'), east = dir.includes('e'), north = dir.includes('n'), south = dir.includes('s');
      // הגבול האופקי: תיבת טקסט ותמונה לא יוצאות מהדף
      const inPage = object.kind !== 'comment';
      const maxW = inPage ? Math.min(maxW0, west ? right : PW() - start.left) : maxW0;
      let w = start.width + (east ? dx : west ? -dx : 0);
      let h = start.height + (south ? dy : north ? -dy : 0);
      if (object.kind === 'image') {
        // פינה: לפי הכיוון שזז יותר; צלע: הצלע קובעת והשנייה לפי היחס
        if ((east || west) && (north || south)) {
          if (Math.abs(w - start.width) >= Math.abs(h - start.height) * ratio) h = w / ratio; else w = h * ratio;
        } else if (east || west) h = w / ratio;
        else w = h * ratio;
        const scale = Math.min(1, maxW / Math.max(1, w), maxH / Math.max(1, h));
        w *= scale; h *= scale;
        const grow = Math.max(minW / Math.max(1, w), minH / Math.max(1, h), 1);
        w *= grow; h *= grow;
      } else {
        w = limit(w, minW, Math.max(minW, maxW));
        h = limit(h, minH, maxH);
      }
      w = Math.round(w); h = Math.round(h);
      object.width = w; object.height = h;
      object.x = west ? right - w : start.left;
      // צלע עליונה או תחתונה בתמונה: הרוחב (לפי היחס) משתנה סביב המרכז
      if (object.kind === 'image' && !(east || west)) object.x = Math.round(start.left + (start.width - w) / 2);
      object.y = north ? Math.max(0, bottom - h) : start.top;
      if (inPage) object.x = Math.round(limit(object.x, 0, Math.max(0, PW() - object.width)));
      placeBox(object, element);
      if (object.kind === 'comment') drawShapes();
      if (object.y + h + 300 > PH()) { liveBottom = object.y + h; fitPage(); }
    };
    const stop = (e) => {
      if (e.pointerId !== event.pointerId) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
      liveBottom = 0;
      if (object.x !== start.left || object.y !== start.top || object.width !== start.width || object.height !== start.height) notify(); else fitPage();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  }
  function drawBoxes() {
    boxes.replaceChildren();
    for (const object of objects.filter((item) => item.kind === 'image')) boxes.append(freeImageElement(object));
    for (const object of objects.filter((item) => item.kind === 'textbox' || item.kind === 'comment')) {
      // 8.3: בציור לא משנים את המיקום השמור. עד 8.2 התיבה "נתחמה" כאן לגובה הדף, אבל בפתיחת מסמך
      // הדף עוד לא התארך לפי השרטוטים, ולכן תיבות נמוכות קפצו למעלה (ונשמרו כך) בכל פתיחה ויציאה.
      const element = document.createElement('div');
      element.className = 'tali-overlay-box' + (object.kind === 'comment' ? ' tali-margin-comment' : ' tali-text-box');
      element.dataset.id = object.id;
      element.style.setProperty('--box-color', object.color);
      placeBox(object, element);
      const head = document.createElement('div');
      head.tabIndex = 0;
      let downAt = null;
      if (object.kind === 'comment') {
        // 11.2: כותרת ההערה: ידית הזזה, הציטוט (לחיצה: מעבר אליו בדף), קישור/ניתוק ומחיקה
        head.className = 'tali-overlay-grip tali-note-head';
        head.innerHTML = icon('move', 14);
        const label = document.createElement('span');
        label.className = 'tali-note-quote' + (object.quote ? ' linked' : '');
        label.textContent = object.title || (object.quote ? shortQuote(object.quote) : 'הערה ללא שם');
        label.dataset.tip = object.quote
          ? `${object.title ? shortQuote(object.quote) + ' · ' : ''}לחיצה: מעבר לציטוט בדף · גרירה: הזזת ההערה`
          : 'אפשר לתת שם להערה בכפתור העיפרון · גרירה: הזזת ההערה';
        label.addEventListener('click', (event) => {
          if (!object.quote || !downAt || Math.hypot(event.clientX - downAt.x, event.clientY - downAt.y) >= CLICK_SLOP) return;
          if (!flashQuote(object)) label.dataset.tip = 'הציטוט כבר לא נמצא במסמך (הטקסט השתנה). אפשר לקשר מחדש';
        });
        const tools = document.createElement('span');
        tools.className = 'tali-note-tools';
        const tool = (name, tip, run) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'tali-note-tool';
          b.innerHTML = icon(name, 14);
          b.dataset.tip = tip;
          b.setAttribute('aria-label', tip);
          b.addEventListener('pointerdown', (event) => { event.preventDefault(); event.stopPropagation(); });
          b.addEventListener('click', (event) => { event.stopPropagation(); run(b); });
          tools.append(b);
          return b;
        };
        tool('edit', object.title ? 'שינוי שם ההערה' : 'הוספת שם להערה', () => {
          const input = document.createElement('input');
          input.className = 'tali-note-title-input';
          input.type = 'text';
          input.maxLength = 160;
          input.value = object.title || '';
          input.placeholder = 'שם ההערה';
          label.replaceWith(input);
          input.focus(); input.select();
          let done = false;
          const finish = (save) => {
            if (done) return;
            done = true;
            if (save) object.title = input.value.replace(/\s+/g, ' ').trim().slice(0, 160);
            drawBoxes();
            if (save) notify();
          };
          input.addEventListener('pointerdown', (event) => event.stopPropagation());
          input.addEventListener('keydown', (event) => {
            event.stopPropagation();
            if (event.key === 'Enter') { event.preventDefault(); finish(true); }
            else if (event.key === 'Escape') { event.preventDefault(); finish(false); }
          });
          input.addEventListener('blur', () => finish(true));
        });
        if (object.quote) tool('unlink', 'ניתוק ההערה מהציטוט', () => setQuote(object, ''));
        else tool('link', 'קישור לציטוט: מסמנים טקסט בדף', () => startLinking(object.id));
        let armed = 0;
        tool('trash', 'מחיקת ההערה', (b) => {
          // הערה עם תוכן: לחיצה ראשונה מבקשת אישור (הכפתור נצבע), השנייה מוחקת
          if (object.text.trim() && !armed) {
            b.classList.add('confirm');
            b.dataset.tip = 'לחיצה נוספת מוחקת את ההערה';
            armed = setTimeout(() => { armed = 0; b.classList.remove('confirm'); b.dataset.tip = 'מחיקת ההערה'; }, 2500);
            return;
          }
          clearTimeout(armed);
          deleteComment(object);
        });
        head.append(label, tools);
        element.addEventListener('pointerenter', () => { hoverId = object.id; drawLinks(); });
        element.addEventListener('pointerleave', () => { if (hoverId === object.id) { hoverId = null; drawLinks(); } });
      } else {
        // 7.7: בלי פס כותרת. ידית הזזה קטנה מעל התיבה, רק בריחוף או כשהיא נבחרה
        head.className = 'tali-overlay-grip tali-box-move';
        head.innerHTML = icon('grip', 14);
      }
      head.dataset.tip = 'גרירה מזיזה את התיבה';
      head.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        downAt = { x: event.clientX, y: event.clientY };
        grabObject(object, event);
        head.focus({ preventScroll: true });
      });
      const field = document.createElement('textarea');
      field.className = 'tali-overlay-text';
      // 7.7: תיבה ריקה עם dir="auto" נקבעת משמאל לימין (אין טקסט לזהות ממנו), ולכן הייתה מיושרת שמאלה.
      // ריקה: לפי כיוון הדף (ימין לשמאל כברירת מחדל). עם טקסט: אוטומטי, לפי השפה.
      const pageDir = () => getComputedStyle(page).direction === 'ltr' ? 'ltr' : 'rtl';
      const setDir = () => { field.dir = field.value.trim() ? 'auto' : pageDir(); };
      field.spellcheck = true;
      field.placeholder = object.kind !== 'comment' ? 'כתוב כאן…' : object.quote ? 'הערה לציטוט…' : 'הערה…';
      // 11.2: Esc בהערה מחוץ לסשן שרטוט: יציאה מהתיבה וביטול הבחירה
      if (object.kind === 'comment') field.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || session) return;
        event.preventDefault(); event.stopPropagation();
        field.blur(); select(null);
      });
      field.value = object.text;
      setDir();
      field.addEventListener('focus', () => { if (!(selection.size === 1 && isSelected(object.id))) select(object.id); });
      field.addEventListener('input', () => {
        setDir();
        object.text = field.value.slice(0, 20000); notify({ typing: true });
      });
      element.append(head, field);
      addResizeHandles(object, element, 'שינוי גודל התיבה');
      boxes.append(element);
    }
    markBoxes();
  }
  // 8.3: שמונה ידיות לשינוי גודל: ארבע פינות וארבע צלעות (במקום ידית אחת בפינה הימנית התחתונה)
  const BOX_HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
  function addResizeHandles(object, element, tip) {
    for (const dir of BOX_HANDLES) {
      const handle = document.createElement('span');
      handle.className = 'tali-overlay-resize';
      handle.dataset.dir = dir;
      if (dir === 'se') handle.dataset.tip = tip;
      handle.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        event.preventDefault(); event.stopPropagation();
        if (!session) { session = true; mode = 'select'; }
        select(object.id);
        boxDrag(object, event, dir, element);
      });
      element.append(handle);
    }
  }
  // 7.8: תמונה חופשית על הדף, כמו תיבת טקסט: גרירה של התמונה עצמה מזיזה, ידית עגולה בפינה משנה גודל
  // (שומר יחס), "החזרה לטקסט" מחזירה אותה לטקסט, Delete מוחק אותה מהדף (הקובץ עצמו נשאר בכספת).
  // נשמרת בשכבה (TALI-OVERLAY בסוף הקובץ), ולכן באובסידיאן היא לא מוצגת על הדף.
  function freeImageElement(object) {
    const element = document.createElement('div');
    element.className = 'tali-overlay-box tali-free-image';
    element.dataset.id = object.id;
    placeBox(object, element);
    const box = document.createElement('div');
    const img = document.createElement('img');
    img.draggable = false;
    img.alt = object.alt || '';
    box.append(img);
    const urls = (resolveImage && resolveImage(object)) || [];
    let attempt = 0;
    img.src = urls[0] || '';
    img.addEventListener('error', () => {
      if (++attempt < urls.length) img.src = urls[attempt];
      else element.classList.add('broken');
    });
    // הגודל הטבעי נשמר בין ציורים של השכבה (drawBoxes בונה את התמונות מחדש)
    let natural = naturalSizes.get(object.src) || null;
    img.addEventListener('load', () => {
      natural = { w: img.naturalWidth, h: img.naturalHeight };
      naturalSizes.set(object.src, natural);
      paint();
    });
    box.dataset.tip = 'גרירה מזיזה את התמונה';
    box.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      grabObject(object, event);
      toolbar.focus({ preventScroll: true });
    });
    const backToText = () => {
      if (!onReturnImage || onReturnImage(object) === false) return;
      objects = objects.filter((item) => item !== object);
      setSelection([...selection].filter((id) => id !== object.id));
      render(); notify();
    };
    // 11.6: עיצוב תמונה, כמו בתמונה שבתוך הטקסט. הגודל הוא התיבה עצמה (תמיד לפי היחס).
    const formatOf = () => cleanFormat({ rotate: object.rotate, flipH: object.flipH, flipV: object.flipV, crop: object.crop, styles: object.styles });
    const fitRatio = (f) => {
      // הגובה לפי היחס של החלק הגלוי (אחרי חיתוך וסיבוב); הרוחב נשמר, והמרכז במקומו
      const ratio = natural ? visibleRatio(natural, f) : null;
      if (!ratio) return;
      const h = Math.max(20, Math.round(object.width / ratio));
      object.y = Math.max(0, Math.round(object.y + (object.height - h) / 2));
      object.height = h;
    };
    const setFormat = (f, { refit = false } = {}) => {
      const before = formatOf();
      const turned = (f.rotate - before.rotate + 360) % 180 !== 0;
      if (turned && !natural) {
        // בלי הגודל הטבעי: רוחב וגובה מתחלפים סביב המרכז
        const cx = object.x + object.width / 2, cy = object.y + object.height / 2;
        [object.width, object.height] = [object.height, object.width];
        object.x = Math.round(cx - object.width / 2); object.y = Math.max(0, Math.round(cy - object.height / 2));
      }
      for (const key of ['rotate', 'flipH', 'flipV', 'crop']) delete object[key];
      delete object.styles;
      if (f.rotate) object.rotate = f.rotate;
      if (f.flipH) object.flipH = true;
      if (f.flipV) object.flipV = true;
      if (f.crop) object.crop = f.crop;
      if (f.styles.length) object.styles = [...f.styles];
      if (refit || turned || String(f.crop) !== String(before.crop)) fitRatio(f);
      object.x = Math.round(limit(object.x, 0, Math.max(0, PW() - object.width)));
      placeBox(object, element);
      paint();
      notify();
    };
    const tools = document.createElement('div');
    const toolbarApi = pictureToolbar(tools, element, {
      get: formatOf,
      set: (f) => setFormat(cleanFormat(f)),
      natural: () => natural,
      layout: 'free',
      onInline: backToText,
      // 13.5: לכל תמונה: הטקסט ממשיך מתחתיה או שהיא מכסה אותו. שווה להגדרה הכללית = בלי ערך (עוקב אחריה)
      textWrap: wrapping ? {
        get: () => object.textWrap || wrap.mode(),
        set: (v) => {
          if (v === wrap.mode()) delete object.textWrap; else object.textWrap = v;
          if (anchorable(object)) anchorObject(object, { natural: true });
          notify();
        },
      } : null,
      size: () => ({ w: object.width, h: object.height }),
      setSize: (w) => {
        const ratio = object.width / Math.max(1, object.height);
        object.width = Math.round(limit(w, 30, 2000));
        object.height = Math.round(limit(object.width / ratio, 20, 3000));
        object.x = Math.round(limit(object.x, 0, Math.max(0, PW() - object.width)));
        placeBox(object, element); paint(); notify();
      },
      reset: () => setFormat(cleanFormat({}), { refit: true }),
      getAlt: () => object.alt || '',
      setAlt: (alt) => { if (alt) object.alt = alt.slice(0, 300); else delete object.alt; img.alt = object.alt || ''; notify(); },
      src: () => img.currentSrc || img.src,
      extra: [
        ...(onEditImage ? [{ icon: 'editDrawing', label: 'עריכת הציור', show: () => !isDrawingImage || isDrawingImage(object), run: () => onEditImage(object) }] : []),
        ...(onReturnImage ? [{ icon: 'undo', label: 'החזרה לטקסט', run: backToText }] : []),
      ],
    });
    const paint = () => { renderPicture(box, img, formatOf(), natural, { fill: true, aspect: object.width / Math.max(1, object.height) }); toolbarApi.refresh(); };
    paint();
    element.append(box, tools);
    addResizeHandles(object, element, 'שינוי גודל התמונה (שומר על היחס)');
    return element;
  }
  // 8.0: כל השרטוטים (עט, קו, חץ, מלבן, אליפסה) כ־SVG עצמאי, להמרה לתמונה רגילה (המרה ל־Markdown רגיל).
  // x, y: הפינה בקואורדינטות הדף; w, h: הגודל בפיקסלים של הדף. null כשאין שרטוטים.
  // 11.6: ids = רק השרטוטים האלה (המרה לתמונה). vector: השרטוטים עצמם, יחסית לפינה (x, y), לשמירה בתוך ה־PNG.
  function exportShapes(ids = null) {
    const list = objects.filter((o) => shapeKinds.includes(o.kind) && (!ids || ids.includes(o.id)));
    if (!list.length) return null;
    const b = bboxOfMany(list);
    const pad = 12;
    const x = Math.floor(b.x - pad), y = Math.floor(b.y - pad);
    const w = Math.ceil(b.w + 2 * pad), h = Math.ceil(b.h + 2 * pad);
    const svg = svgEl('svg', { xmlns: NS, width: w, height: h, viewBox: `${x} ${y} ${w} ${h}` });
    for (const object of list) {
      const g = shapeElement(object);
      g.querySelectorAll('.tali-overlay-hit').forEach((e) => e.remove());
      svg.append(g);
    }
    const vector = { v: 1, w, h, items: cleanOverlayObjects(list).map(({ id, group, ...o }) => ({ ...o, x: r1(o.x - x), y: r1(o.y - y) })) };
    return { svg: new XMLSerializer().serializeToString(svg), x, y, w, h, vector };
  }
  function addImage(input) {
    const [object] = cleanOverlayObjects([{ ...input, kind: 'image', id: makeId() }]);
    if (!object) return null;
    object.x = Math.round(limit(object.x, 0, Math.max(0, PW() - object.width)));
    object.y = Math.round(Math.max(0, object.y));
    objects.push(object);
    session = true; mode = 'select';
    render();
    select(object.id);
    notify();
    return object.id;
  }
  function render() { drawShapes(); drawBoxes(); updateToolbar(); }

  const penPoints = (object) => object.strokes.reduce((sum, item) => sum + item.length, 0);
  // המחק: כל משיכה של עט נמחקת לבד; קו, חץ, מלבן ועיגול נמחקים כשנוגעים בקו שלהם
  function hitsShape(object, x, y, reach) {
    if (object.kind === 'line' || object.kind === 'arrow') return nearPolyline([[0, 0], [object.dx, object.dy]], x, y, reach);
    if (object.kind === 'rect') return nearPolyline([[0, 0], [object.dx, 0], [object.dx, object.dy], [0, object.dy], [0, 0]], x, y, reach);
    if (object.kind === 'ellipse') {
      const rx = Math.abs(object.dx) / 2 || 1, ry = Math.abs(object.dy) / 2 || 1;
      const nx = (x - object.dx / 2) / rx, ny = (y - object.dy / 2) / ry;
      return Math.abs(Math.hypot(nx, ny) - 1) * Math.min(rx, ry) <= reach;
    }
    return false;
  }
  // דלי הוא פעולה על צורה קיימת. הוא לא משנה את סגנון הציור הבא ולא את צבע קו המתאר.
  function bucketObject(object) {
    if (object.kind === 'drawing') {
      let changed = false;
      for (const part of object.parts || []) if (bucketObject(part)) changed = true;
      return changed;
    }
    if (!['pen', 'rect', 'ellipse'].includes(object.kind)) return false;
    if (object.kind === 'pen' && !strokesOf(object).some((stroke) => closedStrokePath(stroke, object.weight))) return false;
    if (fillOpacity <= 0) {
      if (object.fill !== 'tint') return false;
      delete object.fill; delete object.fillColor; delete object.fillOpacity;
      return true;
    }
    object.fill = 'tint'; object.fillColor = fillColor; object.fillOpacity = fillOpacity;
    return true;
  }
  // מוחק מצורה אחת (או מחלק של שרטוט ממוזג) את מה שבנקודה (x, y) שיחסית אליה. מחזיר 'gone' (הצורה כולה
  // נמחקה), 'changed' (נמחקו משיכות או חלקים ממשיכה) או null. 11.6: במחק חלקי משיכות העט נחתכות.
  function eraseFrom(object, x, y) {
    const reach = 8 + object.weight / 2;
    if (object.kind === 'pen') {
      const strokes = strokesOf(object);
      let keep;
      if (eraseMode === 'part') {
        keep = strokes.flatMap((stroke) => {
          const pieces = eraseFromStroke(stroke, x, y, Math.max(5, reach - 2));
          return pieces.length === 1 && pieces[0] === stroke ? [stroke] : pieces.map((s) => simplifyStroke(s, 0.6)).filter((s) => s.length > 1);
        });
        const total = keep.reduce((n, s) => n + s.length, 0);
        if (keep.length > 200 || total > 2500) return null; // מעבר לגבול של עט אחד: לא חותכים עוד
        if (keep.length === strokes.length && keep.every((s, i) => s === strokes[i])) return null;
      } else {
        keep = strokes.filter((stroke) => !nearPolyline(stroke, x, y, reach));
        if (keep.length === strokes.length) return null;
      }
      object.strokes = keep;
      delete object.points;
      return keep.length ? 'changed' : 'gone';
    }
    if (object.kind === 'drawing') {
      let changed = false;
      object.parts = (object.parts || []).filter((part) => {
        const r = eraseFrom(part, x - part.x, y - part.y);
        if (r) changed = true;
        return r !== 'gone';
      });
      if (!changed) return null;
      return object.parts.length ? 'changed' : 'gone';
    }
    return hitsShape(object, x, y, reach) ? 'gone' : null;
  }
  function eraseAt(p) {
    let changed = false;
    for (const object of [...objects]) {
      if (!shapeKinds.includes(object.kind)) continue;
      const r = eraseFrom(object, p.x - object.x, p.y - object.y);
      if (!r) continue;
      changed = true;
      if (r === 'gone') objects = objects.filter((item) => item !== object);
    }
    if (changed) { drawing.erased = true; sessionPen = null; drawShapes(); }
  }

  // ===== ציור: לחיצה, גרירה, ולחיצה שנייה =====
  function cancelPending() {
    if (drawing?.phase !== 'click') return;
    objects = objects.filter((o) => o !== drawing.object);
    drawing = null;
    drawShapes(); updateToolbar();
  }
  function beginDrawing(event) {
    if (!enabled || !drawTools.includes(mode) || event.button !== 0) return;
    event.preventDefault();
    const p = point(event);
    // בדלי מטפלים באירוע של הצורה עצמה. לחיצה על שטח ריק אינה מציירת ישות חדשה.
    if (mode === 'fill') return true;
    // צורה שמחכה ללחיצה השנייה: הלחיצה הזו קובעת את הסוף
    if (drawing?.phase === 'click') {
      Object.assign(drawing.object, dragShape(drawing.object.kind, drawing.start, p, { shift: event.shiftKey, alt: event.altKey }));
      finishShape();
      return true;
    }
    if (mode === 'eraser') {
      drawing = { pointerId: event.pointerId, eraser: true, erased: false };
      if (event.currentTarget === svg) svg.setPointerCapture(event.pointerId);
      eraseAt(p);
      return true;
    }
    let object, stroke;
    if (mode === 'pen') {
      object = sessionPen && objects.includes(sessionPen) ? sessionPen : null;
      const full = object && (object.strokes.length >= PEN_STROKES || penPoints(object) >= PEN_POINTS);
      if (!object || full || object.color !== color || object.weight !== weight) {
        // ישות חדשה באותה קבוצה: כשהעט מלא, או כשהצבע או העובי השתנו באמצע
        let g;
        if (object) g = object.group || (object.group = groupId());
        object = { id: makeId(), kind: 'pen', x: Math.round(p.x), y: Math.round(p.y), color, weight, strokes: [],
          ...(g && !editing ? { group: g } : {}) };
        objects.push(object);
        joinEditing(object);
        sessionPen = object;
      }
      stroke = [[r1(p.x - object.x), r1(p.y - object.y)]];
      object.strokes.push(stroke);
    } else {
      object = { id: makeId(), kind: mode, ...dragShape(mode, p, p), color, weight,
        ...(dash && mode !== 'pen' ? { dash: true } : {}) };
      objects.push(object);
      joinEditing(object);
    }
    drawing = { pointerId: event.pointerId, pointerType: event.pointerType, object, stroke, start: p, phase: 'press',
      downX: event.clientX, downY: event.clientY };
    if (event.currentTarget === svg) svg.setPointerCapture(event.pointerId);
    updateShape(object);
    return true;
  }
  svg.addEventListener('pointerdown', beginDrawing);
  window.addEventListener('pointermove', (event) => {
    if (!drawing) return;
    // בהמתנה ללחיצה השנייה העכבר כבר לא לחוץ, ולכן מקבלים כל תזוזה של אותו סוג מצביע
    if (drawing.phase === 'click' ? event.pointerType !== drawing.pointerType : drawing.pointerId !== event.pointerId) return;
    if (drawing.eraser) { eraseAt(point(event)); return; }
    const object = drawing.object;
    if (object.kind === 'pen') {
      const events = event.getCoalescedEvents ? event.getCoalescedEvents() : [];
      for (const ev of events.length ? events : [event]) {
        const p = point(ev);
        const x = r1(p.x - object.x), y = r1(p.y - object.y);
        const prev = drawing.stroke[drawing.stroke.length - 1];
        if ((x - prev[0]) ** 2 + (y - prev[1]) ** 2 >= 1 && penPoints(object) < 2500) drawing.stroke.push([x, y]);
      }
    } else {
      Object.assign(object, dragShape(object.kind, drawing.start, point(event), { shift: event.shiftKey, alt: event.altKey }));
    }
    // ציור קרוב לתחתית: הדף מתארך כבר בזמן המשיכה (fitPage)
    const y = point(event).y;
    if (y > liveBottom) { liveBottom = y; if (y + 300 > PH()) fitPage(); }
    scheduleUpdate(object);
  });
  function finishShape() {
    const object = drawing.object;
    if (Math.abs(object.dx) < 4 && Math.abs(object.dy) < 4) {
      // שתי לחיצות באותו מקום: צורה בגודל ברירת מחדל, ואפשר לשנות אותה מיד בידיות
      Object.assign(object, dragShape(object.kind, drawing.start, {
        x: drawing.start.x + 90, y: drawing.start.y + (object.kind === 'line' || object.kind === 'arrow' ? 0 : 56),
      }));
    }
    drawing = null;
    session = true;
    mode = 'select';
    setSelection([object.id]);
    drawShapes(); markBoxes(); updateToolbar();
    notify();
    toolbar.focus({ preventScroll: true });
  }
  const finish = (event) => {
    if (!drawing || drawing.pointerId !== event.pointerId || drawing.phase === 'click') return;
    if (drawing.eraser) {
      const erased = drawing.erased;
      drawing = null;
      if (erased) notify();
      return;
    }
    const object = drawing.object;
    if (object.kind === 'pen') {
      const p = point(event);
      const stroke = drawing.stroke;
      const end = [r1(p.x - object.x), r1(p.y - object.y)];
      const prev = stroke[stroke.length - 1];
      if (Math.hypot(end[0] - prev[0], end[1] - prev[1]) >= 1 && penPoints(object) < 2500) stroke.push(end);
      // עיבוד אחרי המשיכה: הסרת רעד העכבר. הקו המוצג נבנה מחדש עם "סוף" עגול.
      const simple = simplifyStroke(stroke, 0.8);
      stroke.splice(0, stroke.length, ...(simple.length ? simple : [stroke[0]]));
      if (stroke.length === 1) stroke.push([stroke[0][0] + 0.5, stroke[0][1] + 0.5]);
      drawing = null;
      updateShape(object);
      notify();
      return;
    }
    const moved = Math.hypot(event.clientX - drawing.downX, event.clientY - drawing.downY);
    if (drawing.phase === 'press' && !(moved >= CLICK_SLOP)) {
      // לחיצה בלי גרירה: הצורה ממשיכה אחרי העכבר עד הלחיצה הבאה
      drawing.phase = 'click';
      if (svg.hasPointerCapture?.(event.pointerId)) svg.releasePointerCapture(event.pointerId);
      updateToolbar();
      return;
    }
    finishShape();
  };
  window.addEventListener('pointerup', finish);
  window.addEventListener('pointercancel', (event) => {
    if (drawing?.phase === 'click') return;
    finish(event);
  });

  // Clicking outside the drawing canvas and its tools exits the active session.
  // Clicks on the page itself are reserved for drawing (with a drawing tool) or for selecting objects.
  window.addEventListener('pointerdown', (event) => {
    if (!enabled || !session) return;
    // 11.6: תפריטי עיצוב התמונה (.pic-menu) הם חלק מהעבודה על הדף
    if (toolbar.contains(event.target) || event.target.closest?.('.pic-menu') || document.querySelector('dialog[open]')) return;
    const onItem = event.target.closest?.('.tali-overlay-shape, .tali-overlay-handles, .tali-overlay-box');
    // 8.3: כלי הבחירה, על מקום ריק (בדף או סביבו): גרירה מציירת מלבן בחירה. לחיצה בלי גרירה על הטקסט
    // חוזרת לכתיבה באותה נקודה (כמו קודם), ומחוץ לדף מסיימת את הסשן.
    if (mode === 'select' && !onItem && event.button === 0 && page.closest('#pageWrap')?.contains(event.target)) {
      startMarquee(event, page.contains(event.target));
      return;
    }
    if (page.contains(event.target)) return;
    // Starting in the surrounding workspace is valid: coordinates may begin outside the paper,
    // and the stroke can enter it naturally instead of the tool being cancelled.
    if (drawTools.includes(mode) && page.closest('#pageWrap')?.contains(event.target)) {
      event.stopPropagation();
      beginDrawing(event);
      return;
    }
    endSession();
  }, true);

  // מלבן בחירה (8.3). preventDefault על pointerdown מונע את ה־mousedown של העורך, ולכן לא נבחר טקסט בזמן הגרירה.
  function startMarquee(event, onPage) {
    event.preventDefault();
    const add = event.shiftKey || event.ctrlKey || event.metaKey;
    const before = add ? [...selection] : [];
    const p0 = point(event);
    const down = { x: event.clientX, y: event.clientY };
    let active = false;
    const move = (e) => {
      if (e.pointerId !== event.pointerId) return;
      if (!active && Math.hypot(e.clientX - down.x, e.clientY - down.y) < CLICK_SLOP) return;
      active = true;
      const p = point(e);
      marquee = { x1: p0.x, y1: p0.y, x2: p.x, y2: p.y };
      const x1 = Math.min(p0.x, p.x), x2 = Math.max(p0.x, p.x), y1 = Math.min(p0.y, p.y), y2 = Math.max(p0.y, p.y);
      const hits = objects.filter((o) => {
        const b = boundsOf(o);
        return b.x <= x2 && b.x + b.w >= x1 && b.y <= y2 && b.y + b.h >= y1;
      }).map((o) => o.id);
      setSelection([...new Set([...before, ...hits])]);
      drawHandles(); markBoxes(); updateToolbar();
    };
    const up = (e) => {
      if (e.pointerId !== event.pointerId) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      marquee = null;
      if (active) {
        const first = selectedObjects()[0];
        if (first) adoptStyle(first);
        drawShapes(); markBoxes(); updateToolbar();
        toolbar.focus({ preventScroll: true });
        return;
      }
      if (add) return;
      endSession();
      if (onPage && e.type === 'pointerup') onTextClick?.(e.clientX, e.clientY);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  // 11.2: מחוץ לסשן שרטוט (הערה שנבחרה): לחיצה מחוץ לתיבות מבטלת את הבחירה
  window.addEventListener('pointerdown', (event) => {
    if (!enabled || session || !selection.size || placing) return;
    if (event.target.closest?.('.tali-overlay-box, .pic-menu')) return;
    setSelection([]); markBoxes(); drawHandles();
  }, true);

  window.addEventListener('keydown', (event) => {
    if (!enabled || !session) return;
    // בתיבת טקסט על הדף ובשדות של הסרגל המקלדת שייכת לשדה. העורך עצמו לא נחשב: בזמן סשן ציור
    // הוא רק "מחזיק" פוקוס ישן, ומקש שיגיע אליו ימחק או יכתוב טקסט מתחת לשרטוט.
    const inText = event.target.closest?.('textarea, input:not([type="color"])');
    const ctrl = event.ctrlKey || event.metaKey;
    // 8.3: stopImmediatePropagation: קיצורי האפליקציה (renderer.js) מאזינים על אותו window, ו־stopPropagation לבד
    // לא עוצר אותם (כך Ctrl+G בסשן פתח את גרף הקישורים במקום למזג)
    const stop = () => { event.preventDefault(); event.stopImmediatePropagation(); };
    if (event.key === 'Escape') {
      if (drawing?.phase === 'click') cancelPending();
      else if (editing) { exitDrawing(); updateToolbar(); }
      else endSession();
      stop();
      return;
    }
    if (inText || document.querySelector('dialog[open]')) return;
    if (ctrl && !event.altKey) {
      // לפי מיקום המקש (code), כך שזה עובד גם במקלדת עברית
      const isUndo = event.code === 'KeyZ' && !event.shiftKey;
      const isRedo = event.code === 'KeyY' || (event.code === 'KeyZ' && event.shiftKey);
      if (isUndo || isRedo) { (isUndo ? undo : redo)(); stop(); return; }
      if (event.code === 'KeyD') { duplicateSelection(); stop(); return; }
      // 8.3: מיזוג ופירוק, בחירת הכול, העתקה וגזירה של שרטוטים
      if (event.code === 'KeyG') { (event.shiftKey ? ungroupSelection : mergeSelection)(); stop(); return; }
      if (event.code === 'KeyA') {
        mode = 'select'; setSelection(objects.map((o) => o.id));
        drawShapes(); markBoxes(); updateToolbar(); stop(); return;
      }
      if (event.code === 'KeyC') { if (copySelection()) { pasteCount = 0; stop(); } return; }
      if (event.code === 'KeyX') { if (copySelection()) { pasteCount = 0; deleteSelection(); } stop(); return; }
      // Ctrl+V לא נעצר כאן: אירוע paste מגיע ל־renderer.js, שמדביק תמונה מהלוח או את השרטוטים שהועתקו (pasteClip)
      if (event.code === 'KeyV') return;
      // עריכה בעורך שמתחת (עיצוב) לא קורית בזמן ציור
      if (['KeyB', 'KeyI', 'KeyU'].includes(event.code)) stop();
      return;
    }
    if (event.altKey) return;
    if ((event.key === 'Delete' || event.key === 'Backspace') && selection.size) { deleteSelection(); stop(); return; }
    if (event.key === 'Enter' && !selection.size) { endSession(); stop(); return; }
    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (arrows[event.key] && selection.size) {
      const step = event.shiftKey ? 10 : 1;
      nudge(arrows[event.key][0] * step, arrows[event.key][1] * step); stop(); return;
    }
    const tool = tools.find((t) => t[3] === event.code);
    if (tool && !event.shiftKey) { setMode(tool[0]); stop(); return; }
    // בזמן ציור אין להקליד או למחוק במסמך שמתחת
    if (event.key.length === 1 || ['Backspace', 'Delete', 'Enter', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) stop();
  }, true);

  return {
    // 11.6: בזמן עריכה של שרטוט ממוזג נשמר השרטוט כישות אחת (כמו שיהיה אחרי היציאה מהעריכה)
    getItems: () => cleanOverlayObjects(editing ? mergedEditing().items : objects),
    // 8.4: pageWidth = רוחב הדף שאליו הקואורדינטות שמורות. בלי (מסמך ישן או חדש): רוחב הדף מההגדרות.
    setItems: (items, { pageWidth } = {}) => {
      refWidth = Number.isFinite(pageWidth) && pageWidth >= 200 ? pageWidth : cssPageWidth();
      root.style.width = '';
      stopPlacement(); stopLinking(); hoverId = null; editing = null; closeMenus();
      // תיבות טקסט צפות מגרסאות ישנות נטענות כתיבות הערה. כך יש בממשק סוג צף אחד בלבד,
      // בלי לאבד את התוכן או המיקום של מסמכים קיימים.
      objects = cleanOverlayObjects(items).map((object) => {
        if (object.kind !== 'textbox') return object;
        const { fixed: _fixed, anchor: _anchor, ...legacy } = object;
        return { ...legacy, kind: 'comment', quote: '', side: object.x + object.width / 2 < PW() / 2 ? 'start' : 'end' };
      });
      setSelection([]); mode = null; session = false; drawing = null; sessionPen = null; marquee = null; render();
      resetHistory();
      // 11.8: אחרי שהעורך צייר את המסמך החדש: מיקום לפי העוגנים (ועיגון של ישויות ממסמכים ישנים)
      requestAnimationFrame(() => scheduleRelayout());
    },
    setEnabled: (value) => {
      enabled = !!value;
      root.hidden = !enabled;
      if (!enabled) { stopPlacement(); stopLinking(); hoverId = null; }
      if (!enabled && editing) exitDrawing({ quiet: true });
      if (!enabled) { mode = null; session = false; setSelection([]); drawing = null; sessionPen = null; marquee = null; closeMenus(); }
      if (!enabled && wrapping) anchors.setSpacers([]); // 13.5
      render();
      if (enabled) requestAnimationFrame(() => scheduleRelayout());
    },
    mapAnchors, // 11.8: editor transactions (renderer.js)
    // 13.5: ההגדרה של טקסט ותמונות חופשיות השתנתה: עיגון מחדש מהמקום הנוכחי (בסיס המדידה משתנה), ואז סידור
    refreshWrap: (reanchor = true) => {
      if (!anchors || !enabled) return;
      if (reanchor) for (const o of objects) if (o.kind === 'image' && anchorable(o)) anchorObject(o, { natural: true });
      scheduleRelayout();
    },
    setMode: (next) => setMode(next),
    inSession: () => enabled && session,
    getPageWidth: () => PW(),
    // 8.4: המרה בין פיקסלים על הדף (מפינת #page, על המסך) לקואורדינטות השכבה
    toLayer: (px) => px / scale,
    toScreen: (v) => v * scale,
    pasteClip,
    // 8.3: תמונה מודבקת מוצגת מיד; כשהשמירה לקובץ מסתיימת, המקור מתעדכן לשם הסופי
    updateImage: (id, change) => {
      const object = objects.find((o) => o.id === id && o.kind === 'image');
      if (!object) return false;
      Object.assign(object, change);
      drawBoxes(); notify();
      return true;
    },
    removeItem: (id) => {
      if (!objects.some((o) => o.id === id)) return;
      objects = objects.filter((o) => o.id !== id);
      setSelection([...selection].filter((x) => x !== id));
      render(); notify();
    },
    addImage,
    addNote,
    startPlacement,
    exportShapes,
    openDrawing,
    // 11.6: השרטוט שנשמר בתוך תמונה חוזר לדף כשרטוט שאפשר לערוך
    addVector,
    inEditing: () => !!editing,
  };
}
