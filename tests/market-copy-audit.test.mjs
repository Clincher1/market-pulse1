import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const russia = await readFile('src/components/RussiaBusiness.tsx', 'utf8');
const heatmap = await readFile('src/components/MarketHeatmap.tsx', 'utf8');
test('market copy distinguishes Russian exchanges and observations from official closes', () => {
  assert.match(russia, /Российские биржевые котировки сайт не показывает/);
  assert.match(heatmap, /Не все они являются официальными закрытиями/);
});
