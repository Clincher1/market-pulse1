import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react';
import { useLiveAssets } from '@/hooks/useLiveAssets';
import { assetObservationLabel } from '@/lib/asOf';
import { formatPercent } from '@/lib/percent';
import { formatPriceText } from '@/lib/price';

/**
 * Полоса рынка — один взгляд на пять ориентиров вместо прокрутки карточек.
 *
 * Приём взят с маркетинговых дашбордов (бегущая строка котировок), но
 * переделан под правило сайта: у каждого числа подписано, на какой момент оно
 * верно, и ничего не «бежит». Бесконечная анимация обещала бы живой поток,
 * которого нет: цены в кэше обновляются раз в 15 минут, а у дневных рядов
 * последнее наблюдение — закрытие прошлого дня. Поэтому полоса статична, а
 * подпись говорит «последнее наблюдение» или «на 10:21 МСК» словами из asOf.
 *
 * Если живых данных нет, полоса не подставляет нули: у каждого ориентира
 * стоит прочерк с подписью «нет данных».
 */
export default function MarketTicker() {
  const { assets, loading, fallbackAssetIds } = useLiveAssets();

  return (
    <section aria-labelledby="market-strip-title" className="mb-[var(--space-4)] lg:mb-[var(--space-5)]">
      <div className="flex flex-wrap items-baseline gap-x-[var(--space-2)] gap-y-[var(--space-1)]">
        <h2
          id="market-strip-title"
          className="text-[11px] font-extrabold uppercase tracking-[0.14em] text-text-secondary"
        >
          Пять ориентиров
        </h2>
        <p className="text-xs text-text-secondary">
          Цена и доступное изменение к предыдущему дневному наблюдению. Подпись под значением указывает его момент. Для каждого ряда база сравнения и источник указаны отдельно; если базы нет, процент не показывается.
        </p>
      </div>

      <ul className="mt-[var(--space-1)] grid grid-cols-2 gap-[var(--space-1)] sm:grid-cols-3 lg:grid-cols-5">
        {assets.slice(0, 5).map((asset) => {
          const missing = asset.price === '—';
          const isFallback = fallbackAssetIds.includes(asset.id);
          const change = Number.isFinite(asset.change) ? asset.change : null;
          const direction =
            change === null || change === 0 ? 'flat' : change > 0 ? 'up' : 'down';
          const Icon =
            direction === 'up' ? ArrowUpRight : direction === 'down' ? ArrowDownRight : Minus;
          const changeClass =
            direction === 'up'
              ? 'text-positive'
              : direction === 'down'
                ? 'text-negative'
                : 'text-text-secondary';
          const stamp = missing ? 'нет данных' : assetObservationLabel(asset.id, asset.asOf);

          return (
            <li
              key={asset.id}
              className="rounded-xl border border-border-subtle bg-bg-card px-[var(--space-2)] py-[var(--space-1)]"
            >
              <div className="flex items-baseline justify-between gap-[var(--space-1)]">
                <span className="truncate text-[11px] font-bold text-text-secondary">
                  {asset.name}
                </span>
                {!missing && change !== null && (
                  <span className={`inline-flex shrink-0 items-center gap-[var(--space-1)] text-[11px] font-extrabold tabular-nums ${changeClass}`}>
                    <Icon className="h-3 w-3" aria-hidden="true" />
                    {/* Ноль не подписывается знаком: «0,00 %» — это «не изменилось»,
                        а не рост, и стрелка рядом с ним врала бы. */}
                    {change !== null && Math.abs(change) < 0.005 ? 'без изменений' : formatPercent(change)}
                  </span>
                )}
              </div>
              <div className="mt-[var(--space-1)] truncate text-lg font-extrabold tabular-nums text-text-primary">
                {missing ? '—' : formatPriceText(asset.price)}
              </div>
              {['brent-spot-eia', 'wti-cushing-eia', 'henry-hub-eia'].includes(asset.id) && !missing && (
                <div className="eia-delay-note mt-[var(--space-1)]">Данные EIA с задержкой, не текущая цена; % к предыдущему наблюдению.</div>
              )}
              <div className="mt-[var(--space-1)] text-[11px] leading-tight text-text-secondary">
                {loading && !missing ? 'проверяем источник…' : stamp || 'момент не указан'}
                {isFallback && !missing ? ' · резервное значение' : ''}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
