/**
 * Окно истории статического снимка: сколько дневных наблюдений по каждому
 * тикеру сборщик кладёт в `series` и сколько читатели (сборка страницы,
 * генератор графиков, React-компонент) обязаны принять.
 *
 * По умолчанию окно — семь календарных дней от даты экспорта: у золота
 * (gold-api.com) наблюдение ежедневно, и неделя даёт полную мини-линию.
 * Спот Brent U.S. EIA (тикер RBRTE.D) издатель публикует с отставанием около
 * недели: в семидневном окне от даты экспорта для него осталась бы одна точка
 * и график был бы невозможен. Поэтому его окно — 30 дней, а допустимый возраст
 * наблюдения при экспорте — 14 суток.
 *
 * Откуда 14, а не 10 (проверено на живом ряде 09.12.2026). EIA публикует
 * дневной ряд раз в неделю по средам: точка за вторник появляется в среду
 * следующей недели, поэтому нормальный возраст последнего наблюдения — от
 * одного до восьми суток, и десять суток оставляли всего два дня запаса.
 * Пропущенный релиз (праздничная неделя) выводил ряд за допуск, снимок
 * переставал публиковаться, и сайт замирал на последней удачной сборке.
 * Четырнадцать суток — это недельный цикл плюс один пропущенный релиз.
 *
 * Порог монитора (`maxAsOfAgeMinutes` контракта `brent-spot-eia`) намеренно
 * остаётся десятью сутками: сигнал «источник отстаёт» приходит раньше, чем
 * останавливается публикация. Раннее предупреждение и поздняя остановка — две
 * разные задачи, и разводить их одной цифрой нельзя.
 *
 * Числа окна здесь и в `scripts/update-static-snapshot.mjs` (historyContracts)
 * — одно соглашение; допуск сборщик берёт прямо из `SNAPSHOT_MAX_AGE_DAYS`,
 * чтобы значения не могли разойтись.
 *
 * Модуль на чистом JS: его импортируют и React-компоненты, и сборочные
 * скрипты без транспиляции TypeScript.
 */
export const DEFAULT_SNAPSHOT_HISTORY_DAYS = 7;
export const SNAPSHOT_HISTORY_DAYS = Object.freeze({ 'RBRTE.D': 30 });
export const SNAPSHOT_MAX_AGE_DAYS = Object.freeze({ 'RBRTE.D': 14 });
/** Файл графика для тикера снимка; у остальных тикеров графика нет. */
export const SNAPSHOT_CHART_FILES = Object.freeze({
  'RBRTE.D': 'brent.svg',
  XAU: 'gold.svg',
  XAG: 'silver.svg',
  XPT: 'platinum.svg',
  XPD: 'palladium.svg',
});

/** Сколько дневных наблюдений снимок может хранить по тикеру. */
export function snapshotHistoryDays(ticker) {
  return SNAPSHOT_HISTORY_DAYS[String(ticker ?? '')] ?? DEFAULT_SNAPSHOT_HISTORY_DAYS;
}

/** Первая дата окна истории: день экспорта минус (окно − 1) суток. */
export function snapshotWindowStart(exportDay, ticker) {
  const start = new Date(Date.parse(`${String(exportDay).slice(0, 10)}T00:00:00Z`));
  start.setUTCDate(start.getUTCDate() - (snapshotHistoryDays(ticker) - 1));
  return start.toISOString().slice(0, 10);
}

/**
 * «3 наблюдения», «17 наблюдений», «21 наблюдение»: подпись периода графика
 * теперь считает до 30 точек (окно EIA), а не только 3–6, как раньше.
 */
export function observationsLabel(count) {
  const n = Math.abs(Number(count)) % 100;
  const last = n % 10;
  const word = n > 10 && n < 20 ? 'наблюдений'
    : last === 1 ? 'наблюдение' : last >= 2 && last <= 4 ? 'наблюдения' : 'наблюдений';
  return `${count} ${word}`;
}

/** Допустимый возраст наблюдения при экспорте, сутки. */
export function snapshotMaxAgeDays(ticker) {
  return SNAPSHOT_MAX_AGE_DAYS[String(ticker ?? '')] ?? DEFAULT_SNAPSHOT_HISTORY_DAYS;
}
