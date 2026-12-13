import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PUBLISHED_SNAPSHOT_MAX_AGE_MINUTES,
  publishedSnapshotExportedAt,
  publishedSnapshotVerdict,
} from '../supabase/functions/_shared/published-snapshot.mjs';

// Разметка повторяет scripts/static-document.mjs: сначала строки таблицы со
// своими <time datetime> (даты наблюдений), потом строка «Снимок выгружен».
function page(exportedAt) {
  return `<!doctype html><html><body>
    <section aria-labelledby="static-snapshot-title">
      <h2 id="static-snapshot-title">Статический снимок данных</h2>
      <table><tbody>
        <tr><th scope="row">XAU — Золото</th><td>3 731,68</td>
          <td class="static-snapshot__date"><time datetime="2026-12-11T22:08:00.710Z">11.12 22:08 UTC</time></td></tr>
        <tr><th scope="row">XAG — Серебро</th><td>43,85</td>
          <td class="static-snapshot__date"><time datetime="2026-12-13T05:59:57.000Z">13.12 05:59 UTC</time></td></tr>
      </tbody></table>
      <p>Снимок выгружен:
        <time datetime="${exportedAt}">13.12, 09:00 МСК</time>.
        Данные могут поступать с задержкой.</p>
    </section>
  </body></html>`;
}

test('берёт время выгрузки, а не дату наблюдения из таблицы', () => {
  assert.equal(
    publishedSnapshotExportedAt(page('2026-12-13T06:00:22.198159Z')),
    '2026-12-13T06:00:22.198Z',
  );
});

test('без строки «Снимок выгружен» время не выдумывается', () => {
  const html = '<p>Снимок выгружен</p><time datetime="2026-12-13T06:00:22Z">x</time>';
  assert.equal(publishedSnapshotExportedAt(html), null);
});

test('битая или отсутствующая метка не превращается в свежесть', () => {
  assert.equal(publishedSnapshotExportedAt(page('не дата')), null);
  assert.equal(publishedSnapshotExportedAt(''), null);
  assert.equal(publishedSnapshotExportedAt(null), null);
});

test('свежий опубликованный снимок — зелёный, возраст в минутах', () => {
  const now = new Date('2026-12-13T06:20:00Z');
  const verdict = publishedSnapshotVerdict(page('2026-12-13T06:00:22.198159Z'), now);
  assert.equal(verdict.ok, true);
  assert.equal(verdict.ageMinutes, 20);
  assert.match(verdict.detail, /допуск 90 мин/);
});

test('снимок старше допуска — красный, с возрастом и причиной', () => {
  const now = new Date('2026-12-13T09:00:00Z');
  const verdict = publishedSnapshotVerdict(page('2026-12-13T06:00:22.198159Z'), now);
  assert.equal(verdict.ok, false);
  assert.equal(verdict.ageMinutes, 180);
  assert.match(verdict.detail, /конвейер снимка встал/);
});

test('допуск зашит в модуль и равен двум циклам публикации', () => {
  assert.equal(PUBLISHED_SNAPSHOT_MAX_AGE_MINUTES, 90);
  const now = new Date('2026-12-13T07:20:00Z');
  assert.equal(publishedSnapshotVerdict(page('2026-12-13T05:50:00Z'), now).ok, true);
  assert.equal(publishedSnapshotVerdict(page('2026-12-13T05:40:00Z'), now).ok, false);
});

test('снимок из будущего больше чем на десять минут — тоже поломка', () => {
  const now = new Date('2026-12-13T06:00:00Z');
  assert.equal(publishedSnapshotVerdict(page('2026-12-13T06:05:00Z'), now).ok, true);
  const future = publishedSnapshotVerdict(page('2026-12-13T07:00:00Z'), now);
  assert.equal(future.ok, false);
  assert.match(future.detail, /датирован будущим/);
});

test('нет метки в HTML — красный отчёт, а не «всё хорошо»', () => {
  const verdict = publishedSnapshotVerdict('<html><body>нет снимка</body></html>', new Date());
  assert.equal(verdict.ok, false);
  assert.equal(verdict.exportedAt, null);
  assert.match(verdict.detail, /проверить опубликованные данные нечем/);
});
