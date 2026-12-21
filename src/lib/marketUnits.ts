/** Units of the public, displayed series (ECB EURUSD is inverted at ingestion). */
export const WORLD_ASSET_UNITS: Record<string, string> = {
  'usd-eur': 'EUR за 1 USD',
  'eur-jpy': 'JPY за 1 EUR',
  'eur-gbp': 'GBP за 1 EUR',
  'brent-spot-eia': '$ за баррель',
  'wti-cushing-eia': '$ за баррель',
  'henry-hub-eia': '$ за MMBtu',
  gold: '$ за тройскую унцию',
  silver: '$ за тройскую унцию',
  platinum: '$ за тройскую унцию',
  palladium: '$ за тройскую унцию',
  btc: '$ за BTC',
};

/**
 * Подписи единиц измерения реестра инструментов (asset_instruments_v2.unit).
 *
 * Market Memory показывает значение вместе с единицей из реестра, а не с
 * подписью плитки: индекс в пунктах и спот в USD за унцию — разные величины,
 * и перепутать их здесь нельзя.
 */
export const INSTRUMENT_UNIT_LABELS: Record<string, string> = {
  usd_per_troy_ounce: 'USD за тройскую унцию',
  usd_per_barrel: 'USD за баррель',
  usd_per_mmbtu: 'USD за MMBtu',
  usd_per_eur: 'USD за 1 EUR',
  gbp_per_eur: 'GBP за 1 EUR',
  jpy_per_eur: 'JPY за 1 EUR',
  usd_per_btc: 'USD за 1 BTC',
  usd_per_share: 'USD за акцию',
  index_points: 'пункты индекса',
  index_points_not_usd_per_ounce: 'пункты индекса (не USD за унцию)',
};
