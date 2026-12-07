export const DEFAULT_SNAPSHOT_HISTORY_DAYS: number;
export const SNAPSHOT_HISTORY_DAYS: Readonly<Record<string, number>>;
export const SNAPSHOT_MAX_AGE_DAYS: Readonly<Record<string, number>>;
export const SNAPSHOT_CHART_FILES: Readonly<Record<string, string>>;
export function snapshotHistoryDays(ticker: unknown): number;
export function snapshotWindowStart(exportDay: string, ticker: unknown): string;
export function snapshotMaxAgeDays(ticker: unknown): number;
export function observationsLabel(count: number): string;
