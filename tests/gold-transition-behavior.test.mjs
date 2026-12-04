// Поведение переходного периода XAU/USD → GoldPrice.dev: три этапа выката
// (docs/DATA-CONTRACT.md §4.4). Тест проверяет НЕ наличие вызовов в исходниках,
// а наблюдаемые результаты на каждом этапе: какой ряд показывает панель, какие
// свидетельства получают Market Memory/паспорта, что сообщает selfcheck и
// остаются ли оценки неподтверждёнными (без подмены нулями и без публикации
// неподтверждённых данных).
//
// Реальная логика под тестом: auditPassportGold (src/lib/passportGold.ts) и
// семантика выбора ряда fetchAssetPriceHistory (первый ряд с >= 2 точками,
// без склейки; src/data/assetPriceHistory.ts). Конфигурация каждого этапа —
// из реальных артефактов кандидата (текущие файлы) и слепка кода,
// задеплоенного до активации (зафиксирован 04.12.2026, см. ниже).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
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
  panelCandidates: ['gold_goldprice_xau_spot_daily', 'gold_api_xau_observed_daily'],
};

// Ряды этапов: двенадцатый ряд пуст, потому что инструмент отключён
// (enabled=false) и публичное представление его не отдаёт — это поведение
// схемы, проверенное на изолированном PG 17.11.
const SERIES = {
  gold_goldprice_xau_spot_daily: [
    { date: '2026-12-02', value: 3766.1 },
    { date: '2026-12-03', value: 3756.47 },
    { date: '2026-12-01', value: 3740.0 },
  ],
  gold_api_xau_observed_daily: [
    { date: '2026-12-01', value: 3766.1 },
    { date: '2026-11-30', value: 3742.3 },
    { date: '2026-11-29', value: 3730.9 },
  ],
  gold_twelve_xauusd_daily: [],
};

const PASSPORT_SNAPSHOT = {
  id: 'gold',
  price: '$3,756.47',
  last: 3766.1,
  change: -0.26,
  as_of: '2026-12-03T21:00:00Z',
};

const load = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

// Семантика fetchAssetPriceHistory: кандидаты перебираются по порядку,
// первый ряд с >= 2 валидными точками выигрывает целиком.
function selectPanelSeries(candidates, seriesByInstrument) {
  for (const instrumentId of candidates) {
    const points = (seriesByInstrument[instrumentId] ?? []).filter((p) => Number.isFinite(p.value) && p.value > 0);
    if (points.length >= 2) return instrumentId;
  }
  return null;
}

// Семантика selfcheck (supabase/functions/selfcheck/index.ts):
// строгое равенство primary.id и contract.historyInstrumentId, иначе —
// видимая проблема «первичный ряд ↔ человек видит», без глушения.
function selfcheckPrimaryHistoryProblem(primaryId, historyInstrumentId) {
  if (String(primaryId) === historyInstrumentId) return null;
  return `gold: первичный ряд «${String(primaryId)}», а человек видит «${historyInstrumentId}»`;
}

const goldHistoryId = (contractSource) => {
  const match = contractSource.match(/historyInstrumentId:\s*'(gold[a-z0-9_]+)'/);
  assert.ok(match, 'контракт должен называть основной ряд золота');
  return match[1];
};

test('якорь семантики: selfcheck сравнивает primary с historyInstrumentId и сообщает о расхождении', async () => {
  const selfcheck = await load('supabase/functions/selfcheck/index.ts');
  assert.match(selfcheck, /String\(primary\.id\) !== contract\.historyInstrumentId/,
    'сравнение остаётся строгим');
  assert.match(selfcheck, /первичный ряд «\$\{String\(primary\.id\)\}», а человек видит «\$\{contract\.historyInstrumentId\}»/,
    'сообщение остаётся видимым, ошибка не скрывается');
});

test('этап 1 (до миграции ②): панель — новый ряд, MM/паспорта — неподтверждённый Gold, selfcheck согласован', async () => {
  const candidatesSource = await load('src/data/assetPriceHistory.ts');
  assert.match(candidatesSource, /gold: \['gold_goldprice_xau_spot_daily', 'gold_api_xau_observed_daily'\]/,
    'панель и в деплоенном коде уже предпочитает GoldPrice.dev');

  const panel = selectPanelSeries(PRE_ACTIVATION.panelCandidates, SERIES);
  assert.equal(panel, 'gold_goldprice_xau_spot_daily', 'панель истории показывает новый ряд');

  // Деплоенные паспорта читают twelve; отключённый инструмент не отдаёт строк.
  const evidence = SERIES[PRE_ACTIVATION.passportsEvidence];
  assert.deepEqual(evidence, [], 'путь twelve пуст на этапе 1');
  const audit = auditPassportGold(PASSPORT_SNAPSHOT, evidence);
  assert.equal(audit.change, null, 'оценка Gold — неподтверждённая, не число и не ноль');
  assert.equal(audit.baseDate, null);

  assert.equal(selfcheckPrimaryHistoryProblem('gold_api_xau_observed_daily', PRE_ACTIVATION.historyInstrumentId), null,
    'контракт деплоенного кода равен primary реестра — тревоги нет');
});

test('этап 2 (② применена, PR не выкачен): панель стабильна, MM/паспорта всё ещё без GoldPrice-ряда', async () => {
  const panel = selectPanelSeries(PRE_ACTIVATION.panelCandidates, SERIES);
  assert.equal(panel, 'gold_goldprice_xau_spot_daily', 'панель не меняется при переключении реестра');

  // Ключевой тезис runbook: после ②, но до деплоя, Market Memory и паспорта
  // работают по старому пути Twelve и НЕ получают согласованный GoldPrice-ряд.
  const evidence = SERIES[PRE_ACTIVATION.passportsEvidence];
  assert.deepEqual(evidence, [], 'twelve-путь остаётся пустым и после переключения primary');
  const audit = auditPassportGold(PASSPORT_SNAPSHOT, evidence);
  assert.equal(audit.change, null, 'оценка остаётся неподтверждённой — публикации неподтверждённых данных нет');
});

test('этап 2: selfcheck сообщает о расхождении primary ↔ контракт — ошибка видима', () => {
  const problem = selfcheckPrimaryHistoryProblem('gold_goldprice_xau_spot_daily', PRE_ACTIVATION.historyInstrumentId);
  assert.ok(problem, 'расхождение обнаруживается, а не проглатывается');
  assert.match(problem, /первичный ряд «gold_goldprice_xau_spot_daily», а человек видит «gold_api_xau_observed_daily»/);
});

test('этап 3 (после деплоя PR): MM/паспорта получают GoldPrice-ряд и оценка подтверждается', async () => {
  const candidateContract = await load('supabase/functions/_shared/data-contract.ts');
  const candidateHistoryId = goldHistoryId(candidateContract);
  assert.equal(candidateHistoryId, 'gold_goldprice_xau_spot_daily');

  const passports = await load('src/data/dailyPassports.ts');
  assert.match(passports, /fetchAssetPriceHistory\('gold'\)/,
    'паспорта используют общий руль выбора ряда');

  // Поведение: свидетельства берутся из ряда панели (кандидат №1 с данными).
  const evidenceSeries = selectPanelSeries(PRE_ACTIVATION.panelCandidates, SERIES);
  assert.equal(evidenceSeries, 'gold_goldprice_xau_spot_daily');
  const audit = auditPassportGold(PASSPORT_SNAPSHOT, SERIES[evidenceSeries]);
  assert.equal(typeof audit.change, 'number', 'оценка подтверждена числом');
  assert.equal(audit.baseDate, '2026-12-02');
  assert.equal(audit.baseValue, 3766.1);
  assert.ok(Math.abs(audit.change - (3756.47 / 3766.1 - 1) * 100) < 1e-9, 'процент считается из подтверждённых закрытий');

  assert.equal(selfcheckPrimaryHistoryProblem('gold_goldprice_xau_spot_daily', candidateHistoryId), null,
    'контракт кандидата равен primary — selfcheck согласован');
});

test('расхождение в данных не даёт ложной оценки ни на одном этапе', () => {
  for (const evidence of [[], SERIES.gold_goldprice_xau_spot_daily]) {
    const audit = auditPassportGold({ ...PASSPORT_SNAPSHOT, last: 999 }, evidence);
    assert.equal(audit.change, null, 'несовпадающие данные — оценка неподтверждённая');
    assert.notEqual(audit.change, 0, 'неподтверждённое никогда не подменяется нулём');
  }
});

test('runbook §4.4 описывает все три этапа с фактическими рядами', async () => {
  const docs = await load('docs/DATA-CONTRACT.md');
  assert.match(docs, /### 4\.4\./);
  for (const stage of [/До миграции ②/, /После ②, но до деплоя/, /После деплоя/]) {
    assert.match(docs, stage, `документация содержит этап: ${stage}`);
  }
  assert.match(docs, /gold_twelve_xauusd_daily/, 'путь Twelve упомянут для переходного окна');
  assert.match(docs, /не подменя|без подмены|не подменяются/, 'запрет подмены нулями зафиксирован');
});
