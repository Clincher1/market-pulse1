import assert from 'node:assert/strict';
import test, { after, afterEach } from 'node:test';
import { createRequire } from 'node:module';
import { mkdir, rm } from 'node:fs/promises';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { buildTreasurySnapshot, parseTreasuryYieldXml } from '../api/_shared/treasuryYieldCurve.js';
import { FIXTURE_DATES, curveXml } from './fixtures/ust-par-curve.mjs';

// Страница «Мир», блок «Стоимость денег»: заголовок 10Y с датой наблюдения и
// изменением в базисных пунктах, кривая из 14 сроков, три спреда с формулой,
// подпись издателя и ссылка на страницу ряда. При отказе издателя — честное
// «не получено» без резервных чисел.
//
// Снимок для экрана собирается тем же модулем, что и на сервере, из ответа
// издателя в живой форме (наблюдения 02.12, 03.12, 04.12.2026 на последних рабочих днях).

const dir = new URL('../.local/cost-of-money/', import.meta.url);
await mkdir(dir, { recursive: true });
const out = new URL('component.cjs', dir);
await build({
  entryPoints: ['src/components/CostOfMoney.tsx'], outfile: out.pathname,
  bundle: true, platform: 'node', format: 'cjs', jsx: 'automatic',
  external: ['react', 'react-dom'], alias: { '@': './src' }, logLevel: 'silent',
  plugins: [{ name: 'read-boundaries', setup(b) {
    b.onResolve({ filter: /data\/costOfMoney$/ }, () => ({ path: 'money', namespace: 'fixtures' }));
    b.onResolve({ filter: /^framer-motion$/ }, () => ({ path: 'motion', namespace: 'fixtures' }));
    b.onLoad({ filter: /.*/, namespace: 'fixtures' }, ({ path }) => ({ contents: {
      money: 'export async function fetchCostOfMoney() { return globalThis.__money.data; }',
      motion: 'export const m = new Proxy({}, { get: (_target, prop) => String(prop) });',
    }[path] }));
  } }],
});
const CostOfMoney = createRequire(import.meta.url)(out.pathname).default;

const [d1, d2, d3] = FIXTURE_DATES;
const NOW = new Date(`${d3}T21:30:00Z`);
const DATASET_URL = 'https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve&field_tdr_date_value=2026';

function snapshot() {
  return buildTreasurySnapshot(parseTreasuryYieldXml(curveXml()), { now: NOW });
}
function payload(treasury, extra = {}) {
  return {
    generatedAt: `${d3}T21:31:00.000Z`, elapsed_ms: 1200, treasury,
    source: {
      provider: 'U.S. Department of the Treasury', dataset: 'Daily Treasury Par Yield Curve Rates (CMT)',
      attribution: 'Source: U.S. Department of the Treasury — Daily Treasury Par Yield Curve Rates',
      datasetUrl: DATASET_URL, licenceUrl: 'https://fiscaldata.treasury.gov/api-documentation/',
      lawUrl: 'https://www.copyright.gov/title17/92chap1.html#105',
      apiUrls: [], basis: 'Par yield curve (CMT), % годовых',
    },
    errors: [], notes: [], ...extra,
  };
}

let root, dom, container;
async function mount(data) {
  globalThis.__money = { data };
  dom = new JSDOM('<div id="root"></div>', { url: 'https://market-pulse.test/' });
  globalThis.window = dom.window; globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.getElementById('root');
  root = createRoot(container);
  await act(async () => { root.render(React.createElement(CostOfMoney)); });
  for (let i = 0; i < 6; i += 1) await act(async () => { await Promise.resolve(); });
}
async function cleanup() {
  await act(async () => { root?.unmount(); });
  dom?.window.close();
  root = null;
  delete globalThis.__money; delete globalThis.window; delete globalThis.document; delete globalThis.IS_REACT_ACT_ENVIRONMENT;
}
afterEach(cleanup);
after(async () => { await rm(dir, { recursive: true, force: true }); });

const plain = (text) => String(text ?? '').replaceAll('\u00A0', ' ').replaceAll('\u202F', ' ');
const ruDate = (iso) => iso.slice(8, 10) + '.' + iso.slice(5, 7) + '.' + iso.slice(0, 4);

test('снимок: заголовок 10Y, изменение к предыдущему наблюдению, 14 сроков, три спреда с формулой, подпись издателя и ссылка', async () => {
  await mount(payload(snapshot()));
  const view = container.querySelector('[data-testid="cost-of-money-snapshot"]');
  assert.ok(view, 'снимок должен быть показан');
  const text = plain(view.textContent);

  // Заголовок: 10Y на дату наблюдения, изменение в б.п. к предыдущей дате издателя.
  assert.ok(text.includes('5,01 %'), text);
  const change = plain(view.querySelector('[data-testid="ust-10y-change"]')?.textContent);
  assert.match(change, /−7 б\.п\./);
  assert.ok(change.includes(`к ${ruDate(d2)}`), change);
  assert.ok(text.includes(`наблюдение за ${ruDate(d3)}`), text);
  assert.ok(text.includes(`опубликовано ${ruDate(d3)} 20:44 UTC`), text);

  // Все 14 сроков, у каждого доходность и изменение.
  const cells = view.querySelectorAll('[data-tenor]');
  assert.equal(cells.length, 14);
  const tenYears = plain(view.querySelector('[data-tenor="10Y"]')?.textContent);
  assert.ok(tenYears.includes('10 лет') && tenYears.includes('5,01 %') && tenYears.includes('−7 б.п.'), tenYears);
  const threeMonths = plain(view.querySelector('[data-tenor="3M"]')?.textContent);
  assert.ok(threeMonths.includes('4,34 %') && threeMonths.includes('0 б.п.'), threeMonths);
  assert.ok(!/30YEARDISPLAY/i.test(text));

  // Спреды: значение, изменение, формула из тех же чисел, подпись «не прогноз».
  const spread = plain(view.querySelector('[data-spread="10y-2y"]')?.textContent);
  assert.ok(spread.includes('+22 б.п.') && spread.includes('5,01 % − 4,79 %'), spread);
  assert.ok(spread.includes('0 б.п.'), spread);
  assert.ok(!/Отрицательный спред/.test(spread));
  assert.ok(plain(view.querySelector('[data-spread="10y-3m"]')?.textContent).includes('+67 б.п.'));
  assert.ok(plain(view.querySelector('[data-spread="30y-10y"]')?.textContent).includes('+36 б.п.'));
  assert.match(text, /арифметика по той же кривой, не прогноз/);
  assert.match(text, /базисных пунктах \(1 б\.п\. = 0,01 п\.п\.\)/);

  // Кривая и линия 10Y нарисованы и подписаны датами.
  const curve = view.querySelector('[data-testid="ust-yield-curve"]');
  assert.ok(curve, 'SVG кривой');
  assert.ok(curve.querySelector('[data-testid="ust-yield-curve-latest"]'));
  assert.ok(curve.querySelector('[data-testid="ust-yield-curve-previous"]'), 'предыдущее наблюдение — пунктиром');
  assert.ok(curve.getAttribute('aria-label').includes(`на ${ruDate(d3)}`), curve.getAttribute('aria-label'));
  const history = plain(view.querySelector('[data-testid="ust-10y-history"]')?.textContent);
  assert.ok(history.includes(ruDate(d1)) && history.includes(ruDate(d3)), history);
  assert.ok(history.includes('5,07 % → 5,01 %'), history);
  assert.ok(history.includes('−6 б.п. за 3 наблюдений'), history);

  // Подпись издателя, закон и ссылка на страницу ряда — обязательны.
  assert.match(text, /Source: U\.S\. Department of the Treasury — Daily Treasury Par Yield Curve Rates/);
  assert.match(text, /17 U\.S\.C\. § 105/);
  const sourceLink = view.querySelector(`a[href="${DATASET_URL}"]`);
  assert.ok(sourceLink, 'ссылка «Открыть источник» на страницу ряда издателя');
  assert.equal(sourceLink.getAttribute('rel'), 'noopener noreferrer');
  assert.match(text, /Открыть источник/);
  assert.match(plain(container.textContent), /Как читать кривую/);
  assert.doesNotMatch(text, /не получена|источник не ответил/);
});

test('отрицательный спред назван фактом, а не прогнозом', async () => {
  const invertedRows = [
    [4.30, 4.32, 4.33, 4.35, 4.45, 4.55, 4.60, 4.70, 4.60, 4.40, 4.25, 4.10, 4.30, 4.40],
    [4.30, 4.32, 4.33, 4.36, 4.46, 4.56, 4.62, 4.72, 4.62, 4.42, 4.27, 4.12, 4.32, 4.42],
    [4.30, 4.32, 4.34, 4.36, 4.46, 4.57, 4.63, 4.74, 4.64, 4.44, 4.29, 4.14, 4.34, 4.44],
  ];
  const override = Object.fromEntries(FIXTURE_DATES.map((date, index) => [date, invertedRows[index]]));
  const snap = buildTreasurySnapshot(parseTreasuryYieldXml(curveXml(FIXTURE_DATES, { override })), { now: NOW });
  await mount(payload(snap));
  const spread = plain(container.querySelector('[data-spread="10y-2y"]')?.textContent);
  assert.ok(spread.includes('−60 б.п.'), spread);
  assert.match(spread, /Отрицательный спред: .*факт арифметики, а не вывод о будущем/);
});

test('издатель не ответил: честное «не получено» с причиной, без кривой и без резервных чисел', async () => {
  await mount(payload(null, { errors: ['U.S. Department of the Treasury: годовой файл 2026 не прочитан — HTTP 500'], notes: [] }));
  assert.equal(container.querySelector('[data-testid="cost-of-money-snapshot"]'), null);
  const alert = container.querySelector('[role="alert"]');
  assert.ok(alert, 'блок ошибки');
  const text = plain(alert.textContent);
  assert.match(text, /Кривая Казначейства пока не получена/);
  assert.match(text, /HTTP 500/);
  assert.match(text, /не показывает резервный набор чисел/);
  assert.ok(alert.querySelector('button'), 'кнопка повтора');
  assert.doesNotMatch(plain(container.textContent), /5,01 %/);
});

test('заметки издателя (напр. расхождение файлов) показаны, а не спрятаны', async () => {
  await mount(payload(snapshot(), { notes: ['Казначейство: current.json не прочитан (HTTP 503) — использован только годовой файл'] }));
  assert.match(plain(container.textContent), /current\.json не прочитан \(HTTP 503\)/);
});
