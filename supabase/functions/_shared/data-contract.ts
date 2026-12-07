/**
 * Контракт данных: одно место, где сказано, что означает каждое число.
 *
 * Зачем этот файл появился. Каждый аудит находил новый дефект, и почти все они
 * были одного рода: одно и то же поле понималось по-разному в трёх местах —
 * у писателя, у проверки и на экране.
 *
 *   • `change` считался от предпоследнего закрытия, а на плитке печатался как
 *     изменение от последнего — и проверка честно красила верное число;
 *   • `as_of` означает то момент котировки, то дату закрытия, то дату
 *     официального курса, а проверка сравнивала все три с одним порогом;
 *   • `spark_dates` запрашивался, но не передавался в сверку — и та уходила в
 *     ветку «два последних закрытия», где верных ответов не бывает.
 *
 * Лечение по одному месту каждый раз давало новый раунд. Поэтому здесь
 * собраны в одну таблицу свойства каждого опубликованного ряда: откуда он,
 * официальный ли это интерфейс, что именно означает `as_of`, как часто
 * писатель обязан его обновлять и через сколько отсутствие обновления — уже
 * дефект, а не расписание источника. Писатель, проверка и подписи на экране
 * обязаны брать эти свойства отсюда, а не повторять своими словами.
 *
 * Модуль намеренно без Deno и без сети: его проверяют обычные тесты.
 */

/**
 * Что означает `as_of` у ряда. Одно и то же поле в базе, четыре разных смысла:
 *
 *   quote        — момент, на который источник назвал цену (внутридневная кавычка);
 *   close-date   — дата торгового дня, за который взято закрытие;
 *   candle-open  — начало суточной свечи: цена внутри неё ещё меняется;
 *   official-rate — дата, на которую центробанк установил официальный курс.
 *
 * Смысл задаётся источником, а не нашим желанием: ECB публикует курс на дату,
 * Kraken отдаёт свечу с началом в 00:00 UTC, Yahoo во время сессии — момент
 * котировки, а после закрытия — дату закрытия.
 */
export type AsOfKind = 'quote' | 'close-date' | 'candle-open' | 'official-rate';

/** Время события, которое скрывается за датой без времени в `as_of`. */
export interface DateOnlyAsOfTime {
  /** IANA-зона закрытия рынка или публикации источника. */
  timeZone: string;
  hour: number;
  minute: number;
}

/**
 * Насколько источник официальный.
 *
 *   first-party      — публикует сам держатель данных по документированному
 *                      адресу (ECB, Kraken, ЦБ, Мосбиржа, FRED);
 *   undocumented-api — публичный, но недокументированный интерфейс (Yahoo
 *                      Finance chart): работает годами, но может потребовать
 *                      ключ-«крошку» или ответить 429 без предупреждения;
 *   commercial-api   — коммерческий API с ключом и лимитом (Twelve Data).
 *
 * Полностью официальных бесплатных интерфейсов на фьючерс Brent не
 * существует: NYMEX лицензирует данные. Поэтому такой ряд живёт на
 * `undocumented-api`, и это записано явно — чтобы не выяснять это заново при
 * следующем аудите. Индекс S&P 500 (тоже `undocumented-api`) с сайта убран
 * 12.2026: держатель данных не даёт разрешения на публичное отображение,
 * контракт и запись писателя для него удалены, слот 2 выбыл.
 */
export type SourceTier = 'first-party' | 'undocumented-api' | 'commercial-api';

/**
 * Когда рынок ряда открыт. Нужен, чтобы отличать «источник отстал» от
 * «биржа закрыта»: без календаря любая проверка задержки красная каждые
 * выходные и потому бесполезна.
 *
 * `weekday-window` — непрерывная сессия с воскресенья по пятницу:
 * окно [openDay openHourUtc, closeDay closeHourUtc) внутри недели, дни от
 * воскресенья (0). Ежедневный час паузы им не описывается — для живой
 * котировки он укладывается в минутный допуск.
 */
export type TradingCalendar =
  | 'always'
  | { closeDay: number; closeHourUtc: number; openDay: number; openHourUtc: number };

export interface AssetContract {
  /** Ключ ряда в `cached_assets.id`. */
  id: string;
  /** Подпись, которую ряд обязан нести на экране: инструмент, а не сорт. */
  label: string;
  /** Что именно измеряется — словами, для отчёта и справки. */
  instrument: string;
  provider: string;
  tier: SourceTier;
  /** Адрес, по которому писатель обязан брать данные. */
  endpoint: string;
  asOfKind: AsOfKind;
  /**
   * Источник отдаёт дату без времени: событие следует считать произошедшим
   * в это локальное время. Для `cached_assets.as_of` дата могла сохраниться
   * как `timestamptz` в полночь UTC — эту потерю времени можно восстановить
   * только для рядов с таким явно заданным контрактом.
   */
  dateOnlyAsOfTime?: DateOnlyAsOfTime;
  /** Как часто писатель обязан обновлять ряд, минуты. */
  cadenceMinutes: number;
  /**
   * Через сколько минут отсутствие свежего `as_of` — дефект, а не расписание.
   * Порог включает законные простои: выходные, праздники, ночную паузу.
   */
  maxAsOfAgeMinutes: number;
  /** Почему порог именно такой. Печатается в отчёте проверки. */
  rationale: string;
  /** Как измерять отставание цены, которая претендует на «сейчас». */
  quoteLagMode: 'session-date' | 'timestamp' | null;
  /**
   * Допустимое отставание истинной временной метки котировки, минуты. `null`
   * для дневной серии, где важна дата сессии, или ряда без текущей цены.
   */
  quoteLagMinutes: number | null;
  /** Календарь рынка: отличает «источник отстал» от «биржа закрыта». */
  trading: TradingCalendar | null;
  /**
   * Независимый источник для сверки «не врёт ли основной».
   * `null` — сверки нет, и это тоже записано, а не забыто.
   */
  crossCheck: { provider: string; endpoint: string; tolerancePct: number } | null;
  /**
   * Ряд `asset_instruments_v2`, который видит человек: именно его рисует
   * панель истории, и с ним должна совпадать цена на плитке.
   *
   * Поле нужно потому, что первичный ряд в реестре и ряд на экране — разные
   * вещи, и они разошлись молча. 11.11.2026 у золота первичным числился
   * `gold_fred_nasdaq_index` — уровень индекса Nasdaq (2381–3054 пункта),
   * пока плитка показывала спот 4048 долларов за унцию. Оценки событий и
   * прогнозы считали золото по индексу, то есть в 1,6 раза меньше.
   */
  historyInstrumentId: string;
  /** Все ряды истории актива (по провайдерам), среди которых выбирает экран; без списка — только основной ряд. */
  historyInstrumentIds?: string[];
  /** Единица ряда, который видит человек: ловит подмену инструмента того же рода. */
  displayUnit: string;
}

const DAY = 24 * 60;

export const ASSET_CONTRACTS: AssetContract[] = [
  {
    id: 'brent',
    label: 'Brent (фьючерс)',
    instrument: 'Ближайший фьючерс Brent, NYMEX (BZ=F), пункты — доллары за баррель',
    provider: 'Yahoo Finance',
    tier: 'undocumented-api',
    endpoint: 'https://query1.finance.yahoo.com/v8/finance/chart/BZ=F?range=3mo&interval=1d',
    asOfKind: 'close-date',
    cadenceMinutes: 5,
    // Три дня: пятничное закрытие в воскресенье ещё законно, а в понедельник
    // вечером — уже нет. Спот EIA сюда не подставляется: это другой инструмент.
    maxAsOfAgeMinutes: 3 * DAY,
    // Дневная дата Yahoo относится к сессии Brent; полуночь UTC не есть
    // момент котировки. Возраст date-only считаем от закрытия в Нью-Йорке.
    dateOnlyAsOfTime: { timeZone: 'America/New_York', hour: 17, minute: 0 },
    historyInstrumentId: 'brent_yahoo_bzf',
    displayUnit: 'usd_per_barrel',
    rationale: 'фьючерс без официального бесплатного интерфейса; выходные и праздники NYMEX дают до трёх суток',
    // Дата дневного бара проверяется как дата сессии; только если Yahoo
    // действительно отдаёт timestamp живой котировки, применяется допуск 180 мин.
    quoteLagMode: 'session-date',
    quoteLagMinutes: 180,
    trading: { closeDay: 5, closeHourUtc: 21, openDay: 0, openHourUtc: 22 },
    crossCheck: null,
  },
  {
    id: 'usd-eur',
    label: 'USD/EUR',
    instrument: 'Доллар США в евро, обратная величина официального курса ЕЦБ EUR/USD',
    provider: 'ECB',
    tier: 'first-party',
    endpoint: 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml',
    asOfKind: 'official-rate',
    cadenceMinutes: 12 * 60,
    // ЕЦБ публикует курс один раз в рабочий день около 16:00 по времени
    // Франкфурта. Пятничный курс живёт до понедельника: это не задержка, а
    // календарь источника.
    maxAsOfAgeMinutes: 3 * DAY,
    // XML несёт только дату курса; зона учитывает CET/CEST.
    dateOnlyAsOfTime: { timeZone: 'Europe/Berlin', hour: 16, minute: 0 },
    historyInstrumentId: 'eurusd_ecb_daily',
    displayUnit: 'usd_per_eur',
    rationale: 'официальный курс ЕЦБ на дату; выходные и праздники TARGET дают до трёх суток',
    quoteLagMode: null,
    quoteLagMinutes: null,
    trading: null,
    crossCheck: null,
  },
  {
    id: 'brent-spot-eia',
    label: 'Brent, спот (EIA)',
    instrument: 'Europe Brent Spot Price FOB, дневной ряд U.S. EIA RBRTE.D, доллары за баррель',
    provider: 'U.S. EIA',
    tier: 'first-party',
    endpoint:
      'https://api.eia.gov/v2/petroleum/pri/spt/data/?facets[series][]=RBRTE.D&frequency=daily&data=value&sortColumn=period&sortDirection=desc&length=120',
    asOfKind: 'official-rate',
    // Дневной ряд: издатель обновляет его раз в сутки, чаще спрашивать незачем.
    cadenceMinutes: 6 * 60,
    // EIA публикует дневную цену с отставанием от самой даты наблюдения.
    // Десять суток вмещают неделю публикации плюс выходные. Порог намеренно
    // свободный: точная величина отставания подтверждается первым живым
    // наблюдением (scripts/check-eia-live.mjs), после чего его следует сузить.
    maxAsOfAgeMinutes: 10 * DAY,
    // Ряд несёт только дату наблюдения. Полночь UTC — формат хранения, а не
    // момент события: событие и есть этот день.
    dateOnlyAsOfTime: { timeZone: 'UTC', hour: 0, minute: 0 },
    historyInstrumentId: 'eia_brent_rbrte_d',
    displayUnit: 'usd_per_barrel',
    rationale: 'официальный дневной спот Brent (public domain, обязательная атрибуция EIA); издатель публикует день с отставанием, поэтому порог — десять суток',
    quoteLagMode: null,
    quoteLagMinutes: null,
    trading: null,
    crossCheck: null,
  },
  {
    id: 'btc',
    label: 'BTC',
    instrument: 'Биткоин к доллару, спот Kraken XBT/USD: цена — тикер (последняя сделка), история — суточные свечи',
    provider: 'Kraken',
    tier: 'first-party',
    endpoint: 'https://api.Kraken.com/0/public/OHLC?pair=XBTUSD&interval=1440',
    // Цена на плитке — последняя сделка из тикера Kraken, поэтому as_of это
    // момент котировки. История при этом остаётся на дневных свечах.
    // До 11.11.2026 здесь стояло `candle-open`: цена бралась из начала суточной
    // свечи, и в 06:50 UTC сайт показывал семичасовое наблюдение как текущее.
    asOfKind: 'quote',
    cadenceMinutes: 5,
    // Сутки, а не час: если тикер не ответил, цена и дата честно берутся из
    // закрытия последней свечи, и это законные сутки, а не застрявший писатель.
    maxAsOfAgeMinutes: DAY,
    historyInstrumentId: 'btc_kraken_xbtusd_daily',
    displayUnit: 'usd_per_btc',
    rationale: 'круглосуточный рынок; при отказе тикера — закрытие суточной свечи, не старше суток',
    // Два часа: тикер обновляется на каждой сделке, а откат на свечу честно
    // виден как отставание, а не прячется под подписью «сейчас».
    quoteLagMode: 'timestamp',
    quoteLagMinutes: 120,
    trading: 'always',
    crossCheck: {
      provider: 'Coinbase (FRED, CBBTCUSD)',
      endpoint: 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=CBBTCUSD',
      tolerancePct: 2,
    },
  },
  {
    id: 'gold',
    label: 'Gold',
    instrument: 'Золото, спот XAU/USD, доллары за тройскую унцию; при настроенном GOLDPRICE_API_KEY источник — GoldPrice.dev (задержка 15 минут), без ключа — gold-api.com; истории двух провайдеров никогда не смешиваются',
    provider: 'GoldPrice.dev (при настроенном GOLDPRICE_API_KEY) либо gold-api.com (keyless)',
    tier: 'commercial-api',
    endpoint: 'https://api.goldprice.dev/v1/prices?symbol=XAU-USD-SPOT&include=sources',
    asOfKind: 'quote',
    cadenceMinutes: 5,
    // Золото торгуется почти круглосуточно, но с паузой 21:00–22:00 UTC и
    // остановкой на выходные: пятничная кавычка в воскресенье ещё законна.
    maxAsOfAgeMinutes: 3 * DAY,
    // До 11.11.2026 ряд жил на Twelve Data: на бесплатном тарифе quote по
    // XAU/USD отдавал последнюю котировку сессии, и в 06:50 UTC плитка
    // показывала цену одиннадцатичасовой давности. Допуск трое суток — это
    // выходные и пауза, а не разрешение отставать: каденция пять минут.
    // Смена источника live-котировки 03.12.2026: без ключа остаётся прежний
    // путь gold-api.com с рядом gold_api_xau_observed_daily; с ключом —
    // GoldPrice.dev с отдельным рядом gold_goldprice_xau_spot_daily. При отказе
    // GoldPrice.dev старый источник молча не подставляется: остаётся последняя
    // проверенная котировка со своей настоящей датой наблюдения. computed_at
    // GoldPrice.dev — момент расчёта/кэша поставщика, а не время сделки
    // upstream; Free-тариф добавляет задержку 15 минут. Публичный показ — со
    // ссылкой goldprice.dev. Этап переключения основного ряда задан миграцией
    // 20261203214000_goldprice_xau_primary_switch.sql и выполняется по §4.4
    // только после согласования владельца: primary и основной ряд —
    // GoldPrice.dev, gold-api остаётся enabled архивом; наличие или отсутствие
    // ключа по-прежнему управляет только источником live-котировки.
    historyInstrumentId: 'gold_goldprice_xau_spot_daily',
    // Экран выбирает первый ряд с данными; оба ряда своих провайдеров
    // допустимы, но в одном графике никогда не смешиваются.
    historyInstrumentIds: ['gold_goldprice_xau_spot_daily', 'gold_api_xau_observed_daily'],
    displayUnit: 'usd_per_troy_ounce',
    rationale: 'спот XAU/USD; GoldPrice.dev — основной источник и live-котировки, и истории (is_primary переключается миграцией 20261203214000_goldprice_xau_primary_switch.sql в порядке §4.4), gold-api.com сохранён enabled как архив и keyless-путь; ряды разделены, показ со ссылкой goldprice.dev (Free); при отказе сохраняется прежняя дата',
    quoteLagMode: 'timestamp',
    quoteLagMinutes: 180,
    trading: { closeDay: 5, closeHourUtc: 21, openDay: 0, openHourUtc: 22 },
    crossCheck: null,
  },
  {
    id: 'silver', label: 'Silver',
    instrument: 'Серебро, спот XAG/USD, доллары за тройскую унцию; текущая котировка и история — собственные наблюдения gold-api.com, без смешивания с другими рядами',
    provider: 'gold-api.com', tier: 'undocumented-api', endpoint: 'https://api.gold-api.com/price/XAG',
    asOfKind: 'quote', cadenceMinutes: 5, maxAsOfAgeMinutes: 3 * DAY,
    historyInstrumentId: 'gold_api_xag_observed_daily', displayUnit: 'usd_per_troy_ounce',
    rationale: 'спот XAG/USD; keyless котировка gold-api.com, история — последнее собственное наблюдение за завершённые UTC-сутки; gaps remain missing, no backfill',
    quoteLagMode: 'timestamp', quoteLagMinutes: 180,
    trading: { closeDay: 5, closeHourUtc: 21, openDay: 0, openHourUtc: 22 }, crossCheck: null,
  },
  {
    id: 'platinum', label: 'Platinum',
    instrument: 'Платина, спот XPT/USD, USD за тройскую унцию; текущая котировка и история — собственные наблюдения gold-api.com',
    provider: 'gold-api.com', tier: 'undocumented-api', endpoint: 'https://api.gold-api.com/price/XPT',
    asOfKind: 'quote', cadenceMinutes: 5, maxAsOfAgeMinutes: 3 * DAY,
    historyInstrumentId: 'gold_api_xpt_observed_daily', displayUnit: 'usd_per_troy_ounce',
    rationale: 'спот XPT/USD; keyless котировка gold-api.com, история — последнее собственное наблюдение за завершённые UTC-сутки; gaps remain missing, no backfill',
    quoteLagMode: 'timestamp', quoteLagMinutes: 180,
    trading: { closeDay: 5, closeHourUtc: 21, openDay: 0, openHourUtc: 22 }, crossCheck: null,
  },
  {
    id: 'palladium', label: 'Palladium',
    instrument: 'Палладий, спот XPD/USD, USD за тройскую унцию; текущая котировка и история — собственные наблюдения gold-api.com',
    provider: 'gold-api.com', tier: 'undocumented-api', endpoint: 'https://api.gold-api.com/price/XPD',
    asOfKind: 'quote', cadenceMinutes: 5, maxAsOfAgeMinutes: 3 * DAY,
    historyInstrumentId: 'gold_api_xpd_observed_daily', displayUnit: 'usd_per_troy_ounce',
    rationale: 'спот XPD/USD; keyless котировка gold-api.com, история — последнее собственное наблюдение за завершённые UTC-сутки; gaps remain missing, no backfill',
    quoteLagMode: 'timestamp', quoteLagMinutes: 180,
    trading: { closeDay: 5, closeHourUtc: 21, openDay: 0, openHourUtc: 22 }, crossCheck: null,
  }
];

/** Контракт по ключу ряда. `null` — ряд не описан, и это дефект, а не мелочь. */
export function contractFor(id: string): AssetContract | null {
  const key = String(id ?? '').trim();
  return ASSET_CONTRACTS.find((contract) => contract.id === key) ?? null;
}

/** Человеческое название смысла `as_of`: подпись под числом, а не жаргон. */
export function asOfMeaning(kind: AsOfKind): string {
  switch (kind) {
    case 'quote':
      return 'момент котировки';
    case 'close-date':
      return 'дата закрытия';
    case 'candle-open':
      return 'начало суточной свечи';
    case 'official-rate':
      return 'дата официального курса';
    default:
      return 'неизвестный смысл';
  }
}

const DATE_ONLY = /^(\d{4}-\d{2}-\d{2})$/;
// `cached_assets.as_of` is timestamptz. A source date such as `2026-11-13`
// therefore round-trips from PostgREST as `2026-11-13T00:00:00+00:00`.
const UTC_MIDNIGHT = /^(\d{4}-\d{2}-\d{2})[T ]00:00:00(?:\.0+)?(?:Z|\+00(?::?00)?)$/i;

type ZonedParts = { year: number; month: number; day: number; hour: number; minute: number; second: number };

function zonedPartsAt(formatter: Intl.DateTimeFormat, instant: number): ZonedParts | null {
  const values = new Map(
    formatter.formatToParts(new Date(instant))
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, Number(part.value)]),
  );
  const parts = {
    year: values.get('year'),
    month: values.get('month'),
    day: values.get('day'),
    hour: values.get('hour'),
    minute: values.get('minute'),
    second: values.get('second'),
  };
  if (Object.values(parts).some((value) => value === undefined || !Number.isFinite(value))) return null;
  return parts as ZonedParts;
}

/** Convert a source calendar date and its contract-local event time to UTC. */
function dateOnlyEventInstant(date: string, time: DateOnlyAsOfTime): number | null {
  const [year, month, day] = date.split('-').map(Number);
  const checkDate = new Date(Date.UTC(year, month - 1, day));
  if (
    checkDate.getUTCFullYear() !== year || checkDate.getUTCMonth() !== month - 1 ||
    checkDate.getUTCDate() !== day || !Number.isInteger(time.hour) || time.hour < 0 || time.hour > 23 ||
    !Number.isInteger(time.minute) || time.minute < 0 || time.minute > 59
  ) return null;

  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('en-US-u-ca-gregory-nu-latn', {
      timeZone: time.timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
  } catch {
    return null;
  }

  const wallClock = Date.UTC(year, month - 1, day, time.hour, time.minute);
  let instant = wallClock;
  // Resolve the timezone offset at the target date (including DST), then verify
  // the result. The configured event times are away from DST transition gaps.
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const local = zonedPartsAt(formatter, instant);
    if (!local) return null;
    const localAsUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
    const next = wallClock - (localAsUtc - instant);
    if (next === instant) {
      return local.year === year && local.month === month && local.day === day &&
          local.hour === time.hour && local.minute === time.minute && local.second === 0
        ? instant
        : null;
    }
    instant = next;
  }
  return null;
}

/**
 * If a configured source date survived a `timestamptz` round-trip, its UTC
 * midnight is still only a serialization detail, not the time of the event.
 * `undefined` means this is an ordinary timestamp and must be parsed as-is;
 * `null` means a date-only value was recognized but invalid.
 */
function dateOnlyEventInstantFromValue(
  value: string,
  time: DateOnlyAsOfTime,
): number | null | undefined {
  const match = DATE_ONLY.exec(value) ?? UTC_MIDNIGHT.exec(value);
  if (!match) return undefined;
  return dateOnlyEventInstant(match[1], time);
}

/**
 * Возраст наблюдения в минутах. `null` — даты нет или она не разбирается:
 * «нет данных» нельзя показывать как «только что». Для источников, отдающих
 * только дату, контракт может указать локальное время закрытия/публикации.
 */
export function asOfAgeMinutes(
  asOf: string | null | undefined,
  now: Date,
  dateOnlyAsOfTime?: DateOnlyAsOfTime,
): number | null {
  if (!asOf) return null;
  const text = String(asOf).trim();
  if (!text) return null;

  const dateOnlyInstant = dateOnlyAsOfTime
    ? dateOnlyEventInstantFromValue(text, dateOnlyAsOfTime)
    : undefined;
  if (dateOnlyInstant === null) return null;
  const value = dateOnlyInstant ?? Date.parse(text);
  if (!Number.isFinite(value)) return null;
  return Math.max(0, Math.round((now.getTime() - value) / 60000));
}

export interface FreshnessVerdict {
  id: string;
  /** Проверка применима: ряд описан контрактом. */
  described: boolean;
  ok: boolean;
  ageMinutes: number | null;
  allowedMinutes: number;
  /** Короткая строка для detail: «brent: 24 мин котировки, допустимо 4320». */
  note: string;
}

/**
 * Свежесть одного ряда по его собственному контракту.
 *
 * Главное отличие от прежней проверки: порог у каждого ряда свой. Раньше все
 * пять рядов сравнивались с одними сутками с хвостиком, и золото, у которого
 * as_of отставал на одиннадцать часов, проходило проверку молча — потому что
 * соседний Brent был свежим, а смотрели на самый свежий ряд из пяти.
 */
export function freshnessVerdict(
  row: { id: string; as_of?: string | null },
  now: Date,
): FreshnessVerdict {
  const contract = contractFor(row.id);
  if (!contract) {
    return {
      id: String(row.id ?? ''),
      described: false,
      ok: false,
      ageMinutes: null,
      allowedMinutes: 0,
      note: `${row.id ?? '—'}: ряд не описан контрактом`,
    };
  }
  const age = asOfAgeMinutes(row.as_of, now, contract.dateOnlyAsOfTime);
  const ok = age !== null && age <= contract.maxAsOfAgeMinutes;
  // Десятичная запятая: «0,3 ч». Точка в русской подписи читается как
  // небрежность, а текст проверки человек видит в статусе сайта.
  const ru = (value: number) => String(value).replace('.', ',');
  const hours = age === null ? null : ru(Math.round((age / 60) * 10) / 10);
  const allowedHours = ru(Math.round((contract.maxAsOfAgeMinutes / 60) * 10) / 10);
  return {
    id: contract.id,
    described: true,
    ok,
    ageMinutes: age,
    allowedMinutes: contract.maxAsOfAgeMinutes,
    note:
      age === null
        ? `${contract.id}: даты наблюдения нет, а ${asOfMeaning(contract.asOfKind)} обязателен`
        : `${contract.id}: ${hours} ч (${asOfMeaning(contract.asOfKind)}), допустимо ${allowedHours} ч`,
  };
}

/**
 * Совпадает ли подпись ряда с контрактом.
 *
 * 01.11.2026 Brent переехал с ближайшего фьючерса на другой инструмент, а
 * подпись осталась прежней: два разных числа под одним словом. Здесь подпись
 * — не украшение, а часть контракта, и проверка сверяет её с ним.
 */
export function labelMatchesContract(id: string, label: string): boolean {
  const contract = contractFor(id);
  if (!contract) return false;
  return contract.label === String(label ?? '').trim();
}

/** Открыт ли рынок ряда в этот момент. Для рядов без календаря — `false`. */
export function isTradingOpen(contract: AssetContract, at: Date): boolean {
  if (contract.trading === 'always') return true;
  if (!contract.trading) return false;
  const week = contract.trading;
  const day = at.getUTCDay();
  const minutes = day * 1440 + at.getUTCHours() * 60 + at.getUTCMinutes();
  const open = week.openDay * 1440 + week.openHourUtc * 60;
  const close = week.closeDay * 1440 + week.closeHourUtc * 60;
  // Окно непрерывной сессии внутри недели: [воскресенье 22:00, пятница 21:00).
  return minutes >= open && minutes < close;
}

export interface LagVerdict {
  id: string;
  /** Проверка применима: у ряда есть политика отставания. */
  applicable: boolean;
  /** Рынок открыт — значит, отставание уже дефект, а не календарь. */
  open: boolean;
  ok: boolean;
  ageMinutes: number | null;
  allowedMinutes: number | null;
  note: string;
}

/** Последняя завершённая сессия Brent по локальной дате Нью-Йорка. */
function brentNewYorkParts(now: Date): Record<string, string> {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  return Object.fromEntries(parts.filter((part) => part.type !== 'literal').map(({ type, value }) => [type, value]));
}

function previousWeekday(key: string): string {
  let candidate = new Date(Date.parse(`${key}T12:00:00Z`) - DAY * 60_000).toISOString().slice(0, 10);
  while ([0, 6].includes(new Date(`${candidate}T12:00:00Z`).getUTCDay())) {
    candidate = new Date(Date.parse(`${candidate}T12:00:00Z`) - DAY * 60_000).toISOString().slice(0, 10);
  }
  return candidate;
}

/** Latest completed daily series date, accounting for the NY session close. */
function latestCompletedBrentSessionDate(now: Date): string {
  const fields = brentNewYorkParts(now);
  const today = `${fields.year}-${fields.month}-${fields.day}`;
  const weekday = new Date(`${today}T12:00:00Z`).getUTCDay();
  return weekday === 0 || weekday === 6 || (weekday >= 1 && weekday <= 5 && Number(fields.hour) < 17)
    ? previousWeekday(today)
    : today;
}

/**
 * Не отстала ли цена, которая называет себя текущей.
 *
 * Это отдельная проверка от `freshnessVerdict`: она применяет явную политику
 * контракта — сессионную дату для date-only дневного Brent или минутный
 * допуск для настоящей timestamp-котировки (180 мин у Brent/Gold, 120 у BTC).
 * У ECB внутридневной котировки нет, поэтому проверка неприменима.
 */
export function quoteLagVerdict(
  row: { id: string; as_of?: string | null; spark_dates?: unknown },
  now: Date,
): LagVerdict {
  const contract = contractFor(row.id);
  if (!contract) {
    return { id: String(row.id ?? ''), applicable: false, open: false, ok: false, ageMinutes: null, allowedMinutes: null, note: `${row.id ?? '—'}: ряд не описан контрактом` };
  }
  if (contract.quoteLagMode === 'session-date') {
    const asOf = typeof row.as_of === 'string' ? row.as_of.trim() : '';
    const dateOnly = DATE_ONLY.test(asOf) || UTC_MIDNIGHT.test(asOf);
    if (dateOnly) {
      const observed = (DATE_ONLY.exec(asOf) ?? UTC_MIDNIGHT.exec(asOf))?.[1] ?? '';
      const expected = latestCompletedBrentSessionDate(now);
      const open = isTradingOpen(contract, now);
      const seriesDates = Array.isArray(row.spark_dates) ? row.spark_dates : [observed];
      const validSeriesDates = seriesDates.filter(
        (date): date is string => typeof date === 'string' && DATE_ONLY.test(date),
      );
      const latestSeriesDate = [...validSeriesDates].sort().at(-1) ?? '';
      // A date-only daily bar may be for today's still-forming session. Accept
      // it (or the completed session itself); flag only a series behind the
      // latest completed session so genuine data lag remains visible.
      const ok = latestSeriesDate !== '' && latestSeriesDate >= expected;
      return {
        id: contract.id,
        applicable: true,
        open,
        ok,
        ageMinutes: asOfAgeMinutes(row.as_of, now, contract.dateOnlyAsOfTime),
        allowedMinutes: null,
        note: ok
          ? `${contract.id}: дата дневной серии ${latestSeriesDate} не старше ожидаемой сессии ${expected}`
          : `${contract.id}: дата дневной серии ${latestSeriesDate || observed || 'не указана'}, ожидалась сессия ${expected}`,
      };
    }
  }
  if (!['timestamp', 'session-date'].includes(contract.quoteLagMode ?? '') || contract.quoteLagMinutes === null || contract.trading === null) {
    return {
      id: contract.id,
      applicable: false,
      open: false,
      ok: true,
      ageMinutes: null,
      allowedMinutes: null,
      note: `${contract.id}: цена не претендует на текущую (${asOfMeaning(contract.asOfKind)})`,
    };
  }
  const open = isTradingOpen(contract, now);
  const age = asOfAgeMinutes(row.as_of, now, contract.dateOnlyAsOfTime);
  if (!open) {
    return {
      id: contract.id,
      applicable: true,
      open: false,
      ok: true,
      ageMinutes: age,
      allowedMinutes: contract.quoteLagMinutes,
      note: `${contract.id}: рынок закрыт, отставание ${age === null ? '—' : `${String(Math.round(age / 6) / 10).replace('.', ',')} ч`} допустимо`,
    };
  }
  const ok = age !== null && age <= contract.quoteLagMinutes;
  // Один знак после запятой: «10,8 ч», а не «11 ч» — округление до целого
  // скрывает как раз ту разницу, ради которой проверка существует.
  const hours = age === null ? null : String(Math.round(age / 6) / 10).replace('.', ',');
  return {
    id: contract.id,
    applicable: true,
    open: true,
    ok,
    ageMinutes: age,
    allowedMinutes: contract.quoteLagMinutes,
    note:
      age === null
        ? `${contract.id}: рынок открыт, а даты наблюдения нет`
        : `${contract.id}: рынок открыт, цена отстала на ${hours} ч, допустимо ${contract.quoteLagMinutes} мин`,
  };
}
