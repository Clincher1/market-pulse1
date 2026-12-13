-- Денежная политика: ключевые ставки центробанков из BIS WS_CBPOL.
--
-- BIS публикует ставки 40+ экономик одним набором; условия использования —
-- https://data.bis.org/help/legal: воспроизведение разрешено при указании BIS
-- как источника и без намёка на аффилиацию. Отсюда обязательные поля
-- `attribution` и `source_label` в обеих таблицах: подпись не собирается на
-- фронте, она приезжает вместе с числом.
--
-- Две таблицы, роли разные:
--   policy_rates_v2    — история наблюдений (служебная, анониму не читается);
--   policy_rates_cache — то, что видит сайт: одно текущее значение на экономику,
--                        с датой вступления в силу и изменением в п.п.
--
-- Российская ставка здесь намеренно отсутствует: она уже показана в блоке
-- «Россия» и берётся у Банка России напрямую. Второй ряд того же показателя
-- из BIS мог бы разойтись с первым, а два разных числа «ключевой ставки» на
-- одном сайте — это дезинформация, а не полнота.
--
-- Миграция только добавляет: существующие таблицы, ограничения и права не
-- меняются.

CREATE TABLE IF NOT EXISTS public.policy_rates_v2 (
  id bigserial PRIMARY KEY,
  area_code text NOT NULL,
  observation_date date NOT NULL,
  rate_pct numeric(7,4) NOT NULL,
  unit text NOT NULL DEFAULT 'percent_per_year',
  source_url text NOT NULL,
  attribution text NOT NULL DEFAULT 'Source: BIS',
  snapshot_key text NOT NULL UNIQUE,
  raw jsonb,
  retrieved_at timestamptz NOT NULL DEFAULT now(),
  first_retrieved_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT policy_rates_v2_area_check CHECK (area_code = ANY (ARRAY['US','XM','GB','JP','CN','CH'])),
  CONSTRAINT policy_rates_v2_rate_range CHECK (rate_pct >= -10 AND rate_pct <= 100),
  CONSTRAINT policy_rates_v2_unit_check CHECK (unit = 'percent_per_year')
);

COMMENT ON TABLE public.policy_rates_v2 IS
  'BIS WS_CBPOL, дневные наблюдения ключевых ставок. История; сайт читает policy_rates_cache.';

CREATE INDEX IF NOT EXISTS policy_rates_v2_area_date_idx
  ON public.policy_rates_v2 (area_code, observation_date DESC);

CREATE TABLE IF NOT EXISTS public.policy_rates_cache (
  area_code text PRIMARY KEY,
  area_name text NOT NULL,
  bank text NOT NULL,
  instrument text NOT NULL,
  rate_pct numeric(7,4) NOT NULL,
  effective_date date NOT NULL,
  observed_date date NOT NULL,
  previous_rate_pct numeric(7,4),
  change_pp numeric(7,4),
  steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  source_url text NOT NULL,
  source_label text NOT NULL,
  attribution text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT policy_rates_cache_area_check CHECK (area_code = ANY (ARRAY['US','XM','GB','JP','CN','CH'])),
  CONSTRAINT policy_rates_cache_rate_range CHECK (rate_pct >= -10 AND rate_pct <= 100)
);

COMMENT ON TABLE public.policy_rates_cache IS
  'Текущая ключевая ставка каждой экономики по BIS: значение, дата вступления в силу, изменение в п.п. Публичное чтение.';

ALTER TABLE public.policy_rates_v2 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_rates_cache ENABLE ROW LEVEL SECURITY;

-- История — служебная. Отдельной политики для anon нет: читает только
-- сервисная роль, которая обходит RLS.
DROP POLICY IF EXISTS "policy_rates_v2_service_only" ON public.policy_rates_v2;
REVOKE ALL ON TABLE public.policy_rates_v2 FROM anon, authenticated;

-- Кэш читается публично, как cached_assets: это те же публичные данные,
-- только с подписью источника внутри строки.
DROP POLICY IF EXISTS "Allow public read access" ON public.policy_rates_cache;
CREATE POLICY "Allow public read access" ON public.policy_rates_cache
  FOR SELECT USING (true);

GRANT SELECT ON TABLE public.policy_rates_cache TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
