import { useEffect, useState } from 'react';
import { Landmark } from 'lucide-react';
import { ErrorNotice } from './SectionFallback';
import {
  formatPolicyChange,
  formatPolicyRate,
  loadPolicyRates,
  type PolicyRate,
} from '@/data/policyRates';

interface RatesState {
  rates: PolicyRate[];
  error: string | null;
  loading: boolean;
}

const INITIAL: RatesState = { rates: [], error: null, loading: true };

function formatDay(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? '');
  return match ? `${match[3]}.${match[2]}.${match[1]}` : '—';
}

/**
 * Блок «Денежная политика».
 *
 * Ставка — не котировка: у неё нет «процента за день», зато есть дата, с
 * которой она действует, и изменение в процентных пунктах. Поэтому таблица, а
 * не плитки с линиями: у решения регулятора важна дата, а не форма графика.
 *
 * Числа приходят готовыми из `policy_rates_cache`; компонент только печатает.
 * Если база не ответила, показывается ошибка, а не пустая таблица: пустая
 * таблица читалась бы как «ставок нет».
 */
export default function PolicyRates() {
  const [state, setState] = useState<RatesState>(INITIAL);

  useEffect(() => {
    let alive = true;
    loadPolicyRates()
      .then((result) => {
        if (!alive) return;
        setState({ rates: result.rates, error: result.error, loading: false });
      })
      .catch((error: unknown) => {
        if (!alive) return;
        setState({
          rates: [],
          error: error instanceof Error ? error.message : String(error),
          loading: false,
        });
      });
    return () => {
      alive = false;
    };
  }, []);

  const { rates, error, loading } = state;

  return (
    <section
      id="monetary-policy"
      aria-labelledby="monetary-policy-title"
      className="my-[var(--space-3)] scroll-mt-[var(--space-6)] rounded-[var(--radius)] border border-cyan-300/25 bg-white/70 p-[var(--space-2)] shadow-sm sm:p-[var(--space-3)]"
    >
      <div className="mb-[var(--space-2)]">
        <div className="flex items-center gap-[var(--space-1)] text-[11px] font-extrabold uppercase tracking-[0.14em] text-cyan-800">
          <Landmark className="h-3.5 w-3.5" />
          Денежная политика
        </div>
        <h2 id="monetary-policy-title" className="mt-[var(--space-1)] text-xl font-bold tracking-tight lg:text-2xl">
          Ставки центробанков — от чего считаются валюты
        </h2>
        <p className="mt-[var(--space-1)] max-w-3xl text-sm leading-relaxed text-text-secondary">
          Дневной ряд ставок BIS. У каждой строки свой инструмент: у ФРС это середина целевого
          диапазона, у Китая — кредитная ставка LPR, у Японии — ориентир по ставке овернайт.
          Поэтому «изменение» показано в процентных пунктах, а дата — та, с которой значение
          действует. Ключевая ставка Банка России — в блоке «Россия», она берётся у ЦБ напрямую.
        </p>
      </div>

      {error ? (
        <ErrorNotice
          title="Ставки центробанков не загрузились"
          message={`${error}. Таблица не показывается, чтобы не выдать устаревшие значения за текущие.`}
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full border-separate border-spacing-y-[6px] text-left text-sm">
            <caption className="sr-only">
              Ключевые ставки центробанков: значение, изменение в процентных пунктах и дата вступления в силу
            </caption>
            <thead>
              <tr className="text-[11px] uppercase tracking-[0.12em] text-text-secondary">
                <th scope="col" className="pr-[var(--space-2)] font-semibold">Центробанк</th>
                <th scope="col" className="pr-[var(--space-2)] font-semibold">Ставка</th>
                <th scope="col" className="pr-[var(--space-2)] font-semibold">Изменение</th>
                <th scope="col" className="font-semibold">Действует с</th>
              </tr>
            </thead>
            <tbody>
              {(loading && !rates.length ? [] : rates).map((rate) => (
                <tr key={rate.areaCode} className="align-top">
                  <th scope="row" className="pr-[var(--space-2)] font-semibold text-text-primary">
                    {rate.bank}
                    <span className="block text-xs font-normal text-text-secondary">
                      {rate.areaName}
                      {rate.instrument ? ` · ${rate.instrument}` : ''}
                    </span>
                  </th>
                  <td className="pr-[var(--space-2)] whitespace-nowrap font-mono text-base font-semibold text-text-primary">
                    {formatPolicyRate(rate.ratePct)}
                  </td>
                  <td className="pr-[var(--space-2)] whitespace-nowrap font-mono text-text-secondary">
                    {formatPolicyChange(rate.changePp)}
                  </td>
                  <td className="whitespace-nowrap font-mono text-text-secondary">
                    {rate.effectiveDateExact ? (
                      formatDay(rate.effectiveDate)
                    ) : (
                      <span title="Ставка держится дольше, чем BIS отдал по запросу: точная дата решения неизвестна.">
                        не позднее {formatDay(rate.effectiveDate)}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
              {loading && !rates.length && (
                <tr>
                  <td colSpan={4} className="py-[var(--space-2)] text-text-secondary">
                    загрузка ставок…
                  </td>
                </tr>
              )}
              {!loading && !rates.length && !error && (
                <tr>
                  <td colSpan={4} className="py-[var(--space-2)] text-text-secondary">
                    Ставки ещё не опубликованы: писатель не закончил первый запуск.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      <p className="mt-[var(--space-2)] text-xs leading-relaxed text-text-secondary">
        {rates[0]?.attribution || 'Source: BIS'} ·{' '}
        <a
          className="underline decoration-dotted underline-offset-2 hover:text-text-primary"
          href="https://data.bis.org/topics/CBPOL"
          target="_blank"
          rel="noreferrer"
        >
          данные и методика BIS
        </a>
        . Ряд публикуется по рабочим дням; пропуски выходных не достраиваются. BIS не является
        партнёром сайта и не подтверждает эти значения.
      </p>
    </section>
  );
}
