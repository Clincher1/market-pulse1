# Черновик письма в Kraken Support: границы разрешения для публичного сайта

**Не отправлено.** Отправляет владелец проекта со своей почты; агент письма не
отправляет.

**Кому:** Larry, Kraken Support / Kraken Market Data Team — адрес из переписки; резервный
адрес из документации API: marketdata@kraken.com.
**От:** [ФИО владельца проекта], [e-mail владельца].
**Дата:** [дата отправки].
**Основание:** письмо Kraken Market Data Team от 06.12.2026
(`docs/source-research/kraken-support-2026-12-06.md`) и второй ответ от 07.12.2026
(записан пересказом в `docs/TZ-FULL-GUIDE.md` §7.3).

Зачем письмо: в первом ответе показ данных разрешён, но там же сказано, что данные
должны оставаться «for your own benefit» и что при «customer-facing product,
third-party access, publication or distribution» нужно связаться заранее. Наш сайт —
публичный, поэтому разрешение нужно подтвердить одним однозначным ответом.

---

## English (отправлять этот текст)

Subject: Clarification: is our public non-commercial site covered by the market-data
permission you sent on 6 Dec 2026?

Hello Larry,

Thank you for the detailed answer of 6 December 2026 about Kraken market data. I want to
make sure I do not read it more broadly than you intended, so I would like to confirm one
scenario in writing before we rely on it.

**What our site is.** Market Pulse (https://market-pulse1-eta.vercel.app/) is a free,
non-commercial information site. There is no advertising, no paid tier, no subscription
and we do not sell data. Any visitor can open it without registering. From Kraken we use
BTC/USD only: the latest trade price on a tile, one daily candle series for a chart, and
percentage changes that we compute ourselves. The Kraken data is stored in our own
database to run the site. Every number is labelled with its source ("Data: Kraken").

**What we do not do.** We do not resell, sub-licence or redistribute Kraken data. We do
not run a public API or data feed on it. We do not offer bulk or archival downloads of
Kraken data, and we do not publish it as a dataset: our public historical archive page
deliberately excludes Kraken series. We respect your API documentation and rate limits
(currently at most 300 requests per day, with at least five minutes between requests).

**Questions.**

1. Does the display permission in your letter cover this model specifically — a public
   website where anonymous visitors see Kraken quotes, a chart and derived percentage
   changes? Our reading is that this may fall under "third-party access" or
   "publication", which your letter asked us to review first, so we would rather confirm
   than assume.

2. If the answer is yes, does it also hold for a non-commercial public site that later
   accepts donations or unobtrusive sponsorship? And would anything change if the site
   ever became commercial — that is, what exactly counts as commercial use for you?

3. Do you need anything else from us to make this a definite written confirmation
   (for example a specific attribution wording, a link, or a page describing our use)?

4. One small boundary we want to be explicit about. Our chart has a "Download CSV"
   button that saves the points of the chart currently visible on the screen — at most
   about 30 dated daily values, with the date, the value, the unit, the series name and
   "Data: Kraken" in the file. It is not a bulk export and not an API, but it is a file
   with your data in it. Is that acceptable as part of displaying the chart, or would you
   prefer that we disable that button for Kraken-derived series? We will follow your
   preference either way.

Thank you for your time. A short reply is enough — I will keep it on file as the basis
for how we use Kraken data.

Best regards,
[Name]
[Email]
[Site]

---

## Русский пересказ вопросов (для владельца, не отправлять)

1. Распространяется ли разрешение из письма на публичный сайт, где анонимные
   посетители видят котировки, график и наши проценты? Мы читаем это как «third-party
   access / publication», поэтому спрашиваем, а не предполагаем.
2. Допустима ли некоммерческая публичная модель с пожертвованиями или скромной
   спонсорской строкой; что именно считается коммерческим использованием.
3. Что нужно от нас, чтобы ответ стал однозначным письменным подтверждением
   (формулировка атрибуции, ссылка, страница с описанием использования).
4. Кнопка CSV графика: ≤ 30 точек видимого графика с датой, значением, единицей и
   подписью «Data: Kraken». Это допустимая часть показа графика или вы предпочитаете,
   чтобы для рядов Kraken кнопка была выключена? Сделаем так, как ответите.

## Что сделать с ответом

1. Сохранить дословный текст в `docs/source-research/` рядом с письмом 06.12.2026
   (без персональных данных сотрудника поддержки; имя и дата нужны для проверки).
2. Обновить `src/data/sourceLicenses.json`: строку `kraken` — статус (`pass` только при
   полном покрытии публичного показа), `restrictions`, убрать `todo`.
3. Обновить `Источники API/01-Разрешённые-источники.md` и
   `docs/SOURCE-USAGE-POLICY.md` (§4.1, §5, §7).
4. Если ответ ограничивает публичный показ — выключить BTC-плитку, график и CSV для
   этого ряда, ряд оставить в базе как данные (не удалять историю).
