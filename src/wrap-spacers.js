// 13.5: הרווח שמוריד גוש טקסט אל מתחת לתמונה חופשית (text-wrap.js מחשב, page-overlay.js מבקש).
// Decoration מסוג widget לפני הגוש: תצוגה בלבד, הקובץ לא משתנה, ולא נכנס להיסטוריית הביטול.
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

export const wrapKey = new PluginKey('taliWrapSpacers');

function build(doc, list) {
  const decos = [];
  for (const { pos, h } of list) {
    if (pos < 0 || pos > doc.content.size || !(h >= 0)) continue;
    decos.push(Decoration.widget(pos, () => {
      const el = document.createElement('div');
      el.className = 'tali-wrap-spacer';
      el.contentEditable = 'false';
      el.setAttribute('aria-hidden', 'true');
      el.style.height = h + 'px';
      return el;
    }, { side: -1, key: `wrap:${pos}:${h}`, ignoreSelection: true }));
  }
  return DecorationSet.create(doc, decos);
}

export const WrapSpacers = new Plugin({
  key: wrapKey,
  state: {
    init: () => ({ list: [], set: DecorationSet.empty }),
    apply(tr, value) {
      const next = tr.getMeta(wrapKey);
      if (next) return { list: next, set: build(tr.doc, next) };
      if (!tr.docChanged || !value.list.length) return value;
      // עד שהפריסה תחושב מחדש (פריים אחד), הרווחים זזים עם הגושים. רווח שהגוש שלפניו נמחק (גם החלפת
      // המסמך כולו, במעבר למסמך אחר) יורד, כדי שלא יישאר רווח ריק ממסמך קודם
      const list = value.list.map((s) => {
        const r = tr.mapping.mapResult(s.pos, -1);
        return r.deleted ? null : { ...s, pos: r.pos };
      }).filter(Boolean);
      return { list, set: build(tr.doc, list) };
    },
  },
  props: { decorations: (state) => wrapKey.getState(state).set },
});

// הרווחים שמצוירים עכשיו
export const currentSpacers = (state) => wrapKey.getState(state)?.list || [];
