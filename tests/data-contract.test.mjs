/**
 * Контракт данных проверяется как код, а не как обещание в документе.
 *
 * Эти тесты — сторожевые: они падают не тогда, когда данные испортились, а
 * тогда, когда испортилось соглашение о данных. Именно так выглядели все
 * прошлые дефекты: числа были верные, а смысл поля менялся по дороге.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  ASSET_CONTRACTS,
  asOfAgeMinutes,
  asOfMeaning,
  contractFor,
  freshnessVerdict,
  isTradingOpen,
  labelMatchesContract,
  quoteLagVerdict,
} from '../supabase/functions/_shared/data-contract.ts';

const DAY = 24 * 60;

test('контракт: одиннадцать опубликованных рядов, ключи уникальны; выбывшие S&P 500 и фьючерс BZ=F не описаны', () => {
  const ids = ASSET_CONTRACTS.map((contract) => contract.id);
  assert.equal(new Set(ids).size, ids.length);
  // Одиннадцать: слот 37 — спот Brent от U.S. EIA — остался единственным Brent,
  // валютные пары ЕЦБ EUR/JPY (38) и EUR/GBP (39), энергия EIA WTI Cushing (40)
  // и Henry Hub (41).
  assert.deepEqual(ids.sort(),
    ['brent-spot-eia', 'btc', 'eur-gbp', 'eur-jpy', 'gold', 'henry-hub-eia', 'palladium',
      'platinum', 'silver', 'usd-eur', 'wti-cushing-eia']);
  // S&P 500 (слот 2) и фьючерс BZ=F (слот 1) убраны 12.2026: у владельцев
  // данных (Yahoo Finance) нет разрешения на публичное отображение, законной
  // замены фьючерсу нет. Контракта нет — писатель не запрашивает.
  assert.equal(contractFor('sp500'), null);
  assert.equal(contractFor('brent'), null);
});

test('контракт: подписи различают инструменты, а не повторяют сорт', () => {
  // Brent на сайте — спот EIA, а не фьючерс NYMEX и не USO. Подпись обязана
  // это говорить: 01.11.2026 ряд уже один раз переехал на другой инструмент,
  // оставшись под прежним словом «Brent».
  assert.equal(contractFor('brent-spot-eia')?.label, 'Brent, спот (EIA)');
  const labels = ASSET_CONTRACTS.map((contract) => contract.label);
  assert.equal(new Set(labels).size, labels.length);
});

test('контракт: у каждого ряда есть адрес, смысл даты и обоснование порога', () => {
  for (const contract of ASSET_CONTRACTS) {
    assert.match(contract.endpoint, /^https:\/\//, `${contract.id}: адрес не задан`);
    assert.ok(contract.rationale.length > 30, `${contract.id}: порог без обоснования`);
    assert.ok(contract.cadenceMinutes > 0, `${contract.id}: каденция не задана`);
    // Допустимый возраст не может быть меньше каденции: иначе проверка
    // красная по построению, между двумя законными обновлениями.
    assert.ok(
      contract.maxAsOfAgeMinutes >= contract.cadenceMinutes,
      `${contract.id}: допустимый возраст меньше каденции`,
    );
    // Смысл даты не может быть выдуман: это закрытый список из четырёх.
    assert.ok(
      ['quote', 'close-date', 'candle-open', 'official-rate'].includes(contract.asOfKind),
      `${contract.id}: неизвестный смысл as_of`,
    );
  }
});

test('контракт: официальный интерфейс назван официальным, остальное — честно', () => {
  // Полностью официальных бесплатных интерфейсов на фьючерс Brent нет: NYMEX
  // лицензирует данные, поэтому ряд BZ=F (Yahoo, undocumented-api) с сайта
  // убран 12.2026. Спот Brent — государственный ряд U.S. EIA (public domain).
  assert.equal(contractFor('usd-eur')?.tier, 'first-party');
  assert.equal(contractFor('btc')?.tier, 'first-party');
  assert.equal(contractFor('brent-spot-eia')?.tier, 'first-party');
  for (const contract of ASSET_CONTRACTS) {
    // Yahoo Finance и Stooq — заблокированные источники (реестр лицензий,
    // issue #235): их адресов не должно быть ни в одном контракте.
    assert.doesNotMatch(contract.endpoint, /yahoo|stooq/i, `${contract.id}: заблокированный источник`);
    if (contract.tier === 'first-party') {
      assert.ok(
        !/yahoo/i.test(contract.endpoint),
        `${contract.id}: Yahoo не может быть первичным источником`,
      );
    }
  }
});

test('контракт: у каждого смысла даты есть человеческая подпись', () => {
  assert.equal(asOfMeaning('quote'), 'момент котировки');
  assert.equal(asOfMeaning('close-date'), 'дата закрытия');
  assert.equal(asOfMeaning('candle-open'), 'начало суточной свечи');
  assert.equal(asOfMeaning('official-rate'), 'дата официального курса');
});

test('возраст наблюдения: нет даты — нет возраста, а не «ноль»', () => {
  const now = new Date('2026-11-11T07:00:00Z');
  assert.equal(asOfAgeMinutes(null, now), null);
  assert.equal(asOfAgeMinutes('', now), null);
  assert.equal(asOfAgeMinutes('не дата', now), null);
  assert.equal(asOfAgeMinutes('2026-11-11T06:00:00Z', now), 60);
  // Дата из будущего — это не отрицательная свежесть, а испорченные часы.
  assert.equal(asOfAgeMinutes('2026-11-11T09:00:00Z', now), 0);
});

test('свежесть: дата-only EIA/ECB считается от дня наблюдения или публикации, а не от полуночи UTC', () => {
  const now = new Date('2026-11-16T11:37:00Z');
  // PostgREST сериализует date-only в timestamptz как полночь UTC. Для
  // дневного спота EIA полночь UTC и есть формат хранения дня наблюдения:
  // событие — весь день, никакого времени закрытия ряд не несёт.
  const eia = freshnessVerdict({ id: 'brent-spot-eia', as_of: '2026-11-13T00:00:00+00:00' }, now);
  assert.equal(eia.ageMinutes, 83 * 60 + 37);
  assert.equal(eia.allowedMinutes, 240 * 60);
  assert.equal(eia.ok, true);

  // ECB XML несёт только дату курса; около 16:00 во Франкфурте 13 ноября
  // было 15:00 UTC. Сырая date-only строка и её DB round-trip равнозначны.
  const ecb = freshnessVerdict({ id: 'usd-eur', as_of: '2026-11-13T00:00:00+00:00' }, now);
  assert.equal(ecb.ageMinutes, 68 * 60 + 37);
  assert.equal(ecb.allowedMinutes, 72 * 60);
  assert.equal(ecb.ok, true);
  for (const asOf of [
    '2026-11-13',
    '2026-11-13T00:00:00+00',
    '2026-11-13T00:00:00+00:00',
    '2026-11-13 00:00:00+00',
  ]) {
    assert.equal(freshnessVerdict({ id: 'usd-eur', as_of: asOf }, now).ageMinutes, ecb.ageMinutes, asOf);
  }

  // Никакого общего сдвига для всех рядов: без времени в контракте дата и
  // обычные timestamp по-прежнему разбираются как раньше.
  assert.equal(asOfAgeMinutes('2026-11-13', now), 83 * 60 + 37);
  // Сырая date-only строка и её DB round-trip равнозначны и для спота EIA.
  assert.equal(freshnessVerdict({ id: 'brent-spot-eia', as_of: '2026-11-13' }, now).ageMinutes, eia.ageMinutes);
  // Строка с временем — уже не date-only: переинтерпретации нет.
  assert.equal(
    freshnessVerdict({ id: 'brent-spot-eia', as_of: '2026-11-13T00:01:00Z' }, now).ageMinutes,
    83 * 60 + 36,
  );
});

test('свежесть: date-only не маскирует реальную задержку после прежних 72 часов', () => {
  // Спот EIA: десять суток — предел; одиннадцатый день — дефект.
  const eia = freshnessVerdict(
    { id: 'brent-spot-eia', as_of: '2026-11-13T00:00:00+00:00' },
    new Date('2026-11-23T00:01:00Z'),
  );
  assert.equal(eia.ageMinutes, 240 * 60 + 1);
  assert.equal(eia.allowedMinutes, 240 * 60);
  assert.equal(eia.ok, false);

  const ecb = freshnessVerdict(
    { id: 'usd-eur', as_of: '2026-11-13T00:00:00+00:00' },
    new Date('2026-11-16T15:01:00Z'),
  );
  assert.equal(ecb.ageMinutes, 72 * 60 + 1);
  assert.equal(ecb.allowedMinutes, 72 * 60);
  assert.equal(ecb.ok, false);
});

test('свежесть: осенний перевод часов даёт 73 реальных часа и остаётся за строгим лимитом 72', () => {
  // Европа переводит часы после пятничной публикации: дата курса 23 октября
  // 16:00 CEST → понедельник 26 октября 16:00 CET занимает 73 часа UTC.
  const ecb = freshnessVerdict(
    { id: 'usd-eur', as_of: '2026-10-23' },
    new Date('2026-10-26T15:00:00Z'),
  );
  assert.equal(ecb.ageMinutes, 73 * 60);
  assert.equal(ecb.allowedMinutes, 72 * 60);
  assert.equal(ecb.ok, false);
});

test('свежесть: весенний перевод часов сокращает пятницу–понедельник до 71 реального часа', () => {
  // Европа переводит часы в воскресенье: 16:00 CET в пятницу 27 марта →
  // 16:00 CEST в понедельник 30 марта.
  const ecb = freshnessVerdict(
    { id: 'usd-eur', as_of: '2026-03-27' },
    new Date('2026-03-30T14:00:00Z'),
  );
  assert.equal(ecb.ageMinutes, 71 * 60);
  assert.equal(ecb.allowedMinutes, 72 * 60);
  assert.equal(ecb.ok, true);
});

test('свежесть: время даты-only учитывает летнее и зимнее время источника', () => {
  assert.equal(
    freshnessVerdict({ id: 'brent-spot-eia', as_of: '2026-07-03' }, new Date('2026-07-03T00:00:00Z')).ageMinutes,
    0,
  ); // EIA: день наблюдения хранится как полночь UTC, перевода часов нет.
  assert.equal(
    freshnessVerdict({ id: 'brent-spot-eia', as_of: '2026-01-02' }, new Date('2026-01-02T00:00:00Z')).ageMinutes,
    0,
  );
  assert.equal(
    freshnessVerdict({ id: 'usd-eur', as_of: '2026-07-03' }, new Date('2026-07-03T14:00:00Z')).ageMinutes,
    0,
  ); // Франкфурт: 16:00 CEST = 14:00 UTC.
  assert.equal(
    freshnessVerdict({ id: 'usd-eur', as_of: '2026-01-02' }, new Date('2026-01-02T15:00:00Z')).ageMinutes,
    0,
  ); // Франкфурт: 16:00 CET = 15:00 UTC.
});

test('свежесть: у каждого ряда свой порог, а не общий на всех', () => {
  const now = new Date('2026-11-11T07:00:00Z');
  // Золото на момент котировки: одиннадцать часов — это дефект для
  // пятиминутной каденции, но не выход за календарный порог 72 часа.
  const gold = freshnessVerdict({ id: 'gold', as_of: '2026-11-10T20:00:00Z' }, now);
  assert.equal(gold.ok, true);
  assert.equal(gold.ageMinutes, 11 * 60);
  assert.equal(gold.allowedMinutes, 72 * 60);
  assert.match(gold.note, /отметка поставщика, не время сделки/);
  // Курс ЕЦБ: сутки — норма, порог трое суток.
  assert.equal(freshnessVerdict({ id: 'usd-eur', as_of: '2026-11-10T00:00:00Z' }, now).ok, true);
  // Спот EIA публикуется с отставанием около недели: пять дней — норма...
  const eia = new Date('2026-11-10T00:00:00Z');
  assert.equal(freshnessVerdict({ id: 'brent-spot-eia', as_of: eia.toISOString() }, now).ok, true);
  // ...а одиннадцать дней — уже нет (лимит десять суток).
  const stale = freshnessVerdict({ id: 'brent-spot-eia', as_of: '2026-10-31T00:00:00Z' }, now);
  assert.equal(stale.ok, false);
  assert.match(stale.note, /допустимо/);
});

test('свежесть: ряд без контракта и ряд без даты — красные, а не «пропущенные»', () => {
  const now = new Date('2026-11-11T07:00:00Z');
  const unknown = freshnessVerdict({ id: 'nasdaq', as_of: now.toISOString() }, now);
  assert.equal(unknown.described, false);
  assert.equal(unknown.ok, false);
  assert.match(unknown.note, /не описан контрактом/);

  const undated = freshnessVerdict({ id: 'brent-spot-eia', as_of: null }, now);
  assert.equal(undated.ok, false);
  assert.equal(undated.ageMinutes, null);
  assert.match(undated.note, /даты наблюдения нет/);
});

test('свежесть: свежая дата отставшего ряда не вытягивает соседа', () => {
  // Прежняя проверка брала самый свежий ряд из пяти и по нему судила обо всех:
  // золото с одиннадцатью часами отставания проходило молча. Теперь судится
  // каждый ряд, и вердиктов ровно столько, сколько рядов.
  const now = new Date('2026-11-11T07:00:00Z');
  const rows = [
    { id: 'brent-spot-eia', as_of: '2026-11-10T00:00:00Z' },
    { id: 'gold', as_of: '2026-10-01T00:00:00Z' },
  ];
  const verdicts = rows.map((row) => freshnessVerdict(row, now));
  assert.equal(verdicts.length, 2);
  assert.equal(verdicts[0].ok, true);
  assert.equal(verdicts[1].ok, false);
});

test('подпись: расхождение с контрактом видно, совпадение — тоже', () => {
  assert.equal(labelMatchesContract('brent-spot-eia', 'Brent, спот (EIA)'), true);
  assert.equal(labelMatchesContract('brent-spot-eia', 'Brent'), false);
  assert.equal(labelMatchesContract('brent-spot-eia', 'Brent (фьючерс)'), false);
  assert.equal(labelMatchesContract('brent-spot-eia', 'Нефть'), false);
  assert.equal(labelMatchesContract('nasdaq', 'NASDAQ'), false);
});

test('сторож: selfcheck судит о свежести по контракту, а не по своему порогу', async () => {
  const source = await readFile(new URL('../supabase/functions/selfcheck/index.ts', import.meta.url), 'utf8');
  // Общий порог в шесть суток был причиной, по которой отставание золота
  // не видел никто. Он не должен вернуться ни под каким именем.
  assert.equal(/MAX_ASSET_ASOF_HOURS/.test(source), false, 'общий порог свежести вернулся');
  assert.match(source, /freshnessVerdict\(/, 'selfcheck не спрашивает контракт о свежести');
  assert.match(source, /check\('asset_contract'/, 'нет проверки описания ряда контрактом');
});

test('сторож: писатель не подписывает ряд словом, которого нет в контракте', async () => {
  const source = await readFile(new URL('../supabase/functions/update-assets/index.ts', import.meta.url), 'utf8');
  // Имена рядов в писателе обязаны приходить из контракта: две копии подписи
  // расходятся ровно в тот день, когда ряд меняет инструмент.
  assert.match(source, /ASSET_CONTRACTS|contractFor/, 'писатель не сверяется с контрактом');
});

test('BTC: текущая цена из тикера, история из свечей, и это видно в журнале', async () => {
  const source = await readFile(new URL('../supabase/functions/update-assets/index.ts', import.meta.url), 'utf8');
  // Плитка «сейчас» на суточной свече — это отставание до 24 часов, которое
  // никакая проверка не отличит от свежих данных: начало свечи в полночь.
  assert.match(source, /api\.Kraken\.com\/0\/public\/Ticker\?pair=XBTUSD/, 'тикер Kraken не запрашивается');
  assert.match(source, /current_price_source/, 'источник текущей цены не пишется в журнал');
  // Свечи обязаны остаться: без них у графика нет закрытий.
  assert.match(source, /OHLC\?pair=XBTUSD&interval=1440/, 'история свечей пропала');
});

test('контракт: смысл as_of у спота Brent и BTC различает день наблюдения и момент котировки', () => {
  // Дневной ряд EIA претендует только на дату наблюдения (официальный ряд),
  // у BTC — момент котировки. Политика отставания «сессия» умерла вместе с
  // фьючерсом BZ=F: в контрактах остался только timestamp-режим.
  assert.equal(contractFor('brent-spot-eia')?.asOfKind, 'official-rate');
  assert.equal(contractFor('brent-spot-eia')?.quoteLagMode, null);
  assert.equal(contractFor('brent-spot-eia')?.quoteLagMinutes, null);
  assert.equal(contractFor('btc')?.asOfKind, 'quote');
  assert.equal(contractFor('btc')?.cadenceMinutes, 5);
  assert.equal(ASSET_CONTRACTS.some((contract) => contract.quoteLagMode === 'session-date'), false);
});

// --- Задержка текущей цены (11.11.2026) ------------------------------------
//
// Отдельная проверка от свежести: «ряд жив» и «цена текущая» — разные вопросы,
// и общий порог на них скрывал одиннадцатичасовое отставание золота.

test('рынок: календарь отличает выходные от отказа источника', () => {
  // Золото: непрерывная недельная сессия [воскресенье 22:00 UTC, пятница 21:00 UTC).
  const gold = contractFor('gold');
  assert.equal(isTradingOpen(gold, new Date('2026-11-06T20:00:00Z')), true, 'пятница 20:00 — торги');
  assert.equal(isTradingOpen(gold, new Date('2026-11-06T21:30:00Z')), false, 'пятница 21:30 — закрыто');
  assert.equal(isTradingOpen(gold, new Date('2026-11-07T12:00:00Z')), false, 'суббота — закрыто');
  assert.equal(isTradingOpen(gold, new Date('2026-11-08T23:00:00Z')), true, 'воскресенье 23:00 — снова торги');
  // BTC торгуется всегда.
  assert.equal(contractFor('btc')?.trading, 'always');
  assert.equal(isTradingOpen(contractFor('btc'), new Date('2026-11-07T12:00:00Z')), true);
  // У курса ЕЦБ и у дневного спота EIA календаря нет: цена не претендует на «сейчас».
  assert.equal(isTradingOpen(contractFor('usd-eur'), new Date('2026-11-09T09:00:00Z')), false);
  assert.equal(isTradingOpen(contractFor('brent-spot-eia'), new Date('2026-11-09T09:00:00Z')), false);
});

test('задержка: на открытом рынке одиннадцать часов — дефект', () => {
  const now = new Date('2026-11-11T06:50:00Z'); // среда, торги идут
  const gold = quoteLagVerdict({ id: 'gold', as_of: '2026-11-10T20:00:00Z' }, now);
  assert.equal(gold.applicable, true);
  assert.equal(gold.open, true);
  assert.equal(gold.ok, false);
  assert.match(gold.note, /возраст отметки 10,8 ч/);
});

test('задержка: свежая котировка проходит, ряд без «сейчас» не проверяется', () => {
  const now = new Date('2026-11-11T06:50:00Z');
  assert.equal(quoteLagVerdict({ id: 'gold', as_of: '2026-11-11T06:40:00Z' }, now).ok, true);
  const fx = quoteLagVerdict({ id: 'usd-eur', as_of: '2026-11-10T00:00:00Z' }, now);
  assert.equal(fx.applicable, false);
  assert.match(fx.note, /не претендует на текущую/);
});

test('задержка: Gold и BTC — живые котировки с минутным допуском, дневной спот EIA не проверяется', () => {
  // Режим «сессия» относился к фьючерсу BZ=F (Yahoo) и удалён вместе с ним:
  // у дневного ряда EIA нет понятия «открытый рынок», его свежесть судит
  // freshnessVerdict по дате наблюдения. Проверка отставания для него
  // неприменима — и это названо словами, а не «ok: true» молча.
  const now = new Date('2026-11-11T06:50:00Z'); // среда, торги идут
  const eia = quoteLagVerdict({ id: 'brent-spot-eia', as_of: '2026-11-10T00:00:00Z' }, now);
  assert.equal(eia.applicable, false);
  assert.equal(eia.open, false);
  assert.match(eia.note, /не претендует на текущую/);

  const gold = contractFor('gold');
  const btc = contractFor('btc');
  assert.equal(gold?.quoteLagMode, 'timestamp');
  assert.equal(gold?.quoteLagMinutes, 180);
  assert.equal(btc?.quoteLagMode, 'timestamp');
  assert.equal(btc?.quoteLagMinutes, 120);
  assert.equal(contractFor('usd-eur')?.quoteLagMode, null);
  // Одиннадцать часов на открытом рынке золота — дефект, три часа — ещё нет.
  assert.equal(quoteLagVerdict({ id: 'gold', as_of: '2026-11-10T20:00:00Z' }, now).ok, false);
  assert.equal(quoteLagVerdict({ id: 'gold', as_of: '2026-11-11T04:00:00Z' }, now).ok, true);
  // Рынок закрыт (суббота): отставание допустимо, это календарь, а не дефект.
  const saturday = new Date('2026-11-07T12:00:00Z');
  const closed = quoteLagVerdict({ id: 'gold', as_of: '2026-11-06T12:00:00Z' }, saturday);
  assert.equal(closed.open, false);
  assert.equal(closed.ok, true);
  assert.match(closed.note, /рынок закрыт/);
});

test('задержка: ряд без даты на открытом рынке — красный, а не пропущенный', () => {
  const now = new Date('2026-11-11T06:50:00Z');
  const verdict = quoteLagVerdict({ id: 'btc', as_of: null }, now);
  assert.equal(verdict.ok, false);
  assert.match(verdict.note, /даты наблюдения нет/);
});

test('сторож: quote lag uses database timestamps, not the Edge host clock', async () => {
  const source = await readFile(new URL('../supabase/functions/selfcheck/index.ts', import.meta.url), 'utf8');
  const start = source.indexOf("check('asset_quote_lag'");
  const end = source.indexOf("check('asset_contract'", start);
  const checkSource = source.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(checkSource, /cached_assets\?select=id,as_of,updated_at,spark_dates/);
  assert.match(checkSource, /Date\.parse\(row\.updated_at\)/);
  assert.match(checkSource, /new Date\(referenceMs\)/);
  assert.doesNotMatch(checkSource, /new Date\(\)|Date\.now\(\)/);
  assert.match(checkSource, /quoteLagVerdict\(/);
});

test('gold uses only gold-api quotes and a distinct observed series', async () => {
  const source = await readFile(new URL('../supabase/functions/update-assets/index.ts', import.meta.url), 'utf8');
  assert.match(source, /api\.gold-api\.com\/price\/XAU/);
  assert.doesNotMatch(source, /api\.twelvedata\.com/);
  assert.match(source, /rpc\/record_gold_observation/);
  assert.match(source, /GOLD_OBSERVED_INSTRUMENT/);
});

test('подписи: часы печатаются с десятичной запятой', () => {
  const now = new Date('2026-11-11T07:00:00Z');
  // «0,3 ч» — по-русски; «0.3 ч» читается как небрежность, а этот текст
  // человек видит в статусе сайта.
  const verdict = freshnessVerdict({ id: 'btc', as_of: '2026-11-11T06:42:00Z' }, now);
  assert.match(verdict.note, /0,3 ч/);
  assert.equal(/0\.3 ч/.test(verdict.note), false);
});

// --- Один ряд на инструмент (11.11.2026) -----------------------------------
//
// Первичный ряд в реестре и ряд на экране — разные вещи, и они разошлись
// молча: у золота первичным был уровень индекса Nasdaq (2381–3054 пункта),
// пока плитка показывала спот 4048 долларов за унцию. По is_primary считают
// оценки событий и прогнозы, поэтому под одним словом «gold» жили две разные
// величины.

test('контракт: у каждого ряда назван ряд, который видит человек', () => {
  const expected = {
    'brent-spot-eia': ['eia_brent_rbrte_d', 'usd_per_barrel'],
    'usd-eur': ['eurusd_ecb_daily', 'usd_per_eur'],
    btc: ['btc_kraken_xbtusd_daily', 'usd_per_btc'],
    // Золото — единственный актив с двумя путями источника (03.12.2026):
    // этап переключения задан миграцией 20261203214000 (кандидат: основным
    // рядом становится GoldPrice.dev), прежний gold-api.com сохранён enabled
    // как архив и keyless-путь. Контракт называет основной ряд и полный список
    // допустимых; экран выбирает первый с данными и не смешивает их.
    gold: ['gold_goldprice_xau_spot_daily', 'usd_per_troy_ounce'],
  };
  for (const [id, [instrument, unit]] of Object.entries(expected)) {
    const contract = contractFor(id);
    assert.equal(contract?.historyInstrumentId, instrument, `${id}: ряд на экране`);
    assert.equal(contract?.displayUnit, unit, `${id}: единица на экране`);
    if (id === 'gold') {
      assert.deepEqual(contract?.historyInstrumentIds, [
        'gold_goldprice_xau_spot_daily',
        'gold_api_xau_observed_daily',
      ], 'золото: оба ряда названы и не смешиваются');
    }
  }
});

test('контракт: золото не может показывать уровень индекса как цену', () => {
  // Уровень индекса Nasdaq — 2381–3054 «пунктов», спот — 4048 долларов за
  // унцию. Одно слово «gold» на две величины: это не округление, а подмена.
  assert.equal(contractFor('gold')?.displayUnit, 'usd_per_troy_ounce');
  assert.notEqual(contractFor('gold')?.historyInstrumentId, 'gold_fred_nasdaq_index');
});

test('сторож: панель истории и контракт называют один и тот же ряд', async () => {
  const source = await readFile(new URL('../src/data/assetPriceHistory.ts', import.meta.url), 'utf8');
  for (const contract of ASSET_CONTRACTS) {
    assert.ok(
      source.includes(`'${contract.historyInstrumentId}'`),
      `${contract.id}: панель истории не знает ряд ${contract.historyInstrumentId}`,
    );
  }
});

test('сторож: selfcheck сверяет первичный ряд реестра с плиткой', async () => {
  const source = await readFile(new URL('../supabase/functions/selfcheck/index.ts', import.meta.url), 'utf8');
  assert.match(source, /check\('asset_series_identity'/);
  assert.match(source, /historyInstrumentId/);
  // Ключ реестра «eurusd» и ключ плитки «usd-eur» — не одно и то же слово,
  // как и «eurjpy» / «eur-jpy». Соответствие задаётся таблицей, а не
  // случайным совпадением имён.
  assert.match(source, /const REGISTRY_KEY_BY_ASSET: Record<string, string> = \{/);
  for (const [assetId, registryKey] of [['usd-eur', 'eurusd'], ['eur-jpy', 'eurjpy'], ['eur-gbp', 'eurgbp']]) {
    assert.ok(source.includes(`'${assetId}': '${registryKey}'`), `${assetId}: нет ключа реестра ${registryKey}`);
  }
  assert.match(source, /REGISTRY_KEY_BY_ASSET\[contract\.id\]/);
});

// --- Надёжность лент (11.11.2026) ------------------------------------------

test('сторож: у проверки надёжности лент есть окно и порог, а не «как получится»', async () => {
  const source = await readFile(new URL('../supabase/functions/selfcheck/index.ts', import.meta.url), 'utf8');
  assert.match(source, /check\('feed_reliability'/);
  // Пропуски по паузе и пейсингу — это наши пропуски, а не отказы источника.
  assert.match(source, /paused=eq\.false/);
  // Порог и минимальная выборка записаны явно: без них одна удачная попытка
  // после месяца молчания давала бы «100 % успеха».
  assert.match(source, /share < 0\.6/);
  assert.match(source, /item\.tries < 20/);
});

// --- Шлюз в писателе цен (11.11.2026) --------------------------------------

test('сторож: писатель спрашивает шлюз до запроса и запоминает отказы', async () => {
  const source = await readFile(new URL('../supabase/functions/update-assets/index.ts', import.meta.url), 'utf8');
  assert.match(source, /gateDecision\(/, 'писатель не спрашивает шлюз');
  assert.match(source, /afterAttempt\(/, 'отказы не записываются в состояние');
  assert.match(source, /asset_source_state/, 'состояние шлюза не хранится между запусками');
  // Пропуск по шлюзу обязан называть причину, иначе «не обновилось» снова
  // будет читаться как «источник сломался».
  assert.match(source, /skipped_by_gate/);
  // Падение записи состояния не должно валить публикацию цен.
  assert.match(source, /состояние шлюза не записано/);
});

test('gold history failure does not force a restricted fallback', async () => {
  const source = await readFile(new URL('../supabase/functions/update-assets/index.ts', import.meta.url), 'utf8');
  assert.match(source, /live price valid; observed history unavailable/);
  assert.doesNotMatch(source, /storedGoldHistory|fetchGoldSeries/);
});
test('selfcheck reports provider/retrieval age rather than claiming recent trades', () => {
  const now = new Date('2026-12-21T10:00:00Z');
  for (const id of ['gold', 'silver', 'platinum', 'palladium', 'btc']) {
    const row = { id, as_of: '2026-12-21T09:50:00Z' };
    assert.match(quoteLagVerdict(row, now).note, /возраст отметки/);
    assert.match(quoteLagVerdict(row, now).note, /время сделки не подтверждено/);
    assert.doesNotMatch(quoteLagVerdict(row, now).note, /цена отстала/);
    assert.match(freshnessVerdict(row, now).note, /не время сделки/);
  }
});
