-- Откат миграции 20261209090000_market_memory_public_v2.
--
-- Что делает: удаляет четыре публичных представления контракта
-- market_memory_public_v2, allowlist публикуемых рядов
-- (market_memory_public_sources_v1), отображение source_id → provider
-- (market_memory_public_source_providers_v1) и адресный уникальный ключ
-- asset_instruments_v2_id_provider_key, возвращая схему к состоянию до миграции.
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
-- Он удаляется первым: на отображение источник → провайдер ссылаются его
-- составные ключи.
drop table if exists public.market_memory_public_sources_v1;

-- Уникальный ключ (id, provider) добавлялся только как адрес составного ключа
-- из allowlist; без allowlist он не нужен. Сами строки инструментов не
-- затрагиваются — удаляется ограничение, а не данные.
alter table public.asset_instruments_v2
  drop constraint if exists asset_instruments_v2_id_provider_key;

drop table if exists public.market_memory_public_source_providers_v1;

notify pgrst, 'reload schema';

-- Postflight-проверка отката (только чтение). Ожидаемый результат: 0 строк.
-- select viewname
--   from pg_views
--  where schemaname = 'public'
--    and viewname like 'market_memory_%\_v2';
--
-- Ожидаемый результат: ни одной строки — отображение источник → провайдер
-- и адресный уникальный ключ тоже удалены.
-- select to_regclass('public.market_memory_public_source_providers_v1') as must_be_null,
--        (select count(*) from pg_constraint
--          where conname = 'asset_instruments_v2_id_provider_key') as must_be_zero;
--
-- Ожидаемый результат: нижележащие таблицы и их данные на месте.
-- select (select count(*) from public.asset_price_snapshots_v2) as snapshots,
--        (select count(*) from public.asset_instruments_v2)   as instruments,
--        (select count(*) from public.asset_price_revisions_v1) as revisions;
