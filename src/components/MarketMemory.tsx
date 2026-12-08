import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { m as motion } from 'framer-motion';
import { AlertTriangle, Archive, ExternalLink, RotateCcw } from 'lucide-react';
import GuideLink from './GuideLink';
import { ErrorNotice } from './SectionFallback';
import { SectionThemeBadge } from './sectionThemes';
import { formatPercent } from '@/lib/percent';
import { formatPriceText } from '@/lib/price';
import { safeHttpUrl } from '@/lib/safeUrl';
import {
  OBSERVATION_ROW_LIMIT,
  RETURN_LOOKBACKS,
  fetchMarketMemoryCatalog,
  fetchMarketMemorySeries,
  insufficientHistoryReason,
  instrumentFreshness,
  instrumentTypeLabel,
  pluralObservations,
  returnFor,
  unitLabel,
  type MarketMemoryCatalog,
  type MemoryInstrument,
  type MarketMemorySeries,
  type ReturnLookback,
} from '@/data/liveMarketMemory';

/** Fixed locale formatters: constructed once, reused across renders. */
let dayFormatter: Intl.DateTimeFormat | undefined;
let dateTimeFormatter: Intl.DateTimeFormat | undefined;
let dateTimeUtcFormatter: Intl.DateTimeFormat | undefined;

/** Календарная дата наблюдения без сдвига часового пояса. */
function formatDay(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(`${value.slice(0, 10)}T12:00:00Z`);
  if (!Number.isFinite(date.getTime())) return '—';
  return (dayFormatter ??= new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  })).format(date);
}

/**
 * Момент получения данных: дата и время по Москве (общая конвенция сайта
 * для «когда мы это получили»).
 */
function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '—';
  return (dateTimeFormatter ??= new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Moscow',
  })).format(date);
}

/**
 * Момент наблюдения: дата и время в UTC — в тех же сутках, что и колонка
 * «Дата наблюдения» (дата наблюдения в архиве определяется по UTC). Полная
 * дата обязательна: бар 23:59:59 UTC по Москве — уже 02:59 следующих суток,
 * и одно только время читалось бы как другой день.
 */
function formatDateTimeUtc(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '—';
  return `${(dateTimeUtcFormatter ??= new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  })).format(date)} UTC`;
}

function formatValue(value: number): string {
  return formatPriceText(String(value));
}

function StatCard({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-bg-primary/55 p-[var(--space-2)]">
      <div className="break-words text-[11px] font-extrabold uppercase leading-snug tracking-[0.08em] text-text-secondary sm:tracking-[0.13em]">
        {label}
      </div>
      <div className="mt-[var(--space-1)] text-2xl font-extrabold tabular-nums text-text-primary">{value}</div>
      <div className="mt-[var(--space-1)] text-xs leading-relaxed text-text-secondary">{hint}</div>
    </div>
  );
}

function Note({ tone = 'neutral', children }: { tone?: 'neutral' | 'warning'; children: React.ReactNode }) {
  return (
    <p
      className={`rounded-xl border px-[var(--space-2)] py-[var(--space-2)] text-xs leading-relaxed ${
        tone === 'warning'
          ? 'border-amber-300/25 bg-amber-400/10 text-amber-900'
          : 'border-slate-200 bg-bg-primary/55 text-text-secondary'
      }`}
    >
      {children}
    </p>
  );
}

function InstrumentChip({
  instrument,
  active,
  onSelect,
}: {
  instrument: MemoryInstrument;
  active: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={active}
      className={`inline-flex min-h-11 flex-col items-start rounded-xl border px-[var(--space-2)] py-[var(--space-1)] text-left transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent ${
        active
          ? 'border-fuchsia-400 bg-fuchsia-400/15 text-text-primary'
          : 'border-slate-200 bg-bg-primary/45 text-text-secondary hover:border-fuchsia-300 hover:text-text-primary'
      }`}
    >
      <span className="text-xs font-extrabold">{instrument.displayName}</span>
      <span className="mt-[var(--space-1)] text-[11px] leading-snug">
        {instrument.provider}
        {instrument.providerSymbol ? ` · ${instrument.providerSymbol}` : ''} ·{' '}
        {unitLabel(instrument.unit)} · {instrument.observationCount}{' '}
        {pluralObservations(instrument.observationCount)}
      </span>
    </button>
  );
}

function InstrumentMeta({ instrument }: { instrument: MemoryInstrument }) {
  const freshness = instrumentFreshness(instrument);
  return (
    <div className="grid grid-cols-1 gap-[var(--space-1)] text-xs leading-relaxed text-text-secondary sm:grid-cols-2">
      <p>
        <span className="font-extrabold text-text-primary">Инструмент:</span> {instrument.displayName}
      </p>
      <p>
        <span className="font-extrabold text-text-primary">Тип:</span>{' '}
        {instrumentTypeLabel(instrument.instrumentType)}
        {instrument.isPrimary ? ' · основной ряд актива' : ' · отдельный ряд'}
      </p>
      <p>
        <span className="font-extrabold text-text-primary">Источник:</span> {instrument.provider}
        {instrument.providerSymbol ? ` (${instrument.providerSymbol})` : ''}
        {instrument.sourceUrl && safeHttpUrl(instrument.sourceUrl) ? (
          <>
            {' · '}
            <a
              href={safeHttpUrl(instrument.sourceUrl)}
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex items-center gap-[var(--space-1)] font-bold text-blue-800 underline decoration-blue-300 underline-offset-2 hover:text-blue-950"
            >
              страница источника
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          </>
        ) : null}
      </p>
      <p>
        <span className="font-extrabold text-text-primary">Единица:</span>{' '}
        {unitLabel(instrument.unit)}
        {instrument.currency ? ` · валюта ${instrument.currency}` : ' · валюта не указана'}
      </p>
      <p>
        <span className="font-extrabold text-text-primary">Покрытие:</span>{' '}
        {instrument.firstObservationDate && instrument.lastObservationDate
          ? `${formatDay(instrument.firstObservationDate)} — ${formatDay(instrument.lastObservationDate)}`
          : 'датированных наблюдений нет'}{' '}
        · {instrument.observationCount} {pluralObservations(instrument.observationCount)} · частота{' '}
        {instrument.frequency === 'daily' ? 'дневная' : instrument.frequency}
      </p>
      <p>
        <span className="font-extrabold text-text-primary">Получено:</span>{' '}
        {instrument.latestRetrievedAt
          ? `последний запрос ${formatDateTime(instrument.latestRetrievedAt)} МСК`
          : 'время получения не записано'}
        {instrument.earliestFirstRetrievedAt
          ? ` · первое получение ${formatDateTime(instrument.earliestFirstRetrievedAt)} МСК`
          : ''}
      </p>
      {instrument.notOfficialCloseCount > 0 && (
        <p className="sm:col-span-2">
          <span className="font-extrabold text-text-primary">Характер ряда:</span> у{' '}
          {instrument.notOfficialCloseCount} {pluralObservations(instrument.notOfficialCloseCount)} источник
          зафиксировал «не официальный close» — это последнее полученное наблюдение суток, а не
          официальное закрытие.
        </p>
      )}
      {instrument.revisedObservationCount > 0 && (
        <p className="sm:col-span-2">
          <span className="font-extrabold text-text-primary">Исправления:</span> у{' '}
          {instrument.revisedObservationCount} {pluralObservations(instrument.revisedObservationCount)}{' '}
          значение после публикации менялось; в таблице показано исправленное значение и время
          исправления.
        </p>
      )}
      {freshness.stale && (
        <p className="sm:col-span-2">
          <span className="inline-flex items-center gap-[var(--space-1)] font-extrabold text-amber-900">
            <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
            Ряд не обновлялся {freshness.daysSinceLastObservation}{' '}
            {pluralObservations(freshness.daysSinceLastObservation ?? 0)} (порог{' '}
            {freshness.thresholdDays}). Сохранённые наблюдения остаются настоящими, новых нет.
          </span>
        </p>
      )}
    </div>
  );
}

function ReturnCell({
  series,
  observationDate,
  lookback,
}: {
  series: MarketMemorySeries;
  observationDate: string;
  lookback: ReturnLookback;
}) {
  const row = returnFor(series, observationDate, lookback);
  if (!row || row.status !== 'computed' || row.returnPct === null) {
    return <span className="text-text-secondary">недостаточно истории</span>;
  }
  return (
    <span className="inline-flex flex-col">
      <span className="font-extrabold tabular-nums text-text-primary">{formatPercent(row.returnPct, 2)}</span>
      {row.baseObservationDate && (
        <span className="text-[11px] text-text-secondary">к {formatDay(row.baseObservationDate)}</span>
      )}
    </span>
  );
}

export default function MarketMemory() {
  const [catalog, setCatalog] = useState<MarketMemoryCatalog | null>(null);
  const [catalogState, setCatalogState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [series, setSeries] = useState<MarketMemorySeries | null>(null);
  const [seriesState, setSeriesState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [seriesError, setSeriesError] = useState<string | null>(null);
  const catalogRequestRef = useRef(0);
  const seriesRequestRef = useRef(0);

  const loadCatalog = useCallback(async () => {
    const requestId = ++catalogRequestRef.current;
    setCatalogState('loading');
    try {
      const next = await fetchMarketMemoryCatalog();
      if (requestId !== catalogRequestRef.current) return;
      setCatalog(next);
      setCatalogError(null);
      setCatalogState('ready');
      setSelectedId((current) => {
        if (current && next.instruments.some((row) => row.instrumentId === current)) return current;
        const preferred =
          next.instruments.find((row) => row.isPrimary && row.assetKey === 'gold')
          ?? next.instruments.find((row) => row.isPrimary)
          ?? next.instruments[0];
        return preferred?.instrumentId ?? null;
      });
    } catch (error) {
      if (requestId !== catalogRequestRef.current) return;
      setCatalogError(error instanceof Error ? error.message : 'Не удалось загрузить архив наблюдений');
      setCatalogState('error');
    }
  }, []);

  const loadSeries = useCallback(async (instrumentId: string) => {
    const requestId = ++seriesRequestRef.current;
    setSeriesState('loading');
    setSeriesError(null);
    try {
      const next = await fetchMarketMemorySeries(instrumentId);
      if (requestId !== seriesRequestRef.current) return;
      setSeries(next);
      setSeriesState('ready');
    } catch (error) {
      if (requestId !== seriesRequestRef.current) return;
      setSeriesError(error instanceof Error ? error.message : 'Не удалось загрузить ряд наблюдений');
      setSeriesState('error');
    }
  }, []);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  useEffect(() => {
    if (!selectedId) {
      setSeries(null);
      setSeriesState('idle');
      return;
    }
    void loadSeries(selectedId);
  }, [selectedId, loadSeries]);

  const instruments = useMemo(() => catalog?.instruments ?? [], [catalog]);
  const selected = useMemo(
    () => instruments.find((row) => row.instrumentId === selectedId) ?? null,
    [instruments, selectedId],
  );
  const summary = catalog?.summary ?? null;
  const insufficients = useMemo(() => {
    if (!series) return [];
    return RETURN_LOOKBACKS.map((lookback) => ({
      lookback,
      reason: insufficientHistoryReason(series, lookback),
    })).filter((row) => row.reason !== null);
  }, [series]);

  return (
    <motion.section
      id="market-memory"
      initial={false}
      whileInView={{ y: 0 }}
      viewport={{ once: true }}
      transition={{ duration: 0.6, ease: 'easeOut' }}
      className="mb-[var(--space-5)] scroll-mt-[var(--space-6)] lg:mb-[var(--space-6)]"
    >
      <SectionThemeBadge themeId="memory" className="mb-[var(--space-2)]" />
      <div className="mb-[var(--space-3)] flex flex-wrap items-center gap-[var(--space-2)]">
        <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-fuchsia-400/15 text-fuchsia-800">
          <Archive className="h-5 w-5" aria-hidden="true" />
        </span>
        <div>
          <h2 className="text-xl font-extrabold tracking-tight lg:text-2xl">Память рынка: архив наблюдений</h2>
          <p className="mt-[var(--space-1)] max-w-3xl text-sm leading-relaxed text-text-secondary">
            Исторические наблюдения цен с инструментом, источником, датой и единицей измерения.
            Наблюдение — это значение, которое дал источник; расчёт доходности построен из двух
            наблюдений того же ряда и подписан отдельно. Пропуски остаются пропусками, ряды разных
            провайдеров не склеиваются, а текущие сутки в архив не попадают.
          </p>
        </div>
        <GuideLink href="/guide#guide-data-quality" label="Как читать данные" mobileLabel="Справка" />
      </div>

      <div className="overflow-hidden rounded-[var(--radius)] border border-fuchsia-300/25 shadow-xl shadow-fuchsia-950/20">
        <div className="border-b border-slate-200 p-[var(--space-3)] lg:p-[var(--space-3)]">
          {catalogState === 'loading' && !catalog ? (
            <div aria-busy="true" aria-label="Загрузка архива наблюдений">
              <div className="grid grid-cols-1 gap-[var(--space-2)] md:grid-cols-3">
                {Array.from({ length: 3 }).map((_, index) => (
                  <div key={index} className="min-h-28 rounded-xl border border-slate-200 bg-bg-primary/55 p-[var(--space-2)]">
                    <div className="h-3 w-28 animate-pulse rounded-sm bg-slate-100" />
                    <div className="mt-[var(--space-2)] h-8 w-16 animate-pulse rounded-sm bg-slate-100" />
                    <div className="mt-[var(--space-2)] h-3 animate-pulse rounded-sm bg-slate-100" />
                  </div>
                ))}
              </div>
              <p className="mt-[var(--space-2)] text-center text-sm text-text-secondary">
                Загружаем инструменты архива и покрытие истории…
              </p>
            </div>
          ) : catalogState === 'error' && !catalog ? (
            <ErrorNotice
              title="Архив наблюдений временно недоступен"
              message={`Не удалось прочитать публичный контракт архива. ${catalogError ?? ''}`.trim()}
              onRetry={() => void loadCatalog()}
              actionLabel="Повторить загрузку"
            />
          ) : instruments.length === 0 ? (
            <Note>
              В архиве пока нет ни одного ряда с завершёнными наблюдениями. Это не ошибка: история
              копится по мере работы источников, а выдуманные значения для заполнения не
              подставляются.
            </Note>
          ) : (
            <>
              {catalogState === 'error' && catalog && (
                <div className="mb-[var(--space-2)]" role="status">
                  <Note tone="warning">
                    Не удалось обновить архив ({catalogError}). Ниже — последний успешно загруженный
                    снимок.
                  </Note>
                </div>
              )}
              <div className="grid grid-cols-1 gap-[var(--space-2)] md:grid-cols-3">
                <StatCard
                  label="Наблюдений в архиве"
                  value={summary ? String(summary.observationsTotal) : '—'}
                  hint="только завершённые сутки включённых рядов"
                />
                <StatCard
                  label="Рядов с историей"
                  value={summary ? String(summary.instrumentsWithHistory) : '—'}
                  hint="каждый инструмент и провайдер — отдельный ряд"
                />
                <StatCard
                  label="Последнее наблюдение"
                  value={formatDay(summary?.lastObservationDate)}
                  hint={
                    summary?.firstObservationDate
                      ? `первое наблюдение архива ${formatDay(summary.firstObservationDate)}`
                      : 'дата первого наблюдения недоступна'
                  }
                />
              </div>
              <p className="mt-[var(--space-2)] text-xs leading-relaxed text-text-secondary">
                Последнее получение данных источником: {formatDateTime(summary?.latestRetrievedAt)} МСК.
                Это время запроса к источнику, а не время наблюдения цены — в таблице это две
                разные колонки.
              </p>
            </>
          )}
        </div>

        {instruments.length > 0 && (
          <div className="border-b border-slate-200 p-[var(--space-3)] lg:p-[var(--space-3)]">
            <h3 className="text-sm font-extrabold text-text-primary">Инструмент архива</h3>
            <p className="mt-[var(--space-1)] text-xs leading-relaxed text-text-secondary">
              Ряды разных провайдеров показываются раздельно: переключение не склеивает историю и не
              подменяет инструмент, источник или единицу измерения.
            </p>
            <div className="mt-[var(--space-2)] flex flex-wrap gap-[var(--space-1)]" role="group" aria-label="Инструмент архива">
              {instruments.map((instrument) => (
                <InstrumentChip
                  key={instrument.instrumentId}
                  instrument={instrument}
                  active={instrument.instrumentId === selectedId}
                  onSelect={() => setSelectedId(instrument.instrumentId)}
                />
              ))}
            </div>
          </div>
        )}

        {selected && (
          <div className="p-[var(--space-3)] lg:p-[var(--space-3)]">
            <InstrumentMeta instrument={selected} />

            <div className="mt-[var(--space-2)]">
              {seriesState === 'loading' && !series ? (
                <div aria-busy="true" aria-label={`Загрузка ряда ${selected.displayName}`}>
                  <div className="h-40 animate-pulse rounded-xl border border-slate-200 bg-bg-primary/55" />
                  <p className="mt-[var(--space-2)] text-center text-sm text-text-secondary">
                    Загружаем наблюдения и расчёты ряда…
                  </p>
                </div>
              ) : seriesState === 'error' ? (
                <ErrorNotice
                  title={`Ряд «${selected.displayName}» не загружен`}
                  message={`Источник не отдал наблюдения или ответ не соответствует контракту. ${
                    seriesError ?? ''
                  }`.trim()}
                  onRetry={() => void loadSeries(selected.instrumentId)}
                  actionLabel="Повторить"
                />
              ) : !series || series.observations.length === 0 ? (
                <Note>
                  В этом ряду нет завершённых наблюдений за выбранный период. Архив не достраивает
                  график нулями или чужими значениями: пустота здесь — честный результат.
                </Note>
              ) : (
                <>
                  {insufficients.length > 0 && (
                    <div className="mt-[var(--space-2)]">
                      <Note tone="warning">
                        <strong className="font-extrabold">Недостаточно истории для расчёта:</strong>{' '}
                        {insufficients.map((row) => row.reason).join(' ')}
                      </Note>
                    </div>
                  )}
                  <div
                    className="mt-[var(--space-2)] max-h-[28rem] overflow-auto focus-visible:outline-2 focus-visible:outline-fuchsia-600"
                    tabIndex={0}
                    role="region"
                    aria-label={`Таблица наблюдений ${selected.displayName}`}
                  >
                    <table className="w-full min-w-[46rem] text-left tabular-nums">
                      <caption className="sr-only">
                        Наблюдения ряда {selected.displayName} ({selected.provider},{' '}
                        {unitLabel(selected.unit)}) и расчёт доходности по тому же ряду
                      </caption>
                      <thead>
                        <tr className="text-[11px] uppercase tracking-wide text-text-secondary">
                          <th scope="col" className="py-[var(--space-1)] pr-[var(--space-2)] font-extrabold">
                            Дата наблюдения (UTC)
                          </th>
                          <th scope="col" className="py-[var(--space-1)] pr-[var(--space-2)] font-extrabold">
                            Момент наблюдения (UTC)
                          </th>
                          <th scope="col" className="py-[var(--space-1)] pr-[var(--space-2)] font-extrabold">
                            Значение, {unitLabel(selected.unit)}
                          </th>
                          <th scope="col" className="py-[var(--space-1)] pr-[var(--space-2)] font-extrabold">
                            Источник
                          </th>
                          <th scope="col" className="py-[var(--space-1)] pr-[var(--space-2)] font-extrabold">
                            Получено (МСК)
                          </th>
                          <th scope="col" className="py-[var(--space-1)] pr-[var(--space-2)] font-extrabold">
                            <span className="inline-flex items-center gap-[var(--space-1)]">
                              К предыдущему
                              <span className="rounded-full border border-slate-200 bg-slate-50 px-[var(--space-1)] text-[10px] font-extrabold normal-case tracking-normal text-text-secondary">
                                расчёт
                              </span>
                            </span>
                          </th>
                          <th scope="col" className="py-[var(--space-1)] font-extrabold">
                            <span className="inline-flex items-center gap-[var(--space-1)]">
                              За 21 наблюдение
                              <span className="rounded-full border border-slate-200 bg-slate-50 px-[var(--space-1)] text-[10px] font-extrabold normal-case tracking-normal text-text-secondary">
                                расчёт
                              </span>
                            </span>
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {series.observations.map((observation) => (
                          <tr key={`${observation.instrumentId}-${observation.observationDate}`} className="border-t border-slate-100 align-top">
                            <td className="py-[var(--space-1)] pr-[var(--space-2)] font-semibold text-text-primary">
                              {formatDay(observation.observationDate)}
                            </td>
                            <td className="py-[var(--space-1)] pr-[var(--space-2)] text-text-secondary">
                              {observation.observedAt
                                ? formatDateTimeUtc(observation.observedAt)
                                : 'не записан'}
                              {observation.notOfficialClose === true && (
                                <span className="mt-[var(--space-1)] block text-[11px] text-amber-900">
                                  не официальный close
                                </span>
                              )}
                            </td>
                            <td className="py-[var(--space-1)] pr-[var(--space-2)]">
                              <span className="font-extrabold text-text-primary">{formatValue(observation.price)}</span>
                              {observation.revisedValue !== null && (
                                <span className="mt-[var(--space-1)] block text-[11px] text-text-secondary">
                                  исправлено: было {formatValue(observation.revisedValue)}
                                  {observation.revisionSeenAt ? `, ${formatDateTime(observation.revisionSeenAt)} МСК` : ''}
                                </span>
                              )}
                            </td>
                            <td className="py-[var(--space-1)] pr-[var(--space-2)] text-text-secondary">
                              {observation.provider}
                              {observation.observationMethod ? (
                                <span className="mt-[var(--space-1)] block text-[11px]">{observation.observationMethod}</span>
                              ) : null}
                            </td>
                            <td className="py-[var(--space-1)] pr-[var(--space-2)] text-text-secondary">
                              {observation.retrievedAt ? `${formatDateTime(observation.retrievedAt)} МСК` : 'не записано'}
                            </td>
                            <td className="py-[var(--space-1)] pr-[var(--space-2)]">
                              <ReturnCell series={series} observationDate={observation.observationDate} lookback={1} />
                            </td>
                            <td className="py-[var(--space-1)]">
                              <ReturnCell series={series} observationDate={observation.observationDate} lookback={21} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="mt-[var(--space-2)] text-[11px] leading-relaxed text-text-secondary">
                    Показаны последние {Math.min(series.observations.length, OBSERVATION_ROW_LIMIT)} из{' '}
                    {selected.observationCount} {pluralObservations(selected.observationCount)} ряда.
                    Даты наблюдения и моменты наблюдения даны в UTC (сутки наблюдения определяются по
                    UTC); время получения — московское. Колонки «К предыдущему» и «За 21 наблюдение» —
                    расчёт по двум значениям этого же ряда (процент к базовому наблюдению), а не
                    данные источника; при нехватке наблюдений вместо числа стоит «недостаточно истории».
                  </p>
                </>
              )}
            </div>

            <div className="mt-[var(--space-2)] flex flex-wrap items-center gap-[var(--space-2)]">
              <button
                type="button"
                onClick={() => void loadSeries(selected.instrumentId)}
                disabled={seriesState === 'loading'}
                className="inline-flex min-h-11 items-center gap-[var(--space-1)] rounded-full border border-slate-200 bg-bg-primary/55 px-[var(--space-2)] py-[var(--space-1)] text-xs font-extrabold text-text-primary transition-colors hover:border-fuchsia-300 hover:bg-fuchsia-400/10 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-60"
              >
                <RotateCcw className={`h-3.5 w-3.5 ${seriesState === 'loading' ? 'animate-spin' : ''}`} aria-hidden="true" />
                {seriesState === 'loading' ? 'Обновляем…' : 'Обновить ряд'}
              </button>
              <p className="min-w-0 flex-1 text-[11px] leading-relaxed text-text-secondary">
                Архив меняется только тогда, когда источник даёт новые наблюдения: повторный запрос
                не дописывает историю и не пересчитывает прошлые значения.
              </p>
            </div>
          </div>
        )}
      </div>
    </motion.section>
  );
}
