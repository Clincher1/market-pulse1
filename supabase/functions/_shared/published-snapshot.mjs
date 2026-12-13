/**
 * Что именно опубликовано на сайте — и насколько это свежо.
 *
 * Сайт собирается из `data/snapshot.json`: значения и время выгрузки снимка
 * попадают прямо в собранный документ (`scripts/static-document.mjs`, блок
 * «Статический снимок данных»). Значит сама публикация проверяема снаружи —
 * по HTML, который отдаёт прод, без доступа к репозиторию и базе.
 *
 * Зачем это нужно. До 13.12.2026 ни одна из проверок самопроверки не смотрела
 * на опубликованный снимок: `assets_asof` и `asset_quote_lag` читают
 * `cached_assets` (базу), `site_online` — только код ответа `HTTP 200`. Если
 * конвейер снимка встаёт (workflow не запустился, сборка зависла, деплой не
 * прошёл), сайт продолжает отдавать старые числа, а отчёт остаётся зелёным:
 * базу обновляет отдельный крон, и ей это безразлично. Человек увидел бы
 * разницу, только открыв сайт и сравнив даты.
 *
 * Возраст сравнивается с `PUBLISHED_SNAPSHOT_MAX_AGE_MINUTES`. Снимок
 * публикуется каждые 30 минут, сборка и деплой занимают одну-две минуты.
 * Допуск в 90 минут — это два пропущенных цикла: одиночный сбой GitHub
 * Actions не должен поднимать тревогу, а вставший конвейер виден в течение
 * полутора часов.
 */

const EXPORT_LABEL = /Снимок выгружен:[\s\S]{0,400}?<time[^>]*datetime="([^"]+)"/i;

/** Допустимый возраст опубликованного снимка, минуты. */
export const PUBLISHED_SNAPSHOT_MAX_AGE_MINUTES = 90;

/**
 * Время выгрузки снимка из HTML сайта в ISO-виде или `null`, если метки нет
 * или она не разбирается. Возраст не выдумывается: нет метки — нет ответа.
 *
 * Метка ищется только после слов «Снимок выгружен»: у строк таблицы тоже есть
 * `<time datetime>`, и первая попавшаяся дата наблюдения выдала бы себя за
 * время выгрузки.
 */
export function publishedSnapshotExportedAt(html) {
  if (typeof html !== 'string' || html.length === 0) return null;
  const match = EXPORT_LABEL.exec(html);
  const value = match?.[1]?.trim();
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

/**
 * Вердикт для отчёта самопроверки.
 *
 * `now` передаётся явно, чтобы поведение проверялось тестом без ожидания.
 * Снимок «из будущего» больше чем на десять минут — это тоже поломка (часы
 * сборки и проверки разошлись), а не свежесть.
 */
export function publishedSnapshotVerdict(
  html,
  now = new Date(),
  maxAgeMinutes = PUBLISHED_SNAPSHOT_MAX_AGE_MINUTES,
) {
  const exportedAt = publishedSnapshotExportedAt(html);
  if (!exportedAt) {
    return {
      ok: false,
      exportedAt: null,
      ageMinutes: null,
      detail: 'в HTML нет времени выгрузки снимка: проверить опубликованные данные нечем',
    };
  }

  const ageMinutes = (now.getTime() - Date.parse(exportedAt)) / 60_000;
  const age = Math.round(ageMinutes);
  if (ageMinutes < -10) {
    return {
      ok: false,
      exportedAt,
      ageMinutes: age,
      detail: `снимок датирован будущим: ${exportedAt}, расхождение ${Math.abs(age)} мин`,
    };
  }
  if (ageMinutes > maxAgeMinutes) {
    return {
      ok: false,
      exportedAt,
      ageMinutes: age,
      detail: `опубликован снимок ${exportedAt}: возраст ${age} мин, допуск ${maxAgeMinutes} мин — конвейер снимка встал`,
    };
  }
  return {
    ok: true,
    exportedAt,
    ageMinutes: age,
    detail: `опубликован снимок ${exportedAt}: возраст ${age} мин, допуск ${maxAgeMinutes} мин`,
  };
}
