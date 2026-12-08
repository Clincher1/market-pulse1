# Черновик письма в GoldPrice.dev: три уточнения по условиям Free-тарифа

Не отправлено. Основание: Terms of Service v0.8.0 (вступили в силу 2026-11-30),
https://goldprice.dev/terms — раздел 6 «Commercial Use and Redistribution».
Текущее использование (показ цены на сайте, хранение, графики, расчёт изменений,
видимая ссылка-кредит) текстом разрешено. Ниже — три поверхности, которые мы
сами считаем пограничными и не хотим трактовать в свою пользу.

Кому: hello@goldprice.dev. От: [ФИО владельца проекта], [e-mail]. Дата: [дата].

---

**English (отправлять этот текст)**

Subject: Free tier — three clarifications for a non-commercial market-data site

Hello,

I run Market Pulse (https://market-pulse1-eta.vercel.app/), a non-commercial
informational site. We use a Free-tier API key stored on our server, show the
XAU/USD spot price with a visible "GoldPrice.dev" link next to every price
(tile, table, derived ruble-per-gram card, Telegram post), keep prices in our
own database to run the site, build charts and compute percentage changes.
We do not expose your key, do not resell, and do not offer a price feed.

Could you please confirm whether the following three surfaces are covered by
the Free-tier display rights, or need a separate written agreement:

1. **Backend for our own site.** Our site's frontend reads the stored daily
   gold observations from our own backend (Supabase REST with a public
   anonymous key embedded in the site's JavaScript). It exists only to render
   our own pages; we do not document or promote it as an API. Is this
   "running your app" or "passing data on through your own API"?

2. **Static snapshot in a public repository.** Twice an hour we freeze the
   numbers currently shown on the site (including the last few gold
   observations) into a JSON file that the static page is built from. That
   file is committed to the site's public source repository. Is that a
   "dataset" under Section 6?

3. **Market Memory page.** A separate page of the site lists dated historical
   observations by instrument (gold among them) in a table with the provider
   named. Is this "showing prices in your app" or a "competing data product"?

If any of the three needs a separate agreement, we will disable that surface
on the Free tier until it is in place.

Thank you,
[Name]
[Email]

---

**Русский (для владельца проекта — суть вопросов)**

1. История золота отдаётся нашему же фронтенду через REST Supabase с публичным
   anon-ключом — это «работа приложения» или «передача данных через свой API»?
2. Статический снимок (data/snapshot.json) с несколькими точками золота лежит
   в публичном репозитории сайта — это «набор данных» по разделу 6?
3. «Память рынка» — отдельная страница с таблицей датированных наблюдений,
   включая золото, — это «показ цен в приложении» или «конкурирующий продукт»?

Если что-то из этого требует отдельного договора — поверхность выключается до
его заключения. После ответа: сохранить письмо (без персональных данных) в этом
каталоге, обновить строку `goldprice-dev` в `src/data/sourceLicenses.json`
(убрать `todo`, записать ответ и дату в `restrictions`).
