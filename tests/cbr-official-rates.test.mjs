import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { mkdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  CBR_OFFICIAL_DAILY_RATE_IDS,
  cbrNoPublicationExpected,
  freshnessTone,
  observationLagDays,
  observationLagLabel,
} from '../src/lib/asOf.ts';

// Воскресенье 06.12.2026, 15:05 МСК — момент живой проверки из аудита: последняя
// запись ЦБ — суббота 05.12 (83,3782), записи за воскресенье у источника нет.
const SUNDAY = new Date('2026-12-06T12:05:00.000Z');
const MONDAY = new Date('2026-12-07T12:00:00.000Z');

test('P-USD-01: плановое отсутствие публикации ЦБ достоверно только для воскресений между датой курса и сегодня', () => {
  // Воскресенье, последняя запись — суббота: более новой публикации быть не могло.
  assert.equal(cbrNoPublicationExpected('2026-12-05', SUNDAY), true);
  // Другие выходные — то же правило.
  assert.equal(cbrNoPublicationExpected('2026-12-12', new Date('2026-12-13T12:00:00.000Z')), true);
  // Воскресенье, но последняя запись — пятница: субботней публикации нет, это реальный пропуск.
  assert.equal(cbrNoPublicationExpected('2026-12-04', SUNDAY), false);
  // Понедельник утром: в диапазоне есть будний день — не плановое отсутствие.
  assert.equal(cbrNoPublicationExpected('2026-12-05', new Date('2026-12-07T06:00:00.000Z')), false);
  // Целая неделя: внутри будни.
  assert.equal(cbrNoPublicationExpected('2026-12-05', new Date('2026-12-13T12:00:00.000Z')), false);
  // Тот же день и дата в будущем — объяснять нечего.
  assert.equal(cbrNoPublicationExpected('2026-12-06', SUNDAY), false);
  assert.equal(cbrNoPublicationExpected('2026-12-08', MONDAY), false);
  assert.equal(cbrNoPublicationExpected(null, SUNDAY), false);
  assert.equal(cbrNoPublicationExpected(undefined, SUNDAY), false);
  assert.equal(cbrNoPublicationExpected('мусор', SUNDAY), false);
  // Граница суток по Москве, а не по UTC.
  assert.equal(cbrNoPublicationExpected('2026-12-05', new Date('2026-12-05T21:30:00.000Z')), true); // 00:30 вс
  assert.equal(cbrNoPublicationExpected('2026-12-05', new Date('2026-12-05T20:30:00.000Z')), false); // 23:30 сб
  assert.deepEqual([...CBR_OFFICIAL_DAILY_RATE_IDS].sort(), ['cny-rub-cbr', 'eur-rub', 'usd-rub']);
});

test('P-USD-01: плановый выходной даёт closed, реальный пропуск и внутридневные котировки — по-прежнему stale', () => {
  // Без сведений о календаре источника — прежнее поведение.
  assert.equal(freshnessTone('2026-12-05', SUNDAY), 'stale');
  assert.equal(observationLagDays('2026-12-05', SUNDAY), 1);
  // Так компонент и вызывает: флаг ставится только по календарю источника.
  assert.equal(freshnessTone('2026-12-05', SUNDAY, undefined, false, true), 'closed');
  assert.equal(freshnessTone('2026-12-05', SUNDAY, undefined, false, cbrNoPublicationExpected('2026-12-05', SUNDAY)), 'closed');
  // Пропавшая субботняя запись не маскируется.
  assert.equal(freshnessTone('2026-12-04', SUNDAY, undefined, false, cbrNoPublicationExpected('2026-12-04', SUNDAY)), 'stale');
  // Флаг рассчитан на дневные ряды и не прячет устаревшую внутридневную котировку.
  assert.equal(freshnessTone('2026-12-04T10:00:00.000Z', SUNDAY, 180, false, true), 'stale');
});

test('P-USD-03: курс на будущую дату не называется «сегодня»', () => {
  assert.equal(observationLagLabel('2026-12-08', MONDAY), 'относится к завтрашнему дню (08.12) по календарю источника');
  assert.doesNotMatch(observationLagLabel('2026-12-08', MONDAY), /сегодня/);
  assert.equal(observationLagLabel('2026-12-31', MONDAY), 'относится к будущему дню (31.12) по календарю источника');
  // Прежние формулировки не изменились.
  assert.equal(observationLagLabel('2026-12-07', MONDAY), 'сегодня по календарю источника');
  assert.equal(observationLagLabel('2026-12-05', MONDAY), 'отстаёт от сегодняшней даты на 2 календарных дня');
  assert.equal(observationLagLabel(null, MONDAY), '');
  assert.equal(observationLagLabel('мусор', MONDAY), '');
  // Для остальных потребителей lag по-прежнему неотрицательный.
  assert.equal(observationLagDays('2026-12-08', MONDAY), 0);
  // Граница суток по Москве: 07.12 20:30Z — ещё 23:30 понедельника, 21:30Z — уже вторник.
  assert.equal(observationLagLabel('2026-12-08', new Date('2026-12-07T20:30:00.000Z')), 'относится к завтрашнему дню (08.12) по календарю источника');
  assert.equal(observationLagLabel('2026-12-08', new Date('2026-12-07T21:30:00.000Z')), 'сегодня по календарю источника');
});

// Реальная плитка: тот же компонент, что на странице; подменяется только часы.
const directory = new URL('../.local/cbr-official-rates-tests/', import.meta.url);
await mkdir(directory, { recursive: true });
const output = new URL('russia-business.cjs', directory);
await build({
  entryPoints: ['src/components/RussiaBusiness.tsx'],
  outfile: output.pathname,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  external: ['react', 'react-dom'],
  alias: { '@': './src' },
  // Под Vite `import.meta.env` есть всегда, под node — нет: без этой подмены
  // собранный компонент падает при импорте ещё до рендера.
  define: { 'import.meta.env': JSON.stringify({}) },
  logLevel: 'silent',
});
const { MarketTile } = createRequire(import.meta.url)(output.pathname);
after(() => rm(directory, { recursive: true, force: true }));

const usdTile = {
  id: 'usd-rub',
  name: 'USD/RUB',
  label: 'Доллар США',
  value: 83.3782,
  unit: '₽',
  changePct: 0.652,
  asOf: '2026-12-05',
  asOfLabel: 'Официальный курс на 05.12',
  previousDate: '2026-12-04',
  provider: 'Банк России',
  basis: 'Официальный курс',
  sourceUrl: 'https://www.cbr.ru/currency_base/daily/',
};

const text = (html) => html.replace(/<!-- -->/g, '');

test('P-USD-01/02: плитка официального курса в воскресенье — закрыто по календарю источника, с датой базы', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: SUNDAY });
  try {
    const html = text(renderToStaticMarkup(React.createElement(MarketTile, { indicator: usdTile })));
    assert.match(html, /data-freshness="closed"/);
    assert.match(html, /Источник в этот день не публикует/);
    assert.doesNotMatch(html, /Данные отстают/);
    assert.match(html, /Официальный курс на 05\.12/);
    // P-USD-02: рядом с процентом видна дата базы — не «сегодня».
    assert.match(html, /\+0,65/);
    assert.match(html, /к 04\.12/);
    assert.match(html, /83,3782/);
  } finally {
    t.mock.timers.reset();
  }
});

test('P-USD-01/02: пропавшая субботняя запись остаётся предупреждением, дата базы — предыдущая запись ЦБ', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: SUNDAY });
  try {
    const html = text(renderToStaticMarkup(React.createElement(MarketTile, {
      indicator: { ...usdTile, asOf: '2026-12-04', asOfLabel: 'Официальный курс на 04.12', previousDate: '2026-12-03' },
    })));
    assert.match(html, /data-freshness="stale"/);
    assert.match(html, /Данные отстают: отстаёт от сегодняшней даты на 2 календарных дня/);
    assert.doesNotMatch(html, /не публикует/);
    assert.match(html, /к 03\.12/);
  } finally {
    t.mock.timers.reset();
  }
});

test('P-USD-01/02: в будни поведение официального курса прежнее, дата базы печатается и для него', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: MONDAY });
  try {
    const html = text(renderToStaticMarkup(React.createElement(MarketTile, {
      indicator: { ...usdTile, asOf: '2026-12-07', asOfLabel: 'Официальный курс на 07.12', previousDate: '2026-12-05' },
    })));
    assert.match(html, /data-freshness="closed"/);
    assert.doesNotMatch(html, /не публикует/);
    assert.match(html, /Дневное наблюдение или закрытие/);
    assert.match(html, /к 05\.12/);
  } finally {
    t.mock.timers.reset();
  }
});
