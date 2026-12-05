/**
 * GoldPrice.dev — новый основной источник XAU/USD spot: разбор ответа,
 * квоты Free-тарифа, отсутствие молчаливого fallback и обязательная
 * видимая атрибуция goldprice.dev. Ключ существует только как секрет
 * окружения: тесты проверяют, что он не попадает в URL и не требуется
 * коду без настроенного окружения.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { build } from 'esbuild';
import {
  GOLDPRICE_BARS_URL,
  GOLDPRICE_FREE_MONTHLY_QUOTA,
  GOLDPRICE_HOME_URL,
  GOLDPRICE_INSTRUMENT,
  GOLDPRICE_LABEL,
  GOLDPRICE_PRICES_URL,
  GOLDPRICE_SOURCE_ID,
  fetchGoldpriceQuote,
  goldpriceConfigured,
  goldpriceHistory,
  parseGoldpriceBars,
  parseGoldpriceQuote,
} from '../supabase/functions/_shared/goldprice-dev.ts';
import {
  PRICE_SOURCES,
  afterAttempt,
  emptyState,
  gateDecision,
  retryAfterFromError,
  sourceSpec,
  statusFromError,
} from '../supabase/functions/_shared/price-sources.ts';

const fetchedAt = '2026-12-03T12:00:00Z';
const validRow = {
  symbol: 'XAU',
  quote_currency: 'USD',
  unit: 'troy_ounce',
  contract_type: 'spot',
  is_stale: false,
  price: '3606.57',
  computed_at: '2026-12-03T11:45:00Z',
  sources: [
    { source: 'lbma', display_name: 'LBMA', price: '3606.50', unit: 'troy_ounce', is_stale: false, informational: true },
    { source: 'composite', display_name: 'Composite', price: '3606.57', unit: 'troy_ounce', is_stale: false, informational: false },
  ],
};
const validPayload = { symbols: [validRow], delayed_minutes: 15 };
const quoteError = (rowOverrides, payloadOverrides = {}) =>
  parseGoldpriceQuote({ symbols: [{ ...validRow, ...rowOverrides }], ...payloadOverrides }, fetchedAt);

test('разбор котировки: валидная строка XAU, источники и задержка сохраняются', () => {
  const quote = parseGoldpriceQuote(validPayload, fetchedAt);
  assert.equal(quote.price, 3606.57);
  assert.equal(quote.at, '2026-12-03T11:45:00.000Z');
  assert.equal(quote.delayedMinutes, 15);
  assert.equal(quote.sources.length, 2);
  assert.equal(quote.sources[0].source, 'lbma');
});

test('разбор: устаревшая котировка (is_stale=true) — отказ, не публикация', () => {
  assert.throws(() => quoteError({ is_stale: true }), /устаревш|stale/i);
});

test('разбор: неверная валюта, единица и тип контракта — отказ', () => {
  assert.throws(() => quoteError({ quote_currency: 'EUR' }), /USD/);
  assert.throws(() => quoteError({ unit: 'gram' }), /унци|troy/i);
  assert.throws(() => quoteError({ contract_type: 'futures' }), /спот|spot/i);
});

test('разбор: computed_at из будущего и старше трёх суток — отказ', () => {
  assert.throws(() => quoteError({ computed_at: '2026-12-03T13:30:00Z' }), /будущего/);
  assert.throws(() => quoteError({ computed_at: '2026-11-29T11:59:00Z' }), /трёх суток/);
});

test('разбор: пустая, нечисловая и неправдоподобная цена — отказ', () => {
  assert.throws(() => quoteError({ price: '' }), /цена/);
  assert.throws(() => quoteError({ price: 'N/A' }), /цена/);
  assert.throws(() => quoteError({ price: undefined }), /цена/);
  assert.throws(() => quoteError({ price: '50' }), /цена/);
  assert.throws(() => quoteError({ price: '90000' }), /цена/);
});

test('разбор: без строки XAU или без symbols — отказ', () => {
  assert.throws(() => parseGoldpriceQuote({ symbols: [] }, fetchedAt), /XAU/);
  assert.throws(() => parseGoldpriceQuote({}, fetchedAt), /XAU/);
});

test('разбор /v1/bars: только закрытые бары, сортировка по дате без дублей', () => {
  const bars = parseGoldpriceBars({
    symbol: 'XAU',
    interval: '1d',
    bars: [
      { bar_start: '2026-12-02T00:00:00Z', open: '3600.1', high: '3620.0', low: '3590.0', close: '3610.2', volume: null, is_closed: true },
      { bar_start: '2026-12-03T00:00:00Z', open: '3610.2', high: '3615.0', low: '3600.0', close: '3606.5', volume: null, is_closed: false },
      { bar_start: '2026-12-01T00:00:00Z', open: '3580.0', high: '3605.0', low: '3575.0', close: 'not-a-price', volume: null, is_closed: true },
      { bar_start: '2026-12-01T00:00:00Z', open: '3580.0', high: '3605.0', low: '3575.0', close: '3601.9', volume: null, is_closed: true },
    ],
  });
  assert.deepEqual(bars.map((bar) => bar.date), ['2026-12-01', '2026-12-02']);
  assert.equal(bars[0].close, 3601.9);
  assert.ok(bars.every((bar) => bar.barStart.endsWith('Z')));
});

test('история: ряды двух провайдеров не смешиваются, сегодняшний день исключён', () => {
  const rows = [
    { instrument_id: 'gold_api_xau_observed_daily', observation_date: '2026-12-01', price: 3000 },
    { instrument_id: GOLDPRICE_INSTRUMENT, observation_date: '2026-12-01', price: 3601.9 },
    { instrument_id: GOLDPRICE_INSTRUMENT, observation_date: '2026-12-02', price: 3610.2 },
    { instrument_id: GOLDPRICE_INSTRUMENT, observation_date: '2026-12-03', price: 3606.5 },
    { instrument_id: GOLDPRICE_INSTRUMENT, observation_date: '2026-12-04', price: 3700 },
    { instrument_id: GOLDPRICE_INSTRUMENT, observation_date: '2026-11-30', price: 3590 },
    { instrument_id: GOLDPRICE_INSTRUMENT, observation_date: '2026-11-29', price: 0 },
    { instrument_id: GOLDPRICE_INSTRUMENT, observation_date: 'bad-date', price: 3500 },
  ];
  const history = goldpriceHistory(rows, '2026-12-03T11:45:00Z', fetchedAt);
  assert.deepEqual(history, [
    { date: '2026-11-30', value: 3590 },
    { date: '2026-12-01', value: 3601.9 },
    { date: '2026-12-02', value: 3610.2 },
  ]);
  assert.ok(history.every((point) => point.date < '2026-12-03'));
  assert.ok(history.every((point) => point.value !== 3000), 'наблюдения gold-api.com не попадают в ряд GoldPrice.dev');
});

test('история: без ключа goldpriceConfigured=false, значение ключа никогда не возвращается', () => {
  assert.equal(goldpriceConfigured(() => undefined), false);
  assert.equal(goldpriceConfigured((name) => name === 'GOLDPRICE_API_KEY' ? 'fixture-key' : undefined), true);
  assert.equal(typeof goldpriceConfigured(() => 'x'), 'boolean');
});

test('запрос котировки: без ключа — отказ до сетевого вызова; ключ уходит только заголовком', async () => {
  let called = 0;
  const fetcher = async () => { called += 1; return validPayload; };
  await assert.rejects(fetchGoldpriceQuote(fetcher, '', fetchedAt), /GOLDPRICE_API_KEY/);
  await assert.rejects(fetchGoldpriceQuote(fetcher, undefined, fetchedAt), /GOLDPRICE_API_KEY/);
  assert.equal(called, 0, 'без ключа запрос не выполняется');

  const seen = [];
  const quote = await fetchGoldpriceQuote(async (url, headers) => {
    seen.push({ url, headers });
    return validPayload;
  }, 'fixture-key', fetchedAt);
  assert.equal(quote.price, 3606.57);
  assert.equal(seen[0].url, GOLDPRICE_PRICES_URL);
  assert.ok(!seen[0].url.includes('fixture-key'), 'ключ не попадает в URL');
  assert.equal(seen[0].headers.Authorization, 'Bearer fixture-key');
});

test('запрос котировки: отказ API — исключение без молчаливого запасного источника', async () => {
  await assert.rejects(
    fetchGoldpriceQuote(async () => {
      throw new Error('HTTP 429: rate_limited retry-after=60');
    }, 'fixture-key', fetchedAt),
    /HTTP 429/,
  );
});

test('квоты: goldprice-dev в реестре шлюза с бюджетом Free-плана', () => {
  const spec = sourceSpec(GOLDPRICE_SOURCE_ID);
  assert.ok(spec, 'goldprice-dev обязан жить в реестре квот');
  assert.equal(spec.host, 'api.goldprice.dev');
  assert.equal(spec.assets.includes('gold'), true);
  assert.equal(spec.minIntervalMinutes, 15);
  assert.equal(spec.dailyBudget, 90);
  // Запас на один полный месяц при максимальном числе суток: Free = 5000.
  assert.ok(spec.dailyBudget * 31 <= GOLDPRICE_FREE_MONTHLY_QUOTA);
  assert.ok(PRICE_SOURCES.some((source) => source.id === 'goldprice-dev'));
});

test('квоты: интервал 15 минут, месячный бюджет и пауза после отказов действуют', () => {
  const spec = sourceSpec(GOLDPRICE_SOURCE_ID);
  const now = new Date('2026-12-03T12:00:00Z');
  const fresh = { ...emptyState(GOLDPRICE_SOURCE_ID), day: '2026-12-03', requests_today: 1, last_attempt_at: '2026-12-03T11:50:00Z' };
  assert.equal(gateDecision(spec, fresh, now).allowed, false, 'чаще 15 минут нельзя');

  const ready = { ...fresh, last_attempt_at: '2026-12-03T11:44:00Z' };
  assert.equal(gateDecision(spec, ready, now).allowed, true);
  assert.equal(gateDecision(spec, { ...ready, requests_today: 90 }, now).allowed, false, 'дневной бюджет 90');
  assert.equal(gateDecision(spec, { ...ready, paused_until: '2026-12-03T12:30:00Z' }, now).allowed, false, 'пауза');

  // 429 с Retry-After: пауза уважает сказанное источником время.
  const failed = afterAttempt(spec, ready, now, {
    ok: false, status: 429, retryAfterSeconds: 3600, error: 'HTTP 429: rate_limited retry-after=3600',
  });
  assert.equal(failed.consecutive_failures, 1);
  assert.equal(failed.paused_until, null, 'первая неудача ещё не пауза');
  const paused = afterAttempt(spec, { ...ready, consecutive_failures: 2 }, now, {
    ok: false, status: 429, retryAfterSeconds: 3600, error: 'HTTP 429: rate_limited retry-after=3600',
  });
  assert.equal(paused.paused_until, '2026-12-03T13:00:00.000Z', 'пауза не короче Retry-After 60 минут');
  assert.equal(statusFromError(new Error('HTTP 429: rate_limited retry-after=60')), 429);
  assert.equal(retryAfterFromError(new Error('HTTP 429: rate_limited retry-after=60')), 60);
});

test('миграция: новый инструмент без переноса значений, старый сохранён для аудита', async () => {
  const sql = await readFile(new URL('../supabase/migrations/20261203183000_goldprice_xau_spot.sql', import.meta.url), 'utf8');
  assert.match(sql, /INSERT INTO public\.asset_instruments_v2/);
  assert.match(sql, /'gold_goldprice_xau_spot_daily','gold','goldprice\.dev','XAU-USD-SPOT'/);
  assert.match(sql, /'commodity_spot','USD','usd_per_troy_ounce','daily',false,true,/,
    'новый ряд: enabled=true, но is_primary=false — преждевременного переключения нет');
  assert.match(sql, /UPDATE public\.asset_instruments_v2\s+SET is_primary = true, enabled = true/,
    'gold_api_xau_observed_daily явно сохраняется основным');
  assert.ok(!/SET is_primary\s*=\s*false/i.test(sql),
    'миграция не снимает primary: смена основного источника — отдельный будущий этап');
  assert.ok(!/DELETE\s+FROM\s+public\.asset_instruments_v2/i.test(sql), 'старый инструмент не удаляется');
  assert.ok(!/DELETE\s+FROM\s+public\.asset_price_snapshots_v2/i.test(sql), 'старые строки не удаляются');
  assert.ok(!/gold_api_xau_observed_daily'\s*,\s*'gold_api/i.test(sql), 'перенос старых значений под новым именем запрещён');
  assert.match(sql, /record_goldprice_observation\(p_price numeric, p_at timestamptz\)/);
  assert.match(sql, /'gold_goldprice_xau_spot_daily\|'\|\|d::text\|\|'\|'/);
  assert.match(sql, /CASE WHEN old\.price_timestamp < EXCLUDED\.price_timestamp/, 'монотонная запись');
  assert.match(sql, /gold_source_label_only/);
  assert.ok(!/gold_observed_source_only CHECK/.test(sql), 'старая подпись расширена, а не задвоена');
  assert.match(sql, /GoldPrice\.dev · XAU\/USD spot, задержка 15 минут/);
  assert.match(sql, /gold-api\.com · последние наблюдения UTC, не официальный close/);
  assert.match(sql, /s\.instrument_id NOT IN \('gold_api_xau_observed_daily','gold_goldprice_xau_spot_daily'\)/);
  assert.match(sql, /NOTIFY pgrst, 'reload schema'/);
});

test('миграция меты: sources и delayed_minutes сохраняются в raw наблюдения', async () => {
  const sql = await readFile(new URL('../supabase/migrations/20261203213000_goldprice_observation_raw.sql', import.meta.url), 'utf8');
  assert.match(sql, /p_raw jsonb DEFAULT NULL/, 'сигнатура расширена необязательным p_raw');
  assert.match(sql, /DROP FUNCTION IF EXISTS public\.record_goldprice_observation\(numeric, timestamptz\)/, 'без перегрузок');
  assert.match(sql, /\|\| coalesce\(p_raw,'\{\}'::jsonb\)/, 'мета вливается в raw');
  assert.match(sql, /jsonb_typeof\(p_raw\) <> 'object'/, 'валидация сырого блока');
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.record_goldprice_observation\(numeric,timestamptz,jsonb\) TO service_role/);
  const writer = await readFile(new URL('../supabase/functions/update-assets/index.ts', import.meta.url), 'utf8');
  assert.match(writer, /p_raw:\s*\{/, 'писатель передаёт сырую мету');
  assert.match(writer, /sources: live\.sources/, 'sources[] доходят до БД');
  assert.match(writer, /delayed_minutes: live\.delayedMinutes/, 'задержка тарифа сохраняется');
});

test('миграция переключения: primary — GoldPrice.dev, старый ряд сохранён, страж истории', async () => {
  const sql = await readFile(new URL('../supabase/migrations/20261203214000_goldprice_xau_primary_switch.sql', import.meta.url), 'utf8');
  assert.match(sql, /SET is_primary = true, updated_at = now\(\)\s+WHERE id = 'gold_goldprice_xau_spot_daily'/,
    'primary переходит на GoldPrice.dev');
  assert.match(sql, /SET is_primary = false, updated_at = now\(\)\s+WHERE id = 'gold_api_xau_observed_daily'/,
    'gold-api теряет primary, но не enabled');
  assert.ok(!/enabled\s*=\s*false/i.test(sql), 'оба ряда остаются enabled: старый — архив и откат');
  assert.ok(!/DELETE\s+FROM/i.test(sql), 'строки и инструменты не удаляются');
  assert.match(sql, /< 10 THEN\s+RAISE EXCEPTION 'goldprice history is too short/,
    'переключение отказывается работать на неполной истории');
  assert.match(sql, /count\(DISTINCT observation_date\)/,
    'страж считает различные даты наблюдений, а не строки');
  assert.match(sql, /gold must have exactly one enabled primary instrument/,
    'инвариант единственного primary проверяется после смены');
});

test('миграция переключения: demote раньше promote и одна транзакция (индекс one_primary_per_key)', async () => {
  const sql = await readFile(new URL('../supabase/migrations/20261203214000_goldprice_xau_primary_switch.sql', import.meta.url), 'utf8');
  const demotePos = sql.search(/UPDATE public\.asset_instruments_v2\s+SET is_primary = false/);
  const promotePos = sql.search(/UPDATE public\.asset_instruments_v2\s+SET is_primary = true/);
  assert.ok(demotePos >= 0, 'есть операция снятия primary со старого ряда');
  assert.ok(promotePos >= 0, 'есть операция назначения primary новому ряду');
  assert.ok(demotePos < promotePos,
    'сначала снимается primary со старого ряда: иначе индекс ' +
    'asset_instruments_one_primary_per_key (UNIQUE (lower(asset_key)) WHERE ' +
    'is_primary AND enabled) отклоняет промежуточное состояние');
  const beginPos = sql.indexOf('BEGIN;');
  const commitPos = sql.indexOf('COMMIT;');
  assert.ok(beginPos >= 0 && commitPos > beginPos, 'миграция завёрнута в одну транзакцию (BEGIN/COMMIT)');
  assert.ok(beginPos < demotePos && promotePos < commitPos,
    'обе операции и проверки находятся внутри одной транзакции');
  assert.match(sql, /asset_instruments_one_primary_per_key/,
    'миграция документирует ограничение Production-индекса');
});

test('бэкфилд: только явный вызов, только закрытые бары, существующие строки не переписываются', async () => {
  const writer = await readFile(new URL('../supabase/functions/update-assets/index.ts', import.meta.url), 'utf8');
  assert.match(writer, /goldprice_bars_backfill/);
  assert.match(writer, /resolution=ignore-duplicates/, 'идемпотентный upsert без перезаписи');
  const shared = await readFile(new URL('../supabase/functions/_shared/goldprice-dev.ts', import.meta.url), 'utf8');
  assert.match(shared, /is_closed !== true/, 'формирующийся бар исключается');
  assert.match(writer, /parseGoldpriceBars/);
  assert.match(writer, /GOLDPRICE_API_KEY/);
  assert.ok(!/GOLDPRICE_API_KEY=/.test(writer), 'ключ не зашивается в код');
});

test('атрибуция: видимая ссылка goldprice.dev рядом с котировкой золота', async () => {
  const component = await readFile(new URL('../src/components/MarketHeatmap.tsx', import.meta.url), 'utf8');
  assert.ok(component.includes('https://goldprice.dev/'), 'ссылка на goldprice.dev обязательна');
  assert.match(component, /goldprice-attribution/);
  assert.match(component, /target="_blank"/);
  assert.match(component, /rel="noopener noreferrer"/);
  assert.ok(GOLDPRICE_LABEL.includes('GoldPrice.dev'));
  assert.ok(GOLDPRICE_LABEL.includes('15 минут'), 'задержка 15 минут обозначена');
  assert.equal(GOLDPRICE_HOME_URL, 'https://goldprice.dev/');
});

test('разделение историй: фронт выбирает один ряд золота, без склейки', async () => {
  const historyModule = await readFile(new URL('../src/data/assetPriceHistory.ts', import.meta.url), 'utf8');
  assert.ok(historyModule.includes(GOLDPRICE_INSTRUMENT), 'ряд GoldPrice.dev есть');
  assert.ok(historyModule.includes('gold_api_xau_observed_daily'), 'прежний ряд сохранён');
  assert.match(historyModule, /const result = await loadInstrumentHistory\(assetId, instrumentId\)/);
});

test('Market Memory и паспорта: свидетельства Gold — из живых рядов, не из мёртвого twelve', async () => {
  const passports = await readFile(new URL('../src/data/dailyPassports.ts', import.meta.url), 'utf8');
  assert.ok(!passports.includes('gold_twelve_xauusd_daily'), 'мёртвый ряд twelve больше не источник свидетельств');
  assert.match(passports, /fetchAssetPriceHistory\('gold'\)/, 'единый руль выбора ряда: один провайдер, без склейки');
  assert.match(passports, /auditPassportGold/, 'аудит паспорта сохранён');
});

// Хвост: фактический запуск fetchGold с настроенным ключом (сеть замокана).
const directory = new URL('../.local/goldprice-tests/', import.meta.url);
await mkdir(directory, { recursive: true });
async function loadWriter() {
  const output = new URL('update-assets.mjs', directory);
  await build({
    entryPoints: ['supabase/functions/update-assets/index.ts'], outfile: output.pathname,
    bundle: true, platform: 'node', format: 'esm', logLevel: 'silent',
    plugins: [{
      name: 'no-server', setup(builder) {
        builder.onResolve({ filter: /observability\.ts$/ }, () => ({ path: 'serve', namespace: 'fixture' }));
        builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
          contents: 'export function serveWithErrorReporting(name, handler) { globalThis.__goldpriceHandler = handler; }',
        }));
      },
    }],
  });
  return import(output.href);
}
const { fetchGold } = await loadWriter();
const goldpriceHandler = globalThis.__goldpriceHandler;
delete globalThis.__goldpriceHandler;

after(() => rm(directory, { recursive: true, force: true }));

test('fetchGold с ключом: GoldPrice.dev единственный источник, атрибуция в кэше', async (t) => {
  const previousDeno = globalThis.Deno;
  globalThis.Deno = { env: { get: (key) => key === 'GOLDPRICE_API_KEY' ? 'fixture-key' : (key === 'SUPABASE_SERVICE_ROLE_KEY' ? 'fixture-service' : undefined) } };
  t.after(() => { if (previousDeno === undefined) delete globalThis.Deno; else globalThis.Deno = previousDeno; });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    calls.push(String(url));
    if (String(url).includes('api.goldprice.dev')) {
      assert.equal((init.headers ?? {}).Authorization, 'Bearer fixture-key');
      assert.ok(!String(url).includes('fixture-key'), 'ключ не в URL');
      return Response.json(validPayload);
    }
    if (String(url).includes('/rpc/record_goldprice_observation')) return new Response(null, { status: 204 });
    return Response.json([]);
  });
  const result = await fetchGold(fetchedAt, { publish: true, goldpriceKeyPresent: true });
  assert.equal(result.meta.provider, GOLDPRICE_LABEL);
  assert.equal(result.meta.instrument, GOLDPRICE_INSTRUMENT);
  assert.deepEqual(result.meta.source_outcomes, { 'goldprice-dev': 'ok' });
  assert.equal(result.meta.goldprice_delayed_minutes, 15);
  assert.equal(result.meta.goldprice_home, 'https://goldprice.dev/');
  assert.equal(result.meta.as_of, '2026-12-03T11:45:00.000Z', 'computed_at поставщика, не время запуска');
  assert.ok(calls.some((url) => url.includes('record_goldprice_observation')));
  assert.ok(calls.every((url) => !url.includes('gold-api.com')), 'без ключа старый источник молча не подставляется');
  assert.ok(calls.every((url) => !url.includes('asset_instruments_v2')),
    'реестр инструментов не переписывается: наличие ключа не переключает primary');
});

test('fetchGold с ключом: отказ API — прежняя котировка остаётся, gold-api не спрашивается', async (t) => {
  const previousDeno = globalThis.Deno;
  globalThis.Deno = { env: { get: (key) => key === 'GOLDPRICE_API_KEY' ? 'fixture-key' : undefined } };
  t.after(() => { if (previousDeno === undefined) delete globalThis.Deno; else globalThis.Deno = previousDeno; });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(String(url));
    return new Response('rate_limited', { status: 429, headers: { 'Retry-After': '60' } });
  });
  await assert.rejects(
    fetchGold(fetchedAt, { publish: true, goldpriceKeyPresent: true }),
    (error) => {
      assert.match(error.message, /HTTP 429/);
      assert.match(error.message, /retry-after=60/, 'Retry-After доходит до шлюза квот');
      assert.deepEqual(error.sourceOutcomes, { 'goldprice-dev': 'failed' });
      return true;
    },
  );
  assert.ok(calls.every((url) => url.includes('api.goldprice.dev')), 'спрашивается только GoldPrice.dev');
  assert.ok(calls.every((url) => !url.includes('gold-api.com')), 'молчаливой подмены источником нет');
  assert.ok(calls.every((url) => !url.includes('/rpc/')), 'ничего не записано: старая котировка с её датой остаётся');
  assert.ok(calls.every((url) => !url.includes('asset_instruments_v2')), 'ошибка источника не трогает реестр и primary');
});

test('fetchGold без ключа: прежняя схема gold-api.com работает без изменений', async (t) => {
  const previousDeno = globalThis.Deno;
  globalThis.Deno = { env: { get: (key) => key === 'SUPABASE_SERVICE_ROLE_KEY' ? 'fixture-service' : undefined } };
  t.after(() => { if (previousDeno === undefined) delete globalThis.Deno; else globalThis.Deno = previousDeno; });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(String(url));
    if (String(url).includes('/price/XAU')) {
      return Response.json({ symbol: 'XAU', currency: 'USD', price: 3500, updatedAt: '2026-12-03T11:00:00Z' });
    }
    if (String(url).includes('/rpc/record_gold_observation')) return new Response(null, { status: 204 });
    return Response.json([]);
  });
  const result = await fetchGold(fetchedAt, { publish: true });
  assert.ok(calls.some((url) => url.includes('gold-api.com/price/XAU')));
  assert.ok(calls.every((url) => !url.includes('api.goldprice.dev')), 'без ключа GoldPrice.dev не спрашивается');
  assert.ok(calls.every((url) => !url.includes('asset_instruments_v2')),
    'реестр инструментов не переписывается: отсутствие ключа не переключает primary');
  assert.equal(result.meta.provider, 'gold-api.com · последние наблюдения UTC, не официальный close');
  assert.equal(result.meta.instrument, 'gold_api_xau_observed_daily');
});

test('fetchGold с ключом: неверный ключ — ошибка источника, без подмены данными', async (t) => {
  const previousDeno = globalThis.Deno;
  globalThis.Deno = { env: { get: (key) => key === 'GOLDPRICE_API_KEY' ? 'wrong-key' : undefined } };
  t.after(() => { if (previousDeno === undefined) delete globalThis.Deno; else globalThis.Deno = previousDeno; });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(String(url));
    return new Response('{"message":"invalid api key"}', { status: 401, headers: { 'Content-Type': 'application/json' } });
  });
  await assert.rejects(
    fetchGold(fetchedAt, { publish: true, goldpriceKeyPresent: true }),
    (error) => {
      assert.match(error.message, /HTTP 401/, 'ошибка источника видна, а не скрыта');
      assert.deepEqual(error.sourceOutcomes, { 'goldprice-dev': 'failed' });
      return true;
    },
  );
  assert.ok(calls.every((url) => url.includes('api.goldprice.dev')), 'спрашивается только GoldPrice.dev');
  assert.ok(calls.every((url) => !url.includes('gold-api.com')), 'неверный ключ не открывает fallback на старый источник');
});

test('бэкфилд: идемпотентен, без дублей и перезаписи; пустые бары — не ошибка', async (t) => {
  const previousDeno = globalThis.Deno;
  globalThis.Deno = { env: { get: (key) => key === 'GOLDPRICE_API_KEY' ? 'fixture-key' : (key === 'SUPABASE_SERVICE_ROLE_KEY' ? 'fixture-service' : undefined) } };
  t.after(() => { if (previousDeno === undefined) delete globalThis.Deno; else globalThis.Deno = previousDeno; });
  const posts = [];
  let barsCalls = 0;
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const u = String(url);
    assert.ok(!u.includes('fixture-key'), 'ключ не попадает в URL');
    if (u.includes('api.goldprice.dev') && u.includes('/v1/bars')) {
      barsCalls += 1;
      if (barsCalls <= 2) {
        return Response.json({ symbol: 'XAU', interval: '1d', bars: [
          { bar_start: '2026-12-02T00:00:00Z', open: '3600.1', high: '3620.0', low: '3590.0', close: '3610.2', volume: null, is_closed: true },
          { bar_start: '2026-12-03T00:00:00Z', open: '3610.2', high: '3615.0', low: '3600.0', close: '3606.5', volume: null, is_closed: false },
          { bar_start: '2026-12-01T00:00:00Z', open: '3580.0', high: '3605.0', low: '3575.0', close: '3601.9', volume: null, is_closed: true },
        ] });
      }
      return Response.json({ symbol: 'XAU', interval: '1d', bars: [] });
    }
    if (u.includes('asset_price_snapshots_v2') && (init.method ?? 'GET') === 'POST') {
      const body = JSON.parse(init.body);
      const rawHeaders = init.headers ?? {};
      const prefer = typeof rawHeaders.get === 'function' ? rawHeaders.get('Prefer') : String(rawHeaders.Prefer ?? '');
      posts.push({ prefer: String(prefer ?? ''), keys: body.map((row) => row.snapshot_key) });
      return Response.json(posts.length === 1 ? body.map((row, index) => ({ id: index + 1, ...row })) : []);
    }
    return Response.json([]);
  });
  const call = () => goldpriceHandler(new Request(
    'https://example.test/functions/v1/update-assets?goldprice_bars_backfill=1',
    { headers: { Authorization: 'Bearer fixture-service' } },
  ));
  const first = await (await call()).json();
  assert.equal(first.success, true);
  assert.equal(first.closed_bars, 2, 'формирующийся бар исключён');
  assert.equal(first.inserted, 2);
  assert.equal(first.already_present, 0);
  assert.deepEqual(posts[0].keys, [
    'gold_goldprice_xau_spot_daily|2026-12-01|',
    'gold_goldprice_xau_spot_daily|2026-12-02|',
  ], 'snapshot_key без времени — повтор не создаёт дублей');
  assert.match(posts[0].prefer, /ignore-duplicates/, 'повторный ключ не перезаписывает старое');

  const second = await (await call()).json();
  assert.deepEqual(posts[1].keys, posts[0].keys, 'идемпотентный повтор шлёт те же ключи');
  assert.equal(second.inserted, 0);
  assert.equal(second.already_present, 2, 'второй прогон видит строки как уже существующие');

  const third = await (await call()).json();
  assert.equal(third.success, true);
  assert.equal(third.closed_bars, 0, 'отсутствие исторических баров — не ошибка');
  assert.equal(posts.length, 2, 'при пустых барах в snapshots ничего не пишется');
});
