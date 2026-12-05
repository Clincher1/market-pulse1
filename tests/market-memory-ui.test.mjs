import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, rm } from 'node:fs/promises';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

/**
 * Интерфейс Market Memory v2 на реальном компоненте и реальном слое данных.
 *
 * Подменяется только клиент Supabase (граница чтения): запросы идут в
 * « responder», который отдаёт строки контракта market_memory_*_v2 в том виде,
 * в каком их отдаёт PostgREST.
 *
 * Проверяются состояния, которые обязаны различаться визуально:
 *   * загрузка, ошибка источника, пустой архив, пустой ряд;
 *   * недостаточная история для расчёта (отдельно от ошибки источника);
 *   * устаревший ряд (данные настоящие, но источник давно не обновлялся);
 *   * наблюдение ≠ расчёт; спот ≠ фьючерс; единица измерения рядом с числом.
 */

const directory = new URL('../.local/market-memory-ui-tests/', import.meta.url);
await mkdir(directory, { recursive: true });
const output = new URL('component.cjs', directory);

const SUPABASE_STUB = `
export const supabase = {
  from(table) {
    const state = { table, columns: null, filters: [], orders: [], limit: null };
    globalThis.__memory.calls.push(state);
    const builder = {
      select(columns) { state.columns = columns; return builder; },
      eq(column, value) { state.filters.push({ op: 'eq', column, value }); return builder; },
      in(column, values) { state.filters.push({ op: 'in', column, values }); return builder; },
      order(column, options) { state.orders.push({ column, options }); return builder; },
      limit(count) { state.limit = count; return builder; },
      then(resolve, reject) {
        const responder = globalThis.__memory.responder;
        let outcome;
        try {
          outcome = responder ? responder(state) : { data: [], error: null };
        } catch (error) {
          outcome = { data: null, error: { message: error.message } };
        }
        return Promise.resolve(outcome).then(resolve, reject);
      },
    };
    return builder;
  },
};
`;

await build({
  entryPoints: ['src/components/MarketMemory.tsx'], outfile: output.pathname,
  bundle: true, platform: 'node', format: 'cjs', jsx: 'automatic',
  external: ['react', 'react-dom'], alias: { '@': './src' }, logLevel: 'silent',
  plugins: [{ name: 'supabase-read-boundary', setup(builder) {
    builder.onResolve({ filter: /lib\/supabase$/ }, () => ({ path: 'supabase', namespace: 'fixtures' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixtures' }, () => ({ contents: SUPABASE_STUB }));
  } }],
});

const MarketMemory = createRequire(import.meta.url)(output.pathname).default;

const goldInstrument = {
  instrument_id: 'gold_goldprice_xau_spot_daily', asset_key: 'gold', frontend_asset_id: 'gold',
  provider: 'goldprice.dev', provider_symbol: 'XAU-USD-SPOT',
  display_name: 'Gold spot XAU/USD: GoldPrice.dev spot, 15-minute delayed',
  instrument_type: 'commodity_spot', currency: 'USD', unit: 'usd_per_troy_ounce', frequency: 'daily',
  is_primary: true, observation_count: '3', first_observation_date: '2026-12-01',
  last_observation_date: '2026-12-03', last_observed_at: '2026-12-03T23:59:59.000Z',
  earliest_first_retrieved_at: '2026-12-01T21:05:00.000Z', latest_retrieved_at: '2026-12-04T06:12:00.000Z',
  not_official_close_count: '0', revised_observation_count: '0', source_url: 'https://api.goldprice.dev/v1/bars',
};
const brentInstrument = {
  ...goldInstrument,
  instrument_id: 'brent_yahoo_bzf', asset_key: 'Brent', frontend_asset_id: 'brent',
  provider: 'Yahoo Finance', provider_symbol: 'BZ=F',
  display_name: 'Brent, фьючерс ближайшего месяца (Yahoo BZ=F)',
  instrument_type: 'commodity_future', unit: 'usd_per_barrel', is_primary: true,
  observation_count: '5', first_observation_date: '2026-11-27', last_observation_date: '2026-11-28',
  last_observed_at: null, latest_retrieved_at: '2026-11-29T06:00:00.000Z',
  earliest_first_retrieved_at: null, not_official_close_count: '0', revised_observation_count: '1',
  source_url: 'https://finance.yahoo.com/quote/BZ%3DF',
};
const summaryRow = {
  observations_total: '8', instruments_with_history: '2',
  first_observation_date: '2026-11-27', last_observation_date: '2026-12-03',
  latest_retrieved_at: '2026-12-04T06:12:00.000Z',
  archive_utc_date: '2026-12-04', archive_generated_at: '2026-12-04T06:12:01.000Z',
};

function observation(instrumentId, date, price, extra = {}) {
  const instrument = instrumentId === goldInstrument.instrument_id ? goldInstrument : brentInstrument;
  return {
    instrument_id: instrumentId, asset_key: instrument.asset_key, frontend_asset_id: instrument.frontend_asset_id,
    provider: instrument.provider, instrument_type: instrument.instrument_type, unit: instrument.unit,
    currency: 'USD', observation_date: date, observed_at: extra.observedAt ?? null, price,
    close: null, previous_price: null, source_change_pct: null,
    observation_method: extra.method ?? 'daily_bar_close', not_official_close: extra.notOfficialClose ?? null,
    bar_closed: null, source_url: instrument.source_url,
    retrieved_at: '2026-12-04T06:12:00.000Z', first_retrieved_at: '2026-12-01T21:05:00.000Z',
    revised_value: extra.revisedValue ?? null, revision_seen_at: extra.revisedValue ? '2026-12-04T07:00:00.000Z' : null,
  };
}

function returnRow(instrumentId, date, lookback, baseDate, basePrice, price) {
  const computed = baseDate !== null;
  return {
    instrument_id: instrumentId, observation_date: date, lookback_observations: String(lookback),
    base_observation_date: baseDate, base_price: basePrice, price,
    return_pct: computed ? ((((price - basePrice) / basePrice) * 100).toFixed(6)) : null,
    status: computed ? 'computed' : 'insufficient_history',
  };
}

const goldObservations = [
  observation(goldInstrument.instrument_id, '2026-12-03', '4055.5000000000'),
  observation(goldInstrument.instrument_id, '2026-12-02', '4050.1000000000'),
  observation(goldInstrument.instrument_id, '2026-12-01', '4040.0000000000'),
];
const goldReturns = [
  returnRow(goldInstrument.instrument_id, '2026-12-03', 1, '2026-12-02', '4050.1', '4055.5'),
  returnRow(goldInstrument.instrument_id, '2026-12-03', 21, null, null, '4055.5'),
  returnRow(goldInstrument.instrument_id, '2026-12-02', 1, '2026-12-01', '4040', '4050.1'),
  returnRow(goldInstrument.instrument_id, '2026-12-02', 21, null, null, '4050.1'),
  returnRow(goldInstrument.instrument_id, '2026-12-01', 1, null, null, '4040'),
  returnRow(goldInstrument.instrument_id, '2026-12-01', 21, null, null, '4040'),
];

function defaultResponder(state) {
  if (state.table === 'market_memory_summary_v2') return { data: [summaryRow], error: null };
  if (state.table === 'market_memory_instruments_v2') return { data: [goldInstrument, brentInstrument], error: null };
  const instrumentId = state.filters.find((filter) => filter.column === 'instrument_id')?.value;
  if (state.table === 'market_memory_observations_v2') {
    return { data: instrumentId === goldInstrument.instrument_id ? goldObservations : [], error: null };
  }
  if (state.table === 'market_memory_returns_v2') {
    return { data: instrumentId === goldInstrument.instrument_id ? goldReturns : [], error: null };
  }
  return { data: null, error: { message: `unexpected table ${state.table}` } };
}

let dom;
let root;
let container;

async function mount(responder = defaultResponder) {
  globalThis.__memory = { calls: [], responder };
  dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://market-pulse.test/memory' });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  // framer-motion whileInView: в jsdom IntersectionObserver нет, отдаём «секция видна».
  globalThis.IntersectionObserver = class {
    constructor(callback) { this.callback = callback; }
    observe(target) { this.callback([{ isIntersecting: true, target }], this); }
    disconnect() {}
    unobserve() {}
  };
  container = dom.window.document.getElementById('root');
  root = createRoot(container);
  await act(async () => { root.render(React.createElement(MarketMemory)); });
}

async function settle() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

function text() {
  return container.textContent.replace(/\s+/g, ' ');
}

async function click(element) {
  await act(async () => { element.click(); });
  await settle();
}

after(async () => {
  await rm(directory, { recursive: true, force: true });
});

test('пока ответа нет, показывается состояние загрузки, а не пустой архив', async () => {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  await mount((state) => (state.table === 'market_memory_summary_v2' ? pending : defaultResponder(state)));
  assert.match(container.innerHTML, /aria-busy="true"/);
  assert.match(text(), /Загружаем инструменты архива/);
  assert.doesNotMatch(text(), /В архиве пока нет ни одного ряда/, 'ошибка загрузки не выдаётся за пустой архив');

  release({ data: [summaryRow], error: null });
  await settle();
  assert.doesNotMatch(container.innerHTML, /aria-busy="true"/, 'после ответа загрузка снимается');
  assert.match(text(), /Наблюдений в архиве/);
});

test('архив показывает сводку, инструменты и таблицу наблюдений с расчётами', async () => {
  await mount();
  await settle();
  const body = text();
  assert.match(body, /Память рынка: архив наблюдений/);
  assert.match(body, /Наблюдений в архиве/);
  assert.match(body, /Рядов с историей/);
  assert.match(body, /Gold spot XAU\/USD/);
  assert.match(body, /Brent, фьючерс ближайшего месяца/);
  assert.match(body, /USD за тройскую унцию/);
  assert.match(body, /USD за баррель/);
  // Наблюдение и расчёт различаются и в шапке, и в ячейках.
  assert.match(container.innerHTML, /расчёт/);
  assert.match(body, /\+0,13\s?%/, 'доходность за 1 наблюдение рассчитана по значениям ряда');
  assert.match(body, /недостаточно истории/, 'за 21 наблюдение истории нет — и это сказано словами');
  assert.match(body, /4\s?055,5/, 'значение наблюдения показано как есть, с единицей в шапке');
  assert.match(body, /2026-12-03|3 дек/);
  const rows = container.querySelectorAll('tbody tr');
  assert.equal(rows.length, 3, 'показаны все наблюдения ряда');
  // Нулей вместо пропусков нет: previous_price в источнике пуст.
  assert.doesNotMatch(body, /предыдущее значение 0/);
  // Сводка не путает время получения с временем наблюдения.
  assert.match(body, /Последнее получение данных источником/);
});

test('источник ошибки и пустой архив — разные состояния', async () => {
  await mount(() => ({ data: null, error: { message: 'permission denied for view market_memory_summary_v2' } }));
  await settle();
  assert.match(text(), /Архив наблюдений временно недоступен/);
  assert.match(text(), /permission denied/);
  assert.equal(container.querySelectorAll('[role="alert"]').length, 1);
  assert.doesNotMatch(text(), /В архиве пока нет ни одного ряда/);

  // Повторная попытка действительно перезапрашивает контракт.
  const before = globalThis.__memory.calls.length;
  const retry = [...container.querySelectorAll('button')].find((node) => node.textContent.includes('Повторить загрузку'));
  assert.ok(retry, 'кнопка повтора есть');
  globalThis.__memory.responder = (state) => (state.table === 'market_memory_summary_v2'
    ? { data: [{ ...summaryRow, observations_total: '0', instruments_with_history: '0', first_observation_date: null, last_observation_date: null, latest_retrieved_at: null }], error: null }
    : { data: [], error: null });
  await click(retry);
  assert.ok(globalThis.__memory.calls.length > before, 'повтор отправляет новый запрос');
  assert.match(text(), /В архиве пока нет ни одного ряда/, 'после успешного пустого ответа — честное пустое состояние');
});

test('некорректный ответ контракта показывается как ошибка ряда, а не как пустая таблица', async () => {
  await mount((state) => {
    if (state.table === 'market_memory_observations_v2') {
      return { data: [{ ...goldObservations[0], price: 'не число' }], error: null };
    }
    return defaultResponder(state);
  });
  await settle();
  assert.match(text(), /не загружен/);
  assert.match(text(), /не является числом/);
  assert.equal(container.querySelectorAll('tbody tr').length, 0);
});

test('пустой ряд и недостаточная история описаны разными текстами', async () => {
  await mount((state) => {
    if (state.table === 'market_memory_observations_v2') return { data: [], error: null };
    if (state.table === 'market_memory_returns_v2') return { data: [], error: null };
    return defaultResponder(state);
  });
  await settle();
  assert.match(text(), /В этом ряду нет завершённых наблюдений/);
  assert.doesNotMatch(text(), /Недостаточно истории для расчёта/);

  // Ряд с наблюдениями, но без базового значения для расчёта.
  await mount((state) => {
    if (state.table === 'market_memory_observations_v2') {
      return { data: [observation(goldInstrument.instrument_id, '2026-12-03', '4055.5')], error: null };
    }
    if (state.table === 'market_memory_returns_v2') {
      return { data: [returnRow(goldInstrument.instrument_id, '2026-12-03', 1, null, null, '4055.5')], error: null };
    }
    return defaultResponder(state);
  });
  await settle();
  assert.match(text(), /Недостаточно истории для расчёта/);
  assert.match(text(), /нужно минимум 2 наблюдения/);
  assert.doesNotMatch(text(), /В этом ряду нет завершённых наблюдений/);
});

test('устаревший ряд помечается предупреждением, но наблюдения остаются показанными', async () => {
  const staleInstrument = { ...goldInstrument, last_observation_date: '2026-11-01' };
  await mount((state) => {
    if (state.table === 'market_memory_instruments_v2') return { data: [staleInstrument], error: null };
    return defaultResponder(state);
  });
  await settle();
  assert.match(text(), /Ряд не обновлялся/);
  assert.match(text(), /сохранённые наблюдения остаются настоящими/i);
  assert.equal(container.querySelectorAll('tbody tr').length, 3);
  assert.doesNotMatch(text(), /Архив наблюдений временно недоступен/, 'устаревание — не ошибка источника');
});

test('спот, фьючерс и единицы измерения не смешиваются при переключении инструмента', async () => {
  await mount();
  await settle();
  assert.match(text(), /Тип: спот/);
  assert.match(text(), /основной ряд актива/);

  const brentChip = [...container.querySelectorAll('button')].find((node) => node.textContent.includes('Brent, фьючерс'));
  assert.ok(brentChip, 'переключатель инструмента доступен');
  await click(brentChip);

  assert.equal(brentChip.getAttribute('aria-pressed'), 'true');
  assert.match(text(), /Тип: фьючерс ближайшего месяца/);
  assert.match(text(), /USD за баррель/);
  assert.doesNotMatch(text(), /Тип: спот/, 'после переключения подпись предыдущего инструмента не остаётся');
  const instrumentFilters = globalThis.__memory.calls
    .flatMap((call) => call.filters)
    .filter((filter) => filter.column === 'instrument_id')
    .map((filter) => filter.value);
  assert.deepEqual(instrumentFilters.slice(-2), [brentInstrument.instrument_id, brentInstrument.instrument_id],
    'переключение запрашивает ровно один ряд');
  assert.match(text(), /В этом ряду нет завершённых наблюдений/, 'пустой ряд другого инструмента не подменяется данными золота');
});

test('исправленное значение и «не официальный close» показаны явно', async () => {
  await mount((state) => {
    if (state.table === 'market_memory_observations_v2') {
      return {
        data: [observation(goldInstrument.instrument_id, '2026-12-03', '4055.5', {
          revisedValue: '4050.0000000000', notOfficialClose: true, method: 'last_received_quote_per_utc_day',
        })],
        error: null,
      };
    }
    if (state.table === 'market_memory_returns_v2') {
      return { data: [returnRow(goldInstrument.instrument_id, '2026-12-03', 1, null, null, '4055.5')], error: null };
    }
    if (state.table === 'market_memory_instruments_v2') {
      return { data: [{ ...goldInstrument, not_official_close_count: '1', revised_observation_count: '1' }], error: null };
    }
    return defaultResponder(state);
  });
  await settle();
  const body = text();
  assert.match(body, /не официальный close/);
  assert.match(body, /last_received_quote_per_utc_day/);
  assert.match(body, /исправлено: было 4 050/);
  assert.match(body, /Исправления:/);
});

test('момент наблюдения показывается в UTC с датой: бар 23:59:59Z не читается как другие сутки по Москве', async () => {
  await mount((state) => {
    if (state.table === 'market_memory_observations_v2') {
      return {
        data: [observation(goldInstrument.instrument_id, '2026-12-03', '4055.5', { observedAt: '2026-12-03T23:59:59.000Z' })],
        error: null,
      };
    }
    if (state.table === 'market_memory_returns_v2') {
      return { data: [returnRow(goldInstrument.instrument_id, '2026-12-03', 1, null, null, '4055.5')], error: null };
    }
    return defaultResponder(state);
  });
  await settle();
  const body = text();
  assert.match(body, /Дата наблюдения \(UTC\)/);
  assert.match(body, /Момент наблюдения \(UTC\)/);
  assert.match(body, /Получено \(МСК\)/);
  // Полная дата в той же зоне, что и дата наблюдения: 03 дек, 23:59 UTC.
  assert.match(body, /03 дек\. 2026 г\., 23:59 UTC/);
  // По Москве это уже 04 дек, 02:59 — такое представление было бы другим днём.
  assert.doesNotMatch(body, /02:59/);
  assert.doesNotMatch(body, /04 дек\. 2026 г\., 02:59/);
});
