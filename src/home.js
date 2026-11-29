// מסך הבית: מוצג כשאין מסמך פתוח (גם בהפעלה). רקע דינמי עדין, וכרטיסים:
//   followUp  משימות להמשך מכל המסמכים (הפונקציה של Ctrl+Shift+T)
//   ghosts    מסמכי רפאים: קישורים למסמכים שעוד לא נוצרו
//   board     לוח משימות כלליות: הערה רגילה בכספת (ברירת מחדל "משימות.md" בראש הכספת), עם "- [ ] משימה"
// "התאמה" מאפשר לשנות סדר (גרירה או חצים) ולהסתיר כרטיסים. נשמר ב־tali:home.
import { icon } from './icons.js';
import { extractTasks } from '../vault-data.js';

const CARDS = {
  pinned: { title: 'מסמכים נעוצים', icon: 'pin' },
  updates: { title: 'גרסה ועדכונים', icon: 'info' },
  followUp: { title: 'משימות להמשך', icon: 'taskSection' },
  ghosts: { title: 'מסמכי רפאים', icon: 'ghost' },
  board: { title: 'לוח משימות', icon: 'board' },
};
const DEFAULT_LAYOUT = { order: ['pinned', 'updates', 'followUp', 'ghosts', 'board'], hidden: [] };
const BOARD_NAME = 'משימות';
const LIMIT = 8;
const plainMarkdown = (text) => String(text || '')
  .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
  .replace(/`([^`]+)`/g, '$1')
  .replace(/\*\*([^*]+)\*\*/g, '$1')
  .replace(/__([^_]+)__/g, '$1');

// api: { getRoot, sep, vaultIndex, openNote, openTask, toggleTask, createGhost, showTasks, showGhosts, read, write, createNote, exists, onChanged }
export function createHome({ el, store, api }) {
  let editing = false;
  const layout = () => {
    const s = store.get('tali:home', null) || {};
    const order = (s.order || []).filter((k) => CARDS[k]);
    // כרטיס חדש (למשל "מסמכים נעוצים" ב־8.5) נכנס במקום שלו בסדר ברירת המחדל, גם אצל מי שכבר סידר
    DEFAULT_LAYOUT.order.forEach((k, i) => {
      if (order.includes(k)) return;
      const prev = DEFAULT_LAYOUT.order.slice(0, i).reverse().find((x) => order.includes(x));
      order.splice(prev ? order.indexOf(prev) + 1 : 0, 0, k);
    });
    return { order, hidden: (s.hidden || []).filter((k) => CARDS[k]) };
  };
  const saveLayout = (l) => store.set('tali:home', l);
  const boardPath = () => api.getRoot() + api.sep() + BOARD_NAME + '.md';

  // refresh: false (שינוי סדר, הסתרה, מצב התאמה): מציירים מהנתונים שכבר נטענו, בלי לקרוא שוב את כל הכספת
  let token = 0, cache = null;
  async function render({ refresh = true } = {}) {
    const my = ++token;
    if (refresh || !cache) {
      // מציירים מיד חיווי סריקה נפרד, ורק אחר כך קוראים את הכספת.
      // בכספת גדולה, או בתיקייה מסונכרנת בענן שהקבצים בה עוד לא ירדו למחשב, הקריאה יכולה לקחת זמן רב
      if (!cache) draw(null, null, null);
      const infoPromise = Promise.all([
        api.appVersion().catch(() => ''),
        api.patchNotes().catch(() => ({ content: '', source: 'local' })),
      ]);
      const index = await api.vaultIndex().catch(() => ({ notes: [] }));
      let board = null;
      // 11.5: קודם בודקים שהקובץ קיים: קריאה של קובץ חסר כתבה ליומן של main.js שגיאת ENOENT ארוכה בכל ציור
      if (api.exists(boardPath())) try { board = await api.read(boardPath()); } catch { /* נמחק בינתיים */ }
      if (my !== token) return;
      cache = { index, board, info: cache?.info || null };
      draw(cache.index, cache.board, cache.info);
      const [version, notes] = await infoPromise;
      if (my !== token) return;
      cache.info = { version, notes };
    }
    draw(cache.index, cache.board, cache.info);
  }

  // 9.8: הכרטיסים נארזים כמו לבנים (masonry): כל כרטיס תופס בגובה רק את מה שהתוכן שלו צריך,
  // והכרטיס הבא בעמודה נצמד מתחתיו, בלי רווח שנוצר מכרטיס גבוה בעמודה השכנה.
  // הרשת בנויה משורות של פיקסל אחד, וכל כרטיס מקבל span לפי הגובה הטבעי שלו (ResizeObserver עוקב אחרי שינויי תוכן).
  // הסדר נשאר שורה אחרי שורה, כמו ב"התאמה".
  const GAP = 16;
  const packer = new ResizeObserver((entries) => {
    for (const { target } of entries) target.style.gridRowEnd = `span ${Math.ceil(target.offsetHeight + GAP)}`;
  });

  // index == null: הכספת עוד נטענת
  function draw(index, board, info) {
    const { order, hidden } = layout();
    packer.disconnect();
    el.innerHTML = '';
    el.classList.toggle('editing', editing);

    // לפני שהאינדקס מוכן לא מציגים כרטיסים חלקיים. החיווי הקטן נשאר מרכזי ושקט,
    // והקורא במסך מקבל הודעת מצב אחת בלבד.
    if (!index) {
      const loading = document.createElement('div');
      loading.className = 'home-loading';
      loading.setAttribute('role', 'status');
      loading.setAttribute('aria-live', 'polite');
      loading.innerHTML = `
        <svg class="home-loading-icon" viewBox="0 0 112 104" aria-hidden="true" focusable="false">
          <g class="home-loading-page home-loading-page-a">
            <path d="M43 12h20l8 8v27H43z" />
            <path d="M63 12v9h8" />
          </g>
          <g class="home-loading-page home-loading-page-b">
            <path d="M43 12h20l8 8v27H43z" />
            <path d="M63 12v9h8" />
          </g>
          <g class="home-loading-page home-loading-page-c">
            <path d="M43 12h20l8 8v27H43z" />
            <path d="M63 12v9h8" />
          </g>
          <g class="home-loading-archive">
            <path d="M28 61h56l5 11v20H23V72z" />
            <path d="M23 72h66" />
            <path d="M47 81h18" />
          </g>
        </svg>
        <p>סורק את תיקיית המסמכים…</p>`;
      el.append(loading);
      return;
    }

    const head = document.createElement('div');
    head.className = 'home-head home-head-tools';
    const custom = document.createElement('button');
    custom.type = 'button';
    custom.className = 'home-custom' + (editing ? ' on' : '');
    custom.innerHTML = `${icon(editing ? 'check' : 'settings', 15)}<span>${editing ? 'סיום' : 'התאמה'}</span>`;
    custom.dataset.tip = editing ? 'סיום ההתאמה' : 'סדר הכרטיסים והסתרה';
    custom.addEventListener('click', () => { editing = !editing; render({ refresh: false }); });
    head.append(custom);
    el.append(head);

    const grid = document.createElement('div');
    grid.className = 'home-grid';
    el.append(grid);
    const shown = order.filter((k) => editing || !hidden.includes(k));
    if (!shown.length) {
      const p = document.createElement('p');
      p.className = 'home-empty';
      p.textContent = 'כל הכרטיסים מוסתרים. "התאמה" מחזירה אותם.';
      grid.append(p);
    }
    shown.forEach((k, i) => {
      const c = card(k, i, shown.length, hidden.includes(k), index, board, info);
      grid.append(c);
      packer.observe(c);
    });
  }

  function card(key, i, count, isHidden, index, board, info) {
    const c = document.createElement('section');
    c.className = 'home-card' + (isHidden ? ' is-hidden' : '');
    c.dataset.key = key;
    c.style.setProperty('--i', i);
    const head = document.createElement('header');
    head.innerHTML = `<span class="hc-ic">${icon(CARDS[key].icon, 16)}</span><h2></h2><span class="hc-count"></span>`;
    head.querySelector('h2').textContent = CARDS[key].title;
    c.append(head);
    if (editing) {
      // התאמה: חצים להזזה, עין להסתרה, וגרירה
      const tools = document.createElement('span');
      tools.className = 'hc-tools';
      const btn = (ic, tip, fn, disabled) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'icon-btn'; b.dataset.tip = tip; b.innerHTML = icon(ic, 15); b.disabled = !!disabled;
        b.addEventListener('click', fn);
        tools.append(b);
      };
      btn('chevronUp', 'הזזה קדימה', () => move(key, -1), i === 0);
      btn('chevronDown', 'הזזה אחורה', () => move(key, 1), i === count - 1);
      btn(isHidden ? 'eyeOff' : 'eye', isHidden ? 'הצגה' : 'הסתרה', () => toggleHidden(key));
      head.append(tools);
      c.draggable = true;
      c.addEventListener('dragstart', (e) => { e.dataTransfer.setData('application/x-tali-home', key); c.classList.add('dragging'); });
      c.addEventListener('dragend', () => c.classList.remove('dragging'));
      c.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('application/x-tali-home')) { e.preventDefault(); c.classList.add('drop'); } });
      c.addEventListener('dragleave', () => c.classList.remove('drop'));
      c.addEventListener('drop', (e) => {
        c.classList.remove('drop');
        const src = e.dataTransfer.getData('application/x-tali-home');
        if (!src || src === key) return;
        e.preventDefault();
        const l = layout();
        l.order.splice(l.order.indexOf(src), 1);
        l.order.splice(l.order.indexOf(key), 0, src);
        saveLayout(l); render({ refresh: false });
      });
    }
    const body = document.createElement('div');
    body.className = 'hc-body';
    c.append(body);
    if (key === 'pinned') pinnedCard(body, head);
    else if (key === 'updates') updates(body, head, info);
    else if (key === 'followUp') followUps(body, head, index);
    else if (key === 'ghosts') ghosts(body, head, index);
    else boardCard(body, head, board);
    return c;
  }

  function updates(body, head, info) {
    if (!info) return empty(body, 'טוען את פרטי הגרסה…');
    head.querySelector('.hc-count').textContent = info.version ? `v${info.version.replace(/\.0$/, '')}` : '';
    const lines = String(info.notes?.content || '').split(/\r?\n/);
    const first = lines.findIndex((line) => /^##\s+/.test(line));
    const title = first >= 0 ? lines[first].replace(/^##\s+/, '').trim() : 'הגרסה המותקנת';
    const bullets = first >= 0 ? lines.slice(first + 1, lines.findIndex((line, index) => index > first && /^##\s+/.test(line)) < 0 ? lines.length : lines.findIndex((line, index) => index > first && /^##\s+/.test(line)))
      .filter((line) => /^[-*]\s+/.test(line)).slice(0, 3).map((line) => line.replace(/^[-*]\s+/, '')) : [];
    const versionTitle = document.createElement('strong');
    versionTitle.className = 'hc-version-title';
    // התאריך ביחידה נפרדת משמאל לימין שלא נשברת, אחרת בכותרת בעברית הוא מתהפך ונחתך בין שורות
    const dated = /^(.*?)\s*\((\d{4}-\d{2}-\d{2})\)\s*$/.exec(plainMarkdown(title));
    versionTitle.textContent = dated ? dated[1] + ' ' : plainMarkdown(title);
    if (dated) {
      const date = document.createElement('span');
      date.className = 'hc-version-date';
      date.dir = 'ltr';
      date.textContent = dated[2];
      versionTitle.append(date);
    }
    body.append(versionTitle);
    for (const text of bullets) { const p = document.createElement('p'); p.className = 'hc-update-line'; p.textContent = plainMarkdown(text); body.append(p); }
    more(body, 'כל ה‑Patch Notes', api.openPatchNotes);
  }
  // 8.5: מסמכים שננעצו (לחיצה ימנית על מסמך ← "נעיצה למסך הבית"). נשמר בכספת (.tali.json, vault-meta.js)
  function pinnedCard(body, head) {
    const list = api.pins().filter((p) => api.exists(p));
    head.querySelector('.hc-count').textContent = list.length || '';
    if (!list.length) return empty(body, 'נועצים כאן מסמך בלחיצה ימנית עליו בעץ או בכרטיסייה ← "נעיצה למסך הבית".');
    list.forEach((p, i) => {
      const row = document.createElement('div');
      row.className = 'hc-pin';
      row.innerHTML = `<span class="hc-pin-ic">${api.fileIcon(p)}</span><span class="hc-text"></span><small></small><span class="hc-pin-tools"></span>`;
      row.querySelector('.hc-text').textContent = api.noteName(p);
      row.querySelector('small').textContent = api.folderOf(p);
      const tools = row.querySelector('.hc-pin-tools');
      const btn = (ic, tip, fn, disabled) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'icon-btn'; b.dataset.tip = tip; b.setAttribute('aria-label', tip);
        b.innerHTML = icon(ic, 14); b.disabled = !!disabled;
        b.addEventListener('click', (e) => { e.stopPropagation(); fn(); render({ refresh: false }); });
        tools.append(b);
      };
      btn('chevronUp', 'הזזה למעלה', () => api.movePin(p, -1), i === 0);
      btn('chevronDown', 'הזזה למטה', () => api.movePin(p, 1), i === list.length - 1);
      btn('pinOff', 'ביטול הנעיצה', () => api.setPinned(p, false));
      row.addEventListener('click', (e) => api.openNote(p, { newTab: e.ctrlKey || e.metaKey }));
      row.addEventListener('auxclick', (e) => { if (e.button === 1) { e.preventDefault(); api.openNote(p, { newTab: true }); } });
      body.append(row);
    });
  }

  function move(key, dir) {
    const l = layout();
    const i = l.order.indexOf(key);
    const j = i + dir;
    if (j < 0 || j >= l.order.length) return;
    [l.order[i], l.order[j]] = [l.order[j], l.order[i]];
    saveLayout(l); render({ refresh: false });
  }
  function toggleHidden(key) {
    const l = layout();
    l.hidden = l.hidden.includes(key) ? l.hidden.filter((k) => k !== key) : [...l.hidden, key];
    saveLayout(l); render({ refresh: false });
  }

  const empty = (body, text) => { const p = document.createElement('p'); p.className = 'hc-empty'; p.textContent = text; body.append(p); };
  const more = (body, text, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'hc-more'; b.textContent = text; b.addEventListener('click', fn); body.append(b); };
  function taskRow(body, text, sub, done, onToggle, onOpen) {
    const row = document.createElement('div');
    row.className = 'hc-task' + (done ? ' done' : '');
    row.innerHTML = '<input type="checkbox"><span class="hc-text"></span><small></small>';
    const box = row.querySelector('input');
    box.checked = done;
    box.addEventListener('click', (e) => e.stopPropagation());
    box.addEventListener('change', () => onToggle(box.checked));
    row.querySelector('.hc-text').textContent = text || '(ללא טקסט)';
    row.querySelector('small').textContent = sub || '';
    if (onOpen) row.addEventListener('click', onOpen);
    body.append(row);
  }

  function followUps(body, head, index) {
    const open = [];
    for (const n of index.notes) for (const t of n.tasks || []) if (t.followUp && !t.done && t.text.trim()) open.push({ n, t });
    open.sort((a, b) => (b.n.mtime || 0) - (a.n.mtime || 0));
    head.querySelector('.hc-count').textContent = open.length || '';
    if (!open.length) return empty(body, 'אין משימות להמשך פתוחות.');
    for (const { n, t } of open.slice(0, LIMIT)) {
      taskRow(body, t.text, n.name, false, async (v) => { try { await api.toggleTask(n.path, t, v); } finally { render(); } }, () => api.openTask(n.path, t));
    }
    if (open.length > LIMIT) more(body, `כל המשימות להמשך (${open.length})`, () => api.showTasks('followUp'));
  }

  function ghosts(body, head, index) {
    const map = new Map();
    for (const n of index.notes) for (const g of n.missing || []) {
      const k = g.toLowerCase();
      if (!map.has(k)) map.set(k, { name: g, count: 0 });
      map.get(k).count++;
    }
    const list = [...map.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'he'));
    head.querySelector('.hc-count').textContent = list.length || '';
    if (!list.length) return empty(body, 'אין מסמכי רפאים: כל הקישורים מובילים למסמכים קיימים.');
    for (const g of list.slice(0, LIMIT)) {
      const row = document.createElement('div');
      row.className = 'hc-ghost';
      // 12.8: כל השורה יוצרת ופותחת את המסמך, כמו לחיצה על קישור רפאים בעורך (עד 12.7 רק הכפתור הקטן, והשם לא הגיב)
      row.tabIndex = 0;
      row.setAttribute('role', 'button');
      row.innerHTML = `<span class="hc-text"></span><small></small><span class="hc-create" aria-hidden="true">${icon('filePlus', 14)}</span>`;
      row.querySelector('.hc-text').textContent = g.name;
      row.dataset.tip = 'יצירת המסמך ופתיחתו';
      row.querySelector('small').textContent = g.count > 1 ? `${g.count} קישורים` : 'קישור אחד';
      row.addEventListener('click', () => api.createGhost(g.name));
      row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); api.createGhost(g.name); } });
      body.append(row);
    }
    if (list.length > LIMIT) more(body, `כל מסמכי הרפאים (${list.length})`, () => api.showGhosts());
  }

  // לוח משימות: הערה רגילה. הוספה כותבת "- [ ] משימה" בסוף, סימון משנה רק את התיבה בשורה
  function boardCard(body, head, text) {
    const tasks = text == null ? [] : extractTasks(text);
    const openTasks = tasks.filter((t) => !t.done);
    head.querySelector('.hc-count').textContent = openTasks.length || '';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'hc-add';
    input.placeholder = 'משימה חדשה… (Enter)';
    input.addEventListener('keydown', async (e) => {
      if (e.key !== 'Enter' || !input.value.trim()) return;
      e.preventDefault();
      const line = `- [ ] ${input.value.trim()}`;
      input.disabled = true;
      try {
        const p = boardPath();
        let cur = null;
        if (api.exists(p)) try { cur = await api.read(p); } catch { /* חדש */ }
        if (cur == null) await api.createNote(api.getRoot(), BOARD_NAME, `${line}\n`);
        else await api.write(p, cur.replace(/\s*$/, '\n') + line + '\n');
        api.onChanged?.(p);
      } finally { await render(); el.querySelector('.hc-add')?.focus(); }
    });
    body.append(input);
    if (!tasks.length) return empty(body, text == null ? 'הלוח נשמר כמסמך "משימות" בראש הכספת, ונוצר עם המשימה הראשונה.' : 'אין משימות בלוח.');
    const done = tasks.filter((t) => t.done);
    for (const t of [...openTasks, ...done.slice(-3)]) {
      taskRow(body, t.text, '', t.done, async (v) => { try { await api.toggleTask(boardPath(), t, v); } finally { render(); } }, null);
    }
    more(body, 'פתיחת הלוח כמסמך', () => api.openNote(boardPath()));
  }

  return { render, isEditing: () => editing };
}

