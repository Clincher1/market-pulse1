import { Scale } from 'lucide-react';

import type { GoldRubFact } from '@/lib/goldRub';

/**
 * Карточка «золото в рублях за грамм». Это расчёт сайта из двух разрешённых
 * рядов (мировой спот XAU/USD и официальный курс доллара ЦБ), а не биржевая
 * котировка: формула и даты обоих слагаемых напечатаны рядом, любое число
 * можно пересчитать на бумаге.
 */
export default function GoldRubCard({ fact, goldSource = null }: { fact: GoldRubFact; goldSource?: string | null }) {
  // Условие Free-тарифа GoldPrice.dev: видимая ссылка-кредит рядом с ценой.
  const goldpriceCredit = /goldprice/i.test(goldSource ?? '');
  return (
    <div
      className="mt-[var(--space-2)] rounded-2xl border border-slate-200 bg-white/90 p-[var(--space-2)] shadow-sm"
      data-testid="gold-rub-card"
      aria-label="Золото в рублях — расчёт сайта"
    >
      <div className="flex flex-wrap items-center gap-[var(--space-1)]">
        <span className="inline-flex items-center gap-[var(--space-1)] text-xs font-extrabold uppercase tracking-[0.12em] text-slate-700">
          <Scale size={13} className="text-blue-700" aria-hidden="true" />
          Золото в рублях за грамм — расчёт сайта
        </span>
        <span className="text-xs text-slate-600">не биржевая котировка</span>
      </div>
      <div className="mt-[var(--space-2)] grid gap-[var(--space-2)] md:grid-cols-[auto_1fr] md:items-start">
        <div className="text-2xl font-extrabold tabular-nums text-text-primary">{fact.valueLabel}</div>
        <div className="text-xs leading-relaxed text-text-secondary">
          <div className="tabular-nums">{fact.formula}</div>
          <div className="mt-[var(--space-1)]">
            {fact.basis}. Мировая спотовая цена в долларах{goldpriceCredit ? (
              <>
                {' '}(<a href="https://goldprice.dev/" target="_blank" rel="noreferrer noopener" data-testid="goldprice-attribution">GoldPrice.dev</a>)
              </>
            ) : null} пересчитана в рубли по официальному курсу. Время цены — отметка
            поставщика, не обязательно время сделки; в банке или магазине цена может
            отличаться из-за наценки и налогов.
          </div>
        </div>
      </div>
    </div>
  );
}
