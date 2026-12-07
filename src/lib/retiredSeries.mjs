/**
 * Выбывшие публичные ряды: тикеры статического снимка, которые больше не
 * показываются. S&P 500 (слот 2, тикер ^GSPC) и фьючерс Brent BZ=F (слот 1)
 * убраны с сайта в 12.2026 — у Yahoo Finance нет разрешения на публичное
 * отображение котировок, а законной бесплатной замены нет (Brent представлен
 * спотом U.S. EIA, тикер RBRTE.D). Пункт выбывшего ряда ещё лежит в
 * data/snapshot.json до первой пересборки и остаётся в старых утренних
 * снимках, поэтому каждый читатель снимка обязан его отбрасывать.
 *
 * Модуль на чистом JS: его импортируют и React-компоненты, и сборочные
 * скрипты без транспиляции TypeScript.
 */
export const RETIRED_SNAPSHOT_TICKERS = ['^GSPC', 'BZ=F'];

export function isRetiredSnapshotTicker(ticker) {
  return RETIRED_SNAPSHOT_TICKERS.includes(String(ticker ?? ''));
}
