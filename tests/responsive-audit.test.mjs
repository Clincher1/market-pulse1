import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const theme = await readFile('src/theme.css', 'utf8');
test('narrow screens can wrap source quotations, menu descriptions and overview titles', () => {
  assert.match(theme, /#root main :where\(blockquote, dd\)\s*\{[^}]*overflow-wrap:\s*anywhere/s);
  assert.match(theme, /#root \.desktop-navigation__menu-description\s*\{[^}]*white-space:\s*normal/s);
  assert.match(theme, /#root \.overview-topic-card__copy\s*\{[^}]*min-width:\s*0/s);
  assert.match(theme, /#root \.overview-topic-card__title\s*\{[^}]*overflow-wrap:\s*anywhere/s);
});
