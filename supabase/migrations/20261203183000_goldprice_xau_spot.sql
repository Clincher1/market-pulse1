-- GoldPrice.dev — новый источник спота XAU/USD при настроенном секрете
-- GOLDPRICE_API_KEY. Ключ здесь не нужен и не упоминается: SQL добавляет
-- только ряд, функцию записи и правила подписи.
--
-- ВАЖНО: основной источник здесь НЕ переключается. Ряд gold-api
-- (gold_api_xau_observed_daily) остаётся is_primary=true до отдельного этапа
-- переключения после реального smoke test GoldPrice.dev и подтверждения
-- накопления данных (этап описан в docs/DATA-CONTRACT.md §4.3; отдельная
-- миграция переключения сейчас НЕ создаётся). Наличие или отсутствие
-- GOLDPRICE_API_KEY на is_primary не влияет.
--
-- Переход намеренно без переноса значений: старый ряд gold_api_xau_observed_daily
-- остаётся как есть и доступен для аудита; новая история GoldPrice.dev живёт в
-- отдельном инструменте, ряды никогда не смешиваются. Скрытого backfill нет:
-- однократное заполнение закрытыми барами /v1/bars выполняется только явным
-- вызовом update-assets с ?goldprice_bars_backfill=1.

-- 1. Реестр инструментов: новый ряд добавляется enabled, но НЕ основным.
--    Основным остаётся gold-api: Market Memory и оценки событий продолжают
--    работать с проверенным рядом, пока новый источник не подтверждён.
INSERT INTO public.asset_instruments_v2
 (id,asset_key,provider,provider_symbol,display_name,instrument_type,currency,unit,frequency,is_primary,enabled,notes)
VALUES ('gold_goldprice_xau_spot_daily','gold','goldprice.dev','XAU-USD-SPOT',
 'Gold spot XAU/USD: GoldPrice.dev spot, 15-minute delayed',
 'commodity_spot','USD','usd_per_troy_ounce','daily',false,true,
 'Separate series only. GoldPrice.dev computed_at per completed UTC day (settled /v1/bars on explicit one-time request). Free tier: price delayed 15 minutes, 30 days of daily bars. No gold-api.com rows are copied here. Primary stays on gold_api_xau_observed_daily until the documented switchover step.');

-- Явное сохранение прежнего основного ряда (идемпотентно, не переключение).
UPDATE public.asset_instruments_v2
SET is_primary = true, enabled = true, updated_at = now()
WHERE id = 'gold_api_xau_observed_daily';

-- 2. Монотонная запись наблюдения: более поздний запрос с задержкой не может
--    перезаписать более новую котировку (зеркало record_gold_observation).
CREATE FUNCTION public.record_goldprice_observation(p_price numeric, p_at timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE d date := (p_at AT TIME ZONE 'UTC')::date;
BEGIN
 IF p_price IS NULL OR p_price::text IN ('NaN','Infinity','-Infinity') OR p_price < 100 OR p_price > 50000
    OR p_at IS NULL OR p_at > now() + interval '2 minutes' OR p_at < now() - interval '3 days' THEN
   RAISE EXCEPTION 'Invalid gold observation';
 END IF;
 INSERT INTO public.asset_price_snapshots_v2 AS old
   (instrument_id,asset_key,observation_date,price_timestamp,snapshot_key,price,close,source_url,raw,
    retrieved_at,first_retrieved_at,updated_at)
 VALUES ('gold_goldprice_xau_spot_daily','gold',d,p_at,'gold_goldprice_xau_spot_daily|'||d::text||'|',
   p_price,NULL,'https://api.goldprice.dev/v1/prices?symbol=XAU-USD-SPOT&include=sources',
   jsonb_build_object('method','goldprice_settled_bars_plus_last_quote_per_completed_utc_day','not_official_close',true),
   now(),now(),now())
 ON CONFLICT (snapshot_key) DO UPDATE SET
   price=CASE WHEN old.price_timestamp < EXCLUDED.price_timestamp THEN EXCLUDED.price ELSE old.price END,
   price_timestamp=CASE WHEN old.price_timestamp < EXCLUDED.price_timestamp THEN EXCLUDED.price_timestamp ELSE old.price_timestamp END,
   retrieved_at=EXCLUDED.retrieved_at,
   first_retrieved_at=COALESCE(old.first_retrieved_at,old.retrieved_at),
   updated_at=EXCLUDED.updated_at,
   raw=CASE WHEN old.price_timestamp < EXCLUDED.price_timestamp THEN EXCLUDED.raw ELSE old.raw END;
END $$;
REVOKE ALL ON FUNCTION public.record_goldprice_observation(numeric,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_goldprice_observation(numeric,timestamptz) TO service_role;

-- 3. Подпись источника в публичном кэше: допускаются ровно две литеральные
--    подписи — прежняя gold-api.com и новая GoldPrice.dev (задержка 15 минут).
ALTER TABLE public.cached_assets DROP CONSTRAINT IF EXISTS gold_observed_source_only;
ALTER TABLE public.cached_assets ADD CONSTRAINT gold_source_label_only CHECK
 (id <> 'gold' OR source_label IN (
   'gold-api.com · последние наблюдения UTC, не официальный close',
   'GoldPrice.dev · XAU/USD spot, задержка 15 минут'));

-- 4. Публичное датированное представление: для ОБОИХ gold-инструментов
--    текущие сутки показываются из кэша, а не из ряда. Старые строки
--    не удаляются и не переписываются.
CREATE OR REPLACE VIEW public.asset_price_history_v1
WITH (security_invoker = false) AS
SELECT CASE lower(s.asset_key) WHEN 'eurusd' THEN 'usd-eur' ELSE lower(s.asset_key) END AS frontend_asset_id,
 s.asset_key,s.instrument_id,i.provider,i.provider_symbol,i.display_name,i.instrument_type,
 i.currency,i.unit,i.frequency,i.is_primary,s.observation_date,s.price_timestamp,s.price,
 s.open,s.high,s.low,s.close,s.previous_price,s.change_abs,s.change_pct,s.is_market_open,
 s.source_url,s.retrieved_at,s.updated_at,s.first_retrieved_at
FROM public.asset_price_snapshots_v2 s
JOIN public.asset_instruments_v2 i ON i.id=s.instrument_id
WHERE i.enabled=true AND s.observation_date IS NOT NULL AND s.price>0
 AND (s.instrument_id NOT IN ('gold_api_xau_observed_daily','gold_goldprice_xau_spot_daily') OR
      (s.observation_date < (now() AT TIME ZONE 'UTC')::date AND s.price_timestamp <= now()));

COMMENT ON VIEW public.asset_price_history_v1 IS
  'Provider-labelled dated daily history; both gold series exclude the in-progress UTC day (cache shows it); XAU retrieved_at is the latest fetch and first_retrieved_at is preserved per UTC-day row.';

NOTIFY pgrst, 'reload schema';
