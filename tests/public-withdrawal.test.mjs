import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { viewFromLocation, pathFromLegacyHash } from '../src/lib/routes.ts';
import { isInternalSlot } from '../src/lib/slotsView.ts';

test('/memory открывает архив наблюдений, а старые закладки ведут на свои страницы', () => {
  // Архив наблюдений (контракт market_memory_public_v2) снова публичный.
  // Снятый с публикации прогнозный архив сюда не возвращается.
  for (const path of ['/memory', '/memory/']) {
    assert.equal(viewFromLocation(path, ''), 'memory');
    assert.equal(pathFromLegacyHash(path, ''), null);
  }
  assert.equal(pathFromLegacyHash('/', '#market-memory'), '/memory');
  for (const hash of ['#guide-memory']) {
    assert.equal(pathFromLegacyHash('/', hash), '/guide');
    assert.equal(pathFromLegacyHash('/guide', hash), '/guide');
  }
  // Старые закладки с #market-memory перенаправляет pathFromLegacyHash: сама
  // функция вида по хэшу корня остаётся обзором (прежнее поведение сохранено).
  assert.equal(viewFromLocation('/', '#market-memory'), 'dashboard');
});

test('public navigation excludes the retired forecast section', () => {
  const source = readFileSync('src/components/sectionThemes.data.ts', 'utf8');
  const publicOrder = source.split('export const DASHBOARD_THEME_ORDER')[1];
  assert.doesNotMatch(publicOrder, /'memory'/);
  const about = readFileSync('src/components/AboutProject.tsx', 'utf8');
  assert.doesNotMatch(about, /остаются в архиве|результаты.*доступны/);
});

test('registry does not advertise withdrawn blocks as public slots', () => {
  for (const id of ['forecast.archive', 'snapshot.morning', 'memory.market']) {
    assert.equal(isInternalSlot(id), true, id);
  }
  for (const id of ['price.gold', 'russia.ofz']) assert.equal(isInternalSlot(id), false, id);
});

test('/memory открывается напрямую после перезагрузки, вложенные адреса ведут на страницу архива', () => {
  const config = JSON.parse(readFileSync('vercel.json', 'utf8'));
  assert.equal(config.trailingSlash, false, 'Slash-ending bookmarks must be canonicalized before routing');
  assert.deepEqual(config.rewrites.find((item) => item.source === '/memory'), {
    source: '/memory', destination: '/memory.html',
  });
  assert.deepEqual(config.redirects.find((item) => item.source === '/memory/:path+'), {
    source: '/memory/:path+', destination: '/memory', permanent: false,
  });
});

test('share previews, install description and loading states match the remaining site', () => {
  for (const path of ['index.html', 'public/site.webmanifest', 'public/og-image.svg', 'public/logo.svg']) {
    const source = readFileSync(path, 'utf8');
    assert.doesNotMatch(source, /паспорт дня|Память рынка|память исходов|сигнал|Tension|и архив/i, path);
  }
  assert.doesNotMatch(readFileSync('src/App.tsx', 'utf8'), /Загружаем.*память рынка/);
});
