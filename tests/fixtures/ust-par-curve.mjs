/**
 * Фикстуры кривой Казначейства США: три последних наблюдения 07.12.2026
 * (02.12, 03.12, 04.12 — значения из живого ответа издателя), подставленные
 * на последние рабочие дни от «сегодня». Даты подставляются, а не берутся
 * буквальными: снимок отказывается показывать наблюдение старше 10 дней, и
 * фиксированная дата превратила бы тест в красный через две недели.
 *
 * Порядок полей XML — как в годовом файле издателя (15 чисел на запись,
 * последнее — дубль 30-летней доходности BC_30YEARDISPLAY).
 */
const ROWS = [
  // 1M 1.5M 2M 3M 4M 6M 1Y 2Y 3Y 5Y 7Y 10Y 20Y 30Y
  [4.29, 4.31, 4.30, 4.33, 4.45, 4.52, 4.72, 4.86, 4.88, 4.91, 4.98, 5.07, 5.46, 5.42],
  [4.29, 4.30, 4.35, 4.34, 4.45, 4.52, 4.71, 4.86, 4.89, 4.92, 4.99, 5.08, 5.47, 5.42],
  [4.28, 4.30, 4.34, 4.34, 4.44, 4.51, 4.67, 4.79, 4.81, 4.85, 4.91, 5.01, 5.42, 5.37],
];
const XML_FIELDS = [
  'BC_1MONTH', 'BC_1_5MONTH', 'BC_2MONTH', 'BC_3MONTH', 'BC_4MONTH', 'BC_6MONTH', 'BC_1YEAR',
  'BC_2YEAR', 'BC_3YEAR', 'BC_5YEAR', 'BC_7YEAR', 'BC_10YEAR', 'BC_20YEAR', 'BC_30YEAR',
];
const JSON_KEYS = [
  '1 Mo', '1.5 Month', '2 Mo', '3 Mo', '4 Mo', '6 Mo', '1 Yr',
  '2 Yr', '3 Yr', '5 Yr', '7 Yr', '10 Yr', '20 Yr', '30 Yr',
];

function iso(date) {
  return date.toISOString().slice(0, 10);
}

/** Последние `count` рабочих дней до `now` включительно, по возрастанию. */
export function lastBusinessDays(count, now = new Date()) {
  const days = [];
  const cursor = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  while (days.length < count) {
    const weekday = cursor.getUTCDay();
    if (weekday !== 0 && weekday !== 6) days.unshift(iso(cursor));
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return days;
}

export const FIXTURE_DATES = lastBusinessDays(3);

/** Годовой Atom/XML издателя с тремя записями; `dates` — по возрастанию. */
export function curveXml(dates = FIXTURE_DATES, { prefix = 'd:', override } = {}) {
  const entries = dates.map((date, index) => {
    const values = override?.[date] ?? ROWS[index];
    const updated = `${date}T20:44:48Z`;
    const properties = [`<${prefix}NEW_DATE>${date}T00:00:00</${prefix}NEW_DATE>`]
      .concat(XML_FIELDS.map((field, column) => `<${prefix}${field}>${values[column].toFixed(2)}</${prefix}${field}>`))
      .concat([`<${prefix}BC_30YEARDISPLAY>${values[13].toFixed(2)}</${prefix}BC_30YEARDISPLAY>`])
      .join('');
    return [
      '  <entry>',
      `    <id>https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml-item?data=daily_treasury_yield_curve&amp;id=${400 + index}</id>`,
      `    <title>${400 + index}</title>`,
      `    <updated>${updated}</updated>`,
      '    <content type="application/xml">',
      '      <m:properties>',
      `        ${properties}`,
      '      </m:properties>',
      '    </content>',
      '  </entry>',
    ].join('\n');
  });
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom" xmlns:d="http://schemas.microsoft.com/ado/2007/08/dataservices" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata">',
    '  <title>Daily Treasury Yield Curve Rates</title>',
    '  <link href="https://home.treasury.gov/resource-center/data-chart-center/interest-rates/feeds/daily_treasury_yield_curve" rel="self" />',
    `  <updated>${dates.at(-1)}T20:44:48Z</updated>`,
    '  <author><name>U.S. Department of the Treasury</name></author>',
    '  <id>https://home.treasury.gov/resource-center/data-chart-center/interest-rates/feeds/daily_treasury_yield_curve</id>',
    ...entries,
    '</feed>',
    '',
  ].join('\n');
}

/** current.json издателя для последнего наблюдения (формат ответа 07.12.2026). */
export function currentJson(dates = FIXTURE_DATES, { complete = true, effectiveDate, rates } = {}) {
  const date = dates.at(-1);
  const values = rates ?? ROWS[2];
  const current = { Date: `${date.slice(5, 7)}/${date.slice(8, 10)}/${date.slice(0, 4)}` };
  JSON_KEYS.forEach((key, column) => { current[key] = values[column].toFixed(2); });
  return JSON.stringify({
    schema_version: 1,
    render_mode: 'rate_type',
    source: 's3://daily-interest-rates-intake-prod',
    complete,
    rate_type: 'par_yield_curve',
    legacy_type: 'daily_treasury_yield_curve',
    slug: 'par-yield-curve',
    title: 'Daily Treasury Par Yield Curve CMT Rates',
    published_at: `${date}T20:46:57.759Z`,
    effective_date: effectiveDate ?? date,
    current,
  });
}
