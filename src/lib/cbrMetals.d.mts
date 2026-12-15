export type CbrMetal = {
  code: string;
  ticker: 'XAU' | 'XAG' | 'XPT' | 'XPD';
  instrument: string;
  minValue: number;
  maxValue: number;
};

export type CbrMetalsObservation = {
  effectiveDate: string;
  code: string;
  ticker: string;
  value: string;
  sellValue?: string;
};

export type CbrMetalsDocument = {
  schemaVersion: 1;
  currency: 'RUB';
  unit: '₽/г';
  effectiveDate: string;
  values: Record<string, string>;
  source: { name: string; url: string };
  methodologyUrl: string;
  retrievedAt: string;
  lastAttemptOn: string;
  next?: { effectiveDate: string; values: Record<string, string> };
};

export const CBR_METALS_SOURCE: { name: string; url: string; xmlUrl: string; methodologyUrl: string };
export const CBR_METALS_UNIT: string;
export const CBR_METALS_CURRENCY: string;
export const CBR_METALS_MAX_AGE_DAYS: number;
export const CBR_METALS: readonly CbrMetal[];
export function validIsoDate(value: unknown): boolean;
export function parseCbrMetalsXml(xml: string): CbrMetalsObservation[];
export function validateCbrMetalsObservations(rows: CbrMetalsObservation[]): CbrMetalsObservation[];
export function buildCbrMetalsDocument(
  rows: CbrMetalsObservation[],
  meta?: { retrievedAt?: string; lastAttemptOn?: string },
): CbrMetalsDocument;
export function buildCbrMetalsSchedule(rows: CbrMetalsObservation[], now?: Date): CbrMetalsDocument;
export function effectiveCbrMetals(document: CbrMetalsDocument, now?: Date): CbrMetalsDocument;
export function validateCbrMetalsDocument(document: unknown): CbrMetalsDocument;
export function cbrMetalsAgeDays(document: CbrMetalsDocument, today: string | Date): number;
export function cbrMetalsIsStale(document: CbrMetalsDocument, today: string | Date): boolean;
export function cbrMetalsRefreshDue(document: CbrMetalsDocument | null, now?: Date): boolean;
