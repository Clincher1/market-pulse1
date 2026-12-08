# Письмо в Казначейство США — черновик запроса на письменное подтверждение

_Отправлять через форму `https://home.treasury.gov/utility/contact` (единственный официальный канал, который я нашёл; конкретный адрес электронной почты не придумываю). Копию ответа — в `docs/source-research/`, дату и номер обращения — в строку реестра `us-treasury`._

---

**Subject:** Request for written confirmation of reuse terms — Daily Treasury Par Yield Curve Rates

Dear Sir or Madam,

I maintain a small, free, non-commercial public dashboard (market-pulse1-eta.vercel.app) that shows a few official economic indicators with visible attribution to the publishing body. One of them is the **Daily Treasury Par Yield Curve Rates (CMT)** series, which I retrieve from two publicly available addresses on home.treasury.gov:

- `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rate-archives/par-yield-curve-rates-2026.xml`
- `https://home.treasury.gov/api/rates/daily_treasury_yield_curve/current.json`

The data are fetched once a day by a server-side function (at most ~96 requests per day to your servers, with an identifying User-Agent), and the extraction happens in the United States. I am writing because the pages above and the "Site Policies and Notices" page of home.treasury.gov do not contain any statement about reusing the interest rate data, while the Fiscal Data API documentation contains a reuse statement that covers Fiscal Data datasets (the par yield curve being published on home.treasury.gov instead).

I would be grateful for a short written confirmation on the following six points, as they apply to a free, non-commercial website with no advertising, no paid features and no resale of data:

1. May the Daily Treasury Par Yield Curve Rates be **displayed publicly** on such a website, with the visible attribution "Source: U.S. Department of the Treasury" and a link to the series page?
2. May the series be **stored** (a local copy of the daily observations) and used to draw **historical charts**?
3. May I **compute and display derived figures** from the same numbers — day-over-day changes in basis points and spreads such as 10-year minus 2-year — presented explicitly as my own arithmetic on Treasury data, not as a Treasury calculation or forecast?
4. Is **automated retrieval** of the XML feed and the current.json endpoint acceptable, and is there any published limit on request frequency or preferred access method that I should follow?
5. Are there any **third-party rights** in these series (for example in the underlying indicative quotations used to construct the curve) that I should acknowledge separately?
6. Do you require any **specific attribution wording or disclaimer** beyond the source line, and may I state on the page that my site is not affiliated with, endorsed by, or sponsored by the U.S. Department of the Treasury?

I am not asking for any endorsement, and I will not use the Treasury seal or logo. If a short answer by email is possible, that is entirely sufficient; I will keep it on file and adjust the site's wording accordingly.

Thank you for your time and for publishing these series.

Kind regards,
[имя, страна, контактный адрес, дата]

---

## Зачем именно эти шесть пунктов

Каждый соответствует одному виду использования, который реально есть в коде (`api/cost-of-money.js`, `api/_shared/treasuryYieldCurve.js`):

| Пункт письма | Что закрывает |
| --- | --- |
| 1 | показ чисел на бесплатном некоммерческом сайте |
| 2 | хранение истории и график за 65 наблюдений |
| 3 | спреды и изменения в базисных пунктах |
| 4 | ежедневный автоматический запрос XML и current.json |
| 5 | котировки FRBNY, из которых строится кривая (единственный возможный «чужой» слой) |
| 6 | подпись и оговорка, а также § 333 (не создавать впечатления участия Казначейства) |

Если ответ придёт утвердительный — строка `us-treasury` переводится в `pass` с `basis: private-permission`, а письмо кладётся в `docs/source-research/` без персональных данных. Если ответа не будет — строка остаётся `not-verified`, показ не включается: отсутствие запрета разрешением не считается.
