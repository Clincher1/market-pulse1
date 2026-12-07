import { useCallback, useEffect, useState } from 'react';
import { m as motion } from 'framer-motion';
import { AlertTriangle, ExternalLink, Landmark, Minus, RotateCcw, TrendingDown, TrendingUp } from 'lucide-react';
import { fetchCostOfMoney, type CostOfMoney, type TreasurySnapshot, type TreasuryTenor } from '@/data/costOfMoney';
import GuideLink from './GuideLink';
import FreshnessDot from './FreshnessDot';
import { ErrorNotice } from './SectionFallback';
import { formatObservationTimestamp } from '@/lib/dateDisplay.mjs';

/**
 * «Стоимость денег» — кривая доходности Казначейства США.
 *
 * Это датированное наблюдение из первоисточника, а не табло котировок: у
 * каждого числа стоит дата наблюдения, время публикации и имя издателя.
 * Изменения считаются в базисных пунктах к предыдущему наблюдению издателя
 * (к предыдущему рабочему дню, а не к «вчера» в календаре), спреды — та же
 * арифметика по числам той же кривой. Прогноза, оценки «дорого/дёшево» и
 * чужих рядов здесь нет: слот 38 — индикатор с единственным источником.
 *
 * Если источник не ответил, блок говорит об этом прямо и предлагает
 * повторить; резервного набора чисел под видом текущих он не показывает.
 */

const rateFormat = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const bpFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });

function formatRate(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : `${rateFormat.format(value)} %`;
}

function formatBp(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  const rounded = Math.round(value);
  const sign = rounded > 0 ? '+' : rounded < 0 ? '−' : '';
  return `${sign}${bpFormat.format(Math.abs(rounded))} б.п.`;
}

function formatDate(value: string | null | undefined): string {
  return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? formatObservationTimestamp(value) : '—';
}

function formatPublished(value: string | null | undefined): string {
  return value ? formatObservationTimestamp(value) || 'время публикации не указано' : 'время публикации не указано';
}

function changeTone(value: number | null | undefined): { tone: 'text-positive' | 'text-negative' | 'text-text-secondary'; Icon: typeof Minus } {
  if (value === null || value === undefined || value === 0) return { tone: 'text-text-secondary', Icon: Minus };
  return value > 0 ? { tone: 'text-positive', Icon: TrendingUp } : { tone: 'text-negative', Icon: TrendingDown };
}

type CurveProps = {
  tenors: TreasuryTenor[];
  asOf: string;
  previousDate: string;
};

/** Сроки, подписи которых стоят на оси: на коротком конце точки близко, подписи всех четырнадцати слиплись бы. */
const AXIS_TENORS: readonly string[] = ['1M', '3M', '6M', '1Y', '2Y', '5Y', '10Y', '30Y'];

/**
 * Кривая: две линии — последнее наблюдение и предыдущее. Ось сроков
 * логарифмическая (иначе «1 месяц → 3 месяца» и «10 лет → 30 лет» выглядели
 * бы одинаковым шагом), ось доходности — линейная с сеткой через 0,5 п.п.
 * Без сглаживания: точки соединены отрезками, как их дал издатель.
 */
function YieldCurve({ tenors, asOf, previousDate }: CurveProps) {
  const width = 640;
  const height = 300;
  const padL = 44;
  const padR = 18;
  const padT = 18;
  const padB = 40;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const latest = tenors.filter((tenor) => tenor.rate !== null && tenor.months > 0);
  const previous = tenors.filter((tenor) => tenor.previousRate !== null && tenor.months > 0);
  const values = [...latest.map((tenor) => tenor.rate as number), ...previous.map((tenor) => tenor.previousRate as number)];
  if (!latest.length || !values.length) return null;

  const minMonths = 1;
  const maxMonths = Math.max(...latest.map((tenor) => tenor.months));
  const x = (months: number) => padL + ((Math.log(months) - Math.log(minMonths)) / (Math.log(maxMonths) - Math.log(minMonths))) * innerW;

  const dataMin = Math.min(...values);
  const dataMax = Math.max(...values);
  const lo = Math.floor((dataMin - 0.05) * 2) / 2;
  const hiRaw = Math.ceil((dataMax + 0.05) * 2) / 2;
  const hi = hiRaw - lo < 0.5 ? lo + 0.5 : hiRaw;
  const y = (value: number) => padT + ((hi - value) / (hi - lo)) * innerH;

  const path = (rows: Array<{ months: number; value: number }>) =>
    rows.map((row, index) => `${index === 0 ? 'M' : 'L'}${x(row.months).toFixed(1)},${y(row.value).toFixed(1)}`).join(' ');
  const latestPath = path(latest.map((tenor) => ({ months: tenor.months, value: tenor.rate as number })));
  const previousPath = previous.length > 1
    ? path(previous.map((tenor) => ({ months: tenor.months, value: tenor.previousRate as number })))
    : null;

  const gridlines: number[] = [];
  for (let level = lo; level <= hi + 1e-9; level += 0.5) gridlines.push(Math.round(level * 2) / 2);

  const tenYears = tenors.find((tenor) => tenor.id === '10Y');
  const lastTenor = latest[latest.length - 1];
  const summary = `Кривая доходности Казначейства США на ${formatDate(asOf)}: от ${formatRate(latest[0].rate)} (${latest[0].label}) до ${formatRate(lastTenor.rate)} (${lastTenor.label}); 10 лет — ${formatRate(tenYears?.rate)}; предыдущее наблюдение ${formatDate(previousDate)}`;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="h-auto w-full"
      role="img"
      aria-label={summary}
      data-testid="ust-yield-curve"
    >
      {gridlines.map((level) => (
        <g key={`grid-${level}`}>
          <line x1={padL} x2={width - padR} y1={y(level)} y2={y(level)} stroke="#e2e8f0" strokeWidth={1} />
          <text x={padL - 8} y={y(level) + 4} textAnchor="end" fontSize={11} fill="#475569">
            {rateFormat.format(level)}
          </text>
        </g>
      ))}
      {previousPath && <path d={previousPath} fill="none" stroke="#94a3b8" strokeWidth={1.5} strokeDasharray="5 4" data-testid="ust-yield-curve-previous" />}
      <path d={latestPath} fill="none" stroke="#0e7490" strokeWidth={2.5} strokeLinejoin="round" data-testid="ust-yield-curve-latest" />
      {latest.map((tenor) => (
        <circle key={`point-${tenor.id}`} cx={x(tenor.months)} cy={y(tenor.rate as number)} r={tenor.id === '10Y' ? 5 : 3} fill={tenor.id === '10Y' ? '#0e7490' : '#ffffff'} stroke="#0e7490" strokeWidth={1.5}>
          <title>{`${tenor.label}: ${formatRate(tenor.rate)} на ${formatDate(asOf)}${tenor.deltaBp !== null ? `, ${formatBp(tenor.deltaBp)} к ${formatDate(previousDate)}` : ''}`}</title>
        </circle>
      ))}
      {tenYears && tenYears.rate !== null && (
        <text x={x(tenYears.months) + 9} y={y(tenYears.rate) - 9} fontSize={12} fontWeight={700} fill="#155e75">
          10 лет {formatRate(tenYears.rate)}
        </text>
      )}
      {tenors.filter((tenor) => AXIS_TENORS.includes(tenor.id)).map((tenor) => (
        <text key={`axis-${tenor.id}`} x={x(tenor.months)} y={height - padB + 18} textAnchor="middle" fontSize={11} fill="#475569">
          {tenor.short}
        </text>
      ))}
      <text x={padL} y={height - 4} fontSize={10} fill="#64748b">
        срок — логарифмическая ось, месяцы; пунктир — наблюдение {formatDate(previousDate)}
      </text>
    </svg>
  );
}

function Sparkline({ points, min, max }: { points: Array<{ date: string; value: number }>; min: number | null; max: number | null }) {
  const width = 640;
  const height = 110;
  const pad = 8;
  if (points.length < 2) return null;
  const lo = min ?? Math.min(...points.map((point) => point.value));
  const hi = max ?? Math.max(...points.map((point) => point.value));
  const span = hi - lo || 0.01;
  const x = (index: number) => pad + (index / (points.length - 1)) * (width - pad * 2);
  const y = (value: number) => pad + ((hi - value) / span) * (height - pad * 2 - 14) + 4;
  const d = points.map((point, index) => `${index === 0 ? 'M' : 'L'}${x(index).toFixed(1)},${y(point.value).toFixed(1)}`).join(' ');
  const last = points[points.length - 1];
  const first = points[0];
  const changeBp = Math.round((last.value - first.value) * 100);
  return (
    <div data-testid="ust-10y-history">
      <svg viewBox={`0 0 ${width} ${height}`} className="h-auto w-full" role="img" aria-label={`Доходность 10 лет с ${formatDate(first.date)} (${formatRate(first.value)}) по ${formatDate(last.date)} (${formatRate(last.value)}); минимум ${formatRate(lo)}, максимум ${formatRate(hi)}`}>
        <line x1={pad} x2={width - pad} y1={y(hi)} y2={y(hi)} stroke="#e2e8f0" />
        <line x1={pad} x2={width - pad} y1={y(lo)} y2={y(lo)} stroke="#e2e8f0" />
        <path d={d} fill="none" stroke="#0e7490" strokeWidth={2} />
        <circle cx={x(points.length - 1)} cy={y(last.value)} r={4} fill="#0e7490" />
        <text x={width - pad} y={y(hi) - 3} textAnchor="end" fontSize={10} fill="#475569">макс. {formatRate(hi)}</text>
        <text x={width - pad} y={y(lo) + 12} textAnchor="end" fontSize={10} fill="#475569">мин. {formatRate(lo)}</text>
      </svg>
      <div className="flex flex-wrap items-baseline justify-between gap-[var(--space-1)] text-[11px] tabular-nums text-text-secondary">
        <span>{formatDate(first.date)}</span>
        <span>
          10 лет: {formatRate(first.value)} → {formatRate(last.value)} ({formatBp(changeBp)} за {points.length} наблюдений)
        </span>
        <span>{formatDate(last.date)}</span>
      </div>
    </div>
  );
}

function SnapshotView({ snapshot, sourceUrl }: { snapshot: TreasurySnapshot; sourceUrl: string }) {
  const { headline } = snapshot;
  const headlineChange = changeTone(headline.deltaBp);
  return (
    <div className="space-y-[var(--space-2)]" data-testid="cost-of-money-snapshot">
      <div className="grid gap-[var(--space-2)] lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div className="rounded-2xl border border-cyan-300/30 bg-white/90 p-[var(--space-3)] shadow-sm">
          <div className="text-[11px] font-extrabold uppercase tracking-[0.14em] text-cyan-800">
            UST 10 лет · par yield
          </div>
          <div className="mt-[var(--space-1)] flex flex-wrap items-baseline gap-x-[var(--space-2)] gap-y-[var(--space-1)]">
            <span className="text-4xl font-extrabold tabular-nums text-text-primary">{formatRate(headline.rate)}</span>
            <span className={`inline-flex items-center gap-[var(--space-1)] text-sm font-extrabold tabular-nums ${headlineChange.tone}`} data-testid="ust-10y-change">
              <headlineChange.Icon className="h-4 w-4" />
              {formatBp(headline.deltaBp)}
              <span className="text-[11px] font-semibold text-text-secondary">к {formatDate(snapshot.previousDate)}</span>
            </span>
          </div>
          <div className="mt-[var(--space-2)] border-t border-slate-200 pt-[var(--space-1)] text-xs leading-relaxed text-text-secondary">
            <div className="market-source">
              <FreshnessDot asOf={snapshot.asOf} />
              <span className="font-bold text-slate-700">наблюдение за {formatDate(snapshot.asOf)}</span>
              {' · '}опубликовано {formatPublished(snapshot.publishedAt)}
            </div>
            <p className="mt-[var(--space-1)]">
              Паушальная доходность (par yield, CMT) в % годовых, bond-equivalent basis — не цена облигации и не доходность конкретной бумаги.
              Изменение — к предыдущему наблюдению издателя ({formatDate(snapshot.previousDate)}), не к «вчера» в календаре.
            </p>
          </div>
          <div className="mt-[var(--space-2)]">
            <Sparkline points={snapshot.history.points} min={snapshot.history.min} max={snapshot.history.max} />
          </div>
        </div>

        <div className="rounded-2xl border border-cyan-300/30 bg-white/90 p-[var(--space-3)] shadow-sm">
          <div className="flex flex-wrap items-baseline justify-between gap-[var(--space-1)]">
            <div className="text-[11px] font-extrabold uppercase tracking-[0.14em] text-cyan-800">Кривая целиком</div>
            <div className="text-[11px] text-text-secondary">14 сроков, {formatDate(snapshot.asOf)}</div>
          </div>
          <div className="mt-[var(--space-1)]">
            <YieldCurve tenors={snapshot.tenors} asOf={snapshot.asOf} previousDate={snapshot.previousDate} />
          </div>
          <div className="mt-[var(--space-1)] grid grid-cols-2 gap-[var(--space-1)] sm:grid-cols-3 md:grid-cols-4">
            {snapshot.tenors.map((tenor) => {
              const change = changeTone(tenor.deltaBp);
              return (
                <div key={tenor.id} className="rounded-xl border border-slate-200 bg-slate-50/80 px-[var(--space-2)] py-[var(--space-1)]" data-tenor={tenor.id}>
                  <div className="text-[11px] font-semibold text-text-secondary">{tenor.label}</div>
                  <div className="text-base font-extrabold tabular-nums text-text-primary">{formatRate(tenor.rate)}</div>
                  <div className={`text-[11px] font-bold tabular-nums ${change.tone}`}>
                    {formatBp(tenor.deltaBp)}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white/90 p-[var(--space-2)] shadow-sm">
        <div className="flex flex-wrap items-center gap-[var(--space-1)]">
          <span className="inline-flex items-center gap-[var(--space-1)] text-xs font-extrabold uppercase tracking-[0.12em] text-slate-700">
            <Landmark className="h-3.5 w-3.5 text-cyan-700" aria-hidden="true" />
            Что следует из этих чисел
          </span>
          <span className="text-xs text-slate-600">арифметика по той же кривой, не прогноз</span>
        </div>
        <div className="mt-[var(--space-2)] grid gap-[var(--space-2)] sm:grid-cols-3">
          {snapshot.spreads.map((spread) => {
            const long = snapshot.tenors.find((tenor) => tenor.id === spread.long);
            const short = snapshot.tenors.find((tenor) => tenor.id === spread.short);
            const change = changeTone(spread.deltaBp);
            return (
              <div key={spread.id} className="rounded-xl border border-slate-200 bg-slate-50/80 p-[var(--space-2)]" data-spread={spread.id}>
                <div className="text-xs font-semibold uppercase tracking-[0.1em] text-slate-700">{spread.label}</div>
                <div className="mt-[var(--space-1)] flex flex-wrap items-baseline gap-x-[var(--space-2)]">
                  <span className="text-2xl font-extrabold tabular-nums text-text-primary">{formatBp(spread.valueBp)}</span>
                  <span className={`inline-flex items-center gap-[var(--space-1)] text-xs font-bold tabular-nums ${change.tone}`}>
                    <change.Icon className="h-3 w-3" />
                    {formatBp(spread.deltaBp)} к {formatDate(snapshot.previousDate)}
                  </span>
                </div>
                <div className="mt-[var(--space-1)] text-xs tabular-nums text-text-secondary">
                  {formatRate(long?.rate)} − {formatRate(short?.rate)}
                </div>
                <p className="mt-[var(--space-1)] text-xs leading-relaxed text-text-secondary">
                  {spread.inverted
                    ? 'Отрицательный спред: доходность длинного срока ниже короткого — это факт арифметики, а не вывод о будущем.'
                    : 'Положительный спред: длинный срок дороже короткого по этой кривой.'}
                </p>
              </div>
            );
          })}
        </div>
        <p className="mt-[var(--space-2)] text-xs leading-relaxed text-text-secondary">
          Разность двух доходностей — в базисных пунктах (1 б.п. = 0,01 п.п.); «процент от процента» сайт не считает.
          Оба слагаемых — числа одного наблюдения одной кривой с одной датой.
        </p>
      </div>

      <div className="rounded-2xl border border-cyan-300/25 bg-cyan-400/[0.07] px-[var(--space-2)] py-[var(--space-2)] text-xs leading-relaxed text-cyan-900">
        <div className="market-source">
          <span className="font-bold">Source: U.S. Department of the Treasury</span> — Daily Treasury Par Yield Curve Rates.
          {' '}
          <a href={sourceUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-[var(--space-1)] font-bold underline decoration-dotted underline-offset-2 hover:text-cyan-700">
            Открыть источник <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
        </div>
        <p className="mt-[var(--space-1)]">
          Правообладатель — правительство США: данные не охраняются авторским правом (17 U.S.C. § 105), Казначейство публикует их как открытые.
          Сайт показывает числа издателя без сглаживания; источник один, замены нет.
        </p>
      </div>
    </div>
  );
}

export default function CostOfMoney() {
  const [data, setData] = useState<CostOfMoney | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    const next = await fetchCostOfMoney();
    setData(next);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const snapshot = data?.treasury ?? null;
  const failed = Boolean(data && !data.treasury);
  const sourceUrl = data?.source?.datasetUrl ?? 'https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve';

  return (
    <motion.section
      id="cost-of-money"
      initial={false}
      whileInView={{ y: 0 }}
      viewport={{ once: true }}
      transition={{ duration: 0.6, ease: 'easeOut' }}
      className="my-[var(--space-3)] scroll-mt-[var(--space-6)] rounded-[var(--radius)] border border-cyan-300/25 bg-cyan-400/[0.04] p-[var(--space-2)] shadow-xl shadow-cyan-950/20 sm:p-[var(--space-3)]"
    >
      <div className="mb-[var(--space-3)]">
        <div className="flex flex-wrap items-center gap-[var(--space-2)]">
          <div>
            <div className="flex items-center gap-[var(--space-1)] text-[11px] font-extrabold uppercase tracking-[0.14em] text-cyan-800">
              <Landmark className="h-3.5 w-3.5" />
              Глобальный контур · стоимость денег
            </div>
            <h2 className="mt-[var(--space-1)] text-xl font-bold tracking-tight lg:text-2xl">
              Стоимость денег: кривая Казначейства США
            </h2>
          </div>
          {(loading || !data) && (
            <span className="animate-pulse text-sm text-text-secondary">обновление…</span>
          )}
          <GuideLink href="/guide#guide-money" label="Как читать кривую" mobileLabel="Справка" />
        </div>
        <p className="mt-[var(--space-1)] max-w-[72ch] text-sm leading-relaxed text-text-secondary">
          Доходности казначейских бумаг США — базовая цена долларового заимствования, от которой считаются ставки
          по кредитам, облигациям и оценке активов во всём мире. Казначейство публикует кривую каждый рабочий
          день около 16:00 по Нью-Йорку; здесь — его числа с датой наблюдения, без чужих рядов и без сглаживания.
        </p>
      </div>

      {snapshot ? (
        <SnapshotView snapshot={snapshot} sourceUrl={sourceUrl} />
      ) : failed ? (
        <ErrorNotice
          title="Кривая Казначейства пока не получена"
          message={`Сайт не показывает резервный набор чисел под видом текущей кривой. Причина: ${data?.errors[0] ?? 'источник не ответил'}. Казначейство публикует наблюдение в рабочий день — попробуйте обновить.`}
          onRetry={() => void load()}
          actionLabel={loading ? 'Загружаем…' : 'Повторить загрузку'}
        />
      ) : (
        <div className="rounded-2xl border border-cyan-300/25 bg-white/70 p-[var(--space-3)] text-sm text-text-secondary">
          <div className="flex items-center gap-[var(--space-2)]">
            <span className="h-3 w-3 animate-pulse rounded-full bg-cyan-600/60" aria-hidden="true" />
            Читаем первоисточник — Казначейство США…
          </div>
        </div>
      )}

      {data && data.notes.length > 0 && snapshot && (
        <ul className="mt-[var(--space-2)] space-y-1 text-xs leading-relaxed text-amber-900">
          {data.notes.map((note) => (
            <li key={note} className="flex items-start gap-[var(--space-1)]">
              <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
              <span>{note}</span>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-[var(--space-2)] flex flex-wrap items-center gap-[var(--space-2)] text-[11px] text-text-secondary">
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex items-center gap-[var(--space-1)] rounded-full border border-cyan-300/40 bg-white/70 px-[var(--space-2)] py-[var(--space-1)] font-semibold text-cyan-900 transition-colors hover:bg-cyan-50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-cyan-700"
        >
          <RotateCcw className="h-3 w-3" aria-hidden="true" />
          Обновить
        </button>
        {data?.generatedAt && <span>снимок собран {formatPublished(data.generatedAt)}</span>}
      </div>
    </motion.section>
  );
}
