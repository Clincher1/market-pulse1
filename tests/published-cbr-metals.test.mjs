import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { staticDocument } from '../scripts/static-document.mjs';
import { effectiveCbrMetals } from '../src/lib/cbrMetals.mjs';
import { cbrMetalsCheckUrl, publishedCbrMetalsVerdict } from '../supabase/functions/_shared/published-cbr-metals.mjs';

const now = new Date('2026-12-16T03:00:00Z');
const prices = ['9867,44', '114,40', '3500,34', '2428,84'];
const codes = ['XAU', 'XAG', 'XPT', 'XPD'];
const xml = (date = '16.12.2026', vals = prices) => `<Metall>${vals.map((v, i) => `<Record Code="${i + 1}" Date="${date}"><Buy>${v}</Buy><Sell>${v}</Sell></Record>`).join('')}</Metall>`;
const page = (date = '2026-12-16', vals = prices) => `<section class="cbr-metals">${vals.map((v, i) => `<tr><th scope="row">${codes[i]} — металл</th><td>${v}</td><td>₽/г</td><td><time datetime="${date}">дата</time></td></tr>`).join('')}</section>`;

test('compares all four published prices with the latest effective CBR records', () => {
  assert.equal(publishedCbrMetalsVerdict(page(), xml(), now).ok, true);
  assert.equal(publishedCbrMetalsVerdict(page('2026-12-16', ['9867,44', '114,41', '3500,34', '2428,84']), xml(), now).ok, false);
  assert.equal(publishedCbrMetalsVerdict(page('2026-12-15'), xml(), now).ok, false);
  assert.equal(publishedCbrMetalsVerdict(page(), xml() + xml('17.12.2026'), now).ok, true);
});

test('allows a two-hour publishing grace after midnight Moscow, not later', () => {
  assert.equal(publishedCbrMetalsVerdict(page('2026-12-15'), xml(), new Date('2026-12-15T21:25:00Z')).ok, true);
  assert.equal(publishedCbrMetalsVerdict(page('2026-12-15'), xml(), new Date('2026-12-15T23:00:00Z')).ok, false);
});

test('missing or incomplete evidence fails closed', () => {
  assert.equal(publishedCbrMetalsVerdict('', xml(), now).ok, false);
  assert.equal(publishedCbrMetalsVerdict(page(), '<Metall/>', now).ok, false);
  assert.equal(publishedCbrMetalsVerdict(page(), xml('16.12.2026', prices.slice(0, 3)), now).ok, false);
  assert.equal(publishedCbrMetalsVerdict(page(), xml() + xml(), now).ok, false);
  assert.equal(publishedCbrMetalsVerdict(page(), xml('31.02.2026'), now).ok, false);
});

test('CBR query uses Moscow date and a 30 day lookback', () => {
  const url = new URL(cbrMetalsCheckUrl(new Date('2026-12-15T21:05:00Z')));
  assert.equal(url.hostname, 'www.cbr.ru');
  assert.equal(url.searchParams.get('date_req1'), '16.11.2026');
  assert.equal(url.searchParams.get('date_req2'), '16.12.2026');
});

test('parses the real rendered table against the actual checked-in document', async () => {
  const document = JSON.parse(await readFile(new URL('../data/cbr-metals.json', import.meta.url), 'utf8'));
  const data = effectiveCbrMetals(document, new Date());
  const date = data.effectiveDate.split('-').reverse().join('.');
  const values = codes.map(code => data.values[code].replace('.', ','));
  const html = staticDocument('');
  const effective = new Date(`${data.effectiveDate}T09:00:00Z`);
  assert.equal(publishedCbrMetalsVerdict(html, xml(date, values), effective).ok, true);
});
