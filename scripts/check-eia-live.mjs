#!/usr/bin/env node
// Живая проверка слота 37: дневной ряд спота Brent U.S. EIA (RBRTE.D).
//
// Зачем отдельный скрипт. Разбор ответа проверяется фикстурами
// (tests/eia.test.mjs), но фикстура не отвечает на два вопроса, от которых
// зависит контракт ряда: отвечает ли наш ключ, и насколько издатель отстаёт от
// даты наблюдения. Второе — вход для `maxAsOfAgeMinutes` контракта
// `brent-spot-eia`: пока порог свободный (десять суток), его нужно сузить по
// факту. Скрипт печатает ровно это.
//
// Ключ читается только из переменной окружения EIA_API_KEY и никуда не
// выводится: ни в консоль, ни в сообщения об ошибках (ответ EIA повторяет ключ
// в поле request — он тоже не печатается).
//
//   EIA_API_KEY=… node scripts/check-eia-live.mjs
//
// Выход: 0 — ряд получен и правдоподобен, 1 — отказ (ключ, маршрут, данные).

import { EIA_LABEL, EIA_SERIES_ID, fetchEiaPoints, latestEiaPoint } from '../supabase/functions/_shared/eia.ts';

const apiKey = process.env.EIA_API_KEY ?? '';

function dayLag(date, today) {
  return Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86_400_000);
}

async function main() {
  if (!apiKey) {
    console.error('EIA_API_KEY не задан: проверка невозможна, ключ не запрашивался.');
    return 1;
  }
  const fetchedAt = new Date().toISOString();
  let points;
  try {
    points = await fetchEiaPoints((url) => fetch(url).then((response) => response.json()), apiKey, fetchedAt);
  } catch (error) {
    console.error(`отказ: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  const latest = latestEiaPoint(points);
  const today = fetchedAt.slice(0, 10);
  console.log(`${EIA_LABEL}`);
  console.log(`серия: ${EIA_SERIES_ID}; точек в ответе: ${points.length}; первая: ${points[0].date}, последняя: ${latest.date}`);
  console.log(`последняя цена: ${latest.value} USD/баррель; отставание от сегодня: ${dayLag(latest.date, today)} дн.`);
  console.log('последние пять наблюдений:');
  for (const point of points.slice(-5)) console.log(`  ${point.date}  ${point.value}`);
  return 0;
}

process.exit(await main());
