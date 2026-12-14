import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

await mkdir('.local/globe-tests', { recursive: true });
await build({ entryPoints: ['src/components/PulseOrbit.tsx'], outfile: '.local/globe-tests/globe.cjs', bundle: true, platform: 'node', format: 'cjs', jsx: 'automatic', external: ['react', 'react-dom'], loader: { '.css': 'empty' }, alias: { '@': './src' }, logLevel: 'silent' });
const Globe = createRequire(import.meta.url)('../.local/globe-tests/globe.cjs').default;
const css = await readFile('src/components/pulse-globe.css', 'utf8');
test('globe responds to keyboard and pointer drag, without duplicate links', async () => {
 const dom = new JSDOM('<div id="root"></div>', { url: 'https://example.test' });
 globalThis.window = dom.window; globalThis.document = dom.window.document; globalThis.IS_REACT_ACT_ENVIRONMENT = true;
 dom.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
 dom.window.requestAnimationFrame = () => 1; dom.window.cancelAnimationFrame = () => {};
 dom.window.HTMLElement.prototype.setPointerCapture = () => {};
 const root = createRoot(document.getElementById('root'));
 try {
  await act(async () => root.render(React.createElement(Globe)));
  const control = document.querySelector('.pulse-globe__control');
  const land = document.querySelector('.pulse-globe__land');
  assert.ok(land.getAttribute('d').length > 100);
  assert.equal(document.querySelectorAll('.pulse-globe a').length, 0);
  const first = land.getAttribute('d');
  await act(async () => control.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })));
  const second = land.getAttribute('d'); assert.notEqual(second, first);
  function pointer(type, x, y) { const event = new dom.window.MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 }); Object.defineProperty(event, 'pointerId', { value: 1 }); Object.defineProperty(event, 'pointerType', { value: 'touch' }); control.dispatchEvent(event); }
  await act(async () => { pointer('pointerdown', 50, 50); pointer('pointermove', 90, 65); pointer('pointerup', 90, 65); });
  assert.notEqual(land.getAttribute('d'), second);
  assert.match(control.getAttribute('aria-label'), /мышью, пальцем или стрелками/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /touch-action: none/);
 } finally { await act(async () => root.unmount()); dom.window.close(); delete globalThis.window; delete globalThis.document; }
});
