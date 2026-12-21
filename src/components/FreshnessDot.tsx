import { freshnessTone, observationLagLabel, observationLabel, quoteTimestampUnverified } from '@/lib/asOf';

export default function FreshnessDot({
  asOf,
  maxAgeMinutes,
  marketClosed = false,
  sourceClosed = false,
  timestampIsNotTradeTime = false,
}: {
  asOf?: string | null;
  maxAgeMinutes?: number;
  marketClosed?: boolean;
  /** Daily series only: the source has no publication on this day by its own calendar (e.g. a Sunday for CBR rates). */
  sourceClosed?: boolean;
  timestampIsNotTradeTime?: boolean;
}) {
  const now = new Date();
  const rawTone = freshnessTone(asOf, now, maxAgeMinutes, marketClosed, sourceClosed);
  const tone = timestampIsNotTradeTime && rawTone === 'live' ? 'closed' : rawTone;
  const detail = observationLagLabel(asOf) || observationLabel(asOf);
  const timestampUnverified = maxAgeMinutes !== undefined && quoteTimestampUnverified(asOf, now);
  const ageExceeded = tone === 'stale' && maxAgeMinutes !== undefined &&
    observationLabel(asOf).startsWith('на ');
  const title = timestampUnverified
    ? 'Время отметки отсутствует, некорректно или находится в будущем'
    : timestampIsNotTradeTime
      ? `${tone === 'stale' ? 'Отметка старше допустимого интервала. ' : ''}Время последней сделки не подтверждено; отметка источника или получения не доказывает свежесть рынка`
    : ageExceeded
      ? `Котировка старше допустимых ${maxAgeMinutes} мин.: ${observationLabel(asOf)}`
      : marketClosed ? 'Рынок закрыт по расписанию; показана последняя котировка'
        : sourceClosed ? 'Источник в этот день не публикует (выходной по календарю источника); показано последнее опубликованное значение'
          : tone === 'live' ? 'Свежая котировка'
            : tone === 'stale' ? `Данные отстают: ${detail}`
              : 'Дневное наблюдение или закрытие';

  return <span className={`freshness-dot freshness-dot--${tone}`} role="img" title={title} aria-label={title} data-freshness={tone} />;
}
