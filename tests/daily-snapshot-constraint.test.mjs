import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';

/**
 * Сторож констрейнта утреннего снимка.
 *
 * 06.12.2026 снимок перестал писаться молча: CHECK требовал пять конкретных
 * id, два из которых к тому времени выбыли из продукта, и каждая вставка
 * падала с 23514. pg_cron при этом рапортовал succeeded. Проверка держит две
 * вещи, без которых эта поломка вернётся: в констрейнте нет имён выбывших
 * источников и архив не перепроверяется задним числом.
 */

const dir = new URL('../supabase/migrations/', import.meta.url);
const files = readdirSync(dir).filter((name) => name.endsWith('.sql')).sort();

/** Строки `--` — объяснение для человека, а не тело констрейнта. */
function withoutComments(source) {
  return source
    .split('\n')
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n');
}

/** Последнее по имени файла определение функции (миграции применяются по порядку). */
function latestDefinition() {
  let latest = null;
  for (const name of files) {
    const source = readFileSync(new URL(name, dir), 'utf8');
    if (!source.includes('FUNCTION public.daily_snapshot_assets_are_dated')) continue;
    latest = { name, source: withoutComments(source) };
  }
  return latest;
}

test('констрейнт снимка не привязан к выбывшим источникам', () => {
  const latest = latestDefinition();
  assert.ok(latest, 'ни один файл миграций не определяет daily_snapshot_assets_are_dated');
  // S&P 500 и фьючерс Brent ушли из продукта 12.2026: требовать их в снимке
  // значит требовать подмены инструмента или вечной тишины в снимке.
  assert.ok(!latest.source.includes('sp500'), `${latest.name}: в констрейнте остался выбывший sp500`);
  assert.ok(!/count\(DISTINCT[^)]*\)\s*<>\s*5/.test(latest.source), `${latest.name}: констрейнт снова требует ровно пять рядов`);
});

test('ядро снимка закреплено: без доллара, золота, биткоина и нефти строка не пишется', () => {
  const latest = latestDefinition();
  for (const id of ['usd-eur', 'gold', 'btc']) {
    assert.ok(latest.source.includes(`{"id":"${id}"}`), `${latest.name}: ядро снимка не требует ${id}`);
  }
  // Нефть допускается двумя именами: фьючерс выбыл, спот EIA пришёл на замену.
  assert.ok(latest.source.includes('{"id":"brent-spot-eia"}'), 'констрейнт не знает спот EIA');
  assert.ok(latest.source.includes('{"id":"brent"}'), 'констрейнт не знает ряд brent');
});

test('архив снимков не перепроверяется задним числом', () => {
  for (const name of files) {
    const source = readFileSync(new URL(name, dir), 'utf8');
    assert.ok(
      !/VALIDATE\s+CONSTRAINT\s+daily_snapshots_new_assets_dated/i.test(source),
      `${name}: перепроверка уже записанных строк архива`,
    );
  }
});
