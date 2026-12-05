-- Extend the closed asset-key vocabularies before registering the new metal series.
ALTER TABLE public.asset_instruments_v2
 DROP CONSTRAINT asset_instruments_v2_asset_key_check,
 ADD CONSTRAINT asset_instruments_v2_asset_key_check
 CHECK (asset_key = ANY (ARRAY['sp500','btc','Brent','gold','eurusd','silver','platinum','palladium']));

ALTER TABLE public.asset_price_snapshots_v2
 DROP CONSTRAINT asset_price_snapshots_v2_asset_key_check,
 ADD CONSTRAINT asset_price_snapshots_v2_asset_key_check
 CHECK (asset_key = ANY (ARRAY['sp500','btc','Brent','gold','eurusd','silver','platinum','palladium']));

-- Register a separate XAG/USD spot observation series. No XAU rows or GoldPrice.dev data are touched.
INSERT INTO public.asset_instruments_v2
 (id,asset_key,provider,provider_symbol,display_name,instrument_type,currency,unit,frequency,is_primary,enabled,notes)
VALUES ('gold_api_xag_observed_daily','silver','gold-api','XAG',
 'Silver spot: last observed quote per UTC day (not official close)',
 'commodity_spot','USD','usd_per_troy_ounce','daily',true,true,
 'New series only. Last successfully received gold-api.com XAG observation per UTC day; gaps stay missing. No historical backfill.')
ON CONFLICT (id) DO NOTHING;

DO $$
BEGIN
 IF NOT EXISTS (
   SELECT 1 FROM public.asset_instruments_v2
   WHERE id='gold_api_xag_observed_daily' AND asset_key='silver'
     AND provider='gold-api' AND provider_symbol='XAG'
     AND unit='usd_per_troy_ounce' AND enabled=true
 ) THEN
   RAISE EXCEPTION 'XAG instrument registration conflicts with an existing row';
 END IF;
END $$;

CREATE FUNCTION public.record_silver_observation(p_price numeric, p_at timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE d date := (p_at AT TIME ZONE 'UTC')::date;
BEGIN
 IF p_price IS NULL OR p_price::text IN ('NaN','Infinity','-Infinity') OR p_price < 1 OR p_price > 1000
    OR p_at IS NULL OR p_at > now() + interval '2 minutes' OR p_at < now() - interval '3 days' THEN
   RAISE EXCEPTION 'Invalid silver observation';
 END IF;
 INSERT INTO public.asset_price_snapshots_v2 AS old
   (instrument_id,asset_key,observation_date,price_timestamp,snapshot_key,price,close,source_url,raw,updated_at)
 VALUES ('gold_api_xag_observed_daily','silver',d,p_at,'gold_api_xag_observed_daily|'||d::text||'|',
   p_price,NULL,'https://api.gold-api.com/price/XAG',
   jsonb_build_object('method','last_received_quote_per_utc_day','not_official_close',true),now())
 ON CONFLICT (snapshot_key) DO UPDATE SET price=EXCLUDED.price,price_timestamp=EXCLUDED.price_timestamp,
   updated_at=EXCLUDED.updated_at,raw=EXCLUDED.raw
 WHERE old.price_timestamp < EXCLUDED.price_timestamp;
END $$;
REVOKE ALL ON FUNCTION public.record_silver_observation(numeric,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_silver_observation(numeric,timestamptz) TO service_role;

ALTER TABLE public.cached_assets ADD CONSTRAINT silver_observed_source_only
 CHECK (id <> 'silver' OR source_label = 'gold-api.com · последние наблюдения UTC, не официальный close');

NOTIFY pgrst, 'reload schema';
