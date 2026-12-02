import { freshnessTone, observationLagLabel, observationLabel } from '@/lib/asOf';

export default function FreshnessDot({
  asOf,
  maxAgeMinutes,
}: {
  asOf?: string | null;
  maxAgeMinutes?: number;
}) {
  const tone = freshnessTone(asOf, new Date(), maxAgeMinutes);
  const detail = observationLagLabel(asOf) || observationLabel(asOf);
  const ageExceeded = tone === 'stale' && maxAgeMinutes !== undefined &&
    observationLabel(asOf).startsWith('на ');
  const title = ageExceeded
    ? `Котировка старше допустимых ${maxAgeMinutes} мин.: ${observationLabel(asOf)}`
    : tone === 'live' ? 'Свежая котировка'
      : tone === 'stale' ? `Данные отстают: ${detail}`
        : 'Дневное наблюдение или закрытие';

  return <span className={`freshness-dot freshness-dot--${tone}`} role="img" title={title} aria-label={title} data-freshness={tone} />;
}
