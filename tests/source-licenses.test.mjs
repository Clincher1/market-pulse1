import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PRICE_SOURCES } from '../supabase/functions/_shared/price-sources.ts';

const registry = JSON.parse(
  await readFile(new URL('../src/data/sourceLicenses.json', import.meta.url), 'utf8'),
);
const guideSource = await readFile(
  new URL('../src/components/AnalyticsGuide.tsx', import.meta.url),
  'utf8',
);

const STATUSES = ['pass', 'warning', 'not-verified', 'blocked'];
const USAGES = ['primary', 'backup', 'transport', 'crosscheck', 'candidate', 'retired'];
const BASES = ['public-text', 'private-permission', 'none'];

// Источники, которые работают не через PRICE_SOURCES (российский контур,
// сверки и архивные ряды), но тоже обязаны иметь строку лицензии.
const REQUIRED_NON_PRICE_SOURCE_IDS = ['cbr', 'fred', 'us-treasury'];
// Ряды, которые сайт убрал и объяснил почему: раздел «Чего здесь сознательно нет».
const REQUIRED_RETIRED_IDS = ['yahoo', 'stooq', 'moex', 'twelve-data', 'sp500'];

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isHttps(url) {
  return typeof url === 'string' && url.startsWith('https://');
}

test('registry has a version, a date and the policy block', () => {
  assert.equal(registry.version, 1);
  assert.match(registry.updatedOn, ISO_DATE);
  assert.equal(typeof registry.policy.nonCommercial, 'string');
  assert.ok(registry.policy.rules.length >= 6);
  assert.equal(typeof registry.policy.newsFeeds, 'string');
  assert.equal(typeof registry.policy.refresh, 'string');
});

test('every price source in PRICE_SOURCES has a license row — «нет лицензии — нет источника»', () => {
  const ids = new Set(registry.sources.map((entry) => entry.id));
  for (const spec of PRICE_SOURCES) {
    assert.ok(ids.has(spec.id), `источник «${spec.id}» есть в PRICE_SOURCES, но нет строки в src/data/sourceLicenses.json`);
  }
  for (const id of REQUIRED_NON_PRICE_SOURCE_IDS) {
    assert.ok(ids.has(id), `источник «${id}» используется вне PRICE_SOURCES и обязан иметь строку лицензии`);
  }
});

test('ids are unique and vocabularies are fixed', () => {
  const seen = new Set();
  for (const entry of registry.sources) {
    assert.ok(!seen.has(entry.id), `дублирующая строка «${entry.id}»`);
    seen.add(entry.id);
    assert.ok(USAGES.includes(entry.usage), `«${entry.id}»: неизвестное использование ${entry.usage}`);
    assert.ok(STATUSES.includes(entry.status), `«${entry.id}»: неизвестный статус ${entry.status}`);
    assert.ok(BASES.includes(entry.basis), `«${entry.id}»: неизвестное основание ${entry.basis}`);
    assert.ok(isHttps(entry.termsUrl), `«${entry.id}»: termsUrl должен быть https`);
    assert.ok(isHttps(entry.dataUrl), `«${entry.id}»: dataUrl должен быть https`);
    assert.match(entry.checkedOn, ISO_DATE, `«${entry.id}»: checkedOn — дата ISO`);
    assert.ok(entry.checkedHow.length >= 20, `«${entry.id}»: опишите, как прочитан текст`);
    assert.ok(entry.publisher.length > 0 && entry.takes.length > 0, `«${entry.id}»: publisher и takes обязательны`);
  }
});

test('pass and warning rows carry a verbatim quote or a recorded private permission', () => {
  for (const entry of registry.sources) {
    if (entry.status !== 'pass' && entry.status !== 'warning') continue;
    if (entry.basis === 'public-text') {
      assert.ok(entry.quote.length >= 40, `«${entry.id}»: нужна дословная цитата, а не пересказ`);
      assert.ok(entry.quoteLang.length === 2, `«${entry.id}»: язык цитаты`);
    } else if (entry.basis === 'private-permission') {
      assert.ok(entry.permissionNote.length >= 20, `«${entry.id}»: где хранится письменное разрешение`);
    } else {
      assert.fail(`«${entry.id}»: статус ${entry.status} без основания`);
    }
    assert.ok(entry.attribution.length > 0, `«${entry.id}»: строка атрибуции обязательна`);
    assert.ok(isHttps(entry.attributionUrl), `«${entry.id}»: attributionUrl должен быть https`);
  }
});

test('a source we rely on with a weak row states the accepted risk and the next step', () => {
  for (const entry of registry.sources) {
    if (entry.usage !== 'primary') continue;
    if (entry.status === 'warning' || entry.status === 'not-verified') {
      assert.ok(entry.acceptedRisk.length >= 20, `«${entry.id}»: принятый риск должен быть записан`);
    }
    if (entry.status === 'not-verified') {
      assert.ok(entry.todo.length >= 20, `«${entry.id}»: не подтверждено — должен быть шаг к подтверждению`);
    }
  }
});

test('blocked sources are never primary, transport or cross-check', () => {
  for (const entry of registry.sources) {
    if (entry.status !== 'blocked') continue;
    assert.ok(
      entry.usage === 'backup' || entry.usage === 'retired' || entry.usage === 'candidate',
      `«${entry.id}»: заблокированный источник не может быть ${entry.usage}`,
    );
  }
});

test('retired rows keep the reason and the date', () => {
  const ids = new Set(registry.sources.map((entry) => entry.id));
  for (const id of REQUIRED_RETIRED_IDS) {
    assert.ok(ids.has(id), `убранный ряд «${id}» должен быть объяснён в реестре`);
  }
  for (const entry of registry.sources) {
    if (entry.usage !== 'retired') continue;
    assert.match(entry.retiredOn, ISO_DATE, `«${entry.id}»: дата выбытия`);
    assert.ok(entry.retiredReason.length >= 20, `«${entry.id}»: причина выбытия`);
  }
});

test('the public guide renders the registry and the retired list', () => {
  assert.match(guideSource, /import SourceLicenses, \{ RetiredSources \} from '\.\/SourceLicenses'/);
  assert.match(guideSource, /id="guide-licenses"/);
  assert.match(guideSource, /id="guide-not-here"/);
  assert.match(guideSource, /<SourceLicenses \/>/);
  assert.match(guideSource, /<RetiredSources \/>/);
});
