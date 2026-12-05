-- Precious-metal observations (XAG / XPT / XPD): separate the provider's
-- observation time from our retrieval times.
--
--   price_timestamp    — when the provider says the quote was observed;
--   retrieved_at       — last successful retrieval of this row by the writer;
--   first_retrieved_at — first retrieval of this row, preserved afterwards.
--
-- Rules enforced by the three writer RPCs below:
--   * a newer provider timestamp replaces price, price_timestamp and raw;
--   * an older or equal provider timestamp never rewrites price,
--     price_timestamp or raw, so a delayed request cannot roll a row back;
--   * every successful call refreshes retrieved_at (and updated_at, which marks
--     the last write, not the observation), even for an older observation;
--   * first_retrieved_at is written once and then preserved, including when the
--     incoming observation is older.
--
-- Rows written before this migration only know one timestamp, so
-- first_retrieved_at is backfilled from their own retrieved_at. Prices,
-- price_timestamp, observation_date and raw are not rewritten anywhere outside
-- the RPC bodies below.
--
-- The three RPCs keep their existing signature, SECURITY INVOKER, an empty
-- search_path and service_role-only EXECUTE.

-- Fail closed if an earlier precious-metal migration is missing or drifted:
-- replacing a writer function against the wrong instrument would file quotes
-- under the wrong series without any visible error.
DO $$
DECLARE drifted text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'asset_price_snapshots_v2'
      AND column_name = 'first_retrieved_at'
  ) THEN
    RAISE EXCEPTION 'asset_price_snapshots_v2.first_retrieved_at is missing; apply 20261123171000_gold_retrieval_timestamps.sql first';
  END IF;

  SELECT string_agg(expected.id, ', ') INTO drifted
  FROM (VALUES
    ('gold_api_xag_observed_daily', 'silver', 'XAG'),
    ('gold_api_xpt_observed_daily', 'platinum', 'XPT'),
    ('gold_api_xpd_observed_daily', 'palladium', 'XPD')
  ) AS expected(id, asset_key, provider_symbol)
  WHERE NOT EXISTS (
    SELECT 1 FROM public.asset_instruments_v2 i
    WHERE i.id = expected.id
      AND i.asset_key = expected.asset_key
      AND i.provider = 'gold-api'
      AND i.provider_symbol = expected.provider_symbol
      AND i.unit = 'usd_per_troy_ounce'
      AND i.enabled
  );

  IF drifted IS NOT NULL THEN
    RAISE EXCEPTION 'Precious-metal instruments are missing or drifted: %', drifted;
  END IF;
END $$;

UPDATE public.asset_price_snapshots_v2
SET first_retrieved_at = retrieved_at
WHERE first_retrieved_at IS NULL
  AND instrument_id IN (
    'gold_api_xag_observed_daily',
    'gold_api_xpt_observed_daily',
    'gold_api_xpd_observed_daily'
  );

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

-- CREATE OR REPLACE keeps the old ACLs, but the migration states them itself:
-- if a function had to be created here, it would otherwise inherit the default
-- EXECUTE for PUBLIC and expose a writer to browser roles.
REVOKE ALL ON FUNCTION public.record_silver_observation(numeric,timestamptz) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.record_platinum_observation(numeric,timestamptz) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.record_palladium_observation(numeric,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_silver_observation(numeric,timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.record_platinum_observation(numeric,timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.record_palladium_observation(numeric,timestamptz) TO service_role;

COMMENT ON FUNCTION public.record_silver_observation(numeric,timestamptz) IS
  'XAG/USD: last observed gold-api.com quote per UTC day (not an official close). Price is monotonic by price_timestamp; retrieved_at always advances, first_retrieved_at is preserved.';
COMMENT ON FUNCTION public.record_platinum_observation(numeric,timestamptz) IS
  'XPT/USD: last observed gold-api.com quote per UTC day (not an official close). Price is monotonic by price_timestamp; retrieved_at always advances, first_retrieved_at is preserved.';
COMMENT ON FUNCTION public.record_palladium_observation(numeric,timestamptz) IS
  'XPD/USD: last observed gold-api.com quote per UTC day (not an official close). Price is monotonic by price_timestamp; retrieved_at always advances, first_retrieved_at is preserved.';

NOTIFY pgrst, 'reload schema';
