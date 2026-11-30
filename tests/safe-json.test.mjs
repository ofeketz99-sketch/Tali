import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createJsonFile } = require('../safe-json.js');
const { createMeta } = await import('../src/vault-meta.js');

async function temp(text, name = '.tali.json') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tali-safe-json-'));
  const file = path.join(dir, name);
  if (text != null) await fs.writeFile(file, text, 'utf8');
  return { dir, file, copies: async () => (await fs.readdir(dir)).filter((f) => f.includes('.damaged-')) };
}
const locked = (times) => {
  let left = times;
  return { ...fs, readFile: (...a) => (left-- > 0 ? Promise.reject(Object.assign(new Error('busy'), { code: 'EBUSY' })) : fs.readFile(...a)) };
};

test('a missing file is empty and nothing is created by reading it', async () => {
  const { dir, file } = await temp(null);
  assert.deepEqual(await createJsonFile(() => file).read(), {});
  assert.deepEqual(await fs.readdir(dir), []);
});

test('write and read back; no leftovers beside the file', async () => {
  const { dir, file } = await temp(null);
  const json = createJsonFile(() => file);
  await json.write({ pins: ['א.md'] }, 2);
  assert.deepEqual(await json.read(), { pins: ['א.md'] });
  assert.deepEqual(await fs.readdir(dir), ['.tali.json']);
});

test('a cut-off file is copied exactly before it is written over', async () => {
  const bad = '{"icons":{"a":"x"},"pins":["p"';
  const t = await temp(bad);
  const told = [];
  const json = createJsonFile(() => t.file, { onDamaged: (c) => told.push(c) });
  assert.deepEqual(await json.read(), {});
  await json.write({ pins: [] });
  const copies = await t.copies();
  assert.equal(copies.length, 1);
  assert.equal(await fs.readFile(path.join(t.dir, copies[0]), 'utf8'), bad);
  assert.ok(copies[0].startsWith('.'));
  assert.equal(told.length, 1);
});

test('reading the same damaged file twice keeps one copy; a list is not settings', async () => {
  const t = await temp('[1,2]', 'settings.json');
  const json = createJsonFile(() => t.file);
  await json.read(); await json.read();
  assert.equal((await t.copies()).length, 1);
});

test('a byte order mark is not damage', async () => {
  const t = await temp(String.fromCharCode(0xFEFF) + '{"a":1}');
  assert.deepEqual(await createJsonFile(() => t.file).read(), { a: 1 });
  assert.equal((await t.copies()).length, 0);
});

test('a file locked for a moment is read again; locked for long is an error, never empty', async () => {
  const t = await temp('{"a":1}');
  assert.deepEqual(await createJsonFile(() => t.file, { fs: locked(2), delay: 1 }).read(), { a: 1 });
  const json = createJsonFile(() => t.file, { fs: locked(99), delay: 1 });
  await assert.rejects(json.read(), { code: 'EBUSY' });
  await assert.rejects(json.write({ b: 2 }), { code: 'EBUSY' });
  await assert.rejects(json.update((s) => { s.b = 2; }), { code: 'EBUSY' });
  assert.equal(await fs.readFile(t.file, 'utf8'), '{"a":1}');
});

test('when the copy cannot be made, the damaged file is not written over', async () => {
  const t = await temp('{bad');
  const full = { ...fs, writeFile: () => Promise.reject(Object.assign(new Error('full'), { code: 'ENOSPC' })) };
  await assert.rejects(createJsonFile(() => t.file, { fs: full }).write({ a: 1 }), { code: 'ENOSPC' });
  assert.equal(await fs.readFile(t.file, 'utf8'), '{bad');
});

test('updates that overlap both land', async () => {
  const t = await temp('{"prefs":1}', 'settings.json');
  const json = createJsonFile(() => t.file);
  await Promise.all([json.update((s) => { s.lastRoot = 'D:/x'; }), json.update((s) => { s.prefs = 2; })]);
  assert.deepEqual(await json.read(), { prefs: 2, lastRoot: 'D:/x' });
});

test('a write asked for one vault does not follow a switch to another vault', async () => {
  const a = await temp('{"v":"a"}'), b = await temp('{"v":"b"}');
  let file = a.file;
  const json = createJsonFile(() => file);
  const first = json.read(), write = json.write({ v: 'a2' });
  file = b.file;
  await Promise.all([first, write]);
  assert.equal(JSON.parse(await fs.readFile(a.file, 'utf8')).v, 'a2');
  assert.equal(await fs.readFile(b.file, 'utf8'), '{"v":"b"}');
});

test('vault metadata that could not be read is not replaced by an empty one', async () => {
  const writes = [];
  let fail = true;
  const meta = createMeta({
    getRoot: () => 'C:\\v',
    api: { metaRead: () => (fail ? Promise.reject(new Error('EBUSY')) : Promise.resolve({ pins: ['p.md'] })), metaWrite: async (d) => { writes.push(d); } },
  });
  await meta.load();
  meta.setIcon('C:\\v\\a.md', { name: 'star' });
  await new Promise((r) => setTimeout(r, 350));
  assert.equal(writes.length, 0);
  fail = false;
  await meta.load();
  meta.setIcon('C:\\v\\a.md', { name: 'star' });
  await new Promise((r) => setTimeout(r, 350));
  assert.deepEqual(writes[0].pins, ['p.md']);
});
