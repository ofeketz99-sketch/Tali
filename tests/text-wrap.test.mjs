import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const load = async (file) => import('data:text/javascript;base64,' + readFileSync(new URL('../src/' + file, import.meta.url)).toString('base64'));
const { computeWrap, sameSpacers } = await load('text-wrap.js');
const { groupLines, spacerLines, numberLines } = await load('line-numbers.js');

// גושים של שורה אחת (24px) עם מרווח 8px, בלי רווחים כרגע
const lines = (count, top = 100) => Array.from({ length: count }, (_, i) =>
  ({ pos: i * 10, n: top + i * 32, h: 24, left: 0, right: 600, c: 8, e: 0 }));

test('an image over the first empty line pushes it below the image', () => {
  const blocks = lines(1);
  const items = [{ id: 'a', anchor: 0, dy: -10, h: 200, left: 100, right: 400 }];
  const { spacers, tops } = computeWrap({ blocks, items, gap: 8 });
  assert.equal(tops.a, 90);
  // הגוש צריך להתחיל ב־90+200+8 = 298, כלומר לרדת 198; 8 מהם מגיעים מהמרווח שכבר לא מתמזג
  assert.deepEqual(spacers, [{ pos: 0, h: 190 }]);
});

test('lines fill the space above the image, and the first one that would hide behind it moves below', () => {
  const blocks = lines(6);
  // מעוגנת לשורה הראשונה, 95px מתחתיה: שורות 0-2 נשארות מעל (100, 132, 164), שורה 3 (196) הייתה מאחוריה
  const items = [{ id: 'a', anchor: 0, dy: 95, h: 100, left: 0, right: 300 }];
  const { spacers, tops } = computeWrap({ blocks, items, gap: 10 });
  assert.equal(tops.a, 195);
  assert.equal(spacers.length, 1);
  assert.equal(spacers[0].pos, 30); // לפני הגוש הרביעי
  assert.equal(spacers[0].h, 195 + 100 + 10 - 196 - 8);
});

test('an image anchored in the lower half of its own block drops below it (the block stays above)', () => {
  const blocks = [{ pos: 0, n: 100, h: 60, left: 0, right: 600, c: 0, e: 0 }, { pos: 10, n: 168, h: 24, left: 0, right: 600, c: 8, e: 0 }];
  const items = [{ id: 'a', anchor: 0, dy: 40, h: 50, left: 0, right: 300 }];
  const { spacers, tops } = computeWrap({ blocks, items, gap: 6 });
  assert.equal(tops.a, 100 + 60 + 6);
  // הגוש הבא יורד מתחתיה
  assert.equal(spacers[0].pos, 10);
  assert.equal(Math.round(168 + spacers[0].h + 8), 166 + 50 + 6);
});

test('an image in the margin does not move text, and existing spacers are removed when not needed', () => {
  const blocks = lines(3).map((b, i) => (i === 1 ? { ...b, e: 50 } : b));
  const items = [{ id: 'a', anchor: 0, dy: 0, h: 100, left: 620, right: 700 }];
  const { spacers } = computeWrap({ blocks, items, gap: 8 });
  assert.deepEqual(spacers, []);
});

test('a fixed image (no anchor) pushes every block it covers, and stacked images push past each other', () => {
  const blocks = lines(5);
  const items = [
    { id: 'f', anchor: -1, top: 90, h: 60, left: 0, right: 600 },
    { id: 'g', anchor: -1, top: 160, h: 60, left: 0, right: 600 },
  ];
  const { spacers, tops } = computeWrap({ blocks, items, gap: 4 });
  assert.equal(tops.f, 90);
  // השורה הראשונה יורדת מתחת ל־f (154), שם היא נופלת על g, ולכן יורדת גם מתחתיו (224)
  assert.equal(spacers[0].pos, 0);
  assert.equal(100 + spacers[0].h + 8, 224);
  assert.equal(spacers.length, 1);
});

test('sameSpacers ignores sub-pixel noise', () => {
  assert.ok(sameSpacers([{ pos: 1, h: 10 }], [{ pos: 1, h: 10.4 }]));
  assert.ok(!sameSpacers([{ pos: 1, h: 10 }], [{ pos: 2, h: 10 }]));
  assert.ok(!sameSpacers([], [{ pos: 2, h: 10 }]));
});

test('rects on the same visual line become one line; table cells side by side too', () => {
  const g = groupLines([
    { top: 10, bottom: 30, text: true }, { top: 12, bottom: 28, text: true }, // אותה שורה
    { top: 40, bottom: 60, text: false }, { top: 41, bottom: 59, text: true }, // שני תאים
    { top: 70, bottom: 90, text: false },
  ]);
  assert.equal(g.length, 3);
  assert.equal(g[1].text, true);
  assert.equal(g[2].text, false);
});

test('numbering: all lines vs only lines with text, and lines taken by an image', () => {
  const extra = spacerLines(100, 90, 30);
  assert.equal(extra.length, 3);
  const all = [{ top: 0, bottom: 20, text: true }, { top: 30, bottom: 50, text: false }, ...extra, { top: 200, bottom: 220, text: true }];
  assert.deepEqual(numberLines(all, 'all').map((l) => l.n), [1, 2, 3, 4, 5, 6]);
  const text = numberLines(all, 'text');
  assert.deepEqual(text.map((l) => [l.top, l.n]), [[0, 1], [200, 2]]);
  assert.deepEqual(spacerLines(0, 10, 30).length, 1);
});
