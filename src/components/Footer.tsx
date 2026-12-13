import { Archive, ArrowRight, BookOpen, HeartPulse, Info, Scale, Send } from 'lucide-react';
import BrandMark from './BrandMark';
import { telegramSupportUrl } from '@/lib/telegramSupport';

export default function Footer() {
  return (
    <footer id="footer" className="site-footer site-container mt-[var(--space-6)] lg:mt-[var(--space-6)]">
      <div className="site-footer__panel mx-auto px-[var(--space-3)] py-[var(--space-4)] sm:px-[var(--space-3)] lg:px-[var(--space-4)] lg:py-[var(--space-4)]">
        <div className="site-footer__main flex flex-col items-center justify-between gap-[var(--space-3)] md:flex-row">
          <a href="/" className="site-footer__brand flex min-h-11 items-center gap-[var(--space-2)]">
            <BrandMark className="h-9 w-9" />
            <span className="flex flex-col">
              <span className="brand-wordmark brand-wordmark--footer">Market Pulse</span>
              <span className="brand-tagline mt-[var(--space-1)]">
                НАБЛЮДЕНИЯ С ИСТОЧНИКАМИ
              </span>
            </span>
          </a>

          <div className="site-footer__copyright text-sm text-text-secondary">
            © {new Date().getFullYear()} Market Pulse. Все права защищены.
          </div>

          <nav aria-label="Полезные страницы" className="site-footer__links flex flex-wrap items-center justify-center gap-[var(--space-1)]">
            {telegramSupportUrl && (
              <a
                href={telegramSupportUrl}
                aria-label="Поддержка Market Pulse в Telegram"
                className="site-footer__link"
              >
                <Send className="h-4 w-4 text-sky-800" aria-hidden="true" />
                Поддержка в Telegram
              </a>
            )}
            <a
              href="/status"
              className="site-footer__link"
            >
              <HeartPulse className="h-4 w-4 text-emerald-800" aria-hidden="true" />
              Состояние данных
            </a>
            <a
              href="/about"
              className="site-footer__link"
            >
              <Info className="h-4 w-4 text-text-secondary" />
              О проекте
            </a>
            <a
              href="/guide#guide-licenses"
              aria-label="Источники и лицензии: на каком праве сайт показывает каждое число"
              className="site-footer__link"
            >
              <Scale className="h-4 w-4 text-sky-800" />
              Источники и лицензии
            </a>
            <a
              href="/memory"
              aria-label="Память рынка: архив исторических наблюдений"
              className="site-footer__link"
            >
              <Archive className="h-4 w-4 text-fuchsia-800" aria-hidden="true" />
              Архив наблюдений
            </a>
            <a
              href="/guide"
              aria-label="Методология: как читать этот сайт"
              className="site-footer__link"
            >
              <BookOpen className="h-4 w-4 text-rose-800" />
              Методология
              <ArrowRight className="h-4 w-4 text-rose-800" />
            </a>
          </nav>
        </div>

        <div className="site-footer__legal mt-[var(--space-3)]">
        <p className="text-center text-xs leading-relaxed text-text-secondary">
          Сайт не использует cookies и браузерные трекеры. Выбранные инструменты
          в «Моих ориентирах» и палитра тепловой карты сохраняются только в вашем
          браузере. Если вы обратитесь через Telegram, Telegram и бот получат
          текст сообщения и ваш Telegram ID; чат с ботом не является секретным.
        </p>
        <p className="mt-[var(--space-1)] text-center text-xs leading-relaxed text-text-secondary">
          Материалы сайта носят информационный характер и не являются
          персональной инвестиционной рекомендацией.
        </p>
        </div>
      </div>
    </footer>
  );
}
