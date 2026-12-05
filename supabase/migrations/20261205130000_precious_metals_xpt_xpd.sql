-- Add independent XPT/USD and XPD/USD observation series. Existing XAU/XAG rows are untouched.
INSERT INTO public.asset_instruments_v2
 (id,asset_key,provider,provider_symbol,display_name,instrument_type,currency,unit,frequency,is_primary,enabled,notes)
VALUES
 ('gold_api_xpt_observed_daily','platinum','gold-api','XPT','Platinum spot: last observed quote per UTC day (not official close)','commodity_spot','USD','usd_per_troy_ounce','daily',true,true,'New series only. Last successfully received gold-api.com XPT observation per UTC day; gaps stay missing. No historical backfill.'),
 ('gold_api_xpd_observed_daily','palladium','gold-api','XPD','Palladium spot: last observed quote per UTC day (not official close)','commodity_spot','USD','usd_per_troy_ounce','daily',true,true,'New series only. Last successfully received gold-api.com XPD observation per UTC day; gaps stay missing. No historical backfill.')
ON CONFLICT (id) DO NOTHING;

DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM public.asset_instruments_v2 WHERE id='gold_api_xpt_observed_daily' AND asset_key='platinum' AND provider='gold-api' AND provider_symbol='XPT' AND unit='usd_per_troy_ounce' AND enabled=true) THEN
   RAISE EXCEPTION 'XPT instrument registration conflicts with an existing row';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM public.asset_instruments_v2 WHERE id='gold_api_xpd_observed_daily' AND asset_key='palladium' AND provider='gold-api' AND provider_symbol='XPD' AND unit='usd_per_troy_ounce' AND enabled=true) THEN
   RAISE EXCEPTION 'XPD instrument registration conflicts with an existing row';
 END IF;
END $$;

CREATE FUNCTION public.record_platinum_observation(p_price numeric, p_at timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE d date := (p_at AT TIME ZONE 'UTC')::date;
BEGIN
 IF p_price IS NULL OR p_price::text IN ('NaN','Infinity','-Infinity') OR p_price < 10 OR p_price > 20000
    OR p_at IS NULL OR p_at > now() + interval '2 minutes' OR p_at < now() - interval '3 days' THEN
   RAISE EXCEPTION 'Invalid platinum observation';
 END IF;
 INSERT INTO public.asset_price_snapshots_v2 AS old
   (instrument_id,asset_key,observation_date,price_timestamp,snapshot_key,price,close,source_url,raw,updated_at)
 VALUES ('gold_api_xpt_observed_daily','platinum',d,p_at,'gold_api_xpt_observed_daily|'||d::text||'|',
   p_price,NULL,'https://api.gold-api.com/price/XPT',
   jsonb_build_object('method','last_received_quote_per_utc_day','not_official_close',true),now())
 ON CONFLICT (snapshot_key) DO UPDATE SET price=EXCLUDED.price,price_timestamp=EXCLUDED.price_timestamp,
   updated_at=EXCLUDED.updated_at,raw=EXCLUDED.raw
 WHERE old.price_timestamp < EXCLUDED.price_timestamp;
END $$;

CREATE FUNCTION public.record_palladium_observation(p_price numeric, p_at timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE d date := (p_at AT TIME ZONE 'UTC')::date;
BEGIN
 IF p_price IS NULL OR p_price::text IN ('NaN','Infinity','-Infinity') OR p_price < 10 OR p_price > 20000
    OR p_at IS NULL OR p_at > now() + interval '2 minutes' OR p_at < now() - interval '3 days' THEN
   RAISE EXCEPTION 'Invalid palladium observation';
 END IF;
 INSERT INTO public.asset_price_snapshots_v2 AS old
   (instrument_id,asset_key,observation_date,price_timestamp,snapshot_key,price,close,source_url,raw,updated_at)
 VALUES ('gold_api_xpd_observed_daily','palladium',d,p_at,'gold_api_xpd_observed_daily|'||d::text||'|',
   p_price,NULL,'https://api.gold-api.com/price/XPD',
   jsonb_build_object('method','last_received_quote_per_utc_day','not_official_close',true),now())
 ON CONFLICT (snapshot_key) DO UPDATE SET price=EXCLUDED.price,price_timestamp=EXCLUDED.price_timestamp,
   updated_at=EXCLUDED.updated_at,raw=EXCLUDED.raw
 WHERE old.price_timestamp < EXCLUDED.price_timestamp;
END $$;

REVOKE ALL ON FUNCTION public.record_platinum_observation(numeric,timestamptz) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.record_palladium_observation(numeric,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_platinum_observation(numeric,timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.record_palladium_observation(numeric,timestamptz) TO service_role;

ALTER TABLE public.cached_assets
 ADD CONSTRAINT platinum_observed_source_only CHECK (id <> 'platinum' OR source_label = 'gold-api.com · последние наблюдения UTC, не официальный close'),
 ADD CONSTRAINT palladium_observed_source_only CHECK (id <> 'palladium' OR source_label = 'gold-api.com · последние наблюдения UTC, не официальный close');

NOTIFY pgrst, 'reload schema';
