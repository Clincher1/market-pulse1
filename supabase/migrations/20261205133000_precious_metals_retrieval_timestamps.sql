-- Keep retrieval time separate from the provider's observation time.
-- retrieved_at is refreshed on every successful RPC call, even when the
-- incoming provider timestamp is older and the stored price must be preserved.
-- first_retrieved_at is initialized once and never moved forward afterward.
-- This migration changes writer functions only; it does not rewrite history.

CREATE OR REPLACE FUNCTION public.record_silver_observation(p_price numeric, p_at timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE d date := (p_at AT TIME ZONE 'UTC')::date;
BEGIN
 IF p_price IS NULL OR p_price::text IN ('NaN','Infinity','-Infinity') OR p_price < 1 OR p_price > 1000
    OR p_at IS NULL OR p_at > now() + interval '2 minutes' OR p_at < now() - interval '3 days' THEN
   RAISE EXCEPTION 'Invalid silver observation';
 END IF;
 INSERT INTO public.asset_price_snapshots_v2 AS old
   (instrument_id,asset_key,observation_date,price_timestamp,snapshot_key,price,close,source_url,raw,
    retrieved_at,first_retrieved_at,updated_at)
 VALUES ('gold_api_xag_observed_daily','silver',d,p_at,'gold_api_xag_observed_daily|'||d::text||'|',
   p_price,NULL,'https://api.gold-api.com/price/XAG',
   jsonb_build_object('method','last_received_quote_per_utc_day','not_official_close',true),
   now(),now(),now())
 ON CONFLICT (snapshot_key) DO UPDATE SET
   price=CASE WHEN old.price_timestamp < EXCLUDED.price_timestamp THEN EXCLUDED.price ELSE old.price END,
   price_timestamp=CASE WHEN old.price_timestamp < EXCLUDED.price_timestamp THEN EXCLUDED.price_timestamp ELSE old.price_timestamp END,
   retrieved_at=EXCLUDED.retrieved_at,
   first_retrieved_at=COALESCE(old.first_retrieved_at,old.retrieved_at,EXCLUDED.first_retrieved_at),
   updated_at=EXCLUDED.updated_at,
   raw=CASE WHEN old.price_timestamp < EXCLUDED.price_timestamp THEN EXCLUDED.raw ELSE old.raw END;
END $$;

CREATE OR REPLACE FUNCTION public.record_platinum_observation(p_price numeric, p_at timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE d date := (p_at AT TIME ZONE 'UTC')::date;
BEGIN
 IF p_price IS NULL OR p_price::text IN ('NaN','Infinity','-Infinity') OR p_price < 10 OR p_price > 20000
    OR p_at IS NULL OR p_at > now() + interval '2 minutes' OR p_at < now() - interval '3 days' THEN
   RAISE EXCEPTION 'Invalid platinum observation';
 END IF;
 INSERT INTO public.asset_price_snapshots_v2 AS old
   (instrument_id,asset_key,observation_date,price_timestamp,snapshot_key,price,close,source_url,raw,
    retrieved_at,first_retrieved_at,updated_at)
 VALUES ('gold_api_xpt_observed_daily','platinum',d,p_at,'gold_api_xpt_observed_daily|'||d::text||'|',
   p_price,NULL,'https://api.gold-api.com/price/XPT',
   jsonb_build_object('method','last_received_quote_per_utc_day','not_official_close',true),
   now(),now(),now())
 ON CONFLICT (snapshot_key) DO UPDATE SET
   price=CASE WHEN old.price_timestamp < EXCLUDED.price_timestamp THEN EXCLUDED.price ELSE old.price END,
   price_timestamp=CASE WHEN old.price_timestamp < EXCLUDED.price_timestamp THEN EXCLUDED.price_timestamp ELSE old.price_timestamp END,
   retrieved_at=EXCLUDED.retrieved_at,
   first_retrieved_at=COALESCE(old.first_retrieved_at,old.retrieved_at,EXCLUDED.first_retrieved_at),
   updated_at=EXCLUDED.updated_at,
   raw=CASE WHEN old.price_timestamp < EXCLUDED.price_timestamp THEN EXCLUDED.raw ELSE old.raw END;
END $$;

CREATE OR REPLACE FUNCTION public.record_palladium_observation(p_price numeric, p_at timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE d date := (p_at AT TIME ZONE 'UTC')::date;
BEGIN
 IF p_price IS NULL OR p_price::text IN ('NaN','Infinity','-Infinity') OR p_price < 10 OR p_price > 20000
    OR p_at IS NULL OR p_at > now() + interval '2 minutes' OR p_at < now() - interval '3 days' THEN
   RAISE EXCEPTION 'Invalid palladium observation';
 END IF;
 INSERT INTO public.asset_price_snapshots_v2 AS old
   (instrument_id,asset_key,observation_date,price_timestamp,snapshot_key,price,close,source_url,raw,
    retrieved_at,first_retrieved_at,updated_at)
 VALUES ('gold_api_xpd_observed_daily','palladium',d,p_at,'gold_api_xpd_observed_daily|'||d::text||'|',
   p_price,NULL,'https://api.gold-api.com/price/XPD',
   jsonb_build_object('method','last_received_quote_per_utc_day','not_official_close',true),
   now(),now(),now())
 ON CONFLICT (snapshot_key) DO UPDATE SET
   price=CASE WHEN old.price_timestamp < EXCLUDED.price_timestamp THEN EXCLUDED.price ELSE old.price END,
   price_timestamp=CASE WHEN old.price_timestamp < EXCLUDED.price_timestamp THEN EXCLUDED.price_timestamp ELSE old.price_timestamp END,
   retrieved_at=EXCLUDED.retrieved_at,
   first_retrieved_at=COALESCE(old.first_retrieved_at,old.retrieved_at,EXCLUDED.first_retrieved_at),
   updated_at=EXCLUDED.updated_at,
   raw=CASE WHEN old.price_timestamp < EXCLUDED.price_timestamp THEN EXCLUDED.raw ELSE old.raw END;
END $$;

NOTIFY pgrst, 'reload schema';
