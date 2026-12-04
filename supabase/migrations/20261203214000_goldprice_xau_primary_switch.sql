-- Этап переключения основного ряда золота (docs/DATA-CONTRACT.md §4.3).
-- Условия и их проверка — строго по §4.3. Фактически в Production проверены:
-- smoke test GoldPrice.dev с Production-ключом (HTTP 200, computed_at проходит
-- валидацию), накопление истории (закрытые дневные бары /v1/bars + дневные
-- наблюдения). НЕ проверялись (NOT VERIFIED): внешние оценки market-memory-v2
-- (идут за is_primary, но в этом PR не проверялись), фактический selfcheck с
-- переключённым реестром. Паспортная часть Market Memory переводится на новый
-- ряд кодом этого же PR (docs §4.4); selfcheck сверяет primary с контрактом.
-- Код этого же PR переводит historyInstrumentId на новый ряд.
--
-- Старый ряд gold_api_xau_observed_daily остаётся enabled=true как архив и
-- путь отката: строки не удаляются и не переписываются. Миграция идемпотентна.
--
-- Порядок операций задан частичным уникальным индексом Production
-- asset_instruments_one_primary_per_key
-- (UNIQUE (lower(asset_key)) WHERE (is_primary AND enabled)): сначала
-- снимается primary со старого ряда gold-api, затем primary назначается новому
-- ряду GoldPrice.dev. Обратный порядок (назначить, затем снять) оставляет на
-- мгновение два primary-enabled ряда одного asset_key и падает ошибкой 23505
-- (duplicate key value violates unique constraint). Обе операции выполняются
-- атомарно в одной транзакции: любой отказ проверок откатывает всё без
-- частичного изменения состояния.
--
-- Страж истории: переключение само отказывается работать, если новый ряд
-- ещё не накоплен («не переключай primary, если история неполная»).
-- Считаются РАЗЛИЧНЫЕ даты наблюдений, а не строки. В Production частичный
-- уникальный индекс asset_price_snapshots_v2_daily_unique
-- (UNIQUE (instrument_id, observation_date) WHERE observation_date IS NOT NULL)
-- уже исключает дубли дат от штатных писателей (RPC и backfill), так что
-- DISTINCT-подсчёт — защита в глубину на случай схем без этого индекса.
-- Порог — не менее 10 различных дат (число не менялось; в Production на
-- 04.12.2026 — 22 торговые даты). Непрерывность календарных суток сознательно
-- не требуется: рыночные календари содержат выходные.
BEGIN;

DO $$ BEGIN
  IF (SELECT count(*) FROM public.asset_instruments_v2
      WHERE id = 'gold_goldprice_xau_spot_daily' AND enabled) <> 1 THEN
    RAISE EXCEPTION 'goldprice series is missing or disabled; switchover aborted';
  END IF;
  IF (SELECT count(DISTINCT observation_date) FROM public.asset_price_snapshots_v2
      WHERE instrument_id = 'gold_goldprice_xau_spot_daily') < 10 THEN
    RAISE EXCEPTION 'goldprice history is too short (need >= 10 distinct dates); switchover aborted';
  END IF;
END $$;

-- Снять primary со старого ряда РАНЬШЕ, чем назначить новый: иначе индекс
-- asset_instruments_one_primary_per_key отклонит промежуточное состояние.
UPDATE public.asset_instruments_v2
SET is_primary = false, updated_at = now()
WHERE id = 'gold_api_xau_observed_daily';

UPDATE public.asset_instruments_v2
SET is_primary = true, updated_at = now()
WHERE id = 'gold_goldprice_xau_spot_daily';

-- Инвариант после переключения: ровно один primary на 'gold', и это новый ряд.
DO $$ BEGIN
  IF (SELECT count(*) FROM public.asset_instruments_v2
      WHERE asset_key = 'gold' AND is_primary AND enabled) <> 1 THEN
    RAISE EXCEPTION 'gold must have exactly one enabled primary instrument';
  END IF;
  IF (SELECT is_primary FROM public.asset_instruments_v2
      WHERE id = 'gold_goldprice_xau_spot_daily') IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'goldprice series must be primary after switchover';
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;
