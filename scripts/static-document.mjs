// Build-time content only. Snapshot values come from a separately maintained file.
import { readFileSync } from 'node:fs';
import descriptions from '../src/lib/pageDescriptions.json' with { type: 'json' };
import methodology from '../src/lib/methodology.json' with { type: 'json' };
import { formatObservationTimestamp } from '../src/lib/dateDisplay.mjs';
import { isRetiredSnapshotTicker } from '../src/lib/retiredSeries.mjs';
import {
  CBR_METALS, CBR_METALS_MAX_AGE_DAYS, CBR_METALS_SOURCE, cbrMetalsIsStale, effectiveCbrMetals, validateCbrMetalsDocument,
} from '../src/lib/cbrMetals.mjs';
import { SNAPSHOT_CHART_FILES, observationsLabel, snapshotHistoryDays } from '../src/lib/snapshotSeries.mjs';

export const origin = 'https://market-pulse1-eta.vercel.app';
export const routes = {
  '': { title: 'Рынки в движении. Факты — на виду.', label: 'Обзор', key: 'dashboard' },
  passport: { title: 'Сводка дня', label: 'Сводка дня', key: 'passport' },
  russia: { title: 'Россия и бизнес', label: 'Россия', key: 'russia' },
  world: { title: 'Мировые рынки', label: 'Мир', key: 'global' },
  brief: { title: 'Коротко о рынке', label: 'Бриф за 60 секунд', key: 'brief' },
  news: { title: 'Новости', label: 'Новости', key: 'news' },
  memory: { title: 'Память рынка: архив наблюдений', label: 'Память рынка', key: 'memory' },
  guide: { title: 'Как читать сайт', label: 'Методология', key: 'guide' },
  about: { title: 'О проекте и методике', label: 'О проекте', key: 'about' },
  status: { title: 'Состояние системы', label: 'Состояние системы', key: 'status' },
};

// Identical on all pages: one exact CSP hash, no unsafe-inline script permission.
export const websiteJsonLd = JSON.stringify({
  '@context': 'https://schema.org',
  '@type': 'WebSite',
  '@id': `${origin}/#website`,
  url: `${origin}/`,
  name: 'Market Pulse',
  description: descriptions.dashboard,
  inLanguage: 'ru',
});

const escape = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  .replaceAll('<', '&lt;').replaceAll('>', '&gt;');

function telegramSupportLink() {
  const username = process.env.VITE_TELEGRAM_SUPPORT_BOT_USERNAME?.trim().replace(/^@/, '');
  return username && /^[A-Za-z0-9_]{5,32}$/.test(username)
    ? '<a href="/api/telegram-support-link">Поддержка в Telegram</a>'
    : '';
}

function validDate(value) {
  if (typeof value !== 'string') return false;
  // Validate the written calendar date before parsing any time-zone offset.
  // Date.parse normalizes e.g. February 30 in timestamps instead of rejecting it.
  const calendarDate = value.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(calendarDate)) return false;
  const date = new Date(calendarDate);
  if (!Number.isFinite(date.getTime())
    || date.toISOString().slice(0, 10) !== calendarDate) return false;
  if (value === calendarDate) return true;
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && Number.isFinite(Date.parse(value));
}

function readSnapshot() {
  let snapshot;
  try {
    snapshot = JSON.parse(readFileSync(
      new URL('../data/snapshot.json', import.meta.url), 'utf8',
    ));
  } catch (error) {
    throw new Error(`Cannot read data/snapshot.json: ${error.message}`, { cause: error });
  }
  const nonempty = value =>
    typeof value === 'string' && value.trim().length > 0;
  const validRow = row => {
    if (!row || typeof row !== 'object') return false;
    if (![
      row.ticker, row.instrument, row.unit, row.basis, row.source?.name,
    ].every(nonempty)) return false;
    if (typeof row.value !== 'string'
      || !/^\d+(?:\.\d+)?$/.test(row.value)
      || !Number.isFinite(Number(row.value))
      || Number(row.value) <= 0
      || !validDate(row.observedAt)) return false;
    try {
      const url = new URL(row.source.url);
      return url.protocol === 'https:' && !url.username && !url.password;
    } catch {
      return false;
    }
  };
  const validHistory = (ticker, item) => {
    const points = snapshot.series?.[ticker];
    if (!Array.isArray(points) || points.length < 1 || points.length > snapshotHistoryDays(ticker)) return false;
    let previous = '';
    for (const point of points) {
      if (!point || typeof point.value !== 'string' || !/^\d+(?:\.\d+)?$/.test(point.value)
        || !Number.isFinite(Number(point.value)) || Number(point.value) <= 0
        || typeof point.observedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(point.observedAt)
        || !validDate(point.observedAt) || point.observedAt <= previous) return false;
      previous = point.observedAt;
    }
    return points.at(-1).observedAt === item.observedAt.slice(0, 10)
      && points.at(-1).value === item.value;
  };
  if (snapshot?.schemaVersion !== 1
    || !validDate(snapshot.exportedAt)
    || !snapshot.exportedAt.includes('T')
    || !Array.isArray(snapshot.items)
    || snapshot.items.length < 2
    || snapshot.items.length > 5
    || !snapshot.items.every(validRow)
    || new Set(snapshot.items.map(row => row.ticker)).size
      !== snapshot.items.length
    || !snapshot.items.every(row => validHistory(row.ticker, row))) {
    throw new Error('Invalid data/snapshot.json: expected 2–5 complete observations and validated daily histories');
  }
  // Пункт выбывшего ряда (S&P 500 — слот 2, фьючерс BZ=F — слот 1) может лежать в файле до первой пересборки
  // после его удаления: в разметку он не попадает — ни в графики, ни в таблицу.
  return { ...snapshot, items: snapshot.items.filter(row => !isRetiredSnapshotTicker(row.ticker)) };
}

const snapshotNumberFormat = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const snapshotDateFormat = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Moscow',
});
const snapshotDateLabel = value => snapshotDateFormat.format(new Date(`${value.slice(0, 10)}T12:00:00Z`));

function renderSnapshotCharts(snapshot) {
  const figures = snapshot.items.flatMap(row => {
    const observations = snapshot.series?.[row.ticker];
    const file = SNAPSHOT_CHART_FILES[row.ticker];
    if (!file || !Array.isArray(observations) || observations.length < 3) return [];
    const first = observations[0]?.observedAt;
    const last = observations.at(-1)?.observedAt;
    return [`<figure class="static-snapshot__chart">
      <img src="/snapshot-charts/${file}" width="420" height="150" loading="eager"
        alt="${escape(row.instrument)}. ${escape(snapshotNumberFormat.format(Number(row.value)))} ${escape(row.unit)}, наблюдение ${escape(snapshotDateLabel(row.observedAt))}. Выделенная точка — последнее наблюдение." />
      <figcaption>
        <strong>${escape(row.instrument)}</strong>
        <span class="static-snapshot__latest">${escape(snapshotNumberFormat.format(Number(row.value)))} ${escape(row.unit)}</span>
        ${row.ticker === 'RBRTE.D' ? '<span class="eia-delay-note">Дневное наблюдение EIA с задержкой, не текущая цена.</span>' : ''}
        ${row.revision ? `<small class="static-snapshot__revision">Значение за дату пересмотрено источником${row.revision.status === 'pending review' ? ' · ожидает проверки' : ''}</small>` : ''}
        <span>Наблюдение: <time datetime="${escape(row.observedAt)}">${escape(snapshotDateLabel(row.observedAt))}</time></span>
        <span>Источник: <a href="${escape(row.source.url)}">${escape(row.source.name)}</a></span>
        ${observations.length < snapshotHistoryDays(row.ticker) && first && last
          ? `<span class="static-snapshot__coverage">Период: ${escape(snapshotDateLabel(first))} — ${escape(snapshotDateLabel(last))} · ${observationsLabel(observations.length)}</span>`
          : ''}
      </figcaption>
    </figure>`];
  }).join('');
  return figures ? `<div class="static-snapshot__charts" aria-label="Динамика последних дневных наблюдений">${figures}</div>` : '';
}

function renderSnapshot() {
  const snapshot = readSnapshot();
  const revisionWarning = snapshot.revisionAnnotationsAvailable === false
    ? '<p class="static-snapshot__revision-warning">Журнал пересмотров источника временно недоступен; снимок обновлён, но пометки ревизий могут быть неполными.</p>'
    : '';
  const rows = snapshot.items.map(row => `
              <tr>
                <th scope="row">${escape(row.ticker)} — ${escape(row.instrument)}</th>
                <td>${escape(Number(row.value).toFixed(2))}${row.ticker === 'RBRTE.D' ? '<span class="eia-delay-note">Дневное наблюдение EIA с задержкой, не текущая цена.</span>' : ''}${row.revision ? `<br><small class="static-snapshot__revision">Значение за дату пересмотрено источником${row.revision.status === 'pending review' ? ' · ожидает проверки' : ''}</small>` : ''}</td>
                <td>${escape(row.unit)}</td>
                <td class="static-snapshot__date"><time datetime="${escape(row.observedAt)}">${escape(formatObservationTimestamp(row.observedAt))}</time></td>
                <td><a href="${escape(row.source.url)}">${escape(row.source.name)}</a></td>
                <td>${escape(row.basis)}</td>
              </tr>`).join('');
  return `
        <section aria-labelledby="static-snapshot-title">
          <h2 id="static-snapshot-title">Статический снимок данных</h2>
          ${revisionWarning}
          <p>Снимок содержит данные, доступные при выгрузке; дата каждого наблюдения может быть раньше.
          Это не котировки в реальном времени. Для металлов время — отметка поставщика, а не подтверждённое время последней сделки.</p>
          <p>Снимок выгружен:
            <time datetime="${escape(snapshot.exportedAt)}">${escape(formatObservationTimestamp(snapshot.exportedAt))}</time>.
            Данные могут поступать с задержкой.</p>
          ${renderSnapshotCharts(snapshot)}
          <div class="table-scroll-affordance" data-scrollable="true" data-more-right="true">
            <p class="table-scroll-affordance__hint">← таблица прокручивается вбок →</p>
            <div class="table-scroll-affordance__frame">
              <div class="initial-document__snapshot table-scroll-affordance__scroller"
                role="region" aria-label="Таблица статического снимка" tabindex="0">
              <table>
              <caption>Рыночные наблюдения из сохранённого снимка</caption>
              <thead>
                <tr>
                  <th scope="col">Тикер и инструмент</th>
                  <th scope="col">Значение</th>
                  <th scope="col">Единица</th>
                  <th scope="col">Дата наблюдения</th>
                  <th scope="col">Источник</th>
                  <th scope="col">Основание значения</th>
                </tr>
              </thead>
              <tbody>${rows}
              </tbody>
              </table>
              </div>
            </div>
            <p class="table-scroll-affordance__hint">← таблица прокручивается вбок →</p>
          </div>
        </section>`;
}

// Справочный блок учётных цен ЦБ РФ рядом со снимком. Файл может отсутствовать
// (например, до первого прогона обновления) — тогда блока нет, страница цела.
function renderCbrMetals({ document: inputDocument, now = new Date() } = {}) {
  let document;
  try {
    document = validateCbrMetalsDocument(inputDocument ?? JSON.parse(readFileSync(new URL('../data/cbr-metals.json', import.meta.url), 'utf8')));
  } catch {
    return '';
  }
  const effective = effectiveCbrMetals(document, now);
  const effectiveLabel = snapshotDateLabel(effective.effectiveDate);
  const stale = cbrMetalsIsStale(effective, now);
  const verificationOld = now.getTime() - Date.parse(document.retrievedAt) > 36 * 60 * 60 * 1000;
  const rows = CBR_METALS.map(metal => `
              <tr>
                <th scope="row">${escape(metal.ticker)} — ${escape(metal.instrument)}</th>
                <td>${escape(snapshotNumberFormat.format(Number(effective.values[metal.ticker])))}</td>
                <td>${escape(document.unit)}</td>
                <td class="static-snapshot__date"><time datetime="${escape(effective.effectiveDate)}">${escape(effectiveLabel)}</time></td>
                <td><a href="${escape(CBR_METALS_SOURCE.url)}">${escape(CBR_METALS_SOURCE.name)}</a></td>
              </tr>`).join('');
  return `
        <section class="cbr-metals" aria-labelledby="cbr-metals-title">
          <h2 id="cbr-metals-title">Учётные цены Банка России на драгоценные металлы</h2>
          <p>Справочно: официальные учётные цены в рублях за грамм, действуют с
            <time datetime="${escape(effective.effectiveDate)}">${escape(effectiveLabel)}</time>.
            Это не котировки рынка: ЦБ РФ рассчитывает их по лондонскому споту на 15:30 МСК
            и официальному курсу доллара.</p>
          <p>Последняя успешная проверка источника: <time datetime="${escape(document.retrievedAt)}">${escape(formatObservationTimestamp(document.retrievedAt))}</time>. Сверяйте дату действия с первоисточником.</p>
          ${verificationOld ? '<p class="static-snapshot__revision-warning">Источник давно не подтверждён. Новые значения могли появиться — проверьте Банк России.</p>' : ''}
          ${stale ? `<p class="static-snapshot__revision-warning">Последняя учётная цена старше ${CBR_METALS_MAX_AGE_DAYS} дней: возможно, публикация приостановлена или обновление не прошло. Проверяйте первоисточник.</p>` : ''}
          <div class="cbr-metals__table" role="region" aria-label="Учётные цены Банка России">
              <table>
              <caption>Учётные цены на аффинированные драгоценные металлы, ${escape(document.unit)}</caption>
              <thead>
                <tr>
                  <th scope="col">Металл</th>
                  <th scope="col">Учётная цена</th>
                  <th scope="col">Единица</th>
                  <th scope="col">Действует с</th>
                  <th scope="col">Источник</th>
                </tr>
              </thead>
              <tbody>${rows}
              </tbody>
              </table>
          </div>
          ${effective.next ? `<p class="static-snapshot__disclaimer">ЦБ уже опубликовал цены с ${escape(snapshotDateLabel(effective.next.effectiveDate))}: ${CBR_METALS.map(metal => `${escape(metal.instrument)} ${escape(snapshotNumberFormat.format(Number(effective.next.values[metal.ticker])))}`).join(' · ')} ₽/г. Они вступят в силу в указанную дату.</p>` : ''}
          <p class="static-snapshot__disclaimer">Справочные значения, не инвестиционная рекомендация.
            Порядок установления цен — <a href="${escape(CBR_METALS_SOURCE.methodologyUrl)}">на сайте Банка России</a>.</p>
        </section>`;
}

// Keep strings intact: converting decimal values to Number would lose source precision.
// JSON-LD is an inert data block, not executable inline JavaScript. Escape '<' so
// provider text cannot terminate the script element or inject markup.
export function snapshotJsonLd() {
  const snapshot = readSnapshot();
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'Dataset',
    '@id': `${origin}/#static-snapshot`,
    url: `${origin}/#static-snapshot-title`,
    name: 'Статический снимок данных Market Pulse',
    description: 'Сохранённые рыночные наблюдения, не котировки в реальном времени и не инвестиционная рекомендация. dateModified соответствует exportedAt — времени выгрузки, не времени наблюдения. Данные могут поступать с задержкой.',
    inLanguage: 'ru',
    isAccessibleForFree: true,
    isPartOf: { '@id': `${origin}/#website` },
    dateModified: snapshot.exportedAt,
    hasPart: snapshot.items.map(row => ({
      '@type': 'Dataset',
      identifier: row.ticker,
      name: row.instrument,
      description: row.basis,
      // ISO date remains date-only for the daily EIA Brent point; real timestamp remains intact for XAU.
      temporalCoverage: row.observedAt,
      measurementTechnique: row.basis,
      citation: { '@type': 'CreativeWork', name: row.source.name, url: row.source.url },
      variableMeasured: {
        '@type': 'PropertyValue', propertyID: row.ticker,
        name: row.instrument, value: row.value, unitText: row.unit,
      },
    })),
  }).replaceAll('<', '\\u003c');
}

function renderMethodology() {
  return methodology.sections.map(section => `
        <section aria-labelledby="methodology-${escape(section.id)}">
          <h2 id="methodology-${escape(section.id)}">${escape(section.title)}</h2>
          ${section.paragraphs.map(text => `<p>${escape(text)}</p>`).join('\n          ')}
          ${section.links.length ? `<ul>${section.links.map(link => `<li><a href="${escape(link.url)}">${escape(link.label)}</a></li>`).join('')}</ul>` : ''}
        </section>`).join('');
}

export function notFoundDocument(html) {
  return html
    .replace(/<title>[^<]*<\/title>/, '<title>404 — Страница не найдена — Market Pulse</title>')
    .replace(/<meta name="robots" content="[^"]*"\s*\/?>/, '<meta name="robots" content="noindex, follow" />')
    .replace(/<link rel="canonical"[^>]*>/, '')
    .replace(/<meta\s+(?:property="og:[^"]*"|name="twitter:[^"]*")[^>]*>/g, '')
    .replace(/(<meta\s+name="description"\s+content=")[^"]*("\s*\/?>)/, '$1Страница не найдена. Вернитесь к обзору рынков или методике Market Pulse.$2')
    // Standalone static page: startup must not replace a real 404 with the dashboard.
    .replace(/<script\b[^>]*src="[^"]*"[^>]*><\/script>/g, '')
    .replace('<div id="root"></div>', `<div class="initial-document">
      <header><a class="initial-document__brand" href="/">Market Pulse</a></header>
      <main id="main" tabindex="-1"><h1>404 — Страница не найдена</h1>
        <p>Возможно, адрес изменился или в ссылке опечатка.</p>
        <p><a href="/">Вернуться на главную</a> · <a href="/about">О проекте и методике</a></p>
      </main>
      <footer><p>Market Pulse не даёт инвестиционных рекомендаций.</p></footer>
    </div>`);
}

export function staticDocument(route, { cbrMetals } = {}) {
  const page = routes[route];
  if (!page) throw new Error(`Unknown public route: ${route}`);
  // «Память рынка» и «Состояние системы» — отдельные страницы без пункта в основной
  // навигации: в подвале на них есть ссылки, а архив наблюдений не смешивается с
  // обзором рынка в верхней навигации.
  const links = Object.entries(routes).filter(([path]) => path !== 'status' && path !== 'memory').map(([path, entry]) =>
    `<a href="/${path}"${path === route ? ' aria-current="page"' : ''}>${escape(entry.label)}</a>`
  ).join('\n          ');
  return `<div class="initial-document" data-initial-document="${page.key}">
      <a class="initial-document__skip" href="#main">Перейти к содержанию</a>
      <header>
        <a class="initial-document__brand" href="/">Market Pulse</a>
        <nav aria-label="Основная навигация">${links}</nav>
      </header>
      <main id="main" tabindex="-1">
        <h1>${escape(page.title)}</h1>
        <p>${escape(descriptions[page.key])}</p>
        ${route === '' ? `<p class="initial-document__access"><strong>Сайт открывается с территории России только через VPN.</strong> Адрес размещён на Vercel и из российских сетей не отвечает — это ограничение хостинга, а не сбой данных. Включите VPN, чтобы загрузились снимок, графики и учётные цены ЦБ.</p>` : ''}
        ${route === '' ? `${renderSnapshot()}${renderCbrMetals(cbrMetals)}` : ''}
        ${route === 'about' ? renderMethodology() : ''}
        <section aria-labelledby="initial-sources">
          <h2 id="initial-sources">Откуда берутся данные?</h2>
          <p>Market Pulse показывает рыночные наблюдения по России и миру и исходные заголовки публикаций. Источник и время наблюдения указаны там, где они доступны. Рассчитанные изменения отделены от исходных значений.</p>
          <p>Источники мирового раздела: <a href="https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html">ECB — справочные валютные курсы</a>, <a href="https://www.eia.gov/dnav/pet/hist/RBRTED.htm">U.S. Energy Information Administration — дневной ряд спота Brent (RBRTE.D)</a>, <a href="https://gold-api.com/">gold-api.com — спотовые золото, серебро, платина и палладий (XAU/XAG/XPT/XPD)</a>. Состав статического снимка указан в его таблице; ECB в него не входит.</p>
          <p>Правила чтения значений, расчётов и ограничений описаны в <a href="/guide">методологии</a>. Результаты технических проверок доступны на странице <a href="/status">состояния системы</a>.</p>
        </section>
        <section aria-labelledby="initial-live">
          <h2 id="initial-live">Как посмотреть текущие значения?</h2>
          <p>Интерактивные котировки, графики и публикации загружаются с помощью JavaScript. Если расширенный интерфейс не появился, проверьте, разрешён ли JavaScript, и обновите страницу. Статический снимок, если он показан выше, не обновляется автоматически внутри открытой страницы. Проверки и попытка обновления статического снимка запускаются каждые 30 минут; новая версия публикуется только если данные изменились и проверки прошли. Открытая страница не обновляется автоматически — перезагрузите её, чтобы увидеть последнюю опубликованную версию.</p>
        </section>
      </main>
      <footer>
        <p>Market Pulse не выпускает новые прогнозы и не даёт инвестиционных рекомендаций. Данные могут поступать с задержкой; перед принятием решений проверяйте первоисточник и дату наблюдения.</p>
        <a href="/about">О проекте и ограничениях данных</a>
        <a href="/status">Состояние данных</a>
        <a href="/memory">Архив наблюдений</a>
        ${telegramSupportLink()}
        ${telegramSupportLink() ? '<p>Обращения принимает Telegram-бот; Telegram получает текст сообщения и Telegram ID. Чат с ботом не является секретным.</p>' : ''}
      </footer>
    </div>`;
}

export function addStaticDocument(html, route, options) {
  if (!/<div id="root"><\/div>/.test(html)) {
    throw new Error('Expected one empty React root before inserting the initial document');
  }
  return html.replace('<div id="root"></div>', () => `<div id="root">${staticDocument(route, options)}</div>`)
    .replace('</head>', () => `  <script type="application/ld+json">${websiteJsonLd}</script>\n${route === '' ? `  <script type="application/ld+json">${snapshotJsonLd()}</script>\n` : ''}  </head>`);
}
