// Денежная политика: ключевые ставки центробанков из BIS WS_CBPOL.
//
// Что делает функция. Раз в несколько часов забирает дневной ряд ставок шести
// экономик, пишет наблюдения в историю (policy_rates_v2) и обновляет то, что
// читает сайт (policy_rates_cache): ставку, дату вступления в силу, изменение
// в процентных пунктах и шаги истории.
//
// Почему отдельная функция, а не писатель котировок. Ставка — не цена: у неё
// другая единица (процент), другой источник правдоподобия (от отрицательных до
// трёхзначных), и она меняется решением, а не сделкой. Смешивать её с
// `cached_assets` значило бы поставить «14 %» в тот же ряд, где лежит
// «$84,21», и однажды посчитать по ним общий процент изменения.
//
// Права. BIS разрешает воспроизведение при указании источника и без намёка на
// аффилиацию (https://data.bis.org/help/legal). Подпись «Source: BIS» пишется
// в каждую строку кэша здесь, а не собирается на фронте.

import { serveWithErrorReporting } from "../_shared/observability.ts";
import {
  BIS_ATTRIBUTION,
  BIS_CBPOL_AREAS,
  BIS_CBPOL_TOPIC_URL,
  bisRequestUrl,
  parseCbpol,
  summarisePolicyRate,
} from "../_shared/bis-cbpol.mjs";

const SUPABASE_URL = "https://hekzplfftannlzwvgwwm.supabase.co";
const USER_AGENT = "MarketPulseBot/0.4 (+https://market-pulse1-eta.vercel.app; BIS WS_CBPOL)";
/**
 * Окно запроса — пять лет. Ставки меняются редко: у Китая и Швейцарии
 * последнее решение было за пределами года, и при коротком окне первая точка
 * ряда выдавалась за дату решения. Пять лет покрывают даже такие паузы, а
 * лишние наблюдения стоят дёшево: строки истории дедуплицируются по
 * `snapshot_key`.
 */
const LOOKBACK_DAYS = 1825;
/** Не чаще раза в 5 часов: BIS выпускает день раз в сутки, чаще — трата без пользы. */
const COOLDOWN_HOURS = 5;
const SOURCE_LABEL = "BIS · WS_CBPOL";

function serviceKey(): string {
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SERVICE_KEY");
  if (!key) throw new Error("Missing SUPABASE_SERVICE_ROLE_KEY secret");
  return key;
}

async function restJson(
  path: string,
  init: RequestInit = {},
): Promise<unknown> {
  const key = serviceKey();
  const headers = new Headers(init.headers);
  headers.set("apikey", key);
  headers.set("Authorization", `Bearer ${key}`);
  headers.set("Accept", "application/json");
  if (init.body) headers.set("Content-Type", "application/json");
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    signal: AbortSignal.timeout(30000),
    ...init,
    headers,
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`Supabase REST ${response.status}: ${text.slice(0, 900)}`);
  return text ? (JSON.parse(text) as unknown) : null;
}

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(30000),
    headers: { Accept: "application/json", "User-Agent": USER_AGENT },
  });
  const text = await response.text();
  if (!response.ok) {
    const retryAfter = response.headers.get("retry-after");
    throw new Error(`BIS HTTP ${response.status}: ${text.slice(0, 300)}${retryAfter ? ` retry-after=${retryAfter}` : ""}`);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`BIS: ответ не JSON (${text.slice(0, 120)})`);
  }
}

// Публичный адрес функции сам по себе ничего не открывает: писать может только
// вызов с сервисным ключом или с секретом крона. Иначе любой желающий мог бы
// дёргать BIS от нашего имени и портить кэш.
function isAuthorizedCron(req: Request): boolean {
  const auth = req.headers.get("Authorization") ?? "";
  const serviceRole = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SERVICE_KEY") ?? "";
  if (serviceRole && auth === `Bearer ${serviceRole}`) return true;
  const cronSecret = Deno.env.get("CRON_SECRET") ?? "";
  const provided = req.headers.get("x-cron-secret") ?? "";
  if (!cronSecret || !provided || provided.length !== cronSecret.length) return false;
  let diff = 0;
  for (let i = 0; i < cronSecret.length; i++) diff |= provided.charCodeAt(i) ^ cronSecret.charCodeAt(i);
  return diff === 0;
}

interface CacheRow {
  area_code: string;
  area_name: string;
  bank: string;
  instrument: string;
  rate_pct: number;
  effective_date: string;
  effective_date_exact: boolean;
  observed_date: string;
  previous_rate_pct: number | null;
  change_pp: number | null;
  steps: Array<{ date: string; value: number }>;
  source_url: string;
  source_label: string;
  attribution: string;
}

function isoDaysAgo(days: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

serveWithErrorReporting("update-policy-rates", async (request) => {
  if (!isAuthorizedCron(request)) {
    return Response.json({ success: false, error: "unauthorized" }, { status: 401 });
  }

  const updatedAt = new Date().toISOString();
  try {
    // Готовый кэш моложе пяти часов — не повод снова ходить в BIS.
    const existing = (await restJson(
      "policy_rates_cache?select=updated_at&order=updated_at.desc&limit=1",
    )) as Array<{ updated_at?: string }>;
    const lastWrite = existing?.[0]?.updated_at ? Date.parse(existing[0].updated_at) : null;
    if (lastWrite !== null && Number.isFinite(lastWrite) && Date.now() - lastWrite < COOLDOWN_HOURS * 3600_000) {
      return Response.json({
        success: true,
        skipped: true,
        reason: "policy_rates_cooldown",
        cooldown_hours: COOLDOWN_HOURS,
      });
    }

    const url = bisRequestUrl(isoDaysAgo(LOOKBACK_DAYS));
    const payload = await fetchJson(url);
    const areas = parseCbpol(payload);
    const today = updatedAt.slice(0, 10);

    const cacheRows: CacheRow[] = [];
    const historyRows: Array<Record<string, unknown>> = [];
    const missing: string[] = [];

    for (const meta of BIS_CBPOL_AREAS) {
      const area = areas.find((entry) => entry.code === meta.code);
      if (!area) {
        missing.push(meta.code);
        continue;
      }
      const summary = summarisePolicyRate(area.observations, { today });
      if (!summary) {
        missing.push(meta.code);
        continue;
      }
      for (const point of area.observations) {
        historyRows.push({
          area_code: meta.code,
          observation_date: point.date,
          rate_pct: point.value,
          unit: "percent_per_year",
          source_url: url,
          attribution: BIS_ATTRIBUTION,
          snapshot_key: `${meta.code}|${point.date}|`,
          raw: { series: "WS_CBPOL", frequency: "D", ref_area: meta.code },
        });
      }
      cacheRows.push({
        area_code: meta.code,
        area_name: meta.area,
        bank: meta.bank,
        instrument: meta.instrument,
        rate_pct: summary.ratePct,
        effective_date: summary.effectiveDate,
        effective_date_exact: summary.effectiveDateExact,
        observed_date: summary.observedDate,
        previous_rate_pct: summary.previousRatePct,
        change_pp: summary.changePp,
        steps: summary.steps,
        source_url: BIS_CBPOL_TOPIC_URL,
        source_label: SOURCE_LABEL,
        attribution: BIS_ATTRIBUTION,
      });
    }

    // Ни одной строки — это отказ источника или смена контракта, а не «сегодня
    // без изменений». Кэш в таком случае не трогаем вовсе: пустая таблица
    // выглядела бы как «ставок нет».
    if (!cacheRows.length) {
      return Response.json(
        {
          success: false,
          error: "BIS вернул данные, но ни одна экономика не разобрана",
          missing,
        },
        { status: 502 },
      );
    }

    // История пишется по одному наблюдению на дату: повтор идемпотентен по
    // snapshot_key, уточнение того же дня перезаписывает цену, а прошлые дни
    // не удаляются.
    for (let index = 0; index < historyRows.length; index += 200) {
      await restJson("policy_rates_v2?on_conflict=snapshot_key", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify(historyRows.slice(index, index + 200)),
      });
    }

    await restJson("policy_rates_cache?on_conflict=area_code", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(cacheRows.map((row) => ({ ...row, updated_at: updatedAt }))),
    });

    return Response.json({
      success: true,
      updated_at: updatedAt,
      areas: cacheRows.map((row) => ({
        area: row.area_code,
        rate_pct: row.rate_pct,
        effective_date: row.effective_date,
        effective_date_exact: row.effective_date_exact,
        change_pp: row.change_pp,
      })),
      history_rows: historyRows.length,
      missing,
      attribution: BIS_ATTRIBUTION,
      source: url.replace(/startPeriod=\d{4}-\d{2}-\d{2}/, "startPeriod=…"),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return Response.json({ success: false, error: message.slice(0, 700) }, { status: 502 });
  }
});
