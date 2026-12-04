// Поведение переходного периода XAU/USD → GoldPrice.dev: три этапа выката
// (docs/DATA-CONTRACT.md §4.4).
//
// Честное разделение покрытия — это НЕ интеграционный тест Production:
//
// 1) РЕАЛЬНО ИСПОЛНЯЕМАЯ ПРОИЗВОДСТВЕННАЯ ЛОГИКА:
//    - auditPassportGold (src/lib/passportGold.ts) — прямой импорт;
//    - fetchAssetPriceHistory (src/data/assetPriceHistory.ts) — реальный
//      модуль в бандле esbuild; Supabase замокан контролируемо (без сети и
//      Production): исполняются реальные константы кандидатов, порог >= 2
//      точек, исключение незавершённых суток и запрет склейки рядов;
//    - выражения selfcheck (сравнение primary ↔ historyInstrumentId и шаблон
//      текста проблемы) — извлекаются из supabase/functions/selfcheck/index.ts
//      в рантайме и исполняются буквально (new Function), без загрузки всего
//      обработчика и без изменения Production-кода.
//
// 2) МОДЕЛИРУЕМАЯ СЕМАНТИКА: конфигурация этапов (какой код задеплоен —
//    слепок кода до активации от 04.12.2026 против текущего дерева) и
//    фикстуры реестра Production по этапам.
//
// 3) ПРОВЕРКИ ИСХОДНОГО КОДА: якоря путей данных и документации.
//
// Отсутствие истории и несовпадение данных обязаны давать change=null —
// не ноль и не прежний процент.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { auditPassportGold } from '../src/lib/passportGold.ts';

// Слепок поведения кода, задеплоенного в Production ДО активации переключения
// (main до этого PR; проверено по фактическому коду 04.12.2026):
// - паспорта читают мёртвый ряд twelve (src/data/dailyPassports.ts);
// - контракт называет историей gold-api (_shared/data-contract.ts);
// - панель истории уже предпочитает GoldPrice.dev (src/data/assetPriceHistory.ts,
//   выкачен с #221) — панель стабильна на всех этапах.
const PRE_ACTIVATION = {
  passportsEvidence: 'gold_twelve_xauusd_daily',
  historyInstrumentId: 'gold_api_xau_observed_daily',
};

const todayIso = new Date().toISOString().slice(0, 10);

// Строки представления asset_price_history_v1 (близко к схеме снимков).
const GOLDPRICE_ROWS = [
  { observation_date: '2026-12-03', price: 3756.47 },
  { observation_date: '2026-12-02', price: 3766.1 },
  { observation_date: '2026-12-01', price: 3740.0 },
];
const GOLDAPI_ROWS = [
  { observation_date: '2026-12-01', price: 3766.1 },
  { observation_date: '2026-11-30', price: 3742.3 },
  { observation_date: '2026-11-29', price: 3730.9 },
];

const PASSPORT_SNAPSHOT = {
  id: 'gold',
  price: '$3,756.47',
  last: 3766.1,
  change: -0.26,
  as_of: '2026-12-03T21:00:00Z',
};

const load = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

// ============================ 1. РЕАЛЬНОЕ ИСПОЛНЕНИЕ ============================

// Реальный fetchAssetPriceHistory: бандл esbuild с заглушкой '@/lib/supabase',
// управляемой через globalThis.__mockSupabase. Вся логика выбора ряда — из
// продакшн-модуля.
const buildDir = await mkdtemp(join(tmpdir(), 'gold-transition-'));
after(async () => { await rm(buildDir, { recursive: true, force: true }); });

const historyBundle = join(buildDir, 'asset-price-history.mjs');
await build({
  entryPoints: ['src/data/assetPriceHistory.ts'],
  outfile: historyBundle,
  bundle: true,
  platform: 'neutral',
  format: 'esm',
  logLevel: 'silent',
  plugins: [{
    name: 'stub-supabase',
    setup(builder) {
      builder.onResolve({ filter: /^@\/lib\/supabase$/ }, () => ({ path: 'stub', namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
        contents: 'export const supabase = { from: (table) => globalThis.__mockSupabase.from(table) };',
      }));
    },
  }],
});
const { fetchAssetPriceHistory } = await import(historyBundle);

function installMockSupabase(rowsByInstrument) {
  globalThis.__mockSupabase = {
    from(table) {
      assert.equal(table, 'asset_price_history_v1', 'история читается только из публичного представления');
      return {
        select() {
          const filters = {};
          const chain = {
            eq(key, value) { filters[key] = value; return chain; },
            order() { return chain; },
            limit(n) {
              const rows = (rowsByInstrument[filters.instrument_id] ?? []).slice(0, n).map((row) => ({
                frontend_asset_id: 'gold',
                instrument_id: filters.instrument_id,
                provider: 'fixture',
                provider_symbol: 'X',
                close: null,
                updated_at: '2026-12-04T00:00:00Z',
                ...row,
              }));
              return Promise.resolve({ data: rows, error: null });
            },
          };
          return chain;
        },
      };
    },
  };
}

// Реальные выражения selfcheck: условие и шаблон проблемы извлекаются из
// исходника и исполняются буквально. Это исполнение продакшн-выражений, а не
// их модель; окружение всего обработчика (REST-запросы, Deno) не поднимается.
const selfcheckSource = await load('supabase/functions/selfcheck/index.ts');
const selfcheckPair = selfcheckSource.match(
  /if \((String\(primary\.id\) !== contract\.historyInstrumentId)\) \{\s*problems\.push\(`([^`]+)`\)/,
);
assert.ok(selfcheckPair, 'selfcheck обязан содержать сравнение и текст проблемы в ожидаемом виде');
const runSelfcheckComparison = new Function(
  'primary',
  'contract',
  `if (${selfcheckPair[1]}) { return \`${selfcheckPair[2]}\`; } return null;`,
);

// ============================ 2. МОДЕЛИРУЕМАЯ СЕМАНТИКА ============================
// Конфигурации этапов: какой код задеплоен (слепок vs текущее дерево) и
// какое состояние реестра. Это модель сценария, а не Production-интеграция.

const stageConfigs = [
  {
    name: 'до миграции ②',
    registryPrimary: 'gold_api_xau_observed_daily',
    contractHistoryId: PRE_ACTIVATION.historyInstrumentId,
    passportsEvidenceSeries: PRE_ACTIVATION.passportsEvidence,
  },
  {
    name: 'после ②, до деплоя',
    registryPrimary: 'gold_goldprice_xau_spot_daily',
    contractHistoryId: PRE_ACTIVATION.historyInstrumentId,
    passportsEvidenceSeries: PRE_ACTIVATION.passportsEvidence,
  },
  {
    name: 'после деплоя',
    registryPrimary: 'gold_goldprice_xau_spot_daily',
    contractHistoryId: 'gold_goldprice_xau_spot_daily', // сверяется с реальным файлом ниже
    passportsEvidenceSeries: null, // свидетельства = ряд панели (реальный выбор)
  },
];

// ================================ СЦЕНАРИИ ================================
// Названия не означают проверку Production целиком: тесты «[сцена этапа N]» —
// это МОДЕЛЬ конфигурации этапа (какой код задеплоен + состояние реестра),
// внутри которой исполняются реальные функции и выражения из раздела 1.
// «[реально: …]» — прямое исполнение продакшн-логики (с моком хранилища),
// «[исходник]» — проверки исходного кода.

test('[реально: продакшн-модуль] панель истории: выбор ряда — первый с данными, без склейки (Supabase замокан)', async () => {
  installMockSupabase({ gold_goldprice_xau_spot_daily: GOLDPRICE_ROWS, gold_api_xau_observed_daily: GOLDAPI_ROWS });
  const loaded = await fetchAssetPriceHistory('gold');
  assert.equal(loaded.instrumentId, 'gold_goldprice_xau_spot_daily');
  assert.equal(loaded.points.length, 3);
  const byDate = Object.fromEntries(loaded.points.map((p) => [p.date, p.value]));
  assert.equal(byDate['2026-12-01'], 3740.0, 'значение ряда goldprice, а не gold-api — склейки нет');
  assert.equal(byDate['2026-12-03'], 3756.47);
});

test('[реально: продакшн-модуль] панель истории: порог >= 2 точек и незавершённые сутки исключаются (Supabase замокан)', async () => {
  installMockSupabase({
    gold_goldprice_xau_spot_daily: [{ observation_date: '2026-12-03', price: 3756.47 }],
    gold_api_xau_observed_daily: GOLDAPI_ROWS,
  });
  const fallback = await fetchAssetPriceHistory('gold');
  assert.equal(fallback.instrumentId, 'gold_api_xau_observed_daily', 'ряд с одной точкой не проходит — берётся следующий кандидат');

  installMockSupabase({
    gold_goldprice_xau_spot_daily: [
      { observation_date: todayIso, price: 3800 },
      { observation_date: '2026-12-03', price: 3756.47 },
      { observation_date: '2026-12-02', price: 3766.1 },
    ],
    gold_api_xau_observed_daily: GOLDAPI_ROWS,
  });
  const withToday = await fetchAssetPriceHistory('gold');
  assert.ok(withToday.unfinishedDayExcluded, 'сегодняшняя точка помечена исключённой');
  assert.ok(withToday.points.every((p) => p.date !== todayIso), 'незавершённые сутки не попадают в график');
  assert.equal(withToday.points.length, 2);
});

test('[сцена этапа 1: модель реестра/деплоя + реальные функции] панель — GoldPrice-ряд, MM/паспорта — неподтверждённый Gold', async () => {
  installMockSupabase({ gold_goldprice_xau_spot_daily: GOLDPRICE_ROWS, gold_api_xau_observed_daily: GOLDAPI_ROWS });
  const panel = await fetchAssetPriceHistory('gold');
  assert.equal(panel.instrumentId, 'gold_goldprice_xau_spot_daily');

  // Деплоенные паспорта читают twelve; отключённый инструмент не отдаёт строк
  // (поведение представления проверено на изолированном PG).
  const evidence = PRE_ACTIVATION.passportsEvidence === 'gold_twelve_xauusd_daily' ? [] : null;
  assert.deepEqual(evidence, [], 'путь twelve пуст на этапе 1');
  const audit = auditPassportGold(PASSPORT_SNAPSHOT, evidence);
  assert.equal(audit.change, null, 'оценка Gold — неподтверждённая');
  assert.notEqual(audit.change, 0, 'неподтверждённое не подменяется нулём');
  assert.notEqual(audit.change, PASSPORT_SNAPSHOT.change, 'прежний процент не переиспользуется');

  const problem = runSelfcheckComparison(
    { id: stageConfigs[0].registryPrimary },
    { id: 'gold', historyInstrumentId: stageConfigs[0].contractHistoryId },
  );
  assert.equal(problem, null, 'контракт деплоенного кода равен primary — тревоги нет');
});

test('[сцена этапа 2: модель реестра/деплоя + реальные выражения selfcheck] расхождение видно, GoldPrice-ряд не публикуется', async () => {
  installMockSupabase({ gold_goldprice_xau_spot_daily: GOLDPRICE_ROWS, gold_api_xau_observed_daily: GOLDAPI_ROWS });
  const panel = await fetchAssetPriceHistory('gold');
  assert.equal(panel.instrumentId, 'gold_goldprice_xau_spot_daily', 'панель стабильна при переключении реестра');

  const evidence = [];
  const audit = auditPassportGold(PASSPORT_SNAPSHOT, evidence);
  assert.equal(audit.change, null, 'оценка остаётся неподтверждённой — публикации неподтверждённых данных нет');

  const problem = runSelfcheckComparison(
    { id: stageConfigs[1].registryPrimary },
    { id: 'gold', historyInstrumentId: stageConfigs[1].contractHistoryId },
  );
  assert.ok(problem, 'расхождение обнаруживается реальным выражением selfcheck');
  assert.match(problem, /первичный ряд «gold_goldprice_xau_spot_daily», а человек видит «gold_api_xau_observed_daily»/);
});

test('[сцена этапа 3: модель реестра/деплоя + реальная цепочка выбор→аудит] MM/паспорта подтверждают Gold', async () => {
  const candidateContract = await load('supabase/functions/_shared/data-contract.ts');
  const candidateMatch = candidateContract.match(/historyInstrumentId:\s*'(gold[a-z0-9_]+)'/);
  assert.ok(candidateMatch, 'контракт кандидата называет основной ряд золота');
  stageConfigs[2].contractHistoryId = candidateMatch[1];
  assert.equal(stageConfigs[2].contractHistoryId, 'gold_goldprice_xau_spot_daily');

  installMockSupabase({ gold_goldprice_xau_spot_daily: GOLDPRICE_ROWS, gold_api_xau_observed_daily: GOLDAPI_ROWS });
  const panel = await fetchAssetPriceHistory('gold');
  assert.equal(panel.instrumentId, 'gold_goldprice_xau_spot_daily');

  // Реальная цепочка: свидетельства паспортов берутся из ряда панели,
  // аудит считает процент из подтверждённых закрытий.
  const audit = auditPassportGold(PASSPORT_SNAPSHOT, panel.points);
  assert.equal(typeof audit.change, 'number', 'оценка подтверждена числом');
  assert.equal(audit.baseDate, '2026-12-02');
  assert.equal(audit.baseValue, 3766.1);
  assert.ok(Math.abs(audit.change - (3756.47 / 3766.1 - 1) * 100) < 1e-9);

  const problem = runSelfcheckComparison(
    { id: stageConfigs[2].registryPrimary },
    { id: 'gold', historyInstrumentId: stageConfigs[2].contractHistoryId },
  );
  assert.equal(problem, null, 'контракт кандидата равен primary — selfcheck согласован');
});

test('[реально: auditPassportGold] отсутствие истории и несовпадение дают change=null, не ноль и не старый процент', async () => {
  installMockSupabase({ gold_goldprice_xau_spot_daily: GOLDPRICE_ROWS, gold_api_xau_observed_daily: GOLDAPI_ROWS });
  const panel = await fetchAssetPriceHistory('gold');
  for (const [label, evidence] of [['истории нет', []], ['данные не совпадают', panel.points]]) {
    const audit = auditPassportGold({ ...PASSPORT_SNAPSHOT, last: 999 }, evidence);
    assert.equal(audit.change, null, `${label}: оценка неподтверждённая`);
    assert.notEqual(audit.change, 0, `${label}: не ноль`);
    assert.notEqual(audit.change, PASSPORT_SNAPSHOT.change, `${label}: не прежний процент`);
    assert.equal(audit.baseDate, null);
  }
  const empty = await (async () => {
    installMockSupabase({});
    return fetchAssetPriceHistory('gold');
  })();
  assert.equal(empty, null, 'пустая история — ряда нет, а не фиктивные точки');
});

// ============================ 3. ПРОВЕРКИ ИСХОДНОГО КОДА ============================

test('[исходник] паспорта кандидата используют общий руль выбора ряда', async () => {
  const passports = await load('src/data/dailyPassports.ts');
  assert.match(passports, /fetchAssetPriceHistory\('gold'\)/);
  assert.ok(!passports.includes('gold_twelve_xauusd_daily'), 'мёртвый twelve-путь не используется');
});

test('[исходник] §4.4 описывает этапы, разделение покрытия и запрет подмены', async () => {
  const docs = await load('docs/DATA-CONTRACT.md');
  assert.match(docs, /### 4\.4\./);
  for (const stage of [/До миграции ②/, /После ②, но до деплоя/, /После деплоя/]) {
    assert.match(docs, stage, `документация содержит этап: ${stage}`);
  }
  assert.match(docs, /не\s+интеграционный тест Production/, 'моделирование не выдаётся за интеграционный тест');
  assert.match(docs, /реально исполняется/, 'реальное исполнение указано отдельно');
  assert.match(docs, /смоделировано/, 'модель указана отдельно');
  assert.match(docs, /NOT VERIFIED/, 'непроверенное указано отдельно');
  assert.match(docs, /gold_twelve_xauusd_daily/, 'путь Twelve упомянут для переходного окна');
  assert.match(docs, /не подменя|без подмены|не подменяются/, 'запрет подмены нулями зафиксирован');
});
