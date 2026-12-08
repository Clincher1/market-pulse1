-- Серебро, платина и палладий пишутся без метки первого получения.
--
-- `asset_price_snapshots_v2` различает два времени: когда значение впервые
-- получено (`first_retrieved_at`, не двигается никогда) и когда строка
-- обновлялась последний раз (`retrieved_at`). Так история отличает
-- «наблюдение пришло поздно» от «значение переписали». Золото это уже пишет
-- (`record_gold_observation`, `record_goldprice_observation`), а три металла
-- gold-api — нет: у всех 12 их строк `first_retrieved_at` пуст, хотя
-- `retrieved_at` заполнен с первого дня.
--
-- Миграция повторяет текущие тела писателей (правило «обновляем только более
-- новую точку» сохранено как есть) и добавляет к ним обе метки. Ничего не
-- переписывается задним числом: для уже записанных строк первым получением
-- считается сохранённый `retrieved_at` — это и есть момент первой записи.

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
    updated_at,retrieved_at,first_retrieved_at)
 VALUES ('gold_api_xag_observed_daily','silver',d,p_at,'gold_api_xag_observed_daily|'||d::text||'|',
   p_price,NULL,'https://api.gold-api.com/price/XAG',
   jsonb_build_object('method','last_received_quote_per_utc_day','not_official_close',true),
   now(),now(),now())
 ON CONFLICT (snapshot_key) DO UPDATE SET price=EXCLUDED.price,price_timestamp=EXCLUDED.price_timestamp,
   updated_at=EXCLUDED.updated_at,raw=EXCLUDED.raw,
   retrieved_at=EXCLUDED.retrieved_at,
   first_retrieved_at=COALESCE(old.first_retrieved_at, old.retrieved_at, EXCLUDED.first_retrieved_at)
 WHERE old.price_timestamp < EXCLUDED.price_timestamp;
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
    updated_at,retrieved_at,first_retrieved_at)
 VALUES ('gold_api_xpt_observed_daily','platinum',d,p_at,'gold_api_xpt_observed_daily|'||d::text||'|',
   p_price,NULL,'https://api.gold-api.com/price/XPT',
   jsonb_build_object('method','last_received_quote_per_utc_day','not_official_close',true),
   now(),now(),now())
 ON CONFLICT (snapshot_key) DO UPDATE SET price=EXCLUDED.price,price_timestamp=EXCLUDED.price_timestamp,
   updated_at=EXCLUDED.updated_at,raw=EXCLUDED.raw,
   retrieved_at=EXCLUDED.retrieved_at,
   first_retrieved_at=COALESCE(old.first_retrieved_at, old.retrieved_at, EXCLUDED.first_retrieved_at)
 WHERE old.price_timestamp < EXCLUDED.price_timestamp;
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
    updated_at,retrieved_at,first_retrieved_at)
 VALUES ('gold_api_xpd_observed_daily','palladium',d,p_at,'gold_api_xpd_observed_daily|'||d::text||'|',
   p_price,NULL,'https://api.gold-api.com/price/XPD',
   jsonb_build_object('method','last_received_quote_per_utc_day','not_official_close',true),
   now(),now(),now())
 ON CONFLICT (snapshot_key) DO UPDATE SET price=EXCLUDED.price,price_timestamp=EXCLUDED.price_timestamp,
   updated_at=EXCLUDED.updated_at,raw=EXCLUDED.raw,
   retrieved_at=EXCLUDED.retrieved_at,
   first_retrieved_at=COALESCE(old.first_retrieved_at, old.retrieved_at, EXCLUDED.first_retrieved_at)
 WHERE old.price_timestamp < EXCLUDED.price_timestamp;
END $$;

-- Первое получение для строк, записанных до этой миграции: момент первой записи
-- и есть значение retrieved_at, оно с тех пор не менялось для этих рядов.
UPDATE public.asset_price_snapshots_v2
SET first_retrieved_at = COALESCE(first_retrieved_at, retrieved_at)
WHERE first_retrieved_at IS NULL
  AND retrieved_at IS NOT NULL
  AND instrument_id IN ('gold_api_xag_observed_daily','gold_api_xpt_observed_daily','gold_api_xpd_observed_daily');

NOTIFY pgrst, 'reload schema';
