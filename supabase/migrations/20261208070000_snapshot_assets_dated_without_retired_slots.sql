-- Утренний снимок перестал писаться 06.12.2026: CHECK-констрейнт
-- `daily_snapshots_new_assets_dated` (миграция 20261120160856) требовал ровно
-- пять рядов с id usd-eur, sp500, brent, gold, btc. Из этих пяти два выбыли
-- 12.2026 (S&P 500 и фьючерс Brent BZ=F — у источников нет права публичного
-- показа), а Brent теперь представлен спотом EIA. Функция отдаёт четыре ряда,
-- Postgres отвечает 23514, `snapshot-morning` — 500, а pg_cron рапортует
-- succeeded, потому что считает успехом сам `net.http_post`.
--
-- Здесь снимается только привязка к выбывшим именам. Проверка датированности
-- остаётся прежней: у каждого ряда положительная последняя точка, дата
-- наблюдения в формате YYYY-MM-DD и не позже даты котировки, цена непустая,
-- id не повторяются. Дополнительно закрепляется то, ради чего список и был
-- нужен: снимок без доллара, золота, биткоина и нефти не публикуется. Какой
-- именно ряд представляет нефть — фьючерс или спот — констрейнт больше не
-- решает: это дело писателя, а не базы.
--
-- Констрейнт остаётся NOT VALID: старые строки архива не перепроверяются и не
-- переписываются.

CREATE OR REPLACE FUNCTION public.daily_snapshot_assets_are_dated(payload jsonb)
RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp SET timezone = 'UTC' AS $$
DECLARE
  item jsonb;
  date_text text;
  quote_day date;
BEGIN
  IF payload IS NULL OR jsonb_typeof(payload) <> 'array' THEN RETURN false; END IF;
  IF jsonb_array_length(payload) = 0 THEN RETURN false; END IF;

  -- Один ряд — одно имя. Два «gold» в одном снимке означают две разные цены
  -- под одним заголовком, и паспорт дня выберет ту, что попадётся первой.
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(payload) a WHERE coalesce(a->>'id', '') = ''
  ) THEN RETURN false; END IF;
  IF (
    SELECT count(DISTINCT a->>'id') FROM jsonb_array_elements(payload) a
  ) <> jsonb_array_length(payload) THEN RETURN false; END IF;

  -- Ядро снимка: без этих четырёх величин утренняя сводка бессмысленна.
  -- Имена — продуктовые: смена источника внутри ряда их не меняет.
  IF NOT (payload @> '[{"id":"usd-eur"}]'::jsonb
      AND payload @> '[{"id":"gold"}]'::jsonb
      AND payload @> '[{"id":"btc"}]'::jsonb
      AND (payload @> '[{"id":"brent"}]'::jsonb
        OR payload @> '[{"id":"brent-spot-eia"}]'::jsonb)) THEN
    RETURN false;
  END IF;

  FOR item IN SELECT value FROM jsonb_array_elements(payload) LOOP
    IF jsonb_typeof(item->'last') IS DISTINCT FROM 'number'
       OR (item->>'last')::numeric <= 0
       OR jsonb_typeof(item->'last_date') IS DISTINCT FROM 'string'
       OR jsonb_typeof(item->'as_of') IS DISTINCT FROM 'string'
       OR coalesce(item->>'price', '') = '' THEN RETURN false; END IF;
    date_text := item->>'last_date';
    IF date_text !~ '^\d{4}-\d{2}-\d{2}$'
       OR to_char(date_text::date, 'YYYY-MM-DD') <> date_text THEN RETURN false; END IF;
    quote_day := ((item->>'as_of')::timestamptz AT TIME ZONE 'UTC')::date;
    IF date_text::date > quote_day THEN RETURN false; END IF;
  END LOOP;

  RETURN true;
EXCEPTION WHEN OTHERS THEN RETURN false;
END;
$$;

-- Права не пересоздаются вместе с телом функции, но повторяем их явно: тело
-- заменено, а вызов должен остаться только у service_role.
REVOKE ALL ON FUNCTION public.daily_snapshot_assets_are_dated(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.daily_snapshot_assets_are_dated(jsonb) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.daily_snapshot_assets_are_dated(jsonb) TO service_role;

COMMENT ON CONSTRAINT daily_snapshots_new_assets_dated ON public.daily_snapshots IS
  'Новая строка снимка публикуется, только если каждый ряд датирован и ядро (usd-eur, gold, btc, brent/brent-spot-eia) на месте. Привязки к выбывшим источникам нет с 12.2026.';
