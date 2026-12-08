import assert from 'node:assert/strict';
import test, { after, afterEach } from 'node:test';
import { createRequire } from 'node:module';
import { mkdir, rm } from 'node:fs/promises';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

// Страница «Россия»: золото в рублях за грамм — расчёт сайта из мирового спота
// XAU/USD и официального курса доллара ЦБ. Проверяется, что карточка
// появляется только когда есть оба слагаемых с датами, что формула, даты и
// метка «не биржевая котировка» напечатаны, и что резервная заглушка мирового
// блока («—») или отсутствие курса ЦБ не дают числа.
//
// Числа —prod 07.12.2026: XAU/USD закрытие 3 809,59 $/унц. (06.12.2026), курс
// ЦБ 83,3782 ₽ (на 05.12.2026).

const dir = new URL('../.local/gold-rub-card/', import.meta.url);
await mkdir(dir, { recursive: true });
const out = new URL('component.cjs', dir);
await build({
  entryPoints: ['src/components/RussiaBusiness.tsx'], outfile: out.pathname,
  bundle: true, platform: 'node', format: 'cjs', jsx: 'automatic',
  external: ['react', 'react-dom'], alias: { '@': './src' }, logLevel: 'silent',
  plugins: [{ name: 'read-boundaries', setup(b) {
    b.onResolve({ filter: /hooks\/useLiveAssets$/ }, () => ({ path: 'assets', namespace: 'fixtures' }));
    b.onResolve({ filter: /data\/russiaInsights$/ }, () => ({ path: 'russia', namespace: 'fixtures' }));
    b.onResolve({ filter: /^\.\/RussiaHistory$/ }, () => ({ path: 'history', namespace: 'fixtures' }));
    b.onResolve({ filter: /^framer-motion$/ }, () => ({ path: 'motion', namespace: 'fixtures' }));
    b.onResolve({ filter: /lib\/polling$/ }, () => ({ path: 'polling', namespace: 'fixtures' }));
    b.onLoad({ filter: /.*/, namespace: 'fixtures' }, ({ path }) => ({ contents: {
      assets: 'export function useLiveAssets() { return { assets: globalThis.__gold.assets, fallbackAssetIds: globalThis.__gold.fallback, refresh: async () => {} }; }',
      russia: 'export async function fetchRussiaInsights() { return globalThis.__gold.insights; }',
      history: 'export default function RussiaHistory() { return null; }',
      motion: 'export const m = new Proxy({}, { get: (_target, prop) => String(prop) });',
      polling: 'export function startPolling() { return () => {}; }',
    }[path] }));
  } }],
});
const RussiaBusiness = createRequire(import.meta.url)(out.pathname).default;

const GOLD = {
  id: 'gold', name: 'Gold', price: '$3,758.9', change: -1.3,
  sparkline: [3784.11, 3812.4, 3800.02, 3809.59],
  sparkDates: ['2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'],
  asOf: '2026-12-07T12:55:00Z', sourceLabel: 'GoldPrice.dev · XAU/USD spot, задержка 15 минут',
};
const cbr = (id, name, value, asOf) => ({
  id, name, label: name, value, unit: '₽', changePct: 0.1, asOf, asOfLabel: `Официальный курс на ${asOf.slice(8, 10)}.${asOf.slice(5, 7)}`,
  previousDate: '2026-12-04', provider: 'Банк России', basis: 'Официальный курс', sourceUrl: 'https://www.cbr.ru/currency_base/daily/',
});
const insights = (markets) => ({ generatedAt: '2026-12-07T13:00:00Z', markets, headlines: [], errors: [], notes: [] });

let root, dom, container;
async function mount({ assets, fallback = [], markets }) {
  globalThis.__gold = { assets, fallback, insights: insights(markets) };
  dom = new JSDOM('<div id="root"></div>', { url: 'https://market-pulse.test/' });
  globalThis.window = dom.window; globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.getElementById('root');
  root = createRoot(container);
  await act(async () => { root.render(React.createElement(RussiaBusiness)); });
  // fetchRussiaInsights resolves in a microtask: let effects settle.
  for (let i = 0; i < 4; i += 1) await act(async () => { await Promise.resolve(); });
}
async function cleanup() {
  await act(async () => { root?.unmount(); });
  dom?.window.close();
  root = null;
  delete globalThis.__gold; delete globalThis.window; delete globalThis.document; delete globalThis.IS_REACT_ACT_ENVIRONMENT;
}
afterEach(cleanup);
after(async () => { await rm(dir, { recursive: true, force: true }); });

const plain = (text) => String(text ?? '').replaceAll('\u00A0', ' ');

test('карточка «золото в рублях» — расчёт сайта: формула, обе даты, метка «не биржевая котировка»', async () => {
  // В ряду золота есть закрытие на дату курса — берётся оно, даты совпадают.
  await mount({ assets: [GOLD], markets: [cbr('usd-rub', 'USD/RUB', 83.3782, '2026-12-05'), cbr('eur-rub', 'EUR/RUB', 90.2736, '2026-12-05')] });
  const card = container.querySelector('[data-testid="gold-rub-card"]');
  assert.ok(card, 'карточка должна быть, когда есть курс ЦБ и датированное закрытие золота');
  const text = plain(card.textContent);
  assert.match(text, /расчёт сайта/i);
  assert.match(text, /не биржевая котировка/);
  const expected = (3800.02 / 31.1034768) * 83.3782;
  assert.ok(text.includes(`${expected.toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replaceAll('\u00A0', ' ')} ₽/г`), text);
  assert.ok(text.includes('3 800,02 $/унц. ÷ 31,1035 г/унц. × 83,3782 ₽/$'), text);
  assert.ok(text.includes('золото — закрытие 05.12.2026, GoldPrice.dev; курс — официальный курс Банка России на 05.12.2026'), text);
  assert.doesNotMatch(text, /Даты не совпадают/);
  assert.doesNotMatch(text, /мосбирж|imoex|rgbi/i);
  // Free-тариф GoldPrice.dev: рядом с расчётом стоит видимая ссылка-кредит.
  assert.ok(card.querySelector('a[href="https://goldprice.dev/"]'), 'ссылка-кредит GoldPrice.dev');
});

test('нет закрытия на дату курса — берётся последнее, а расхождение дат названо прямо', async () => {
  const gold = { ...GOLD, sparkline: [3784.11, 3812.4, 3809.59], sparkDates: ['2026-12-03', '2026-12-04', '2026-12-06'] };
  await mount({ assets: [gold], markets: [cbr('usd-rub', 'USD/RUB', 83.3782, '2026-12-05')] });
  const card = container.querySelector('[data-testid="gold-rub-card"]');
  assert.ok(card);
  const text = plain(card.textContent);
  assert.ok(text.includes('3 809,59 $/унц.'), text);
  assert.ok(text.includes('закрытие 06.12.2026, GoldPrice.dev'), text);
  assert.ok(text.includes('Даты не совпадают: сайт не подгоняет наблюдения друг под друга'), text);
});

test('резервная заглушка мирового блока («—») или отсутствие курса ЦБ не дают числа', async () => {
  await mount({ assets: [GOLD], fallback: ['gold'], markets: [cbr('usd-rub', 'USD/RUB', 83.3782, '2026-12-05')] });
  assert.equal(container.querySelector('[data-testid="gold-rub-card"]'), null, 'заглушка золота — не число');
  await cleanup();
  await mount({ assets: [GOLD], markets: [cbr('eur-rub', 'EUR/RUB', 90.2736, '2026-12-05')] });
  assert.equal(container.querySelector('[data-testid="gold-rub-card"]'), null, 'без официального курса USD строки нет');
  await cleanup();
  await mount({ assets: [{ ...GOLD, sparkline: [], sparkDates: null }], markets: [cbr('usd-rub', 'USD/RUB', 83.3782, '2026-12-05')] });
  assert.equal(container.querySelector('[data-testid="gold-rub-card"]'), null, 'без датированного закрытия золота строки нет');
});
