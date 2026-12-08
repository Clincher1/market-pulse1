import registry from './sourceLicenses.json';

/**
 * Реестр лицензий источников. Единственный источник правды о том, на каком
 * основании сайт показывает каждый ряд. Строка = URL текста + дата проверки +
 * дословная цитата (или отметка, что её нет) + строка атрибуции.
 *
 * Правило «нет лицензии — нет источника» проверяет tests/source-licenses.test.mjs:
 * каждый источник из PRICE_SOURCES обязан иметь здесь строку.
 */

export type SourceLicenseStatus = 'pass' | 'warning' | 'not-verified' | 'blocked' | 'retired';

export type SourceUsage =
  | 'primary'
  | 'backup'
  | 'transport'
  | 'crosscheck'
  | 'candidate'
  | 'retired';

export type LicenseBasis = 'public-text' | 'private-permission' | 'none';

export interface SourceLicenseEntry {
  id: string;
  publisher: string;
  usage: SourceUsage;
  takes: string;
  status: SourceLicenseStatus;
  basis: LicenseBasis;
  termsUrl: string;
  dataUrl: string;
  checkedOn: string;
  checkedHow: string;
  quote: string;
  quoteLang: string;
  secondQuote?: string;
  caveat?: string;
  restrictions?: string;
  acceptedRisk?: string;
  attribution: string;
  attributionUrl: string;
  todo?: string;
  permissionNote?: string;
  retiredOn?: string;
  retiredReason?: string;
}

export interface SourceLicenseRegistry {
  version: number;
  updatedOn: string;
  policy: {
    nonCommercial: string;
    rules: string[];
    newsFeeds: string;
    refresh: string;
  };
  sources: SourceLicenseEntry[];
}

export const SOURCE_LICENSES: SourceLicenseRegistry = registry as SourceLicenseRegistry;

export const SOURCE_LICENSE_STATUS_LABELS: Record<SourceLicenseStatus, string> = {
  pass: 'текст разрешает',
  warning: 'разрешение с оговоркой',
  'not-verified': 'не подтверждено',
  blocked: 'запрещено',
  retired: 'выбыл',
};

export const SOURCE_USAGE_LABELS: Record<SourceUsage, string> = {
  primary: 'основной источник',
  backup: 'запасной (не выбран)',
  transport: 'транспорт к данным ЕЦБ',
  crosscheck: 'сверка и архив',
  candidate: 'кандидат, не подключён',
  retired: 'выбыл',
};

const STATUS_ORDER: SourceLicenseStatus[] = ['pass', 'warning', 'not-verified', 'blocked'];

/** Источники, которые сейчас кормят сайт, — от самого «чистого» к самому рискованному. */
export function activeSourceLicenses(): SourceLicenseEntry[] {
  return SOURCE_LICENSES.sources
    .filter((entry) => entry.usage !== 'retired' && entry.usage !== 'candidate')
    .sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status));
}

export function candidateSourceLicenses(): SourceLicenseEntry[] {
  return SOURCE_LICENSES.sources.filter((entry) => entry.usage === 'candidate');
}

export function retiredSourceLicenses(): SourceLicenseEntry[] {
  return SOURCE_LICENSES.sources.filter((entry) => entry.usage === 'retired');
}

export function sourceLicenseById(id: string): SourceLicenseEntry | undefined {
  return SOURCE_LICENSES.sources.find((entry) => entry.id === id);
}

/** Строки, которые требуют решения владельца раньше остальных. */
export function openLicenseDecisions(): SourceLicenseEntry[] {
  return SOURCE_LICENSES.sources.filter(
    (entry) =>
      entry.todo !== undefined &&
      entry.todo.length > 0 &&
      entry.usage !== 'candidate' &&
      entry.usage !== 'retired',
  );
}

const RUSSIAN_DATE = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

export function formatLicenseDate(iso: string): string {
  const time = Date.parse(`${iso}T00:00:00Z`);
  return Number.isFinite(time) ? RUSSIAN_DATE.format(new Date(time)) : iso;
}
