# Письмо Kraken Support: Market Data Team, 06.12.2026

**Отправитель:** Larry, Kraken Support (Market Data Team)
**Получатель:** владелец проекта Market Pulse
**Дата:** 06.12.2026
**Тема:** условия использования рыночных данных Kraken через API
**Как получено:** текст передан владельцем проекта 09.12.2026; оригинал — в его почте.
**Статус письма:** разрешение поставщика, не публичный текст условий.
**Что это меняет в реестре:** строка `kraken` получает записанное письменное
основание; статус остаётся `warning` (причины — в `docs/SOURCE-USAGE-POLICY.md` §5).

Учётных данных, токенов и вложений в файле нет. Имя сотрудника поддержки указано
намеренно: иначе письмо нельзя проверить у Kraken.

---

## Полный текст (английский, дословно)

> Thank you for reaching out to the Kraken Market Data Team.
>
> You may programmatically collect Kraken market data, store it, and perform analytics
> as long as you are not selling, redistributing, or providing downloads of the
> underlying data. Displaying market data would be permitted thus this would not require
> a license or written approval. Additionally, there are no data retention or deletion
> policies and derived metrics are yours to do with as you please. AI/ML usage is
> permitted. Attribute is preferred but not required, typically we have seen it as
> Market Data: Kraken
>
> Please ensure that the data and any access to it remain for your own benefit and are
> not sold, redistributed, sub-licensed, published as a data service, or otherwise made
> available to third parties. Your use must also comply with the applicable Kraken Terms
> of Service, API documentation, rate limits, and applicable law.
>
> If your plans change to include a customer-facing product, third-party access,
> publication or distribution of the data, or any commercial use outside the above
> mentioned, please contact us before proceeding so we can review the specific use case.
>
> You can review the applicable terms here:
>
> - https://www.kraken.com/legal/global-terms
> - https://www.kraken.com/legal/eea-terms

---

## Что письмо покрывает прямо

| Сценарий | Формулировка |
| --- | --- |
| Программное получение данных | «You may programmatically collect Kraken market data» |
| Хранение | «store it»; «there are no data retention or deletion policies» |
| Аналитика и производные показатели | «perform analytics»; «derived metrics are yours to do with them as you please» |
| AI/ML | «AI/ML usage is permitted» |
| Показ рыночных данных | «Displaying market data would be permitted thus this would not require a license or written approval» |
| Атрибуция | «Attribute is preferred but not required», пример подписи: «Market Data: Kraken» |

## Что письмо ограничивает

- нельзя продавать, распространять и отдавать скачиванием сами данные;
- данные должны оставаться «for your own benefit» и не быть «made available to third
  parties»;
- нельзя публиковать данные «as a data service», нельзя sub-licence;
- нужно соблюдать Terms of Service, документацию API, лимиты и закон;
- при переходе к «customer-facing product, third-party access, publication or
  distribution of the data» или коммерческому использованию — **сначала связаться**.

## Наш вывод (интерпретация, не текст поставщика)

Письмо разрешает внутренний сценарий и показ данных без лицензии, но его же
формулировки оставляют публичный сайт с анонимными посетителями за рамками «own
benefit» и прямо относят публикацию к случаям, где нужно предварительное согласование.
Поэтому письмо **не закрывает** нашу публичную модель окончательно и не даёт права на
архив, экспорт и собственный API.

Подробный разбор предложений и границ — `docs/SOURCE-USAGE-POLICY.md` §5.

## Открытые дефекты записи

1. **Второй ответ (07.12.2026)** существует только как пересказ в
   `docs/TZ-FULL-GUIDE.md` §7.3 (тикет #23729753). Дословного текста в репозитории нет,
   поэтому подтверждение публичного показа и графиков опирается на пересказ.
2. **Дата расходится:** это письмо — 06.12.2026, запись в справочнике относит ответ к
   07.12.2026. Возможно, это два разных сообщения одной переписки; нужна сверка с
   почтой владельца.
3. **Формулировка о согласовании расходится:** справочник §7.3 утверждает
   «дополнительное письменное согласование не требуется», письмо 06.12 просит
   связаться при публикации. Пока расхождение не снято, статус источника — `warning`.

## Что сделать дальше

1. Владельцу — сверить даты и тикеты в почте, сохранить дословный текст второго
   ответа в этот каталог рядом с этим файлом.
2. Отправить уточняющее письмо (черновик:
   `docs/source-research/kraken-public-display-clarification-draft.md`), получить один
   однозначный ответ на три вопроса: публичный сайт, коммерческая модель, CSV графика.
3. После ответа — обновить `src/data/sourceLicenses.json` (строка `kraken`), каталог
   `Источники API/01` и `docs/SOURCE-USAGE-POLICY.md` §4.1 и §5.
