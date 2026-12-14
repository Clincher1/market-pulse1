import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { ArrowRight, Camera, ExternalLink, History, Zap } from 'lucide-react';
import { formatPercent } from '@/lib/percent';
import { formatPriceText } from '@/lib/price';
import type { DailySnapshot } from '@/data/dailySnapshots';
import { fetchTodaySnapshot } from '@/data/dailySnapshots';
import { useLiveAssets } from '@/hooks/useLiveAssets';
import {
  fetchRussiaInsights,
  type RussiaInsights,
  type RussiaMarketIndicator,
} from '@/data/russiaInsights';
import { SectionThemeBadge } from './sectionThemes';
import { startPolling } from '@/lib/polling';
import { instrumentChanged } from '@/lib/snapshotIdentity';
import { briefDelta, lastSeriesMove, lastSeriesObservation, snapshotSeriesDateLabel, orderBriefComparisons } from '@/lib/briefComparison';
import { safeHttpUrl } from '@/lib/safeUrl';
import { formatObservationTimestamp } from '@/lib/dateDisplay.mjs';

/**
 * Сводка содержит только значения из публичных рыночных рядов и прозрачные
 * сравнения с сохранённым дневным снимком. Заголовки новостей, модельные
 * оценки и выводы о влиянии на рынок здесь не используются.
 */

interface BriefItem {
  id: string;
  href: string;
  body: ReactNode;
  sourceUrl?: string;
  sourceLabel?: string;
  deltaKind?: 'relative' | 'points';
}

function formatPct(value: number | null | undefined): string {
  return formatPercent(value);
}

function formatIndicatorValue(indicator: RussiaMarketIndicator): string {
  const decimals = indicator.unit === '₽' ? 4 : 2;
  return new Intl.NumberFormat('ru-RU', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(indicator.value);
}

function formatDateOnly(value?: string | null): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T12:00:00+03:00`);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'Europe/Moscow',
  }).format(date);
}

function formatStamp(values: Array<string | undefined>): string | null {
  const latest = values
    .filter((value): value is string => Boolean(value) && Number.isFinite(new Date(value!).getTime()))
    .sort((a, b) => Date.parse(b) - Date.parse(a))[0];
  return latest ? formatObservationTimestamp(latest) || null : null;
}

function formatSeriesValue(value: number, sample: string): string {
  const match = sample.match(/^([^\d\-−]*)(\d[\d,]*(?:\.(\d+))?)/);
  const prefix = match?.[1] ?? '';
  const decimals = Math.min(match?.[3]?.length ?? 2, 8);
  return formatPriceText(`${prefix}${value.toFixed(decimals)}`);
}


function BriefLinkItem({ item, marker }: { item: BriefItem; marker: ReactNode }) {
  const sourceUrl = item.sourceUrl ? safeHttpUrl(item.sourceUrl) : null;
  return (
    <li className="flex flex-wrap items-start gap-[var(--space-1)] rounded-xl px-[var(--space-1)] py-[var(--space-1)] text-sm leading-relaxed text-text-secondary transition-colors hover:bg-slate-50">
      {marker}
      <a
        href={item.href}
        className="group flex min-h-11 min-w-0 flex-1 items-start gap-[var(--space-1)] text-text-secondary hover:text-slate-700 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-violet-300"
      >
        <span className="min-w-0 flex-1">{item.body}</span>
        <ArrowRight
          className="mt-[var(--space-1)] h-3.5 w-3.5 shrink-0 text-slate-500 transition-colors group-hover:text-violet-800"
          aria-hidden="true"
        />
      </a>
      {sourceUrl && (
        <a
          href={sourceUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-11 basis-full items-center gap-[var(--space-1)] pl-[var(--space-3)] text-xs sm:basis-auto sm:pl-0 font-bold text-violet-800 hover:text-violet-800 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-violet-300"
          aria-label={`Открыть источник: ${item.sourceLabel ?? 'первоисточник'}`}
        >
          {item.sourceLabel ?? 'Источник'}
          <ExternalLink className="h-3 w-3" aria-hidden="true" />
        </a>
      )}
    </li>
  );
}

export default function DailyBrief() {
  const { assets, loading: assetsLoading, hasLiveData, fallbackAssetIds } = useLiveAssets();
  const [insights, setInsights] = useState<RussiaInsights | null>(null);
  const [insightsLoaded, setInsightsLoaded] = useState(false);
  const [snapshot, setSnapshot] = useState<DailySnapshot | null>(null);
  const [snapshotLoaded, setSnapshotLoaded] = useState(false);
  const [snapshotError, setSnapshotError] = useState(false);

  useEffect(() => {
    let mounted = true;
    async function load() {
      const data = await fetchRussiaInsights();
      if (!mounted) return;
      if (data.markets.length || data.headlines.length) setInsights(data);
      setInsightsLoaded(true);
    }
    void load();
    const stopPolling = startPolling(() => void load());
    return () => {
      mounted = false;
      stopPolling();
    };
  }, []);

  useEffect(() => {
    let mounted = true;
    async function load() {
      const result = await fetchTodaySnapshot();
      if (!mounted) return;
      setSnapshot(result.snapshot);
      setSnapshotError(result.error);
      setSnapshotLoaded(true);
    }
    void load();
    const stopPolling = startPolling(() => void load());
    return () => {
      mounted = false;
      stopPolling();
    };
  }, []);


  const liveAssets = useMemo(
    () =>
      hasLiveData
        ? assets.filter(
            (asset) =>
              !fallbackAssetIds.includes(asset.id) &&
              asset.price !== '—' &&
              Number.isFinite(asset.change) &&
              (asset.sparkline?.length ?? 0) >= 2,
          )
        : [],
    [assets, fallbackAssetIds, hasLiveData],
  );

  const brief = useMemo(() => {
    const facts: BriefItem[] = [];
    const strongestGlobal =
      liveAssets.map((asset) => ({ asset, move: lastSeriesMove(asset) }))
        .filter((row) => row.move !== null)
        .sort((a, b) => Math.abs(b.move!.change) - Math.abs(a.move!.change) || a.asset.id.localeCompare(b.asset.id))[0] ?? null;

    if (strongestGlobal?.move) {
      const { asset, move } = strongestGlobal;
      facts.push({
        id: 'global-move',
        href: '/world',
        body: (
          <>
            Наибольшее по модулю изменение двух последних наблюдений среди загруженных мировых рядов:{' '}
            <strong className="text-text-primary">
              {asset.name} {formatPct(move.change)}
            </strong>
            {` · закрытия ${formatSeriesValue(move.previousValue, asset.price)} → ${formatSeriesValue(move.value, asset.price)}`}
            {asset.sourceLabel ? ` · источник ${asset.sourceLabel}` : ''}
            {` · ${formatDateOnly(move.previousDate)} → ${formatDateOnly(move.date)}; (последнее / предыдущее − 1) × 100 %`}. Периоды активов могут различаться.
            {['brent-spot-eia', 'wti-cushing-eia', 'henry-hub-eia'].includes(asset.id) && ' Данные EIA опубликованы с задержкой, это не текущая цена.'}
          </>
        ),
      });
    }

    const indicatorById = new Map(
      (insights?.markets ?? []).map((indicator) => [indicator.id, indicator]),
    );
    // Только официальные курсы ЦБ: биржевые ряды Мосбиржи убраны 12.2026.
    const russiaCandidateIds = ['usd-rub', 'eur-rub', 'cny-rub-cbr'];
    const russiaCandidates = russiaCandidateIds
      .map((id) => indicatorById.get(id))
      .filter(
        (indicator): indicator is RussiaMarketIndicator =>
          Boolean(indicator) && typeof indicator?.changePct === 'number',
      );
    const strongestRussia =
      [...russiaCandidates].sort(
        (a, b) => Math.abs(b.changePct ?? 0) - Math.abs(a.changePct ?? 0),
      )[0] ?? null;

    if (strongestRussia) {
      const observedAt = formatDateOnly(strongestRussia.asOf)
        ?? (formatObservationTimestamp(strongestRussia.asOf) || strongestRussia.asOf);
      facts.push({
        id: 'russia-move',
        href: '/russia',
        body: (
          <>
            Наибольшее по модулю изменение среди выбранных российских рядов:{' '}
            <strong className="text-text-primary">
              {strongestRussia.name} {formatPct(strongestRussia.changePct)}
            </strong>{' '}
            · значение {formatIndicatorValue(strongestRussia)} {strongestRussia.unit}
            {observedAt ? ` · дата наблюдения ${observedAt}` : ''}
            {strongestRussia.provider ? ` · источник ${strongestRussia.provider}` : ''}.
          </>
        ),
        sourceUrl: strongestRussia.sourceUrl,
        sourceLabel: strongestRussia.provider || 'Источник',
      });
    }

    return facts;
  }, [insights, liveAssets]);

  const changeView = useMemo(() => {
    const empty = {
      items: [] as BriefItem[],
      comparable: 0,
      changed: 0,
      renamed: [] as string[],
    };
    if (!snapshot) return empty;

    const candidates: Array<{ magnitude: number; kind: 'relative' | 'points'; item: BriefItem }> = [];
    let comparable = 0;
    const renamed: string[] = [];
    const snapshotAssets = new Map(snapshot.assets.map((asset) => [asset.id, asset]));

    liveAssets.forEach((asset) => {
      const baseline = snapshotAssets.get(asset.id);
      if (instrumentChanged(baseline, asset)) {
        renamed.push(asset.name);
        return;
      }

      const base = baseline?.last;
      const observation = lastSeriesObservation(asset);
      const current = observation?.value ?? null;
      if (
        typeof base !== 'number' ||
        !Number.isFinite(base) ||
        base <= 0 ||
        current === null ||
        current <= 0
      ) {
        return;
      }

      comparable += 1;
      const deltaPct = (current / base - 1) * 100;
      if (Math.round(deltaPct * 100) === 0) return;

      const dateText = ` · даты точек: ${snapshotSeriesDateLabel(baseline?.lastDate)} → ${snapshotSeriesDateLabel(observation?.date)}`;
      candidates.push({
        magnitude: Math.abs(deltaPct),
        kind: 'relative',
        item: {
          id: `change-global-${asset.id}`,
          deltaKind: 'relative',
          href: '/world',
          body: (
            <>
              {asset.name}: {formatSeriesValue(current, asset.price)} против{' '}
              {formatSeriesValue(base, baseline?.price ?? asset.price)} в снимке;{' '}
              <strong className="tabular-nums text-text-primary">{formatPct(deltaPct)}</strong>
              {' '}= (последняя точка ряда / точка снимка − 1) × 100
              {asset.sourceLabel ? ` · источник ${asset.sourceLabel}` : ''}{dateText}.
            </>
          ),
        },
      });
    });

    const snapshotRussia = new Map(
      snapshot.russiaMarkets.map((indicator) => [indicator.id, indicator]),
    );
    (insights?.markets ?? []).forEach((indicator) => {
      const baseline = snapshotRussia.get(indicator.id);
      if (!baseline) return;
      if (
        baseline.provider &&
        indicator.provider &&
        baseline.provider !== indicator.provider
      ) {
        renamed.push(`${indicator.name} (сменился источник)`);
        return;
      }
      const base = baseline.value;
      const current = indicator.value;
      if (
        typeof base !== 'number' ||
        !Number.isFinite(base) ||
        !Number.isFinite(current)
      ) {
        return;
      }

      comparable += 1;
      const delta = briefDelta(base, current, indicator.unit);
      if (!delta) return;
      const baselineDate = formatDateOnly(baseline.asOf)
        ?? (formatObservationTimestamp(baseline.asOf) || baseline.asOf);
      const currentDate = formatDateOnly(indicator.asOf)
        ?? (formatObservationTimestamp(indicator.asOf) || indicator.asOf);
      candidates.push({
        magnitude: delta.magnitude,
        kind: delta.kind,
        item: {
          id: `change-russia-${indicator.id}`,
          deltaKind: delta.kind,
          href: '/russia',
          body: (
            <>
              {indicator.name}: {formatIndicatorValue(indicator)} {indicator.unit} против{' '}
              {new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 8 }).format(base)}{' '}
              {indicator.unit} в снимке; <strong className="tabular-nums text-text-primary">
                {delta.label}
              </strong>{' '}
              = {delta.formula}
              {indicator.provider ? ` · источник ${indicator.provider}` : ''}
              {baselineDate || currentDate
                ? ` · даты наблюдений: ${baselineDate ?? 'не указана'} → ${currentDate ?? 'не указана'}`
                : ' · даты наблюдений не указаны'}.
            </>
          ),
          sourceUrl: indicator.sourceUrl,
          sourceLabel: indicator.provider || 'Источник',
        },
      });
    });

    const ordered = orderBriefComparisons(candidates);
    return {
      items: ordered.map((candidate) => candidate.item),
      comparable,
      changed: candidates.length,
      renamed: [...new Set(renamed)],
    };
  }, [insights, liveAssets, snapshot]);

  // Показываем сводку после загрузки рыночных рядов, российского контура и
  // сегодняшнего сохранённого снимка — иначе можно сравнить неполные выборки.
  const loading = assetsLoading || !insightsLoaded || !snapshotLoaded;
  const stamp = formatStamp([
    insights?.generatedAt,
    ...liveAssets.map((asset) => asset.updatedAt ?? undefined),
  ]);
  const baselineStamp = snapshot ? formatStamp([snapshot.capturedAt]) : null;
  const changesHeading = 'Сравнение с сохранённым снимком';

  const changesSection = (
    <div data-testid="brief-changes" className="mt-[var(--space-3)] border-t border-slate-200 pt-[var(--space-2)]">
      <div className="flex flex-wrap items-center gap-[var(--space-1)]">
        <History className="h-4 w-4 text-violet-800" aria-hidden="true" />
        <h3 className="text-sm font-extrabold tracking-tight">{changesHeading}</h3>
        {baselineStamp && (
          <span className="rounded-full border border-slate-200 bg-slate-50 px-[var(--space-1)] py-[var(--space-1)] text-[11px] font-bold tabular-nums text-text-secondary">
            точка отсчёта: {baselineStamp}
          </span>
        )}
      </div>

      {snapshotError ? (
        <p className="mt-[var(--space-1)] px-[var(--space-1)] text-sm leading-relaxed text-text-secondary">
          Не удалось загрузить снимок дня, поэтому сравнение не показываем.
        </p>
      ) : !snapshot ? (
        <p className="mt-[var(--space-1)] px-[var(--space-1)] text-sm leading-relaxed text-text-secondary">
          Снимок на сегодня ещё не записан; без сохранённой точки отсчёта сравнение не выполняется.
        </p>
      ) : changeView.comparable === 0 ? (
        <p className="mt-[var(--space-1)] px-[var(--space-1)] text-sm leading-relaxed text-text-secondary">
          Нет сопоставимых актуальных значений для сравнения.
        </p>
      ) : changeView.items.length > 0 ? (
        <div data-testid="brief-changes-list">
          {(['relative', 'points'] as const).map((kind) => {
            const items = changeView.items.filter((item) => item.deltaKind === kind);
            return items.length > 0 && (
              <div key={kind} className="mt-[var(--space-2)]">
                <h4 className="px-[var(--space-1)] text-xs font-bold text-text-secondary">
                  {kind === 'points' ? 'Ставки и доходности · п.п.' : 'Цены и курсы · %'}
                </h4>
                <ul className="mt-[var(--space-1)] space-y-[var(--space-1)]">
                  {items.map((item) => <BriefLinkItem key={item.id} item={item}
                    marker={<span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-violet-300" aria-hidden="true" />} />)}
                </ul>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="mt-[var(--space-1)] px-[var(--space-1)] text-sm leading-relaxed text-text-secondary">
          В сопоставимых рядах изменение не отличается от нуля на точности вывода 0,01 % или 0,01 п.п. для ставок.
        </p>
      )}

      {snapshot && changeView.renamed.length > 0 && (
        <p className="mt-[var(--space-1)] px-[var(--space-1)] text-xs leading-relaxed text-text-secondary">
          Для {changeView.renamed.join(', ')} сравнение не выполняется: с момента снимка сменился
          инструмент или источник.
        </p>
      )}

      {snapshot && changeView.comparable > 0 && (
        <p className="mt-[var(--space-1)] px-[var(--space-1)] text-xs leading-relaxed text-text-secondary">
          Цены и курсы: (текущее значение / значение в снимке − 1) × 100 %.
          Ставки и доходности: текущее значение − значение в снимке, в процентных пунктах.
          Точность — 0,01 % или 0,01 п.п. В каждой группе — до шести наибольших по модулю
          изменений; проценты и процентные пункты между собой не ранжируются.
          Мировые сравнения используют точки дневного ряда, а не текущую котировку.
          У старого снимка дата точки могла не сохраниться; время котировки её не заменяет.
          {changeView.changed > changeView.items.length
            ? ` Выведено ${changeView.items.length} из ${changeView.changed} рядов с ненулевой дельтой.`
            : ''}
        </p>
      )}
    </div>
  );

  return (
    <section id="brief" className="mb-[var(--space-5)] scroll-mt-[var(--space-6)] lg:mb-[var(--space-6)]" aria-label="Бриф за 60 секунд">
      <SectionThemeBadge themeId="brief" className="mb-[var(--space-2)]" />
      <div className="mb-[var(--space-2)] flex flex-wrap items-center gap-[var(--space-2)]">
        <Zap className="h-5 w-5 text-violet-800" aria-hidden="true" />
        <h2 className="text-lg font-extrabold tracking-tight lg:text-xl">Бриф за 60 секунд</h2>
        {stamp && (
          <span className="rounded-full border border-slate-200 bg-slate-50 px-[var(--space-1)] py-[var(--space-1)] text-[11px] font-bold tabular-nums text-text-secondary">
            обновлено {stamp}
          </span>
        )}
        <a
          data-testid="brief-telegram-image"
          href="/api/brief-image"
          download="market-pulse-brief.png"
          title="Серверная PNG-карточка с актуальными цифрами, без параметров отслеживания"
          aria-label="Снимок для Telegram — скачать PNG брифа"
          className="ml-auto inline-flex min-h-11 items-center gap-[var(--space-1)] rounded-full border border-violet-300/25 bg-violet-400/[0.08] px-[var(--space-2)] py-[var(--space-1)] text-xs font-extrabold text-violet-800 transition-colors hover:border-violet-300/60 hover:bg-violet-400/[0.14] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-violet-300"
        >
          <Camera className="h-4 w-4" aria-hidden="true" />
          Снимок для Telegram
        </a>
      </div>

      <div className="rounded-[var(--radius)] border border-violet-300/25 bg-bg-card p-[var(--space-2)] shadow-lg shadow-violet-950/20 sm:p-[var(--space-3)]">
        {loading ? (
          <div aria-busy="true" aria-label="Собираем бриф">
            <div className="h-5 w-56 animate-pulse rounded-sm bg-slate-50" />
            <div className="mt-[var(--space-2)] space-y-[var(--space-1)]">
              <div className="h-4 animate-pulse rounded-sm bg-slate-50" />
              <div className="h-4 w-11/12 animate-pulse rounded-sm bg-slate-50" />
              <div className="h-4 w-4/5 animate-pulse rounded-sm bg-slate-50" />
            </div>
            <p className="mt-[var(--space-2)] text-xs text-text-secondary">
              Загружаем рыночные значения и сохранённую точку сравнения…
            </p>
          </div>
        ) : brief.length === 0 ? (
          <>
            <p className="text-sm leading-relaxed text-text-secondary">
              Актуальные рыночные значения для сводки сейчас недоступны. Неполные данные не
              заменяем оценками.
            </p>
            {changesSection}
          </>
        ) : (
          <>
            <h3 className="text-[11px] font-extrabold uppercase tracking-[0.14em] text-text-secondary">
              Рыночные значения
            </h3>
            <ol data-testid="brief-facts" className="mt-[var(--space-1)] space-y-[var(--space-1)]">
              {brief.map((item, index) => (
                <BriefLinkItem
                  key={item.id}
                  item={item}
                  marker={
                    <span className="mt-[var(--space-1)] inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-violet-600 text-[11px] font-extrabold text-white">
                      {index + 1}
                    </span>
                  }
                />
              ))}
            </ol>
            {changesSection}
            <p className="mt-[var(--space-2)] text-xs leading-relaxed text-text-secondary">
              Сводка показывает загруженные значения и арифметические сравнения с сохранённым
              снимком. Совпадение по времени не объясняет причину изменения; рекомендации не
              выдаются.
            </p>
          </>
        )}
      </div>
    </section>
  );
}
