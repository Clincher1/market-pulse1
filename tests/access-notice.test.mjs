import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { addStaticDocument, staticDocument } from '../scripts/static-document.mjs';

const directory = new URL('../.local/access-notice-tests/', import.meta.url);
await mkdir(directory, { recursive: true });
const output = new URL('access-notice.cjs', directory);
await build({
  entryPoints: ['src/components/AccessNotice.tsx'],
  outfile: output.pathname,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  external: ['react', 'react-dom'],
  alias: { '@': './src' },
  logLevel: 'silent',
});
const AccessNotice = createRequire(import.meta.url)(output.pathname).default;
after(() => rm(directory, { recursive: true, force: true }));

test('Полоса доступа говорит про Россию и VPN и не выдаёт сбой за ограничение хостинга', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://example.test' });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.getElementById('root'));
  try {
    await act(async () => { root.render(React.createElement(AccessNotice)); });
    const notice = document.querySelector('aside.access-notice');
    assert.ok(notice, 'полоса доступа отрисована как aside');
    assert.equal(notice.getAttribute('aria-label'), 'Доступ к сайту из России');
    const text = notice.textContent.replace(/\s+/g, ' ');
    assert.match(text, /Сайт открывается с территории России только через VPN/);
    assert.match(text, /Vercel/);
    assert.match(text, /ограничение хостинга, а не сбой данных/);
    // Полоса не обещает, что данные другие: источник и время наблюдения от
    // способа доступа не зависят.
    assert.doesNotMatch(text, /источник изменён|данные подменены/);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    delete globalThis.window;
    delete globalThis.document;
  }
});

test('Тот же текст есть в статической главной и только на ней', () => {
  const home = staticDocument('');
  assert.match(home, /initial-document__access/);
  assert.match(home, /только через VPN/);
  // Полоса стоит выше снимка: читатель должен увидеть причину раньше чисел.
  assert.ok(home.indexOf('initial-document__access') < home.indexOf('static-snapshot'));
  for (const route of ['passport', 'russia', 'world', 'status', 'about']) {
    assert.doesNotMatch(staticDocument(route), /initial-document__access/, route);
  }
});

test('Статическая главная собирается без React и содержит полосу', () => {
  const html = addStaticDocument('<!doctype html><html><head></head><body><div id="root"></div></body></html>', '');
  assert.match(html, /Сайт открывается с территории России только через VPN/);
  // В статическом документе это абзац: без React-обвязки и без вложенной разметки.
  assert.match(html, /<p class="initial-document__access"><strong>Сайт открывается с территории России только через VPN\.<\/strong>/);
});
