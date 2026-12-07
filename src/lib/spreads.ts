/**
 * Производные факты по ставкам и инфляции.
 *
 * Здесь нет ни прогноза, ни оценки «дорого/дёшево»: только арифметика на уже
 * опубликованных числах, у каждого из которых есть дата и первоисточник.
 * Реальная ставка — это разность двух процентов, поэтому она подписана в
 * процентных пунктах, а не в «процентах от процента». Премия за срок и наклон
 * кривой считались по кривой доходности ОФЗ Мосбиржи и убраны 12.2026 вместе
 * с её источником.
 *
 * Если хотя бы одного слагаемого нет, строка не считается. Ноль вместо
 * отсутствующего значения выглядел бы как настоящий результат.
 */

import { formatSeriesDelta } from './changes.ts';

export interface SpreadValue {
  /** Значение в процентах годовых, как его отдал источник. */
  value: number;
  /** Дата наблюдения в ISO или подпись периода («сентябрь 2026»). */
  asOf: string;
}

export interface SpreadInput {
  keyRate?: SpreadValue | null;
  inflation?: SpreadValue | null;
}

export type SpreadId = 'real-rate';

export interface MoneySpread {
  id: SpreadId;
  title: string;
  /** Итог в процентных пунктах: «+7,65 п.п.». */
  value: string;
  /** Из чего он получен: «14,00 % − 6,35 %». */
  formula: string;
  /** Что именно сравнивается, вместе с датами. */
  basis: string;
  /** Простыми словами, что эта разница означает. Без прогноза. */
  meaning: string;
}

const NBSP = '\u00A0';

function pct(value: number): string {
  return `${value.toFixed(2).replace('.', ',')}${NBSP}%`;
}

/**
 * Собирает производные факты из того, что уже опубликовано.
 *
 * Пока строка одна — «ставка против инфляции» (это про деньги в кармане).
 */
export function buildMoneySpreads(input: SpreadInput): MoneySpread[] {
  const spreads: MoneySpread[] = [];

  const keyRate = input.keyRate;
  const inflation = input.inflation;
  if (keyRate && inflation && Number.isFinite(keyRate.value) && Number.isFinite(inflation.value)) {
    spreads.push({
      id: 'real-rate',
      title: 'Реальная ставка',
      value: formatSeriesDelta(inflation.value, keyRate.value, '%'),
      formula: `${pct(keyRate.value)} − ${pct(inflation.value)}`,
      basis: `ключевая ${keyRate.asOf}, инфляция ${inflation.asOf}`,
      meaning:
        'Насколько ключевая ставка выше годового роста цен. Числа взяты из разных месяцев: инфляция — за последний опубликованный, ставка — действующая. Сайт их не пересчитывает и не подгоняет под один месяц.',
    });
  }

  return spreads;
}
