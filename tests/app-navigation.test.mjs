import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const { navigationDecision } = createRequire(import.meta.url)('../app-navigation.js');
const app = path.resolve('some folder', 'תיקייה', 'src', 'index.html');
const url = pathToFileURL(app).href;

test('only the interface page itself may load in the window', () => {
  assert.equal(navigationDecision(url, app), 'app');
  assert.equal(navigationDecision(url + '#x', app), 'app');
  assert.equal(navigationDecision(url + '?a=1', app), 'app');
});

test('other local files are blocked', () => {
  const other = pathToFileURL(path.resolve('evil.html')).href;
  for (const u of [other, url + '.html', url.replace('index.html', 'index.html/../evil.html'), 'file://server/share/index.html', 'FILE:///C:/evil.html', 'file:', 'data:text/html,x', 'javascript:1', 'about:blank', '', other + '#' + url]) {
    assert.equal(navigationDecision(u, app), 'block', u);
  }
});

test('web and mail links go to the browser', () => {
  for (const u of ['https://example.com/', 'HTTP://example.com', 'mailto:a@example.com', 'https://example.com/#' + url]) assert.equal(navigationDecision(u, app), 'external', u);
});
