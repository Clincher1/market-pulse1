-- Дефект: сырые метаданные котировки GoldPrice.dev (sources[] — происхождение
-- и статусы поставщика, delayed_minutes, computed_at, поля валидации) не
-- сохранялись: они жили только в ответе функции. Теперь записываются в raw
-- дневного наблюдения. Значения цен это не меняет; старые строки не
-- переписываются (монотонная защита прежняя).
--
-- Сигнатура расширена необязательным p_raw (DEFAULT NULL): двухаргументный
-- вызов остаётся рабочим. Старая функция удаляется явно, чтобы не остаться
-- с двумя перегрузками.
DROP FUNCTION IF EXISTS public.record_goldprice_observation(numeric, timestamptz);

CREATE FUNCTION public.record_goldprice_observation(p_price numeric, p_at timestamptz, p_raw jsonb DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE d date := (p_at AT TIME ZONE 'UTC')::date;
BEGIN
 IF p_price IS NULL OR p_price::text IN ('NaN','Infinity','-Infinity') OR p_price < 100 OR p_price > 50000
    OR p_at IS NULL OR p_at > now() + interval '2 minutes' OR p_at < now() - interval '3 days' THEN
   RAISE EXCEPTION 'Invalid gold observation';
 END IF;
 -- Сырой блок — только объект разумного размера; ключи и заголовки сюда
 -- физически не передаются (их нет в значениях p_raw).
 IF p_raw IS NOT NULL AND (jsonb_typeof(p_raw) <> 'object' OR octet_length(p_raw::text) > 32768) THEN
   RAISE EXCEPTION 'Invalid gold observation payload';
 END IF;
 INSERT INTO public.asset_price_snapshots_v2 AS old
   (instrument_id,asset_key,observation_date,price_timestamp,snapshot_key,price,close,source_url,raw,
    retrieved_at,first_retrieved_at,updated_at)
 VALUES ('gold_goldprice_xau_spot_daily','gold',d,p_at,'gold_goldprice_xau_spot_daily|'||d::text||'|',
   p_price,NULL,'https://api.goldprice.dev/v1/prices?symbol=XAU-USD-SPOT&include=sources',
   jsonb_build_object('method','goldprice_settled_bars_plus_last_quote_per_completed_utc_day','not_official_close',true)
     || coalesce(p_raw,'{}'::jsonb),
   now(),now(),now())
 ON CONFLICT (snapshot_key) DO UPDATE SET
   price=CASE WHEN old.price_timestamp < EXCLUDED.price_timestamp THEN EXCLUDED.price ELSE old.price END,
   price_timestamp=CASE WHEN old.price_timestamp < EXCLUDED.price_timestamp THEN EXCLUDED.price_timestamp ELSE old.price_timestamp END,
   retrieved_at=EXCLUDED.retrieved_at,
   first_retrieved_at=COALESCE(old.first_retrieved_at,old.retrieved_at),
   updated_at=EXCLUDED.updated_at,
   raw=CASE WHEN old.price_timestamp < EXCLUDED.price_timestamp THEN EXCLUDED.raw ELSE old.raw END;
END $$;
REVOKE ALL ON FUNCTION public.record_goldprice_observation(numeric,timestamptz,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_goldprice_observation(numeric,timestamptz,jsonb) TO service_role;

NOTIFY pgrst, 'reload schema';
