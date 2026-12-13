import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

import {
  checkChangeAgainstSeries,
  checkNameMatchesInstrument,
  formatLikePrice,
  parsePriceNumber,
  priceDigits,
} from '../supabase/functions/_shared/asset-truth.ts';

/**
 * Фикстуры — настоящие строки `cached_assets` с прода 01.11.2026:
 *
 *   brent    price "$113.43"   change −1.2622   последние точки 114.88 / 113.43
 *   usd-eur  price "0.8951"    change −0.3759
 *
 * (Строка S&P 500 из тех же продовых данных больше не используется: актив
 * выбыл 12.2026, проверка для него не считается — см. тест ниже.)
 *   gold     price "$3,875.4"  change −0.0011   цена из кавычки Twelve Data
 *   btc      price "$77,753"   change +0.4082   цена из кавычки Kraken
 *
 * И одно сломанное состояние, которое реально стояло на сайте в 07:20:
 * у brent, sp500 и usd-eur `change` был ровно 0.
 */

const brent = {
  id: 'brent',
  name: 'Brent (фьючерс)',
  price: '$113.43',
  change: -1.2622,
  sparkline: [113.87999725341797, 115.31999969482422, 114.87999725341797, 113.43000030517578],
};

const usdEur = {
  id: 'usd-eur',
  name: 'USD/EUR',
  price: '0.8951',
  change: -0.5444,
  sparkline: [0.9012, 0.8998, 0.9000, 0.8951],
};

test('изменение сходится с опубликованным рядом', () => {
  const brentVerdict = checkChangeAgainstSeries(brent);
  assert.equal(brentVerdict.checked, true);
  assert.equal(brentVerdict.ok, true);
  assert.equal(brentVerdict.expected.toFixed(4), '-1.2622');

  const fxVerdict = checkChangeAgainstSeries(usdEur);
  assert.equal(fxVerdict.checked, true);
  assert.equal(fxVerdict.ok, true);
  assert.equal(fxVerdict.expected.toFixed(4), '-0.5444');
});

test('сломанное состояние с прода ловится: 0 % при движении ряда', () => {
  // Ровно то, что стояло на сайте после PR #78: изменение считалось от самой
  // себя. Проверка обязана покраснеть, иначе она бесполезна.
  const broken = checkChangeAgainstSeries({ ...brent, change: 0 });
  assert.equal(broken.checked, true);
  assert.equal(broken.ok, false);
  assert.equal(broken.stored, 0);
  assert.equal(broken.expected.toFixed(2), '-1.26');

  const brokenFx = checkChangeAgainstSeries({ ...usdEur, change: 0 });
  assert.equal(brokenFx.checked, true);
  assert.equal(brokenFx.ok, false);
});

test('выбывший S&P 500 не проверяется: его ряда больше нет на сайте', () => {
  // Строка кэша с прежней ценой остаётся лежать в базе, но контракта у неё
  // нет — проверка честно говорит «не проверял», а не сверяет устаревшее значение.
  const retired = checkChangeAgainstSeries({ id: 'sp500', name: 'S&P 500', price: '7,580', change: 0, sparkline: [7600, 7580] });
  assert.equal(retired.checked, false);
  assert.equal(retired.ok, true);
  assert.match(retired.reason, /неизвестный контракт ряда/);
});

test('цена, не совпадающая с последней точкой ряда, — расхождение', () => {
  const drift = checkChangeAgainstSeries({ ...brent, price: '$115.32' });
  assert.equal(drift.ok, false);
  assert.deepEqual(drift.priceMismatch, { printed: '$115.32', fromSeries: '113.43' });
});

test('ряды с ценой из кавычки не сверяются и не выдумывают расхождение', () => {
  const gold = checkChangeAgainstSeries({
    id: 'gold',
    price: '$3,875.4',
    change: -0.0011,
    sparkline: [3883.58851, 3875.43884],
  });
  assert.equal(gold.checked, false);
  assert.equal(gold.ok, true);
  assert.match(gold.reason, /кавычк/);

  const btc = checkChangeAgainstSeries({
    id: 'btc',
    price: '$77,753',
    change: 0.4082,
    sparkline: [77400, 77719],
  });
  assert.equal(btc.checked, false);
});

test('без изменения в строке проверка краснеет, а не молчит', () => {
  const verdict = checkChangeAgainstSeries({ ...brent, change: null });
  assert.equal(verdict.checked, true);
  assert.equal(verdict.ok, false);
  assert.equal(verdict.reason, 'изменение не сохранено');
});

test('цена разбирается и печатается так же, как её собирает писатель', () => {
  assert.equal(parsePriceNumber('$113.43'), 113.43);
  assert.equal(parsePriceNumber('7,580'), 7580);
  assert.equal(parsePriceNumber('0.8951'), 0.8951);
  assert.equal(parsePriceNumber('$3,875.4'), 3875.4);
  assert.equal(parsePriceNumber('—'), null);
  assert.equal(parsePriceNumber(null), null);

  assert.equal(priceDigits('$113.43'), 2);
  assert.equal(priceDigits('7,580'), 0);
  assert.equal(priceDigits('0.8951'), 4);
  assert.equal(formatLikePrice(113.43000030517578, '$113.43'), '113.43');
  assert.equal(formatLikePrice(7580.06982421875, '7,580'), '7,580');
  assert.equal(formatLikePrice(0.89509488, '0.8951'), '0.8951');
});

test('подпись обязана называть фьючерс фьючерсом', () => {
  assert.equal(checkNameMatchesInstrument('Brent (фьючерс)', 'commodity_future').ok, true);
  // Состояние до правки: в реестре фьючерс, в кэше просто «Brent».
  assert.equal(checkNameMatchesInstrument('Brent', 'commodity_future').ok, false);
  assert.equal(checkNameMatchesInstrument('Brent', 'commodity_spot').ok, true);
  assert.equal(checkNameMatchesInstrument('Brent (фьючерс)', 'commodity_spot').ok, false);
  // Индекс и валюта ничего не обещают про фьючерс — к ним претензий нет.
  assert.equal(checkNameMatchesInstrument('S&P 500', 'cash_index').ok, true);
  assert.equal(checkNameMatchesInstrument('', 'cash_index').ok, false);
});

// --- База изменения: два закрытия или кавычка поверх последнего закрытия ----

const brentQuoteNewer = {
  id: 'brent',
  name: 'Brent (фьючерс)',
  // Настоящая строка cached_assets с прода 03.11.2026 07:40 UTC.
  price: '$106.61',
  change: 1.7562,
  sparkline: [113.87999725341797, 115.31999969482422, 114.87999725341797, 117.63999938964844, 104.76999664306641],
  spark_dates: ['2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30', '2026-11-02'],
  as_of: '2026-11-03 07:30:01+00',
};

test('кавычка свежее последнего закрытия: изменение считается от закрытия к цене', () => {
  // 03.11.2026 эта же строка стояла красной в отчёте самопроверки:
  // «цена $106.45 не равна последней точке ряда 104.77; изменение 1.60 против
  // −10.94 по ряду». Оба упрёка были неверны: ряд закрытий за 03.11 ещё не
  // сформирован, а 104.77 — база изменения, а не его вторая точка.
  const verdict = checkChangeAgainstSeries(brentQuoteNewer);
  assert.equal(verdict.checked, true);
  assert.equal(verdict.basis, 'quote');
  assert.equal(verdict.ok, true);
  assert.equal(verdict.expected?.toFixed(4), '1.7562');
  assert.equal(verdict.priceMismatch, null);
});

test('кавычка свежее последнего закрытия: неверное изменение по-прежнему краснеет', () => {
  // Ослаблять проверку нельзя: 0 % вместо +1,76 % — тот же дефект, что и 01.11.
  const broken = checkChangeAgainstSeries({ ...brentQuoteNewer, change: 0 });
  assert.equal(broken.basis, 'quote');
  assert.equal(broken.ok, false);
  assert.equal(broken.expected?.toFixed(2), '1.76');
});

test('цена равна последнему закрытию: сверка идёт по двум точкам ряда, как раньше', () => {
  // as_of совпадает с датой последней точки — значит цена и есть закрытие.
  const sameDay = checkChangeAgainstSeries({
    ...brentQuoteNewer,
    price: '$104.77',
    change: -10.9402,
    as_of: '2026-11-02 21:00:00+00',
  });
  assert.equal(sameDay.basis, 'series');
  assert.equal(sameDay.ok, true);
  assert.equal(sameDay.expected?.toFixed(4), '-10.9402');
});

test('отметка времени отстала от цены: проверка не выдумывает расхождение', () => {
  // 08–09.11.2026 восемь часов подряд проверка краснела на верной плитке:
  // ряд заканчивался пятницей (06.11, закрытие 98.32), цена была живой
  // кавычкой понедельника ($96.60), но as_of в тот момент стоял тоже 06.11 —
  // писатель обновил цену раньше, чем отметку времени. Дата совпала, поэтому
  // прежнее правило «кавычка новее, если её дата больше» не срабатывало, и
  // изменение −1.75 сверялось с 0.03 по двум закрытиям.
  const staleStamp = checkChangeAgainstSeries({
    id: 'brent',
    name: 'Brent (фьючерс)',
    price: '$96.60',
    change: -1.7494,
    sparkline: [95.1, 96.4, 98.29, 98.3199996948],
    spark_dates: ['2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06'],
    as_of: '2026-11-06 00:00:00+00',
  });
  assert.equal(staleStamp.basis, 'quote');
  assert.equal(staleStamp.ok, true);
  assert.equal(staleStamp.expected?.toFixed(2), '-1.75');
  assert.equal(staleStamp.priceMismatch, null);
});

test('цена не идёт от последней точки назад: кавычка числится новее только по дате или по цене', () => {
  // Та же строка, но изменение подменено нулём — проверка обязана краснеть.
  const broken = checkChangeAgainstSeries({
    id: 'brent',
    price: '$96.60',
    change: 0,
    sparkline: [95.1, 96.4, 98.29, 98.3199996948],
    spark_dates: ['2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06'],
    as_of: '2026-11-06 00:00:00+00',
  });
  assert.equal(broken.basis, 'quote');
  assert.equal(broken.ok, false);
});

test('отметка времени старше ряда: расхождение цены остаётся расхождением', () => {
  // Защита от соблазна считать любую непохожую цену «свежей кавычкой»:
  // если as_of раньше последней точки, базы для кавычки нет.
  const older = checkChangeAgainstSeries({
    id: 'brent',
    price: '$96.60',
    change: -1.7494,
    sparkline: [95.1, 96.4, 98.29, 98.3199996948],
    spark_dates: ['2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06'],
    as_of: '2026-11-02 12:00:00+00',
  });
  assert.equal(older.basis, 'series');
  assert.equal(older.ok, false);
});

test('без дат в ряду проверка остаётся по двум последним точкам', () => {
  // Старые строки кэша приходят без spark_dates/as_of: поведение не меняется.
  const legacy = checkChangeAgainstSeries({
    ...brentQuoteNewer,
    price: '$104.77',
    spark_dates: undefined,
    as_of: undefined,
    change: -10.9402,
  });
  assert.equal(legacy.basis, 'series');
  assert.equal(legacy.ok, true);
});

// --- Ложная тревога 10.11.2026 -------------------------------------------
// Восемь часов подряд проверка красила верную плитку: на экране −1,43 %, а
// «ожидаемое» −5,85 %. Причина была не в формуле, а в том, что вызывающий
// код не передал дату последнего закрытия: без неё кавычку нельзя отличить
// от закрытия, и сверка честно шла по двум закрытиям.

const quoteRow = {
  id: 'brent',
  name: 'Brent (фьючерс)',
  price: '$91.25',
  change: -1.4259,
  sparkline: [94.62, 98.29, 98.32, 92.57],
  spark_dates: ['2026-11-03', '2026-11-04', '2026-11-05', '2026-11-09'],
  as_of: '2026-11-10 19:15:00+00',
};

test('кавычка от последнего закрытия сходится, когда дата ряда передана', () => {
  const verdict = checkChangeAgainstSeries(quoteRow);
  assert.equal(verdict.basis, 'quote');
  assert.equal(verdict.ok, true);
  assert.equal(verdict.priceMismatch, null);
  assert.ok(Math.abs(verdict.expected - -1.4259) < 0.01);
});

test('без даты ряда та же строка считается расхождением — поэтому поле обязательно', () => {
  const withoutDates = { ...quoteRow };
  delete withoutDates.spark_dates;
  const verdict = checkChangeAgainstSeries(withoutDates);
  assert.equal(verdict.basis, 'series');
  assert.equal(verdict.ok, false);
  // Это и есть ложная тревога: −5,85 % вместо напечатанных −1,43 %.
  assert.ok(verdict.expected < -5);
});

test('проверка в selfcheck передаёт дату ряда — иначе сверка снова соврёт', async () => {
  const source = await readFile(
    new URL('../supabase/functions/selfcheck/index.ts', import.meta.url),
    'utf8',
  );
  const call = source.slice(source.indexOf('checkChangeAgainstSeries({'));
  const body = call.slice(0, call.indexOf('})'));
  assert.match(body, /spark_dates:/, 'в вызове сверки нет spark_dates');
  assert.match(body, /as_of:/, 'в вызове сверки нет as_of');
  // Поле должно и запрашиваться, и передаваться: запрос без передачи уже
  // случался и стоил восьми часов красной проверки на верных данных.
  assert.match(source, /cached_assets\?select=id,name,price,change,sparkline,spark_dates,as_of/);
});

test('gold/BTC are verified from quote to dated last close; wrong base cannot pass', () => {
  for (const id of ['gold', 'btc']) {
    const row = { id, price: '$90.0', sparkline: [110, 100],
      spark_dates: ['2026-11-18', '2026-11-19'], as_of: '2026-11-20T12:00:00Z', change: -10 };
    assert.equal(checkChangeAgainstSeries(row).checked, true);
    assert.equal(checkChangeAgainstSeries(row).ok, true);
    assert.equal(checkChangeAgainstSeries({ ...row, change: -18.1818 }).ok, false);
    assert.equal(checkChangeAgainstSeries({ ...row, change: null }).ok, false);
    assert.equal(checkChangeAgainstSeries({ ...row, spark_dates: null }).checked, false);
  }
});

test('one completed observation is sufficient for a later gold quote comparison', () => {
 const row={id:'gold',price:'$3,500.0',change:-2.7778,sparkline:[3600],spark_dates:['2026-10-27'],as_of:'2026-10-28T12:00:00Z'};
 const verdict=checkChangeAgainstSeries(row);
 assert.equal(verdict.checked,true);assert.equal(verdict.ok,true);assert.equal(verdict.basis,'quote');
 assert.equal(checkChangeAgainstSeries({...row,change:0}).ok,false);
});

// --- Серебро, платина, палладий: строки cached_assets с прода 08.12.2026 -----

const metals = [
  // Цена-кавычка 08.12 против закрытия 07.12; изменение считает писатель от
  // последней датированной точки, а не от предпоследней.
  { id: 'silver', price: '$45.99', change: 1.3075, sparkline: [46.3535, 46.924999, 45.393002], spark_dates: ['2026-12-05', '2026-12-06', '2026-12-07'], as_of: '2026-12-08 05:54:53+00' },
  { id: 'platinum', price: '$1,377.20', change: 0.0552, sparkline: [1378.900024, 1389.290039, 1376.439941], spark_dates: ['2026-12-05', '2026-12-06', '2026-12-07'], as_of: '2026-12-08 05:54:57+00' },
  { id: 'palladium', price: '$953.50', change: -0.4697, sparkline: [966.5, 977.5, 958], spark_dates: ['2026-12-05', '2026-12-06', '2026-12-07'], as_of: '2026-12-08 05:54:56+00' },
];

test('металлы gold-api проверяются, а не пропускаются как «неизвестный контракт»', () => {
  // До этой правки проверка стояла красной шесть суток: три живых ряда были
  // для неё неизвестными, и ни одно их число не сверялось.
  for (const row of metals) {
    const verdict = checkChangeAgainstSeries(row);
    assert.equal(verdict.checked, true, `${row.id} не проверяется`);
    assert.equal(verdict.basis, 'quote');
    assert.equal(verdict.ok, true, `${row.id}: ${verdict.expected} против ${verdict.stored}`);
  }
  assert.equal(checkChangeAgainstSeries(metals[0]).expected.toFixed(4), '1.3152');
  assert.equal(checkChangeAgainstSeries(metals[1]).expected.toFixed(4), '0.0552');
  assert.equal(checkChangeAgainstSeries(metals[2]).expected.toFixed(4), '-0.4697');
});

test('неверное изменение металла краснеет: проверка не декоративная', () => {
  for (const row of metals) {
    const broken = checkChangeAgainstSeries({ ...row, change: 0 });
    assert.equal(broken.checked, true);
    assert.equal(broken.ok, false, `${row.id}: ноль прошёл как верное изменение`);
  }
});

test('металл без дат ряда не сверяется и не выдумывает расхождение цены', () => {
  const undated = checkChangeAgainstSeries({ ...metals[0], spark_dates: null });
  assert.equal(undated.checked, false);
  assert.equal(undated.ok, true);
  assert.match(undated.reason, /дат/);
  assert.equal(undated.priceMismatch, undefined);
});

// --- Валютные пары ЕЦБ и энергия EIA: строки cached_assets с прода 13.12.2026 --

const newRows = [
  // Курс ЕЦБ на дату и спот EIA: цена — последняя точка ряда, процент — к
  // предыдущей точке того же ряда (база «ряд», а не кавычка).
  { id: 'eur-jpy', price: '174.42', change: -0.32, sparkline: [173.9, 174.25, 175.38, 174.98, 174.42], spark_dates: ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11'], as_of: '2026-12-11 00:00:00+00' },
  { id: 'eur-gbp', price: '0.8351', change: 0.1043, sparkline: [0.8349, 0.8339, 0.83418, 0.83505], spark_dates: ['2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11'], as_of: '2026-12-11 00:00:00+00' },
  { id: 'wti-cushing-eia', price: '$84.21', change: 0.7538, sparkline: [83.2, 83.58, 84.21], spark_dates: ['2026-12-04', '2026-12-07', '2026-12-08'], as_of: '2026-12-08 00:00:00+00' },
  { id: 'henry-hub-eia', price: '$3.090', change: 21.6535, sparkline: [3.1, 2.84, 2.54, 3.09], spark_dates: ['2026-12-03', '2026-12-04', '2026-12-07', '2026-12-08'], as_of: '2026-12-08 00:00:00+00' },
];

test('валютные пары ЕЦБ и энергия EIA сверяются, а не пропускаются как «неизвестный контракт»', () => {
  // До этой правки selfcheck честно писал «база не проверена» для четырёх
  // живых рядов: числа на плитках верные, но ни одно не сверялось.
  for (const row of newRows) {
    const verdict = checkChangeAgainstSeries(row);
    assert.equal(verdict.checked, true, `${row.id} не проверяется`);
    assert.equal(verdict.basis, 'series', `${row.id}: база должна быть рядом, не кавычкой`);
    assert.equal(verdict.ok, true, `${row.id}: ${verdict.expected} против ${verdict.stored}`);
  }
});

test('неверное изменение валюты и энергии краснеет', () => {
  for (const row of newRows) {
    const broken = checkChangeAgainstSeries({ ...row, change: 0 });
    assert.equal(broken.checked, true);
    assert.equal(broken.ok, false, `${row.id}: ноль прошёл как верное изменение`);
  }
});
