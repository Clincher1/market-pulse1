/** Independent daily observation histories for XPT/XPD; no cross-metal mixing. */
export function preciousMetalHistory(rows, instrumentId, asOf, fetchedAt, min = 10, max = 20000) {
  const cutoff = [String(asOf ?? '').slice(0, 10), String(fetchedAt ?? '').slice(0, 10)].sort()[0];
  const dates = new Map();
  for (const raw of Array.isArray(rows) ? rows : []) {
    if (!raw || typeof raw !== 'object') continue;
    const row = raw;
    const date = String(row.observation_date ?? '');
    const value = Number(row.price);
    if (row.instrument_id !== instrumentId ||
        !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !Number.isFinite(Date.parse(`${date}T00:00:00Z`)) ||
        new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date ||
        date >= cutoff || !Number.isFinite(value) || value < min || value > max) continue;
    dates.set(date, value);
  }
  return [...dates].sort(([a], [b]) => a.localeCompare(b))
    .slice(-30).map(([date, value]) => ({ date, value }));
}
