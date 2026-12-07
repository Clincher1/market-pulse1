import type { ReactNode } from 'react';
import { m as motion } from 'framer-motion';
import type { LucideIcon } from 'lucide-react';
import {
  BookOpen,
  CheckCircle2,
  Clock,
  Database,
  Eye,
  Info,
  Landmark,
  LineChart,
  Newspaper,
  Percent,
  RefreshCw,
  Scale,
  ShieldQuestion,
  Target,
  TriangleAlert,
  Zap,
} from 'lucide-react';
import GuideLink from './GuideLink';
import SourceLicenses, { RetiredSources } from './SourceLicenses';

/**
 * Руководство по сайту. Правило, по которому оно написано: каждое
 * утверждение здесь либо видно на экране прямо сейчас (и тогда рядом стоит
 * ссылка «где смотреть»), либо его здесь нет. Руководство не описывает
 * возможностей, которых у сайта нет: обещание, которое нельзя проверить
 * нажатием, — это и есть та самая неправда, от которой мы уходим.
 *
 * Якоря (#guide-russia, #guide-assets и остальные) используются ссылками из
 * рабочих разделов — их нельзя переименовывать.
 */

type GuideSectionProps = {
  id: string;
  eyebrow: string;
  title: string;
  icon: LucideIcon;
  children: ReactNode;
};

function GuideSection({ id, eyebrow, title, icon: Icon, children }: GuideSectionProps) {
  return (
    <motion.section
      id={id}
      initial={false}
      whileInView={{ y: 0 }}
      viewport={{ once: true, margin: '-80px' }}
      transition={{ duration: 0.45, ease: 'easeOut' }}
      className="scroll-mt-[var(--space-6)] rounded-[var(--radius)] border border-border-subtle bg-bg-card p-[var(--space-3)] shadow-lg lg:p-[var(--space-4)]"
    >
      <div className="mb-[var(--space-3)] flex items-start gap-[var(--space-2)]">
        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-rose-300/25 bg-rose-400/10 text-rose-800">
          <Icon className="h-5 w-5" />
        </div>
        <div>
          <div className="mb-[var(--space-1)] text-xs font-bold uppercase tracking-[0.14em] text-rose-800">
            {eyebrow}
          </div>
          <h2 className="text-2xl font-extrabold tracking-tight text-text-primary sm:text-[28px]">
            {title}
          </h2>
        </div>
      </div>
      <div className="space-y-[var(--space-2)]">{children}</div>
    </motion.section>
  );
}

/** Три коротких блока одного раздела: что видно, что значит, чего не утверждаем. */
function GuideBlocks({
  see,
  means,
  limits,
}: {
  see: ReactNode;
  means: ReactNode;
  limits: ReactNode;
}) {
  return (
    <div className="grid gap-[var(--space-2)] lg:grid-cols-3">
      <div className="rounded-xl border border-cyan-300/20 bg-cyan-400/[0.06] p-[var(--space-2)]">
        <div className="mb-[var(--space-1)] flex items-center gap-[var(--space-1)] text-xs font-extrabold uppercase tracking-[0.1em] text-cyan-800">
          <Eye className="h-4 w-4" aria-hidden="true" /> Что видно
        </div>
        <div className="text-sm leading-relaxed text-text-secondary">{see}</div>
      </div>
      <div className="rounded-xl border border-emerald-300/20 bg-emerald-400/[0.06] p-[var(--space-2)]">
        <div className="mb-[var(--space-1)] flex items-center gap-[var(--space-1)] text-xs font-extrabold uppercase tracking-[0.1em] text-emerald-800">
          <Info className="h-4 w-4" aria-hidden="true" /> Что значит
        </div>
        <div className="text-sm leading-relaxed text-text-secondary">{means}</div>
      </div>
      <div className="rounded-xl border border-amber-300/20 bg-amber-400/[0.06] p-[var(--space-2)]">
        <div className="mb-[var(--space-1)] flex items-center gap-[var(--space-1)] text-xs font-extrabold uppercase tracking-[0.1em] text-amber-900">
          <TriangleAlert className="h-4 w-4" aria-hidden="true" /> Чего не утверждаем
        </div>
        <div className="text-sm leading-relaxed text-text-secondary">{limits}</div>
      </div>
    </div>
  );
}

const navItems = [
  { label: 'С чего начать', href: '#guide-start', icon: BookOpen },
  { label: 'Россия', href: '#guide-russia', icon: Landmark },
  { label: 'Активы и графики', href: '#guide-assets', icon: LineChart },
  { label: 'Стоимость денег', href: '#guide-money', icon: Percent },
  { label: 'Бриф', href: '#guide-brief', icon: Zap },
  { label: 'Новости', href: '#guide-news', icon: Newspaper },
  { label: 'Что меняется', href: '#guide-changes', icon: Target },
  { label: 'Свежесть данных', href: '#guide-data-quality', icon: RefreshCw },
  { label: 'Вопросы', href: '#guide-faq', icon: ShieldQuestion },
];

export default function AnalyticsGuide() {
  return (
    // id="guide" — адрес экрана гида: по нему ведут ссылки «Гид» из шапки,
    // подвала и карточки-тизера. Без самого элемента такой переход работает
    // только через hashchange-роутер, а как якорь ведёт в никуда.
    <div id="guide" className="scroll-mt-[var(--space-6)] space-y-[var(--space-3)] lg:space-y-[var(--space-4)]">
      <section
        id="guide-start"
        aria-labelledby="guide-start-title"
        className="scroll-mt-[var(--space-6)] rounded-[var(--radius)] border border-border-subtle bg-bg-card p-[var(--space-3)] shadow-lg lg:p-[var(--space-4)]"
      >
        <div className="text-xs font-extrabold uppercase tracking-[0.16em] text-rose-800">
          Руководство
        </div>
        <h2 id="guide-start-title" className="mt-[var(--space-1)] text-3xl font-extrabold tracking-tight text-text-primary sm:text-4xl">
          Как читать этот сайт за две минуты
        </h2>
        <p className="mt-[var(--space-2)] max-w-3xl text-base leading-relaxed text-text-secondary">
          Сайт фиксирует то, что происходит на рынках, и показывает источник у каждого
          числа. Он не предсказывает цены и не даёт рекомендаций. Раздел «Что меняется»
          показывает факты о движении рядов, которые можно проверить по графику.
        </p>

        <div className="mt-[var(--space-3)] grid gap-[var(--space-2)] sm:grid-cols-3">
          <div className="rounded-xl border border-cyan-300/25 bg-cyan-400/[0.07] p-[var(--space-2)]">
            <div className="text-xs font-extrabold uppercase tracking-[0.1em] text-cyan-800">
              1 · Факт
            </div>
            <p className="mt-[var(--space-1)] text-sm leading-relaxed text-text-secondary">
              Цена, время, источник. Курсы и ставки Банка России, мировые котировки.
            </p>
          </div>
          <div className="rounded-xl border border-emerald-300/25 bg-emerald-400/[0.07] p-[var(--space-2)]">
            <div className="text-xs font-extrabold uppercase tracking-[0.1em] text-emerald-800">
              2 · Измерение
            </div>
            <p className="mt-[var(--space-1)] text-sm leading-relaxed text-text-secondary">
              Арифметические изменения в опубликованных рядах. Рядом показаны точки
              сравнения и способ расчёта.
            </p>
          </div>
          <div className="rounded-xl border border-slate-300/25 bg-slate-400/[0.07] p-[var(--space-2)]">
            <div className="text-xs font-extrabold uppercase tracking-[0.1em] text-slate-700">
              3 · Проверка
            </div>
            <p className="mt-[var(--space-1)] text-sm leading-relaxed text-text-secondary">
              Источники, даты наблюдений и формулы доступны рядом с числами.
              Состояние источников и результаты самопроверки — на странице системы.
            </p>
          </div>
        </div>

        <nav aria-label="Разделы руководства" className="mt-[var(--space-3)] flex flex-wrap gap-[var(--space-1)]">
          {navItems.map(({ label, href, icon: Icon }) => (
            <a
              key={href}
              href={href}
              className="inline-flex min-h-11 items-center gap-[var(--space-1)] rounded-full border border-slate-200 bg-slate-50 px-[var(--space-2)] py-[var(--space-1)] text-xs font-bold text-text-secondary transition-colors hover:border-slate-200 hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-rose-300"
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              {label}
            </a>
          ))}
        </nav>
      </section>

      <GuideSection
        id="guide-overview"
        eyebrow="Главное различие"
        title="Факт, расчёт, проверка"
        icon={Scale}
      >
        <p className="max-w-3xl text-sm leading-relaxed text-text-secondary">
          Рыночные значения показываются отдельно от вычислений.
          Совпадение по времени не выдаётся за объяснение причины.
        </p>
        <div
          className="overflow-x-auto focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-cyan-200"
          tabIndex={0}
          role="group"
          aria-label="Таблица «факт, измерение, гипотеза»: прокручивается по горизонтали стрелками."
        >
          <table className="w-full min-w-[560px] text-left text-sm">
            <thead className="text-xs uppercase tracking-wider text-text-secondary">
              <tr>
                <th scope="col" className="py-[var(--space-1)] pr-[var(--space-2)] font-bold">Слой</th>
                <th scope="col" className="py-[var(--space-1)] pr-[var(--space-2)] font-bold">Где на сайте</th>
                <th scope="col" className="py-[var(--space-1)] font-bold">Что можно утверждать</th>
              </tr>
            </thead>
            <tbody className="text-text-secondary">
              <tr className="border-t border-slate-200">
                <td className="py-[var(--space-1)] pr-[var(--space-2)] font-bold text-cyan-800">Факт</td>
                <td className="py-[var(--space-1)] pr-[var(--space-2)]">Россия и бизнес, Мировые рынки, Новости</td>
                <td className="py-[var(--space-1)]">«Такое значение было в такое время у такого источника»</td>
              </tr>
              <tr className="border-t border-slate-200">
                <td className="py-[var(--space-1)] pr-[var(--space-2)] font-bold text-emerald-800">Измерение</td>
                <td className="py-[var(--space-1)] pr-[var(--space-2)]">Что меняется, бриф, графики с датами</td>
                <td className="py-[var(--space-1)]">«Вот как мы это посчитали, вот формула»</td>
              </tr>
              <tr className="border-t border-slate-200">
                <td className="py-[var(--space-1)] pr-[var(--space-2)] font-bold text-text-secondary">Проверка</td>
                <td className="py-[var(--space-1)] pr-[var(--space-2)]">Источники и состояние системы</td>
                <td className="py-[var(--space-1)]">«Данные прошли указанные проверки на момент отчёта»</td>
              </tr>
            </tbody>
          </table>
        </div>
      </GuideSection>

      <GuideSection
        id="guide-russia"
        eyebrow="01 · Синий раздел"
        title="Россия: первичные рыночные значения и заголовки"
        icon={Landmark}
      >
        <GuideBlocks
          see={
            <>
              Официальные курсы Банка России, его ключевая ставка, RUONIA,
              инфляция и международные резервы. У каждой плитки показаны
              источник, единица измерения и дата или время значения. Отдельной
              строкой — золото в рублях за грамм как расчёт сайта (мировой спот ×
              официальный курс ЦБ), а не биржевая котировка: формула напечатана рядом. Ниже — заголовки
              российских деловых лент с издателем, временем публикации и ссылкой.
            </>
          }
          means={
            <>
              Изменения рядом с показателями — арифметические сравнения опубликованных
              значений. База и единица подписаны; разности ставок выражаются в процентных
              пунктах. «Деньги бизнеса» показывает формулы, которые можно пересчитать
              из стоящих рядом исходных чисел.
            </>
          }
          limits={
            <>
              Заголовки не ранжируются по модельной важности, тональности или предполагаемому
              влиянию. Сайт не выводит из публикации, кто или что изменит курс, и не считает
              совпадение по времени доказательством причины. Официальный курс ЦБ и биржевая
              цена — разные значения с разным расписанием; биржевые котировки сайт не показывает.
            </>
          }
        />
        <GuideLink href="/russia" label="Открыть раздел «Россия и бизнес»" mobileLabel="К разделу" />
      </GuideSection>

      <GuideSection
        id="guide-assets"
        eyebrow="02 · Мировые рынки"
        title="Тепловая карта: цвет — это шкала, а не оценка"
        icon={LineChart}
      >
        <GuideBlocks
          see={
            <>
              Семь плиток: USD/EUR, Brent, золото, серебро, платина, палладий, биткоин. На плитке цена,
              время, на которое она получена, изменение за выбранный горизонт и мини-линия
              последних значений.
            </>
          }
          means={
            <>
              Насыщенность цвета нормирована, и шкала написана на самой плитке. Она
              разная у каждого актива: ±0,8 % у USD/EUR, ±2,5 % у золота, ±3 % у платины,
              ±4 % у Brent, серебра и палладия, ±6 % у биткоина. Это не оценка важности, а разный размер
              обычного дневного движения. При переключении на неделю или месяц шкала
              расширяется пропорционально корню из числа наблюдений.
            </>
          }
          limits={
            <>
              Мини-линия не имеет ни оси цены, ни оси времени: точки в ней стоят на
              равном расстоянии независимо от дат, поэтому пропуски в наблюдениях на ней
              не видны и сравнивать наклон между активами нельзя. Площадь плитки одинакова
              у всех и ничего не кодирует.
            </>
          }
        />
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-[var(--space-2)] text-sm leading-relaxed text-text-secondary">
          <strong className="text-text-primary">Что именно нарисовано на графике.</strong>{' '}
          Ось X линейна по календарным датам источника и подписана четырьмя датами.
          На графике <strong className="text-text-primary">дневные наблюдения</strong>: у золота — последнее полученное нами значение gold-api.com за завершённые UTC-сутки (не официальный close), у остальных — закрытия источника;
          внутридневных максимумов и минимумов там нет, объёма нет, это не торговый
          график. Ось Y без делений: подписаны только максимум и минимум периода, а точное
          значение точки показывается при наведении или касании. Цвет линии означает знак
          изменения за период, а не силу движения.
        </div>
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-[var(--space-2)] text-sm leading-relaxed text-text-secondary">
          <strong className="text-text-primary">Нажмите на плитку</strong> — откроется
          панель: график за 30, 90 или 180 календарных дней, изменение периода, минимум и
          максимум с датами, источник и блок «Проверить данные». В нём — те самые точки, из
          которых построена линия: дата, закрытие, изменение к предыдущему закрытию, имя
          ряда и провайдер. Показаны последние 30 записей выбранного периода; если их
          больше, под таблицей сказано, сколько всего.
        </div>
        <div className="rounded-xl border border-cyan-300/25 bg-cyan-400/[0.07] p-[var(--space-2)] text-sm leading-relaxed text-cyan-800">
          Сегодняшний незакрытый день на график не попадает: он ещё меняется, а закрытый —
          нет. Где это сработало, под графиком есть отдельная пометка с датой последнего
          закрытия. Если датированной истории по активу нет, вместо неё показывается
          график по последним сохранённым наблюдениям без оси дат, и это подписано.
        </div>
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-[var(--space-2)] text-sm leading-relaxed text-text-secondary">
          Горизонты плитки — это <strong className="text-text-primary">наблюдения, а не
          календарные дни</strong>: неделя — пять переходов, месяц — до 29.
          День — цена к предыдущему закрытию (у золота — к последнему нашему наблюдению завершённых UTC-суток; без базы процент не показывается),
          не разность двух точек графика. Для недели и месяца берётся разница
          между последним и N-м сохранённым значением. Поэтому «неделя» на карте и неделя
          в календаре могут расходиться.
        </div>
        <GuideLink href="/world" label="Открыть мировые рынки" mobileLabel="К рынкам" />
      </GuideSection>

      <GuideSection
        id="guide-money"
        eyebrow="02 · Стоимость денег"
        title="Кривая Казначейства: одно наблюдение, одна дата, один издатель"
        icon={Percent}
      >
        <GuideBlocks
          see={
            <>
              Кривая доходности Казначейства США из 14 сроков на одну дату: доходность каждого срока,
              изменение к предыдущему наблюдению издателя в базисных пунктах, заголовок «10 лет»,
              три спреда (10 лет − 2 года, 10 лет − 3 месяца, 30 лет − 10 лет) и линия 10 лет
              за последние 65 наблюдений. Рядом — дата наблюдения, время публикации и ссылка
              на страницу ряда у издателя.
            </>
          }
          means={
            <>
              Par yield (CMT) — доходность в % годовых, по которой рынок готов ссужать доллары США
              на данный срок государству; от неё считаются ставки по кредитам и оценка активов.
              Изменение считается к предыдущему наблюдению издателя (предыдущему рабочему дню),
              а не к «вчера» в календаре. Спред — разность двух сроков одной и той же кривой
              в базисных пунктах: 1 б.п. = 0,01 процентного пункта.
            </>
          }
          limits={
            <>
              Это не котировка и не прогноз. Кривая публикуется раз в рабочий день около 16:00
              по Нью-Йорку; наблюдение старше 10 дней сайт не показывает как текущее. Ось сроков
              на графике логарифмическая, точки соединены отрезками без сглаживания; это не цены
              облигаций и не доходности конкретных бумаг. Отрицательный спред называется фактом
              арифметики, а не выводом о будущем.
            </>
          }
        />
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-[var(--space-2)] text-sm leading-relaxed text-text-secondary">
          <strong className="text-text-primary">Почему источник один.</strong>{' '}
          Кривую считает и публикует само Казначейство США (слот 38). Данные правительства США
          не охраняются авторским правом (17 U.S.C. § 105), ведомство заявляет свои данные открытыми;
          сайт ставит подпись «Source: U.S. Department of the Treasury» и дату наблюдения у каждого числа.
          Чужой пересказ кривой был бы другим рядом с другой методикой, поэтому замены и выбора нет:
          не ответил издатель — блок говорит «источник не ответил», а не показывает резервные числа.
        </div>
        <div className="rounded-xl border border-cyan-300/25 bg-cyan-400/[0.07] p-[var(--space-2)] text-sm leading-relaxed text-cyan-800">
          Спреды и изменения — арифметика сайта по числам той же кривой, формулы напечатаны рядом
          с результатом, каждое слагаемое можно пересчитать на бумаге. Раздел будет пополняться
          другими первоисточниками стоимости денег (ЕЦБ, BIS) — каждый со своей строкой в реестре лицензий.
        </div>
        <GuideLink href="/world#cost-of-money" label="Открыть стоимость денег" mobileLabel="К кривой" />
      </GuideSection>

      <GuideSection
        id="guide-brief"
        eyebrow="03 · Фиолетовый раздел"
        title="Бриф: значения и сравнение со снимком"
        icon={Zap}
      >
        <GuideBlocks
          see={
            <>
              Какие рыночные значения отличаются от сохранённого снимка. Для каждого
              сравнения указана точка отсчёта; связанные графики открываются по ссылке.
            </>
          }
          means={
            <>
              В мировом контуре бриф выбирает наибольшее по модулю изменение двух последних датированных закрытий, как и главная. В российском — доступное изменение выбранных индикаторов. Периоды рядов могут различаться. Сравнения со снимком показывают ненулевые изменения
              с точностью 0,01 % для цен и курсов, 0,01 п.п. для ставок и доходностей.
              В каждой группе — до шести строк, отсортированных по модулю; разные единицы
              между собой не ранжируются. У каждой точки сравнения подписана дата,
              а если дата точки старого снимка не сохранена — это сказано явно.
            </>
          }
          limits={
            <>
              Это не редакционный комментарий и не объяснение причин: бриф только
              показывает доступные значения и арифметику, не объясняя причины движения.
            </>
          }
        />
        <GuideLink href="/brief" label="Открыть отдельную страницу брифа" mobileLabel="К брифу" />
      </GuideSection>

      <GuideSection
        id="guide-news"
        eyebrow="04 · Янтарный раздел"
        title="Новости: сначала четыре свежие, потом вся лента"
        icon={Newspaper}
      >
        <GuideBlocks
          see={
            <>
              Заголовок публикации, источник, время публикации и ссылку на материал.
            </>
          }
          means={
            <>
              Публикации выводятся как заголовки источников; лента не присваивает им
              оценки значимости, тональности или влияния на цены.
            </>
          }
          limits={
            <>
              Заголовок — текст публикации, а не подтверждение отдельного рыночного
              события или причины изменения цены. Сверяйте содержание по ссылке на источник.
            </>
          }
        />
        <GuideLink href="/news" label="Открыть новости" mobileLabel="К новостям" />
      </GuideSection>

      <GuideSection
        id="guide-changes"
        eyebrow="05 · Движение вместо прогноза"
        title="Что меняется: наблюдения по прошедшим дням"
        icon={Target}
      >
        <GuideBlocks
          see={
            <>
              Карточки по индикаторам: «растёт 3-й день подряд», «максимум с 01.10»,
              «узкий диапазон: 0,49 %» — с числами и датами. Ниже — сравнение двух периодов:
              последние семь переходов между точками и семь предыдущих. Это не обязательно
              календарные недели; для двух окон нужны 15 наблюдений.
            </>
          }
          means={
            <>
              Серия считается по закрытиям торговых дней; день без движения серию обрывает,
              поэтому «0,00 %» никогда не называется ростом. Максимум и минимум — это
              положение последнего значения относительно всего окна в три месяца, а не
              предсказание. Узкий диапазон — размах последних пяти значений меньше 0,6 %
              от их среднего. В сравнении изменение последних семи переходов сопоставляется
              с предыдущими семью; «Разница окон» — вычитание предыдущего изменения из
              последнего в процентных пунктах. «Где в окне» — доля значений доступной истории,
              которые строго ниже последнего.
            </>
          }
          limits={
            <>
              У котировок дата — день закрытия или наблюдения, который сохранил источник; в
              сравнении показываются крайние даты каждого периода, если они доступны. Для
              российских рядов это торговые наблюдения, не календарные недели. Пропуски не
              достраиваются. Если даты не сохранены, строка говорит об этом, а не приписывает
              значениям чужой календарь.
            </>
          }
        />
      </GuideSection>

      <GuideSection
        id="guide-data-quality"
        eyebrow="Свежесть и честность"
        title="Почему у разных чисел разная дата"
        icon={RefreshCw}
      >
        <div className="space-y-[var(--space-2)] text-sm leading-relaxed text-text-secondary">
          <p>
            Источники обновляются с разной скоростью: официальный курс — раз в день,
            биржа — в течение сессии, криптовалюта — круглосуточно. Поэтому у каждого
            числа указано своё время, и «свежее» у них означает разное.
          </p>
          <p>
            Если свежая цена не получена, вместо числа стоит прочерк и пометка «нет
            свежей цены». Подставлять сохранённое или выдуманное значение сайт не
            будет: цифра на экране выглядит как котировка, даже когда рядом написано
            предупреждение.
          </p>
          <p>
            Время на сайте показывается по Москве и подписано. Данные из внешних
            источников приходят в UTC и переводятся, а не выдаются за московские.
          </p>
          <p>
            У мировой плитки два разных времени, и они не одно и то же: когда цена верна
            («за 29 окт.» — дата закрытия, которую назвал источник) и когда её записал наш
            кэш («обновлено 12:55 МСК»). Если источник дату наблюдения не назвал, стоит
            только время записи — плитка не приписывает цене дату, которой у неё нет.
          </p>
          <p>
            У части рядов расписание, а не задержка: RUONIA ЦБ публикует на следующий день,
            международные резервы — раз в неделю (отчётная пятница, публикация на следующей
            неделе), ключевая ставка меняется только решением регулятора и месяцами стоит на
            месте. Поэтому отсутствующая плитка — не всегда поломка; на странице состояния
            рядом с каждой проверкой подписано, как часто её данные обязаны обновляться.
          </p>
          <p>
            <strong className="text-text-primary">Сводка дня</strong> показывает текущие денежные
            ориентиры и наблюдаемую динамику с датами. Старые утренние паспорта и прогнозные
            записи не публикуются: неполная история не подменяется вымышленными значениями.
            Для брифа используется только снимок текущего московского дня; без него
            сравнение с утренней точкой не показывается.
          </p>
        </div>
        <GuideLink href="/status" label="Открыть состояние системы" mobileLabel="К статусу" />
      </GuideSection>

      <GuideSection
        id="guide-licenses"
        eyebrow="Основание показа"
        title="Источники и лицензии: на каком праве мы показываем каждое число"
        icon={Scale}
      >
        <SourceLicenses />
      </GuideSection>

      <GuideSection
        id="guide-not-here"
        eyebrow="Чего здесь сознательно нет"
        title="Убранные ряды — и дословно почему"
        icon={TriangleAlert}
      >
        <RetiredSources />
      </GuideSection>

      <GuideSection
        id="guide-faq"
        eyebrow="Разбор недоумений"
        title="Вопросы, которые возникают почти у всех"
        icon={ShieldQuestion}
      >
        <div className="space-y-[var(--space-2)]">
          {[
            {
              q: 'Сайт предсказывает цены?',
              a: 'Нет. Он фиксирует факты и показывает уже наблюдаемую динамику. Прогнозов и обещаний доходности на сайте нет.',
            },
            {
              q: 'Почему у некоторых плиток прочерк вместо цены?',
              a: 'Потому что свежая цена не получена. Показать вместо неё сохранённое или выдуманное число значило бы соврать о текущей котировке.',
            },
            {
              q: 'Почему график актива заканчивается вчерашним днём?',
              a: 'Потому что сегодняшний день ещё не закрыт: на графике только дневные закрытия, а незакрытый день сравнивать с закрытым нельзя. Дата последнего закрытия подписана под графиком.',
            },
            {
              q: 'Меняются ли прошлые точки на графике?',
              a: 'Нет. Завершённый день не пересчитывается: новая запись делается только на текущую дату. Меняется одна точка — сегодняшняя.',
            },
            {
              q: 'Число на плитке не совпадает с графиком. Это ошибка?',
              a: 'Плитка показывает текущую цену, график — закрытия завершённых дней. Если расхождение больше обычного, раскройте «Проверить данные» и сверьте точки с первоисточником.',
            },
            {
              q: 'Что теперь вместо прогнозов?',
              a: 'Раздел «Что меняется»: сколько дней подряд ряд движется в одну сторону, где последнее значение относительно всего окна, насколько узок диапазон последних дней. Это утверждения о прошедших данных, которые можно проверить по графику рядом.',
            },
            {
              q: 'Это инвестиционная рекомендация?',
              a: 'Нет. Ни один блок не говорит, что покупать или продавать.',
            },
          ].map(({ q, a }) => (
            <details
              key={q}
              className="rounded-xl border border-slate-200 bg-slate-50 px-[var(--space-2)] py-[var(--space-2)]"
            >
              <summary className="min-h-11 cursor-pointer py-[var(--space-2)] text-sm font-extrabold text-text-primary">
                {q}
              </summary>
              <p className="mt-[var(--space-1)] text-sm leading-relaxed text-text-secondary">{a}</p>
            </details>
          ))}
        </div>
      </GuideSection>

      <section className="rounded-[var(--radius)] border border-emerald-300/25 bg-emerald-400/[0.06] p-[var(--space-3)] lg:p-[var(--space-4)]">
        <div className="flex items-start gap-[var(--space-2)]">
          <CheckCircle2 className="mt-[var(--space-1)] h-5 w-5 shrink-0 text-emerald-800" aria-hidden="true" />
          <div>
            <h2 className="text-lg font-extrabold text-text-primary">
              Короткая памятка перед выводом
            </h2>
            <p className="mt-[var(--space-1)] max-w-3xl text-sm leading-relaxed text-text-secondary">
              Сначала посмотрите на время и источник числа — это факт. Потом на то, как
              оно посчитано — это измерение. И только потом на наблюдения о движении,
              помня, что это описание прошедших дней, а не обещание будущих. Если
              чего-то не хватает, сайт должен сказать об этом прямо, а не заполнить
              пробел догадкой.
            </p>
            <p className="mt-[var(--space-2)] flex flex-wrap items-center gap-x-[var(--space-2)] gap-y-[var(--space-1)] text-xs text-text-secondary">
              <span className="inline-flex items-center gap-[var(--space-1)]">
                <Clock className="h-3.5 w-3.5" aria-hidden="true" /> Время — по Москве
              </span>
              <span className="inline-flex items-center gap-[var(--space-1)]">
                <Database className="h-3.5 w-3.5" aria-hidden="true" /> Источник указан у
                каждого числа
              </span>
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
