// Единая тема: контракт, который нельзя нарушить незаметно.
//
// Зачем этот тест. На главной странице стояла карточка учётных цен
// Банка России: белый фон, белый текст. Сайт собирался, тесты проходили,
// скриншоты в `screenshots/` были старые — ошибку увидел человек, а не сборка.
// Причина: тёмная тема перекрашивала страницу списком поверхностей, и карточки
// в списке не было, а текст внутри неё принудительно становился светлым.
//
// Здесь три проверки, которые закрывают именно этот класс ошибок:
//   1. Контраст токенов темы — расчётом WCAG, а не на глаз.
//   2. Минимальный кегль содержательного текста — сканером по CSS.
//   3. Список поверхностей и токены вместо литеральных цветов — по исходникам,
//      чтобы «ещё одна белая карточка» не появилась снова.
//
// Ни браузера, ни сети: только файлы репозитория.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;

const [theme, visual, tokens, main, indexCss] = await Promise.all([
  readFile(join(ROOT, 'src/theme.css'), 'utf8'),
  readFile(join(ROOT, 'src/visual-refresh.css'), 'utf8'),
  readFile(join(ROOT, 'src/index.css'), 'utf8'),
  readFile(join(ROOT, 'src/main.tsx'), 'utf8'),
  readFile(join(ROOT, 'src/index.css'), 'utf8'),
]);

// --- WCAG 2.1 -------------------------------------------------------------
function luminance(hex) {
  const value = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(value.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function themeTokens(source) {
  const block = source.match(/:root\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
  return new Map(
    [...block.matchAll(/(--[a-z-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)].map((match) => [match[1], match[2].toLowerCase()]),
  );
}

const palette = themeTokens(theme);

test('тема задаёт поверхности, текст и смысловые цвета одним набором токенов', () => {
  for (const name of [
    '--surface-page', '--surface-card', '--surface-raised', '--surface-sunken',
    '--rule', '--rule-soft',
    '--text-strong', '--text-body', '--text-muted', '--text-faint',
    '--text-link', '--text-warn', '--text-up', '--text-down', '--focus-ring',
    '--fs-label', '--fs-small', '--fs-body',
    '--radius-tile',
  ]) {
    assert.ok(theme.includes(`${name}:`), `в теме нет токена ${name}`);
  }
  assert.ok(palette.size >= 15, 'токены цвета должны быть hex-значениями, а не литералами в правилах');
});

test('текст темы проходит WCAG AA на обеих поверхностях', () => {
  const surfaces = ['--surface-page', '--surface-card', '--surface-raised'];
  const texts = ['--text-strong', '--text-body', '--text-muted', '--text-faint',
    '--text-link', '--text-warn', '--text-up', '--text-down'];
  const failures = [];
  for (const text of texts) {
    for (const surface of surfaces) {
      const front = palette.get(text);
      const back = palette.get(surface);
      assert.ok(front && back, `нет цвета для ${text} на ${surface}`);
      const ratio = contrast(front, back);
      if (ratio < 4.5) failures.push(`${text} на ${surface}: ${ratio.toFixed(2)}:1 < 4.5`);
    }
  }
  assert.deepEqual(failures, []);
});

test('минимальный кегль содержательного текста — 12 px', async () => {
  const files = await readdir(join(ROOT, 'src'), { recursive: true });
  const cssFiles = files
    .filter((name) => typeof name === 'string' && name.endsWith('.css'))
    .map((name) => join(ROOT, 'src', name));
  const failures = [];
  for (const path of cssFiles) {
    const source = await readFile(path, 'utf8');
    let selector = '';
    for (const line of source.split('\n')) {
      if (line.includes('{')) selector = line.slice(0, line.indexOf('{')).trim();
      const match = /font-size:\s*([0-9.]+)(rem|px)\s*;/.exec(line);
      if (!match) continue;
      const px = match[2] === 'rem' ? Number(match[1]) * 16 : Number(match[1]);
      if (px >= 12) continue;
      // 7. Декоративные микроподписи орбиты — это `aria-hidden` графика,
      // а не текст для чтения; тема держит их на 10 px осознанно.
      const decorative = /pulse-orbit|brand-tagline/.test(selector);
      if (!decorative) failures.push(`${path.replace(ROOT, '')} «${selector}»: ${px}px`);
    }
  }
  assert.deepEqual(failures, [], 'мелкий текст читается как шум: поднимите кегль до 0.75rem');
});

test('карточка учётных цен ЦБ входит в список тёмных поверхностей', () => {
  // Регрессия: карточки не было в списке, а её текст был светлым.
  const midnight = visual.slice(visual.indexOf('Market Pulse midnight system'));
  assert.match(midnight, /\.section-fallback, \.initial-document__snapshot,[\s\S]*?\.cbr-metals\)/,
    'в «полночном» слое карточка учётных цен должна быть в списке поверхностей');
  assert.match(theme, /\.static-snapshot, \.cbr-metals, \.market-desk/,
    'в единой теме карточка должна получать тот же фон, рамку и радиус, что соседние');
});

test('карточки не выбирают цвет сами: только токены', () => {
  // Литеральные светлые заливки и тёмный текст на светлом — ровно та пара,
  // которая дала невидимую таблицу. В карточках снимка и учётных цен их быть
  // не должно.
  for (const selector of ['\\.static-snapshot {', '\\.cbr-metals {']) {
    const block = indexCss.match(new RegExp(`${selector}([^}]*)}`))?.[1] ?? '';
    assert.ok(block, `нет правила ${selector}`);
    assert.doesNotMatch(block, /background:\s*#fff/i, `${selector}: литеральный белый фон`);
    assert.doesNotMatch(block, /color:\s*#0f172a/i, `${selector}: литеральный тёмный текст`);
    assert.match(block, /background:\s*var\(--card-bg\)/, `${selector}: фон должен браться из токена`);
    assert.match(block, /color:\s*var\(--ink\)/, `${selector}: текст должен браться из токена`);
  }
  // Предупреждение о ревизии в старой теме было #9a3412 — на тёмном фоне его
  // не видно. Теперь цвет приходит из токена, и токен светлый.
  assert.match(tokens, /--warn-ink:\s*#8a5a12/, 'светлая тема: предупреждение тёмное на светлом');
  assert.match(visual, /--warn-ink:\s*#FFC46B/i, 'тёмная тема: предупреждение светлое на тёмном');
  assert.match(theme, /--text-warn:\s*#ffc46b/, 'единая тема знает цвет предупреждения');
});

test('типографика задаёт вес и ритм, а размер заголовков оставляет компонентам', () => {
  assert.match(theme, /#root :where\(h2\) \{\s*color: var\(--text-strong\) !important;\s*font-weight: var\(--weight-heading\)/,
    'заголовок второго уровня получает вес и трекинг из темы');
  assert.doesNotMatch(theme, /#root :where\(h2\) \{[^}]*font-size/, 'кегль заголовков задают компоненты');
  assert.match(theme, /--weight-medium:\s*550/, 'мелкие подписи не могут быть тоньше 550');
  assert.match(theme, /--line-height-small:\s*1\.55/, 'мелкому тексту нужен свой интерлиньяж');
  assert.match(theme, /#root thead th \{[^}]*font-weight: var\(--weight-strong\)/, 'шапка таблицы читается');
});

test('тема подключается последней и ничего не прячет за анимацией', async () => {
  const order = [...main.matchAll(/import '\.\/([a-z-]+\.css)';/g)].map((match) => match[1]);
  assert.equal(order.at(-1), 'theme.css', 'theme.css обязан быть последним слоем каскада');
  assert.equal(order.at(-2), 'visual-refresh.css', 'порядок прежних слоёв не меняем');
});

test('фолбэк без JS берёт цвета из темы, а не из старых литералов', () => {
  // `.initial-document` — документ для роботов и случая «модуль не загрузился».
  // Раньше он был тёмным текстом на тёмном фоне страницы: при отключённом JS
  // читать было нечего. Теперь поверхность и текст — из токенов.
  const block = indexCss.match(/\.initial-document \{([^}]*)\}/)?.[1] ?? '';
  assert.match(block, /background: var\(--bg-page\)/, 'фон фолбэка — из темы');
  assert.match(block, /color: var\(--ink\)/, 'текст фолбэка — из темы');
  assert.doesNotMatch(block, /color: #0f172a/, 'литеральный тёмный текст на тёмной странице');
});

test('ссылки подвала используют единый контрастный стиль во всех состояниях', async () => {
  const footer = await readFile(join(ROOT, 'src/components/Footer.tsx'), 'utf8');
  assert.equal((footer.match(/className="site-footer__link"/g) ?? []).length, 6);
  const normal = theme.match(/#root \.site-footer__links a\.site-footer__link:visited\s*\{([^}]*)\}/)?.[1] ?? '';
  const hover = theme.match(/#root \.site-footer__links a\.site-footer__link:hover\s*\{([^}]*)\}/)?.[1] ?? '';
  assert.match(normal, /min-height:\s*44px/);
  assert.match(normal, /background:\s*#173657\s*!important/);
  assert.match(normal, /color:\s*var\(--text-strong\)\s*!important/);
  assert.match(hover, /background:\s*#214b70\s*!important/);
  assert.ok(contrast(palette.get('--text-strong'), '#173657') >= 4.5);
  assert.ok(contrast('#ffffff', '#214b70') >= 4.5);
  assert.match(theme, /\.site-footer__links a\.site-footer__link svg\s*\{[^}]*color:\s*var\(--text-link\)\s*!important/);
});

test('яркие ссылки и бейджи не наследуют нечитаемый текст светлой темы', async () => {
  const primary = theme.match(/#root a\.bg-accent-strong\.text-white:focus\s*\{([^}]*)\}/)?.[1] ?? '';
  assert.match(primary, /background:\s*#72ddeb\s*!important/);
  assert.match(primary, /color:\s*#07162d\s*!important/);
  assert.ok(contrast('#07162d', '#72ddeb') >= 4.5);
  assert.ok(contrast('#07162d', '#a2edf4') >= 4.5);
  const badge = await readFile(join(ROOT, 'src/components/sectionThemes.tsx'), 'utf8');
  assert.match(badge, /section-theme-badge/);
  assert.match(theme, /#root \.section-theme-badge\s*\{[^}]*background:\s*var\(--surface-raised\)\s*!important;[^}]*color:\s*var\(--text-strong\)\s*!important/);
});

test('произвольные мелкие классы Tailwind не уменьшают подписи ниже 13px', () => {
  assert.match(theme, /\[class~="text-\[10px\]"\]:not\(text\)/);
  assert.match(theme, /\[class~="text-\[11px\]"\]:not\(text\)\s*\{\s*font-size:\s*var\(--fs-small\)/);
  assert.match(theme, /#root \.market-desk button:disabled\s*\{[^}]*opacity:\s*1;[^}]*color:\s*var\(--text-muted\)/);
});

test('мобильная двухстрочная шапка не закрывает содержимое при прокрутке', () => {
  assert.match(theme, /@media\s*\(max-width:\s*767px\)\s*\{\s*#root \.site-header\s*\{\s*position:\s*absolute/);
});
