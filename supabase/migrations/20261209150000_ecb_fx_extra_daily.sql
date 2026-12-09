-- ECB: ещё две валюты в публичном архиве — EUR/GBP и EUR/JPY.
--
-- Источник тот же, что у EUR/USD: официальный справочный курс ЕЦБ
-- (stats/eurofxref/eurofxref-hist.xml). В реестре оснований показа
-- `src/data/sourceLicenses.json` источник `ecb` имеет status = pass и
-- usage = primary, поэтому новые ряды публикуются тем же правилом, что и
-- `eurusd_ecb_daily`: allowlist + is_primary + enabled + registry_status = pass.
-- Никаких новых источников эта миграция не добавляет.
--
-- Направление пары задаёт только `unit`, как и в контракте v2:
--   gbp_per_eur — «GBP за 1 EUR», jpy_per_eur — «JPY за 1 EUR».
-- Значение ЕЦБ публикует именно в этой форме (единицы валюты за 1 EUR),
-- переворачивать его не нужно и нельзя.
--
-- Атомарность: begin … commit; повторный запуск безопасен (drop if exists +
-- add constraint, insert … on conflict do update).

begin;

-- Ограничение asset_key перечисляет допустимые ключи ряда. Новые ключи
-- добавляются явно: молча расширять список нельзя, иначе в архив попадёт
-- ряд, которого не ждёт ни классификатор событий, ни экран.
alter table public.asset_instruments_v2
  drop constraint if exists asset_instruments_v2_asset_key_check;
alter table public.asset_instruments_v2
  add constraint asset_instruments_v2_asset_key_check
  check (asset_key in ('sp500', 'btc', 'Brent', 'gold', 'eurusd',
                       'silver', 'platinum', 'palladium', 'brent-spot-eia',
                       'eurgbp', 'eurjpy'));

alter table public.asset_price_snapshots_v2
  drop constraint if exists asset_price_snapshots_v2_asset_key_check;
alter table public.asset_price_snapshots_v2
  add constraint asset_price_snapshots_v2_asset_key_check
  check (asset_key in ('sp500', 'btc', 'Brent', 'gold', 'eurusd',
                       'silver', 'platinum', 'palladium', 'brent-spot-eia',
                       'eurgbp', 'eurjpy'));

insert into public.asset_instruments_v2
  (id, asset_key, provider, provider_symbol, display_name, instrument_type,
   currency, unit, frequency, is_primary, enabled, notes)
values
  ('eurgbp_ecb_daily', 'eurgbp', 'ECB', 'GBP', 'EUR/GBP ECB daily reference',
   'fx_reference', 'GBP', 'gbp_per_eur', 'daily', true, true,
   'Официальный справочный курс ЕЦБ: GBP за 1 EUR. Публикуется раз в рабочий день около 16:00 CET.'),
  ('eurjpy_ecb_daily', 'eurjpy', 'ECB', 'JPY', 'EUR/JPY ECB daily reference',
   'fx_reference', 'JPY', 'jpy_per_eur', 'daily', true, true,
   'Официальный справочный курс ЕЦБ: JPY за 1 EUR. Публикуется раз в рабочий день около 16:00 CET.')
on conflict (id) do update set
  asset_key = excluded.asset_key,
  provider = excluded.provider,
  provider_symbol = excluded.provider_symbol,
  display_name = excluded.display_name,
  instrument_type = excluded.instrument_type,
  currency = excluded.currency,
  unit = excluded.unit,
  frequency = excluded.frequency,
  is_primary = excluded.is_primary,
  enabled = excluded.enabled,
  notes = excluded.notes;

insert into public.market_memory_public_sources_v1
  (instrument_id, source_id, provider, registry_status, approved_on, basis)
values
  ('eurgbp_ecb_daily', 'ecb', 'ECB', 'pass', date '2026-12-09',
   'Реестр src/data/sourceLicenses.json: ecb — status=pass, usage=primary, basis=public-text; ряд — официальный справочный курс ЕЦБ, не сверочный; провайдер ряда в asset_instruments_v2 — ECB'),
  ('eurjpy_ecb_daily', 'ecb', 'ECB', 'pass', date '2026-12-09',
   'Реестр src/data/sourceLicenses.json: ecb — status=pass, usage=primary, basis=public-text; ряд — официальный справочный курс ЕЦБ, не сверочный; провайдер ряда в asset_instruments_v2 — ECB')
on conflict (instrument_id) do update set
  source_id = excluded.source_id,
  provider = excluded.provider,
  registry_status = excluded.registry_status,
  approved_on = excluded.approved_on,
  basis = excluded.basis;

comment on table public.market_memory_public_sources_v1 is
  'Market Memory v2: allowlist публикуемых рядов. Строка есть — ряд публикуется (при is_primary), строки нет — ряд остаётся внутренним. registry_status фиксирует статус источника в реестре на момент одобрения и может быть только pass. provider связывает строку с провайдером ряда и с отображением source_id → provider (market_memory_public_source_providers_v1).';

comment on column public.asset_instruments_v2.unit is
  'Единица ряда. Направление валютной пары задаёт только она: usd_per_eur — «USD за 1 EUR», gbp_per_eur — «GBP за 1 EUR», jpy_per_eur — «JPY за 1 EUR». Значение ЕЦБ хранится как опубликовано.';

notify pgrst, 'reload schema';

commit;
