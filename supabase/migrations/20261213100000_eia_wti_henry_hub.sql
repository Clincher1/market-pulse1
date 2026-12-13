-- Энергия кроме нефти Brent: WTI Cushing (RWTC.D) и Henry Hub (RNGWHHD.D).
--
-- Источник тот же, что у слота 37 — U.S. Energy Information Administration:
-- public domain, обязательное условие публичного показа — видимая атрибуция
-- «Source: U.S. Energy Information Administration». Нового разрешения не
-- появляется, появляется второй сорт нефти и газ.
--
-- Почему свои ключи. WTI — другой рынок (Кушинг), Henry Hub — другая единица
-- (USD за MMBtu). Общий ключ с Brent или с «нефтяной корзиной» позволил бы
-- одному ряду молча подменить другой; поэтому у каждого ряда свой `asset_key`
-- и свой `instrument_id`, и ни один из них не смешивается с Brent `RBRTE.D`
-- и не пересчитывается в баррель нефтяного эквивалента.
--
-- Миграция только добавляет: существующие ряды, ограничения прочих ключей и
-- права ролей на чужие объекты не меняются. Прошлая история не переписывается.

ALTER TABLE public.asset_instruments_v2
 DROP CONSTRAINT asset_instruments_v2_asset_key_check,
 ADD CONSTRAINT asset_instruments_v2_asset_key_check
 CHECK (asset_key = ANY (ARRAY['sp500','btc','Brent','gold','eurusd','silver','platinum','palladium','brent-spot-eia','eurgbp','eurjpy','wti-cushing-eia','henry-hub-eia']));

ALTER TABLE public.asset_price_snapshots_v2
 DROP CONSTRAINT asset_price_snapshots_v2_asset_key_check,
 ADD CONSTRAINT asset_price_snapshots_v2_asset_key_check
 CHECK (asset_key = ANY (ARRAY['sp500','btc','Brent','gold','eurusd','silver','platinum','palladium','brent-spot-eia','eurgbp','eurjpy','wti-cushing-eia','henry-hub-eia']));

INSERT INTO public.asset_instruments_v2
 (id,asset_key,provider,provider_symbol,display_name,instrument_type,currency,unit,frequency,is_primary,enabled,notes)
VALUES
 ('eia_wti_rwtc_d','wti-cushing-eia','eia','RWTC.D',
  'WTI Cushing Spot Price FOB, daily (U.S. EIA)',
  'commodity_spot','USD','usd_per_barrel','daily',true,true,
  'Public domain series of the U.S. Energy Information Administration. Daily spot price of West Texas Intermediate at Cushing, USD per barrel. Not the NYMEX CL futures contract and never spliced with the Brent spot series RBRTE.D: a different market with its own observation date. Attribution "Source: U.S. Energy Information Administration" is required for any public display.'),
 ('eia_henry_hub_rngwhhd_d','henry-hub-eia','eia','RNGWHHD.D',
  'Henry Hub Natural Gas Spot Price, daily (U.S. EIA)',
  'commodity_spot','USD','usd_per_mmbtu','daily',true,true,
  'Public domain series of the U.S. Energy Information Administration. Daily natural gas spot price at Henry Hub in USD per MMBtu — a unit of gas, not a barrel of oil. No conversion into barrels of oil equivalent is stored. The publisher releases the series in weekly batches, so the observation date lags further behind than in oil series. Attribution "Source: U.S. Energy Information Administration" is required for any public display.')
ON CONFLICT (id) DO NOTHING;

DO $$
BEGIN
 IF NOT EXISTS (
   SELECT 1 FROM public.asset_instruments_v2
   WHERE id='eia_wti_rwtc_d' AND asset_key='wti-cushing-eia'
     AND provider='eia' AND provider_symbol='RWTC.D'
     AND unit='usd_per_barrel' AND frequency='daily' AND enabled=true
 ) THEN
   RAISE EXCEPTION 'EIA WTI instrument registration conflicts with an existing row';
 END IF;
 IF NOT EXISTS (
   SELECT 1 FROM public.asset_instruments_v2
   WHERE id='eia_henry_hub_rngwhhd_d' AND asset_key='henry-hub-eia'
     AND provider='eia' AND provider_symbol='RNGWHHD.D'
     AND unit='usd_per_mmbtu' AND frequency='daily' AND enabled=true
 ) THEN
   RAISE EXCEPTION 'EIA Henry Hub instrument registration conflicts with an existing row';
 END IF;
END $$;

-- Запись истории нефтегазовых рядов EIA. Серия называет, что за ряд: чужую
-- серию функция не принимает, поэтому писатель не может записать цену газа
-- под ключом нефти или наоборот. Правдоподобный диапазон проверяется здесь
-- же: ряд с ценой вне диапазона — отказ, а не «данные».
CREATE FUNCTION public.record_eia_energy_series(p_series text, p_rows jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
 r jsonb;
 d date;
 v numeric;
 n integer := 0;
 instrument text;
 asset_key text;
 source_url text;
 min_value numeric;
 max_value numeric;
 series_label text;
BEGIN
 CASE p_series
   WHEN 'RWTC.D' THEN
     instrument := 'eia_wti_rwtc_d'; asset_key := 'wti-cushing-eia';
     source_url := 'https://api.eia.gov/v2/petroleum/pri/spt/data/';
     min_value := 1; max_value := 1000;
     series_label := 'RWTC.D';
   WHEN 'RNGWHHD.D' THEN
     instrument := 'eia_henry_hub_rngwhhd_d'; asset_key := 'henry-hub-eia';
     source_url := 'https://api.eia.gov/v2/natural-gas/pri/fut/data/';
     min_value := 0.1; max_value := 200;
     series_label := 'RNGWHHD.D';
   ELSE
     RAISE EXCEPTION 'Unknown EIA energy series: %', p_series;
 END CASE;

 IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
   RAISE EXCEPTION 'Invalid EIA energy series payload';
 END IF;
 IF jsonb_array_length(p_rows) > 400 THEN
   RAISE EXCEPTION 'EIA energy series payload too large';
 END IF;

 FOR r IN SELECT * FROM jsonb_array_elements(p_rows)
 LOOP
   IF jsonb_typeof(r) <> 'object' THEN RAISE EXCEPTION 'Invalid EIA energy row'; END IF;
   d := (r->>'date')::date;
   v := (r->>'value')::numeric;
   IF d IS NULL OR v IS NULL OR v::text IN ('NaN','Infinity','-Infinity')
      OR v < min_value OR v > max_value
      OR d > (now() AT TIME ZONE 'UTC')::date
      OR d < (now() AT TIME ZONE 'UTC')::date - 730 THEN
     RAISE EXCEPTION 'Invalid EIA energy observation (%): % / %', p_series, d, v;
   END IF;
   INSERT INTO public.asset_price_snapshots_v2 AS old
     (instrument_id,asset_key,observation_date,price_timestamp,snapshot_key,price,close,source_url,raw,updated_at)
   VALUES (instrument,asset_key,d,(d::text || 'T00:00:00Z')::timestamptz,
     instrument||'|'||d::text||'|',v,NULL,
     source_url,
     jsonb_build_object('series',series_label,'frequency','daily',
       'attribution','Source: U.S. Energy Information Administration',
       'not_futures',true),now())
   ON CONFLICT (snapshot_key) DO UPDATE SET price=EXCLUDED.price,updated_at=EXCLUDED.updated_at,raw=EXCLUDED.raw
   WHERE old.price < EXCLUDED.price OR old.price IS NULL;
   n := n + 1;
 END LOOP;
 RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.record_eia_energy_series(text, jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_eia_energy_series(text, jsonb) TO service_role;

NOTIFY pgrst, 'reload schema';
