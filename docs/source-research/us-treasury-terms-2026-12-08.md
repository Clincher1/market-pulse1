# Казначейство США: на каком основании сайт берёт кривую доходности

_Проверка 08.12.2026, только чтение; решение по статусу — `NOT VERIFIED` (раздел 4). Ветка `arena/254b8ad3-market-pulse1`, свежий `origin/main` на момент проверки — `5057ef9f7fc03619ee6dc6f7147664617d540cfc`. Production, SQL, Edge Functions, Cron, Vercel и реестр не менялись._

## 1. Что именно делает MarketPulse (по PR #250, ветка `cost-of-money`, голова `2d2c763`)

| Что | Как |
| --- | --- |
| Адреса данных | `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rate-archives/par-yield-curve-rates-{год}.xml` (годовой архив Atom/XML) и `https://home.treasury.gov/api/rates/daily_treasury_yield_curve/current.json` — оба на `home.treasury.gov` |
| Кто запрашивает | серверная функция Vercel `api/cost-of-money.js` (не браузер, не Supabase Edge), User-Agent `MarketPulse/1.0 (+…; non-commercial public dashboard)` |
| Частота | кэш на краю CDN `s-maxage=900` при успехе, `60` при отказе → не более ~96 запросов к издателю в сутки |
| Что показывается | 14 сроков кривой, заголовок 10Y, изменение к предыдущему наблюдению в базисных пунктах, три спреда (10Y−2Y, 10Y−3M, 30Y−10Y), линия 10Y по ~65 наблюдениям из годового архива, дата наблюдения и время публикации |
| Хранение | **нет**: история не пишется ни в Supabase, ни в `cached_assets` — она каждый раз читается из архива издателя |
| Подпись | «Source: U.S. Department of the Treasury — Daily Treasury Par Yield Curve Rates» + ссылка на страницу ряда + ссылка на 17 U.S.C. § 105 |

Живая проверка 08.12.2026: `current.json` отдаёт `published_at: 2026-12-07T21:50:24.738Z`, `effective_date: 2026-12-07`, 10Y = `5.01`; страница ряда показывает те же 5,01 % за 12/07/2026. Адреса рабочие, данные те же.

## 2. Официальные источники: что прочитано дословно

### 2.1. 17 U.S.C. § 105(a) — закон, на котором всё держится

`https://www.copyright.gov/title17/92chap1.html#105` (U.S. Copyright Office, Circular 92, глава 1). Дата публикации страницы не указана; текст действующей редакции.

> «Copyright protection under this title is not available for any work of the United States Government, but the United States Government is not precluded from receiving and holding copyrights transferred to it by assignment, bequest, or otherwise.»

К нашему случаю: кривую считает и публикует само Казначейство как официальную статистику — то есть произведение правительства США, созданное сотрудником в рамках служебных обязанностей. Авторского права на него нет, значит разрешения на воспроизведение не требуется. Это **не** разрешение правообладателя: разрешать нечего.

### 2.2. Fiscal Data — единственный текст «можно копировать», и он не про эти данные

`https://fiscaldata.treasury.gov/api-documentation/`, раздел **License and Authorization** (даты публикации на странице нет):

> «The U.S. Department of the Treasury, Bureau of the Fiscal Service is committed to providing open data as part of its mission to promote the financial integrity and operational efficiency of the federal government. The data is offered free, without restriction, and available to copy, adapt, redistribute, or otherwise use for non-commercial or commercial purposes.»

Почему этот текст **нельзя** ставить основанием строки реестра для нашей кривой:

- он про данные Fiscal Data — сайта `fiscaldata.treasury.gov` и его API (`api.fiscaldata.treasury.gov`), которые ведёт Бюро фискальной службы;
- кривой доходности среди них нет: в индексе `https://fiscaldata.treasury.gov/datasets/` — 56 наборов, 187 таблиц, ни одного «Daily Treasury Par Yield Curve»; адрес-догадка `https://fiscaldata.treasury.gov/datasets/interest-rate-statistics/` редиректит на главную, то есть такой страницы нет;
- MarketPulse берёт данные с `home.treasury.gov` — другого сайта, где этот текст не опубликован.

### 2.3. `home.treasury.gov` не публикует условий переиспользования вообще

Перечень политик сайта — `https://home.treasury.gov/subfooter/site-policies-and-notices` — открыт целиком 08.12.2026. В нём 24 пункта: EO 14294, Climate Action Plan, Guidance Documents, Privacy Policy, Accessibility, Strategic Plan, Agency Financial Reports, Vulnerability Disclosure Policy, Digital Strategy, FITARA, IPv6, Plain Writing, FOIA, No FEAR Act, PIV, Sustainability, Fleet, Information Quality Guidelines, Inventory of Guidance, Security/Monitoring Notice, Small Business Contacts, FAIR Act Inventory, внешние ссылки, USA.gov, PCLIA, WPEA.

**Ни одного пункта про авторское право, лицензию или условия переиспользования контента.** Это и есть главная находка: путь «открыть Website policies в браузере и получить цитату для PASS», записанный в PR #250, ведёт в тупик — там нет текста о правах.

Проверено и глубже — `https://home.treasury.gov/subfooter/privacy-policy` целиком (4 части). Есть только «Legal Disclaimers»:

> «Endorsements — The Department of the Treasury does not endorse any commercial product, service, process, or enterprise.»

> «Warranties — The United States Government (including the Department of the Treasury) makes no warranty, express or implied … and does not represent that its use would not infringe privately owned rights.»

Вторая фраза важна для честности: Казначейство прямо не гарантирует, что использование его материалов не заденет чужих прав.

### 2.4. Лента процентных ставок — это документированный API, но без лицензии

`https://home.treasury.gov/treasury-daily-interest-rate-xml-feed`:

> «The Treasury Daily Interest Rate Feed provides daily interest rate data in Extensible Markup Language (XML). Our data feed accepts GET requests, returns XML responses, and uses standard HTTP response codes.»

Там же таблица доступности: Daily Treasury Par Yield Curve Rates — с 1990 года. `https://home.treasury.gov/developer-notice-xml-changes`:

> «The XML data feed is no longer accessible in a browser, but the feed still exists for developers to access via API.»

Ни ключа, ни регистрации, ни опубликованного лимита запросов. Условий использования данных на этих страницах нет.

### 2.5. Единственный текст Казначейства про «государственные работы» — у Бюро фискальной службы

`https://www.treasurydirect.gov/terms.htm` (Terms & Conditions; область действия — TreasuryDirect.gov, fiscal.treasury.gov и другие сайты Fiscal Service):

> «Government works generally cannot be copyrighted, though we request that we be given appropriate credit. Section 31 U.S.C. § 333 prohibits the use of names, terms, symbols, and stationery of the Department of the Treasury, as well as any colorable imitations of these items in a way that gives the false impression that Treasury is involved in their use.»

> «You should not assume anything on this site is necessarily in the public domain.»

Это ближайшее, что есть: подтверждает принцип «правительственные работы не охраняются» и добавляет реальное ограничение по оформлению (§ 333) — но написано про *другие* сайты и к нашей ленте не относится.

### 2.6. Чего больше нет (важно для «до/после»)

Старая страница `treasury.gov/SitePolicies/Pages/privacy.aspx` содержала раздел «Copyright Status»: «No copyright may be claimed for any work on this web site that was created or maintained by Federal employee in the course of their duties. Images and text appearing on this web site may be freely copied.» Цитата известна по выпуску ARL (2015), `https://www.arl.org/wp-content/uploads/2015/06/copyright-status-of-government-works.pdf`. Самой страницы на нынешнем `home.treasury.gov` нет, и дословно с первоисточника я её не подтвердил — привожу как исторический фон, а не как основание.

## 3. Ответы на шесть вопросов

| № | Вопрос | Ответ | На чём |
| --- | --- | --- | --- |
| 1 | Показ на бесплатном некоммерческом сайте | Допустим по закону; разрешения издателя нет и не требуется | § 105(a); текста Казначейства про этот набор нет |
| 2 | Хранение и исторические графики | Ограничений не заявлено; издатель сам отдаёт историю с 1990 через XML/CSV с пагинацией; сайт историю не хранит | XML-фид + Developer Notice; § 105 покрывает воспроизведение |
| 3 | Свои изменения и производные (б.п., спреды) | Ограничений не заявлено; числа — факты, спреды считает сам сайт и подписывает как арифметику. Условие: не выдавать за расчёт Казначейства | § 105; § 333 (не создавать впечатления участия); подпись в UI |
| 4 | Автоматическое получение, частота, интерфейсы | Лента — публичный документированный API для разработчиков, без ключа и без опубликованных лимитов. Наш режим ~96 запросов/сутки + понятный User-Agent | treasury-daily-interest-rate-xml-feed; developer-notice-xml-changes |
| 5 | Сторонние данные внутри публикаций | Отдельных условий не заявлено; пометок о правах третьих лиц на странице ряда и в ленте нет. Методика: кривая строится по индикативным котировкам FRBNY, публикует её Казначейство. **Вывод из отсутствия — помечен как таковой** | страница ряда, лента, Developer Notice |
| 6 | Указание источника и оговорки | Обязанности нет. Есть запрет § 333: нельзя создавать впечатление, что Казначейство участвует или одобряет. Значит: видимая подпись «Source: U.S. Department of the Treasury», ссылкана страницу ряда, отсутствие печати/логотипа Treasury, оговорка «сайт не связан с Казначейством» | TreasuryDirect Terms (§ 333); Privacy Policy («does not endorse») |

## 4. Вердикт

**Статус источника: `NOT VERIFIED`.** Решение принято 08.12.2026 и зафиксировано в реестре
(`src/data/sourceLicenses.json`) и в документе 02.

Почему не PASS и не WARNING: правило реестра — «показываем только ряды, для которых есть публичный текст
разрешения либо письменное разрешение правообладателя». Здесь нет ни того, ни другого. § 105 —
отсутствие охраны, а не разрешение; лицензия Fiscal Data — про другие наборы. **Отсутствие запрета
разрешением не считается.**

Пять вещей, которые нельзя смешивать:

1. **17 U.S.C. § 105(a)** — произведения правительства США не охраняются федеральным авторским
   правом. Это норма закона: она снимает вопрос «нужно ли разрешение», но не является разрешением
   правообладателя и не закрывает права третьих лиц.
2. **Лицензия Fiscal Data** — относится к конкретным наборам Fiscal Data (56 наборов, 187 таблиц).
   Кривой доходности среди них нет, значит на неё эта лицензия не распространяется и «автоматически
   на все данные Казначейства» не переходит.
3. **Фактическая публичная лента** — кривая и правда публикуется открыто, есть документированный API
   без ключа и регистрации, история с 1990 года. Но это характеристика доступа, а не условий
   переиспользования: их на `home.treasury.gov` нет вообще.
4. **Сторонние компоненты данных** — кривая строится по индикативным котировкам, которые собирает
   Федеральный резервный банк Нью-Йорка; издатель их не называет и о правах третьих лиц не
   оговаривает. Права на этот слой **не установлены**.
5. **Письменного подтверждения Казначейства** для нашего сценария (показ, хранение, производные,
   автоматическое получение) **нет**.

- **BLOCKED — нет.** Ни один официальный текст показ не запрещает; 31 U.S.C. § 333 ограничивает
  только оформление (не создавать впечатление участия или одобрения Казначейства).
- Путь в PASS один: ответ Казначейства на письмо. После него `status: pass`, `basis: private-permission`,
  письмо — в `docs/source-research/`.

## 5. Что в PR #250 завышено и как это исправлено

Патч `us-treasury-250-registry.patch` (7 файлов, +37/−29) применяется **после** того, как в ветке
`cost-of-money` выполнено `git merge origin/main` и конфликты в реестре и документах 02/05 разрешены
взятием версии main (#256, main = `c168e06`). Порядок целиком проверен 08.12.2026 на свежем клоне:
слияние → `git checkout --theirs` для трёх файлов → коммит слияния → `git apply` → **`npm test` 879/879**,
`eslint` и `tsc` чистые. Реестр и документы 02/05 патч не трогает: там уже лежит правда из main;
патч убирает строку «разрешённого» источника из 01, которую авто-слияние оставляет.


В PR #250 (ветка `cost-of-money`, голова `2d2c763`) утверждения опережают доказательства. Патч
`us-treasury-250-registry.patch` приводит их к решению `NOT VERIFIED`:

| Место | Было | Стало |
| --- | --- | --- |
| `src/data/sourceLicenses.json`, `status`/`basis` | `warning` / `public-text` | `not-verified` / `none` |
| `termsUrl` | `fiscaldata.treasury.gov/api-documentation/` | `home.treasury.gov/subfooter/site-policies-and-notices` (там условий нет — это и есть находка) |
| `quote` | цитата Fiscal Data как основание | § 105(a) дословно; Fiscal Data перенесена в `relatedQuote` с пометкой об области действия |
| `todo` | «открыть Website policies → PASS» | письмо в Казначейство; PASS только после ответа |
| `api/_shared/treasuryYieldCurve.js`, шапка | «Казначейство заявляет свои данные открытыми для любого использования» | «отдельных условий переиспользования Казначейство не публикует; основание — закон» |
| `TREASURY_LICENCE_URL` | ссылка на документацию Fiscal Data | ссылка на § 105 (основание), с комментарием, что лицензии для этой ленты нет |
| `src/components/CostOfMoney.tsx` | «…данные не охраняются авторским правом, Казначейство публикует их как открытые» | «…не охраняются авторским правом; отдельных условий переиспользования Казначейство не публикует; подпись — указание источника, а не знак одобрения» |

Важно: файлы `api/_shared/treasuryYieldCurve.js`, `api/cost-of-money.js` и `src/components/CostOfMoney.tsx`
в `main` отсутствуют — они живут только в PR #250. На `main` исправлены реестр и документы; правки
кода едут патчем в #250. Пока #250 не смержен и не исправлен, слот 38 в прод не выходит.

## 6. Что осталось непроверенным

- `robots.txt` и серверные лимиты `home.treasury.gov` — не запрашивал.
- Годовой XML `par-yield-curve-rates-2026.xml` 08.12.2026 не переоткрывал (проверен 07.12.2026;
  `current.json` и страница ряда проверены 08.12.2026 живьём).
- Старый текст «Copyright Status» на `treasury.gov/SitePolicies` — только вторичная ссылка (ARL, 2015);
  страница ушла в архив, дословно с первоисточника не подтверждён.
- Права на индикативные котировки, по которым строится кривая, — вопрос из письма, ответа нет.
