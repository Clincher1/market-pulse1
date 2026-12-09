import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';

/**
 * Сторож: выбывший источник не может остаться «включённым основным рядом».
 *
 * 09.12.2026 в Production нашлось расхождение: `brent_yahoo_bzf` и
 * `sp500_yahoo_gspc` имели enabled = true и is_primary = true, хотя источник
 * `yahoo` в реестре оснований показа — blocked, а оба слота выбыли 07.12.2026.
 * По is_primary считают производные числа (event_price_impacts_v2,
 * write_forecasts): на момент проверки из данных заблокированного источника
 * было посчитано 486 строк доходностей. Публично они не видны только потому,
 * что рядов нет в allowlist архива — то есть защита была одна вместо двух.
 *
 * Тест держит три вещи:
 * 1) миграция действительно снимает оба флага и НЕ удаляет строки истории;
 * 2) источник этих рядов в реестре остаётся blocked;
 * 3) ни одна более поздняя миграция не включает их обратно.
 */

const root = new URL('../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');

const RETIRED_ROWS = ['brent_yahoo_bzf', 'sp500_yahoo_gspc'];
const MIGRATION_NAME = '20261209210000_retire_yahoo_instrument_rows.sql';

const registry = JSON.parse(await read('src/data/sourceLicenses.json'));
const migration = await read(`supabase/migrations/${MIGRATION_NAME}`);

test('источник выбывших рядов в реестре — blocked и выбывший', () => {
  const yahoo = registry.sources.find((entry) => entry.id === 'yahoo');
  assert.ok(yahoo, 'в реестре нет строки yahoo');
  assert.equal(yahoo.status, 'blocked', 'yahoo должен оставаться blocked: разрешения на показ нет');
  assert.equal(yahoo.usage, 'retired', 'yahoo должен быть выбывшим, а не рабочим источником');
  assert.ok(yahoo.retiredReason.length >= 20, 'у выбывшего источника должна быть причина');
});

test('миграция снимает enabled и is_primary у двух рядов и не удаляет историю', () => {
  for (const id of RETIRED_ROWS) {
    assert.ok(migration.includes(`'${id}'`), `в миграции нет ряда «${id}»`);
  }
  assert.match(migration, /set enabled = false/, 'миграция обязана снять enabled');
  assert.match(migration, /is_primary = false/, 'миграция обязана снять is_primary');
  assert.doesNotMatch(
    migration,
    /delete\s+from\s+public\.asset_instruments_v2/i,
    'строки истории не удаляются: это данные, а не показ',
  );
  assert.doesNotMatch(
    migration,
    /delete\s+from\s+public\.asset_price_snapshots_v2/i,
    'наблюдения выбывших рядов не удаляются',
  );
  assert.doesNotMatch(migration, /drop\s+policy/i, 'миграция не меняет поверхность статического снимка');
});

test('миграция падает, если строки всё ещё показываются или если их удалили', () => {
  assert.match(migration, /raise exception/i, 'нужна проверка, а не «выполнилось — значит хорошо»');
  assert.match(migration, /\benabled or is_primary\b/, 'проверка должна ловить оба флага');
  assert.match(migration, /kept <> 2/, 'проверка должна ловить удаление строк истории');
});

test('более поздние миграции не включают выбывшие ряды обратно', async () => {
  const files = (await readdir(new URL('supabase/migrations/', root))).filter((name) => name.endsWith('.sql')).sort();
  assert.ok(files.includes(MIGRATION_NAME), `нет файла ${MIGRATION_NAME}`);
  const later = files.slice(files.indexOf(MIGRATION_NAME) + 1);
  for (const file of later) {
    const sql = await readFile(new URL(`supabase/migrations/${file}`, root), 'utf8');
    for (const id of RETIRED_ROWS) {
      if (!sql.includes(`'${id}'`)) continue;
      assert.doesNotMatch(
        sql,
        /is_primary\s*=\s*true/,
        `${file}: выбывший ряд «${id}» нельзя снова делать первичным`,
      );
      assert.doesNotMatch(sql, /enabled\s*=\s*true/, `${file}: выбывший ряд «${id}» нельзя снова включать`);
    }
  }
});

test('писатель цен не запрашивает выбывшие ряды по явному списку', async () => {
  const writer = await read('supabase/functions/update-prices-v2-shadow/index.ts');
  for (const id of RETIRED_ROWS) {
    assert.ok(!writer.includes(id), `писатель цен не должен знать ряд «${id}»`);
  }
});

test('проверка снимка ожидает целевое состояние выбывших Yahoo-рядов', async () => {
  const script = await read('scripts/pg-gold-switch-check.mjs');
  assert.ok(
    script.includes(MIGRATION_NAME),
    `проверка снимка обязана применять миграцию выбытия ${MIGRATION_NAME}`,
  );

  const seedLines = script
    .split('\n')
    .filter((line) => /^\s*\('(brent_yahoo_bzf|sp500_yahoo_gspc)',/.test(line) && line.includes("'Yahoo Finance'"));
  assert.equal(seedLines.length, 2, 'оба выбывших ряда должны быть в фикстуре снимка');
  for (const line of seedLines) {
    assert.match(
      line,
      /false,\s*false\)[;,]\s*$/,
      'фикстура описывает целевое состояние: enabled = false, is_primary = false',
    );
  }

  assert.match(script, /RETIRE_YAHOO_SQL/, 'миграция выбытия применяется в изолированной базе');
  assert.match(script, /Выведен из показа 09\.12\.2026/, 'проверка должна видеть записанную причину');
  assert.match(script, /наблюдения выбывших рядов остались/, 'сохранность истории должна проверяться');
  assert.match(script, /notesBefore/, 'повторное применение не должно дописывать причину второй раз');
});

test('проверка снимка не ждёт выбывшие ряды в экспорте', async () => {
  const script = await read('scripts/pg-gold-switch-check.mjs');
  assert.doesNotMatch(
    script,
    /pinned\.ids\.length === 3/,
    'RPC с закреплённым id не должен ожидать три ряда: два из них выбыли',
  );
  assert.match(
    script,
    /!pinned\.ids\.includes\('brent_yahoo_bzf'\)/,
    'проверка должна прямо утверждать, что выбывший ряд не экспортируется',
  );
});
