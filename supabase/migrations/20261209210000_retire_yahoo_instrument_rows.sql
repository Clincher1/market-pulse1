-- Выбывшие ряды Yahoo: снять «включён» и «первичный», оставить данные.
--
-- Что не так (замер 09.12.2026 по asset_instruments_v2 в Production):
--
--   brent_yahoo_bzf  (Brent, фьючерс NYMEX BZ=F)  -> is_primary = true, enabled = true
--   sp500_yahoo_gspc (S&P 500, индекс ^GSPC)      -> is_primary = true, enabled = true
--
-- при том, что источник `yahoo` в реестре оснований показа
-- (src/data/sourceLicenses.json) имеет status = blocked («You must not redistribute
-- information displayed on or provided by Yahoo Finance»), оба слота выбыли
-- 07.12.2026 (B3, issue #235), а строки cached_assets `brent`/`sp500` и состояние
-- источников yahoo/stooq удалила миграция 20261207170000_static_snapshot_eia_brent_spot.
--
-- Почему это не косметика. `is_primary` — это флаг «ряд, который видит человек»:
-- по нему selfcheck сверяет плитку с реестром (check asset_series_identity),
-- а evaluate-event-impacts-v2-shadow и write-forecasts-v2-shadow по нему считают
-- производные числа. То есть на 09.12.2026 из данных заблокированного источника
-- продолжали считаться доходности инструмента вокруг событий: в
-- event_price_impacts_v2 лежит 486 строк по этим двум рядам. Публично они не видны
-- только потому, что рядов нет в allowlist «Памяти рынка»
-- (market_memory_public_sources_v1): корректность держалась на одном предохранителе
-- вместо двух, и «блокировка» источника была записана в реестре, но не в базе.
--
-- Что делает миграция (ровно одно действие): снимает enabled и is_primary у двух
-- строк и дописывает причину в notes.
--
-- Чего миграция НЕ делает:
--   * не удаляет строки и не трогает историю — в asset_price_snapshots_v2 остаётся
--     276 наблюдений brent_yahoo_bzf и 274 sp500_yahoo_gspc: это данные, а не показ;
--   * не меняет CHECK-ограничения с ключами `Brent`/`sp500` и не переименовывает ключи;
--   * не меняет RPC export_static_snapshot_v2: он выбирает только ряд EIA и золото
--     (где i.id = 'eia_brent_rbrte_d' or i.asset_key = 'gold'), поэтому эти строки
--     и так не экспортируются;
--   * не трогает политики static_snapshot_*: они всё ещё называют два id, но
--     единственная публичная функция эти id не выбирает — сужение политик меняло бы
--     поверхность экспорта и делается отдельно, если понадобится.
--
-- Атомарность и повторный запуск: begin … commit; update идемпотентен, проверка
-- падает только при реальном расхождении. Инвариант
-- asset_instruments_one_primary_per_key (один включённый первичный ряд на asset_key)
-- не затрагивается: у ключей `Brent` и `sp500` включённых первичных не остаётся.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '120s';

update public.asset_instruments_v2
set enabled = false,
    is_primary = false,
    notes = btrim(coalesce(notes, '') || ' Выведен из показа 09.12.2026: источник Yahoo Finance '
      || 'в реестре оснований показа имеет status = blocked, слот выбыл 07.12.2026 (B3, issue #235). '
      || 'Строка оставлена как история данных: наблюдения не удаляются, но ряд не считается '
      || 'первичным и не участвует в расчётах производных показателей.'),
    updated_at = now()
where id = 'brent_yahoo_bzf'
  and (enabled or is_primary);

update public.asset_instruments_v2
set enabled = false,
    is_primary = false,
    notes = btrim(coalesce(notes, '') || ' Выведен из показа 09.12.2026: источник Yahoo Finance '
      || 'в реестре оснований показа имеет status = blocked, у владельца индекса нет разрешения '
      || 'на публичное отображение, слот выбыл 07.12.2026 (issue #235). Строка оставлена как '
      || 'история данных: наблюдения не удаляются, но ряд не считается первичным и не участвует '
      || 'в расчётах производных показателей.'),
    updated_at = now()
where id = 'sp500_yahoo_gspc'
  and (enabled or is_primary);

-- Падать, а не молчать: строки должны остаться (это данные), но перестать быть показом.
do $verify_retired_yahoo_rows$
declare
  still_shown integer;
  kept integer;
begin
  select count(*) into still_shown
  from public.asset_instruments_v2
  where id in ('brent_yahoo_bzf', 'sp500_yahoo_gspc')
    and (enabled or is_primary);

  if still_shown > 0 then
    raise exception 'выбывшие ряды Yahoo всё ещё включены или первичны: % строк', still_shown;
  end if;

  select count(*) into kept
  from public.asset_instruments_v2
  where id in ('brent_yahoo_bzf', 'sp500_yahoo_gspc');

  if kept <> 2 then
    raise exception 'строки истории удалены: ожидалось 2, найдено %', kept;
  end if;
end
$verify_retired_yahoo_rows$;

notify pgrst, 'reload schema';

commit;
