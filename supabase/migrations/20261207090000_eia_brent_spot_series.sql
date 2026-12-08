-- B2: законный дневной ряд спота Brent — U.S. EIA, Europe Brent Spot Price FOB
-- (серия RBRTE.D / PET.RBRTE.D). Данные EIA относятся к public domain; условие
-- публичного использования — видимая атрибуция «Source: U.S. Energy Information
-- Administration» (реестр лицензий — issue #235, §9).
--
-- Зачем отдельный ключ ряда. Фьючерс BZ=F (слот 1, Yahoo) и спот EIA — разные
-- инструменты: другая цена, другая дата наблюдения, другой смысл. Общий ключ
-- позволил бы одному ряду молча подменить другой, поэтому спот живёт под
-- `brent-spot-eia` и никогда не смешивается с `brent_yahoo_bzf`.
--
-- Миграция только добавляет: существующие ряды, ограничения прочих ключей и
-- права ролей на чужие объекты не меняются.

ALTER TABLE public.asset_instruments_v2
 DROP CONSTRAINT asset_instruments_v2_asset_key_check,
 ADD CONSTRAINT asset_instruments_v2_asset_key_check
 CHECK (asset_key = ANY (ARRAY['sp500','btc','Brent','gold','eurusd','silver','platinum','palladium','brent-spot-eia']));

ALTER TABLE public.asset_price_snapshots_v2
 DROP CONSTRAINT asset_price_snapshots_v2_asset_key_check,
 ADD CONSTRAINT asset_price_snapshots_v2_asset_key_check
 CHECK (asset_key = ANY (ARRAY['sp500','btc','Brent','gold','eurusd','silver','platinum','palladium','brent-spot-eia']));

INSERT INTO public.asset_instruments_v2
 (id,asset_key,provider,provider_symbol,display_name,instrument_type,currency,unit,frequency,is_primary,enabled,notes)
VALUES ('eia_brent_rbrte_d','brent-spot-eia','eia','RBRTE.D',
 'Europe Brent Spot Price FOB, daily (U.S. EIA)',
 'commodity_spot','USD','usd_per_barrel','daily',true,true,
 'Public domain series of the U.S. Energy Information Administration. Daily spot price per barrel; the observation date is the trading day named by EIA, publication lags behind it. Attribution "Source: U.S. Energy Information Administration" is required for any public display. Never spliced with the NYMEX BZ=F futures series.')
ON CONFLICT (id) DO NOTHING;

DO $$
BEGIN
 IF NOT EXISTS (
   SELECT 1 FROM public.asset_instruments_v2
   WHERE id='eia_brent_rbrte_d' AND asset_key='brent-spot-eia'
     AND provider='eia' AND provider_symbol='RBRTE.D'
     AND unit='usd_per_barrel' AND frequency='daily' AND enabled=true
 ) THEN
   RAISE EXCEPTION 'EIA Brent instrument registration conflicts with an existing row';
 END IF;
END $$;

-- Запись ряда: писатель передаёт все полученные точки разом, поэтому пропущенные
-- запуски восполняются из самого ответа EIA, а не остаются дырой в истории.
-- Повтор того же наблюдения идемпотентен (snapshot_key), более поздняя цена
-- того же дня побеждает, более ранняя — не затирает новую.
CREATE FUNCTION public.record_eia_brent_series(p_rows jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
 r jsonb;
 d date;
 v numeric;
 n integer := 0;
BEGIN
 IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
   RAISE EXCEPTION 'Invalid EIA Brent series payload';
 END IF;
 IF jsonb_array_length(p_rows) > 400 THEN
   RAISE EXCEPTION 'EIA Brent series payload too large';
 END IF;

 FOR r IN SELECT * FROM jsonb_array_elements(p_rows)
 LOOP
   IF jsonb_typeof(r) <> 'object' THEN RAISE EXCEPTION 'Invalid EIA Brent row'; END IF;
   d := (r->>'date')::date;
   v := (r->>'value')::numeric;
   IF d IS NULL OR v IS NULL OR v::text IN ('NaN','Infinity','-Infinity')
      OR v < 1 OR v > 1000
      OR d > (now() AT TIME ZONE 'UTC')::date
      OR d < (now() AT TIME ZONE 'UTC')::date - 730 THEN
     RAISE EXCEPTION 'Invalid EIA Brent observation: % / %', d, v;
   END IF;
   INSERT INTO public.asset_price_snapshots_v2 AS old
     (instrument_id,asset_key,observation_date,price_timestamp,snapshot_key,price,close,source_url,raw,updated_at)
   VALUES ('eia_brent_rbrte_d','brent-spot-eia',d,(d::text || 'T00:00:00Z')::timestamptz,
     'eia_brent_rbrte_d|'||d::text||'|',v,NULL,
     'https://api.eia.gov/v2/petroleum/pri/spt/data/',
     jsonb_build_object('series','RBRTE.D','frequency','daily',
       'attribution','Source: U.S. Energy Information Administration',
       'not_futures',true),now())
   ON CONFLICT (snapshot_key) DO UPDATE SET price=EXCLUDED.price,updated_at=EXCLUDED.updated_at,raw=EXCLUDED.raw
   WHERE old.price < EXCLUDED.price OR old.price IS NULL;
   n := n + 1;
 END LOOP;
 RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.record_eia_brent_series(jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_eia_brent_series(jsonb) TO service_role;

NOTIFY pgrst, 'reload schema';
