# Radar Price — черновик запроса на письменное подтверждение

**Кому:** support@radarprice.org
**Тема:** Free plan — written confirmation for public display, storage and history
**Статус:** черновик. Не отправлен. Владелец отправляет сам (или подтверждает текст агенту).

Контекст для владельца: это единственный из трёх проверенных поставщиков (SiftingIO, TickBase, Radar Price), который технически и юридически может закрыть дневную историю XAG/XPT/XPD. Всё, что мешает поставить `APPROVED`, — отсутствие прямой формулировки о хранении и о том, что значит «bulk». Письмо закрывает ровно эти пробелы.

---

## Письмо (English, готово к отправке)

**Subject:** Free plan — written confirmation for public display, storage and history

Hello,

I run **MarketPulse**, a small non-commercial website that publishes precious-metals prices. It carries no advertising and generates no revenue; access is free for visitors.

We would like to use the Radar Price API on the **Free plan** — one key, kept server-side only, roughly 5 requests a day: one `/v1/overview` call covering GOLD, SILVER, PLATINUM and PALLADIUM, plus occasional `/v1/chart` calls. We would show the credit you ask for ("Data by Radar Price", linked to radarprice.org) next to the prices. We will not resell access to the API, proxy your endpoints as our own, or offer a competing data feed.

Your Terms say: "For automated access use our free API and credit the site" and "You may not copy the data in bulk or resell it." Before we build on that, could you confirm in writing:

1. **Public display.** May we show the GOLD, SILVER, PLATINUM and PALLADIUM prices from the Free plan publicly on this non-commercial website?
2. **Storage.** May we store the quotes we fetch in our own database, rather than only caching them in memory?
3. **Public charts.** May we publish historical charts built from values retrieved through the API?
4. **Initial backfill.** May we make a one-off download of the 5 years of daily history available on the Free plan (a few `/v1/chart` calls per metal), and keep those series?
5. **"Bulk".** What exactly does "may not copy the data in bulk" prohibit? Specifically: is a one-off 5-year backfill for four metals, or a daily snapshot stored indefinitely, inside or outside that limit?
6. **Scheduled polling.** May we poll the API on a schedule (for example every few hours) and display the results on the site?
7. **Attribution.** What exact credit do you require — the wording, whether it must be a clickable link to radarprice.org, and where it must appear relative to the prices (on the same page, under each figure, or in a footer/data-source note)?
8. **After termination.** If we stop using the API, may we keep showing the history we already stored, or must it be deleted?

A short reply is enough; I would like to keep it on file as the basis for how we use the data. If it helps, I am happy for you to state the answers as conditions we must meet.

Thank you,
[Имя]
MarketPulse — [URL]

---

## Перевод для владельца (русский)

**Тема:** Тариф Free — письменное подтверждение показа, хранения и истории

Здравствуйте!

Я веду **MarketPulse** — небольшой некоммерческий сайт с ценами на драгоценные металлы. Рекламы нет, дохода нет, доступ бесплатный.

Хотим использовать API Radar Price на **тарифе Free**: один ключ, только на сервере, примерно 5 запросов в день — один вызов `/v1/overview` на GOLD, SILVER, PLATINUM и PALLADIUM плюс изредка `/v1/chart`. Указание источника, которое вы требуете («Data by Radar Price» со ссылкой на radarprice.org), поставим рядом с ценами. Перепродавать доступ к API, выдавать ваши эндпоинты за свои и делать конкурирующий фид мы не будем.

В ваших условиях сказано: «For automated access use our free API and credit the site» и «You may not copy the data in bulk or resell it». Прежде чем строить на этом, подтвердите, пожалуйста, письменно:

1. **Публичный показ.** Можно ли публично показывать цены GOLD, SILVER, PLATINUM и PALLADIUM с тарифа Free на этом некоммерческом сайте?
2. **Хранение.** Можно ли сохранять полученные котировки в собственной базе данных, а не только держать их в памяти как кэш?
3. **Публичные графики.** Можно ли публиковать исторические графики, построенные по значениям, полученным через API?
4. **Первоначальная загрузка.** Можно ли один раз скачать доступные на Free 5 лет дневной истории (несколько вызовов `/v1/chart` на металл) и хранить эти ряды?
5. **«Bulk».** Что именно запрещает «may not copy the data in bulk»? Конкретно: разовая загрузка 5 лет по четырём металлам или ежедневный снимок, хранимый бессрочно, — это в пределах запрета или нет?
6. **Регулярный опрос.** Можно ли опрашивать API по расписанию (например, раз в несколько часов) и показывать результат на сайте?
7. **Атрибуция.** Какое указание источника обязательно: точная формулировка, должна ли это быть кликабельная ссылка на radarprice.org и где её размещать относительно цен (на той же странице, под каждой цифрой или в подвале/примечании об источнике)?
8. **После прекращения.** Если мы перестанем пользоваться API, можно ли продолжать показывать уже сохранённую историю, или её нужно удалить?

Достаточно короткого ответа; хочу сохранить его как основание для того, как мы используем данные. Если удобно, можете сформулировать ответы как условия, которые мы обязуемся соблюдать.

Спасибо,
[Имя]
MarketPulse — [URL]

---

## Какие ответы позволят поставить `APPROVED`

Статус повышается только при **письменном** ответе, а не при устном «да» в чате. Минимально достаточный набор:

| № | Ответ, который закрывает вопрос | Что считается недостаточным |
|---|---|---|
| 1 | «Да, публичный показ на некоммерческом сайте разрешён» | «Смотрите наши условия» без конкретики |
| 2 | «Да, хранение в своей БД разрешено» | «Кэшируйте ответы» (кэш ≠ БД) |
| 3 | «Да, публичные графики из полученных значений разрешены» | «Используйте виджет» (виджет ≠ свои графики) |
| 4 | «Да, разовая загрузка 5 лет допустима» | «История доступна на платных тарифах» (значит, backfill запрещён) |
| 5 | Явное определение: что считается bulk, а что — нормальным использованием | Молчание или отсылка к «common sense» |
| 6 | «Да, опрос по расписанию в пределах квоты разрешён» | «Не чаще X» без указания, разрешён ли показ |
| 7 | Конкретная формулировка + требование ссылки | «Credit the site» без деталей |
| 8 | Либо «можно оставить», либо «удалить в течение N дней» — оба варианта рабочие, важно знать заранее | Молчание (тогда считаем, что показ после прекращения не разрешён) |

**Итоговая логика статуса:**

- `APPROVED` — ответы 1, 2, 3, 4, 6 положительные, 5 и 7 содержат конкретику, 8 даёт однозначный режим (оставить или удалить). Дополнительно: в ответе не должно быть слов «evaluation», «internal use», «trial», «non-commercial licence required».
- `WARNING` (текущее состояние) — ответ положительный по показу, но хранение/история/атрибуция остаются размытыми.
- `BLOCKED` — ответ отрицательный по п. 1 или 2, либо требование платного тарифа для публичного показа, либо запрет на любой backfill истории.

Отдельно фиксируется: даже при `APPROVED` Radar Price остаётся **вторичным** источником. 150 запросов/мес — это ~5 снимков в день, а цены помечены как индикативные (`status: indicative`/`delayed`), поэтому в карточке «цена сейчас» они могут расходиться с gold-api.com. Роль источника — дневная история XAG/XPT/XPD и ночная сверка, не live-фид.

---

## Связанные материалы

- `docs/source-research/precious-metals-sources-2026-12-09.md` — §4.20 (разбор Radar Price), §8 вопрос 24, журнал QA.
- `docs/source-research/goldprice-dev-clarification-draft.md` — аналогичный черновик по GoldPrice.dev, можно переиспользовать тон и структуру.
