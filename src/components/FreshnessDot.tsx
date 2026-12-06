import { freshnessTone, observationLagLabel, observationLabel, quoteTimestampUnverified } from '@/lib/asOf';

export default function FreshnessDot({
  asOf,
  maxAgeMinutes,
  marketClosed = false,
}: {
  asOf?: string | null;
  maxAgeMinutes?: number;
  marketClosed?: boolean;
}) {
  const now = new Date();
  const tone = freshnessTone(asOf, now, maxAgeMinutes, marketClosed);
  const detail = observationLagLabel(asOf) || observationLabel(asOf);
  const timestampUnverified = maxAgeMinutes !== undefined && quoteTimestampUnverified(asOf, now);
  const ageExceeded = tone === 'stale' && maxAgeMinutes !== undefined &&
    observationLabel(asOf).startsWith('на ');
  const title = timestampUnverified
    ? 'Время котировки не подтверждено: отсутствует, некорректно или находится в будущем'
    : ageExceeded
      ? `Котировка старше допустимых ${maxAgeMinutes} мин.: ${observationLabel(asOf)}`
      : marketClosed ? 'Рынок закрыт по расписанию; показана последняя котировка'
        : tone === 'live' ? 'Свежая котировка'
          : tone === 'stale' ? `Данные отстают: ${detail}`
            : 'Дневное наблюдение или закрытие';

  return <span className={`freshness-dot freshness-dot--${tone}`} role="img" title={title} aria-label={title} data-freshness={tone} />;
}
