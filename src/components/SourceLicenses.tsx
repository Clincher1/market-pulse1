import {
  activeSourceLicenses,
  candidateSourceLicenses,
  formatLicenseDate,
  openLicenseDecisions,
  retiredSourceLicenses,
  SOURCE_LICENSES,
  SOURCE_LICENSE_STATUS_LABELS,
  SOURCE_USAGE_LABELS,
  type SourceLicenseEntry,
  type SourceLicenseStatus,
} from '@/data/sourceLicenses';

const STATUS_STYLES: Record<SourceLicenseStatus, string> = {
  pass: 'border-emerald-300/40 bg-emerald-400/10 text-emerald-900',
  warning: 'border-amber-300/50 bg-amber-400/10 text-amber-900',
  'not-verified': 'border-rose-300/50 bg-rose-400/10 text-rose-900',
  blocked: 'border-slate-300/40 bg-slate-400/10 text-text-secondary',
  retired: 'border-slate-300/40 bg-slate-400/10 text-text-secondary',
};

function StatusBadge({ status }: { status: SourceLicenseStatus }) {
  return (
    <span
      className={`inline-flex items-center gap-[var(--space-1)] rounded-full border px-[var(--space-2)] py-[var(--space-1)] text-xs font-extrabold tracking-wide uppercase ${STATUS_STYLES[status]}`}
    >
      {SOURCE_LICENSE_STATUS_LABELS[status]}
    </span>
  );
}

function Quote({ entry }: { entry: SourceLicenseEntry }) {
  if (!entry.quote) {
    return (
      <p className="rounded-[var(--radius-sm)] border border-dashed border-rose-300/50 bg-rose-400/5 px-[var(--space-2)] py-[var(--space-1)] text-xs leading-relaxed text-text-secondary">
        Дословного текста разрешения нет — строка не закрыта.
      </p>
    );
  }
  return (
    <blockquote
      lang={entry.quoteLang}
      className="border-l-2 border-sky-300/60 pl-[var(--space-2)] text-sm italic leading-relaxed text-text-primary"
    >
      {entry.quote}
    </blockquote>
  );
}

function SourceCard({ entry }: { entry: SourceLicenseEntry }) {
  const showAttribution = entry.attribution.length > 0;
  return (
    <li className="rounded-[var(--radius-md)] border border-sky-300/20 bg-bg-primary/60 p-[var(--space-3)]">
      <div className="flex flex-wrap items-start justify-between gap-[var(--space-2)]">
        <div>
          <h3 className="text-base font-extrabold tracking-tight text-text-primary">
            {entry.publisher}
          </h3>
          <p className="text-xs text-text-secondary">{SOURCE_USAGE_LABELS[entry.usage]}</p>
        </div>
        <StatusBadge status={entry.status} />
      </div>

      <dl className="mt-[var(--space-2)] space-y-[var(--space-2)] text-sm leading-relaxed text-text-secondary">
        <div>
          <dt className="font-bold text-text-primary">Что берём</dt>
          <dd>{entry.takes}</dd>
        </div>
        <div className="space-y-[var(--space-1)]">
          <dt className="font-bold text-text-primary">Дословно из условий</dt>
          <dd>
            <Quote entry={entry} />
            {entry.secondQuote ? (
              <p lang={entry.quoteLang} className="mt-[var(--space-1)] text-xs italic leading-relaxed text-text-secondary">
                {entry.secondQuote}
              </p>
            ) : null}
            {entry.permissionNote ? (
              <p className="mt-[var(--space-1)] text-xs leading-relaxed">{entry.permissionNote}</p>
            ) : null}
          </dd>
        </div>
        {entry.caveat ? (
          <div>
            <dt className="font-bold text-text-primary">Оговорка</dt>
            <dd>{entry.caveat}</dd>
          </div>
        ) : null}
        {entry.restrictions ? (
          <div>
            <dt className="font-bold text-text-primary">Ограничения</dt>
            <dd>{entry.restrictions}</dd>
          </div>
        ) : null}
        {entry.acceptedRisk ? (
          <div>
            <dt className="font-bold text-text-primary">Принятый риск</dt>
            <dd>{entry.acceptedRisk}</dd>
          </div>
        ) : null}
        {entry.retiredReason ? (
          <div>
            <dt className="font-bold text-text-primary">Почему убрано</dt>
            <dd>
              {entry.retiredOn ? `${formatLicenseDate(entry.retiredOn)}: ` : ''}
              {entry.retiredReason}
            </dd>
          </div>
        ) : null}
        {showAttribution ? (
          <div>
            <dt className="font-bold text-text-primary">Подпись у числа на сайте</dt>
            <dd>
              <span className="font-mono text-xs text-text-primary">«{entry.attribution}»</span>
            </dd>
          </div>
        ) : null}
        {entry.todo ? (
          <div>
            <dt className="font-bold text-text-primary">Что сделать</dt>
            <dd>{entry.todo}</dd>
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-x-[var(--space-2)] gap-y-[var(--space-1)] text-xs">
          <dt className="sr-only">Ссылки и дата проверки</dt>
          <dd>
            <a
              href={entry.termsUrl}
              target="_blank"
              rel="noreferrer noopener"
              className="font-bold text-sky-800 underline decoration-sky-300/60 underline-offset-2 hover:decoration-sky-500"
            >
              Текст условий
            </a>
          </dd>
          <dd>
            <a
              href={entry.dataUrl}
              target="_blank"
              rel="noreferrer noopener"
              className="font-bold text-sky-800 underline decoration-sky-300/60 underline-offset-2 hover:decoration-sky-500"
            >
              Откуда берём данные
            </a>
          </dd>
          <dd>
            Проверено {formatLicenseDate(entry.checkedOn)} · {entry.checkedHow}
          </dd>
        </div>
      </dl>
    </li>
  );
}

function SourceList({ entries }: { entries: SourceLicenseEntry[] }) {
  return (
    <ul className="space-y-[var(--space-3)]">
      {entries.map((entry) => (
        <SourceCard key={entry.id} entry={entry} />
      ))}
    </ul>
  );
}

/** Раздел «Источники и лицензии»: чем именно мы имеем право показывать каждый ряд. */
export default function SourceLicenses() {
  const decisions = openLicenseDecisions();
  const active = activeSourceLicenses();
  const candidates = candidateSourceLicenses();

  return (
    <div className="space-y-[var(--space-4)]">
      <div className="space-y-[var(--space-2)] text-sm leading-relaxed text-text-secondary">
        <p>
          Каждое число на сайте приходит из чужой публикации, и у каждой публикации есть владелец.
          Мы показываем ряд только тогда, когда есть текст, который это разрешает, — и храним
          этот текст здесь дословно, со ссылкой и датой проверки. Пересказ вместо цитаты
          не принимается: он не защищает ни нас, ни читателя.
        </p>
        <p>{SOURCE_LICENSES.policy.nonCommercial}</p>
      </div>

      <ol className="list-decimal space-y-[var(--space-1)] pl-5 text-sm leading-relaxed text-text-secondary">
        {SOURCE_LICENSES.policy.rules.map((rule) => (
          <li key={rule}>{rule}</li>
        ))}
      </ol>

      {decisions.length > 0 ? (
        <section
          aria-labelledby="guide-licenses-decisions"
          className="rounded-[var(--radius-md)] border border-rose-300/40 bg-rose-400/5 p-[var(--space-3)]"
        >
          <h3 id="guide-licenses-decisions" className="text-base font-extrabold tracking-tight text-text-primary">
            Открытые пункты — {decisions.length}
          </h3>
          <p className="mt-[var(--space-1)] text-sm leading-relaxed text-text-secondary">
            Эти строки требуют решения владельца проекта: письмо правообладателю, подтверждение
            текста или отказ от ряда. До решения они видны здесь как есть.
          </p>
          <ul className="mt-[var(--space-2)] space-y-[var(--space-1)] text-sm leading-relaxed text-text-primary">
            {decisions.map((entry) => (
              <li key={entry.id}>
                <strong>{entry.publisher}</strong> — {entry.todo}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-labelledby="guide-licenses-active">
        <h3 id="guide-licenses-active" className="text-lg font-extrabold tracking-tight text-text-primary">
          Источники, которые кормят сайт
        </h3>
        <p className="mt-[var(--space-1)] text-sm leading-relaxed text-text-secondary">
          От самого «чистого» основания к самому рискованному. Статус «разрешение с оговоркой»
          означает, что текст разрешает наше использование не полностью — оговорка записана
          в карточке.
        </p>
        <SourceList entries={active} />
      </section>

      {candidates.length > 0 ? (
        <section aria-labelledby="guide-licenses-candidates">
          <h3 id="guide-licenses-candidates" className="text-lg font-extrabold tracking-tight text-text-primary">
            Кандидаты на подключение
          </h3>
          <p className="mt-[var(--space-1)] text-sm leading-relaxed text-text-secondary">
            Проверены заранее, чтобы новый ряд не появился без основания.
          </p>
          <SourceList entries={candidates} />
        </section>
      ) : null}

      <p className="text-sm leading-relaxed text-text-secondary">{SOURCE_LICENSES.policy.newsFeeds}</p>
      <p className="text-sm leading-relaxed text-text-secondary">{SOURCE_LICENSES.policy.refresh}</p>
    </div>
  );
}

/** Раздел «Чего здесь сознательно нет»: убранные ряды и причина — дословно. */
export function RetiredSources() {
  const retired = retiredSourceLicenses();

  return (
    <div className="space-y-[var(--space-3)]">
      <div className="space-y-[var(--space-2)] text-sm leading-relaxed text-text-secondary">
        <p>
          Часть рядов с сайта убрана — не потому, что данные плохие, а потому, что показывать
          их без разрешения нельзя. Плитка с чужим индексом или котировкой выглядит
          как обычная цифра, но за ней стоит правообладатель. Ниже — что именно убрано
          и дословно почему. Номера слотов не переиспользуются: выбывший слот остаётся выбывшим.
        </p>
        <p>
          Это правило работает в обе стороны: если вы не видите на сайте популярный индекс
          или «обычную» котировку, значит, законного бесплатного источника для неё мы
          не нашли — и написали это здесь, а не показали число без основания.
        </p>
      </div>
      <SourceList entries={retired} />
    </div>
  );
}
