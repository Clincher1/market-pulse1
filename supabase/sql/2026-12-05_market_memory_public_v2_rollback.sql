-- Откат миграции 20261205190000_market_memory_public_v2.
--
-- Что делает: удаляет четыре публичных представления контракта
-- market_memory_public_v2 и allowlist публикуемых рядов
-- (market_memory_public_sources_v1), возвращая схему к состоянию до миграции.
--
-- Чего НЕ делает: не трогает asset_price_snapshots_v2, asset_instruments_v2,
-- asset_price_revisions_v1 и не удаляет ни одного наблюдения — история
-- остаётся в базе. Не меняет RLS, grants и cron нижележащих таблиц.
--
-- Порядок важен: три представления зависят от market_memory_observations_v2,
-- поэтому сначала снимаем зависимости (без CASCADE, чтобы случайно не задеть
-- чужие объекты), затем удаляем базовое представление.
--
-- Применять только по решению владельца. Production-применение — отдельная
-- задача с отдельным разрешением.

drop view if exists public.market_memory_summary_v2;
drop view if exists public.market_memory_returns_v2;
drop view if exists public.market_memory_instruments_v2;
drop view if exists public.market_memory_observations_v2;

-- Allowlist — тоже объект миграции: без него схема не совпадает с состоянием до неё.
drop table if exists public.market_memory_public_sources_v1;

notify pgrst, 'reload schema';

-- Postflight-проверка отката (только чтение). Ожидаемый результат: 0 строк.
-- select viewname
--   from pg_views
--  where schemaname = 'public'
--    and viewname like 'market_memory_%\_v2';
--
-- Ожидаемый результат: нижележащие таблицы и их данные на месте.
-- select (select count(*) from public.asset_price_snapshots_v2) as snapshots,
--        (select count(*) from public.asset_instruments_v2)   as instruments,
--        (select count(*) from public.asset_price_revisions_v1) as revisions;
