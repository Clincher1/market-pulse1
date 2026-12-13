import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const methodology = JSON.parse(await readFile(new URL('../src/lib/methodology.json', import.meta.url), 'utf8'));
const paragraphs = methodology.sections.flatMap(section => section.paragraphs);

test('/about distinguishes delayed Brent from same-series intraday comparisons', () => {
  const text = paragraphs.join('\n');
  assert.match(text, /последней закрытой дневной точки того же инструмента/);
  assert.match(text, /Brent EIA — именно дневной спот с задержкой, а не live-котировка/);
  assert.match(text, /\$92,57 к \$91,98 — около \+0,64 %/);
});

test('/about documents the 30-minute snapshot schedule and publish-only-on-change behavior', () => {
  const text = paragraphs.join('\n');
  assert.match(text, /каждые 30 минут/);
  assert.doesNotMatch(text, /00:10, 06:10, 12:10 и 18:10 UTC/);
  assert.match(text, /публикуется только при наличии изменений/);
});

test('/about documents provisional Brent versions, BTC quote mode and XAU retrieval timestamps', () => {
  const text = paragraphs.join('\n');
  assert.match(text, /Котировки и дневные значения Brent могут пересматриваться/);
  assert.match(text, /live-котировка последней сделки/);
  assert.match(text, /first_retrieved_at — первой выгрузки/);
  assert.match(text, /текущая незавершённая свеча не выдаётся за закрытие/);
});
