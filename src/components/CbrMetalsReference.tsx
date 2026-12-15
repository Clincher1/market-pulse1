import cbrMetals from '../../data/cbr-metals.json';
import {
  CBR_METALS, CBR_METALS_MAX_AGE_DAYS, CBR_METALS_SOURCE, cbrMetalsIsStale, effectiveCbrMetals, validateCbrMetalsDocument,
} from '@/lib/cbrMetals.mjs';

// Справочный блок к статическому снимку: официальные учётные цены Банка России
// в рублях за грамм. Не котировка рынка и не инвестиционная рекомендация.
const document = (() => {
  try {
    return validateCbrMetalsDocument(cbrMetals as unknown);
  } catch {
    return null;
  }
})();

const valueFormat = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dateFormat = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Moscow',
});

export default function CbrMetalsReference() {
  if (!document) return null;
  const now = new Date();
  const effective = effectiveCbrMetals(document, now);
  const stale = cbrMetalsIsStale(effective, now);
  const verificationOld = now.getTime() - Date.parse(document.retrievedAt) > 36 * 60 * 60 * 1000;
  return <section className="cbr-metals dashboard-section-container" aria-labelledby="cbr-metals-title">
    <div className="cbr-metals__intro">
      <h2 id="cbr-metals-title">Учётные цены Банка России на драгоценные металлы</h2>
      <p>Справочно: официальные учётные цены в рублях за грамм{', '}
        действуют с <time dateTime={effective.effectiveDate}>
          {dateFormat.format(new Date(`${effective.effectiveDate}T12:00:00Z`))}
        </time>. Это не котировки рынка: ЦБ РФ рассчитывает их по лондонскому споту
        на 15:30 МСК и официальному курсу доллара.</p>
      <p>Последняя успешная проверка источника: <time dateTime={document.retrievedAt}>{new Date(document.retrievedAt).toLocaleString('ru-RU', { timeZone: 'UTC' })} UTC</time>. Сверяйте дату действия с первоисточником.</p>
      {verificationOld && <p className="static-snapshot__revision-warning">Источник давно не подтверждён. Новые значения могли появиться — проверьте Банк России.</p>}
      {stale
        ? <p className="static-snapshot__revision-warning">Последняя учётная цена старше
          {' '}{CBR_METALS_MAX_AGE_DAYS} дней: возможно, публикация приостановлена или обновление
          не прошло. Проверяйте первоисточник.</p>
        : null}
    </div>
    <div className="cbr-metals__table" role="region" aria-label="Учётные цены Банка России" tabIndex={0}>
          <table>
            <caption>Учётные цены на аффинированные драгоценные металлы, {document.unit}</caption>
            <thead><tr>
              <th scope="col">Металл</th>
              <th scope="col">Учётная цена</th>
              <th scope="col">Единица</th>
              <th scope="col">Действует с</th>
              <th scope="col">Источник</th>
            </tr></thead>
            <tbody>{CBR_METALS.map(metal => <tr key={metal.ticker}>
              <th scope="row">{metal.ticker} — {metal.instrument}</th>
              <td>{valueFormat.format(Number(effective.values[metal.ticker]))}</td>
              <td>{document.unit}</td>
              <td className="static-snapshot__date"><time dateTime={effective.effectiveDate}>
                {dateFormat.format(new Date(`${effective.effectiveDate}T12:00:00Z`))}
              </time></td>
              <td><a href={CBR_METALS_SOURCE.url} rel="noreferrer">{CBR_METALS_SOURCE.name}</a></td>
            </tr>)}</tbody>
          </table>
    </div>
    {effective.next && <p className="static-snapshot__disclaimer">ЦБ уже опубликовал цены с {dateFormat.format(new Date(`${effective.next.effectiveDate}T12:00:00Z`))}: {CBR_METALS.map(metal => `${metal.instrument} ${valueFormat.format(Number(effective.next!.values[metal.ticker]))}`).join(' · ')} ₽/г. Они вступят в силу в указанную дату.</p>}
    <p className="static-snapshot__disclaimer">Справочные значения, не инвестиционная рекомендация.
      Порядок установления цен — <a href={CBR_METALS_SOURCE.methodologyUrl} rel="noreferrer">на сайте Банка России</a>.</p>
  </section>;
}
