import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const drafts = join(root, '_design-preview');
const output = resolve(process.argv[2] ?? join(root, '_site', 'design-preview'));
const publishSecond = process.argv[3] === '--publish-second';
const pageLabels = { home: 'HOME', about: 'About', activity: 'Activity', achievements: 'Achievements' };
const designLabels = { first: '第一案', second: '第二案' };
const entry = (design, page = 'home') => `${design}${page === 'home' ? '' : `-${page}`}.html`;
const variantAssets = ['design-02.css', 'design-02-activity.js', 'design-02-details.css', 'home-preview.css'];

const [home, about, activity, achievements, second, landing] = await Promise.all([
  'index.html', 'about.html', 'activity.html', 'achievements.html', '_design-preview/design-02.html', '_design-preview/index.html',
].map(file => readFile(join(root, file), 'utf8')));

function extract(markup, pattern, label) {
  const result = markup.match(pattern)?.[0];
  if (!result) throw new Error(`比較ページに使う${label}を特定できません。`);
  return result;
}

const hero = extract(second, /<section class="two-hero"[^>]*>[\s\S]*?<\/section>/, 'キービジュアル');
const reason = extract(second, /<p class="two-about-lead">[^<]+<\/p>/, '設立のきっかけ');
const achievementSection = extract(second, /<section class="two-achievements"[^>]*>[\s\S]*?<\/section>/, '開発実績');
const news = extract(home, /<!-- NEWS 自動生成開始 -->[\s\S]*?<!-- NEWS 自動生成終了 -->/, 'NEWS');
const connect = extract(home, /<section class="connect connect-white"[^>]*>[\s\S]*?<\/section>/, 'Connect');

// サイト直下の素材と共通ページを参照し、比較対象のページだけ案ごとに移動する。
function previewPaths(markup, design) {
  return markup.replace(/\b(href|src)="([^"]+)"/g, (original, attr, url) => {
    if (/^(?:#|\/|[a-z][a-z\d+.\-]*:)/i.test(url)) return original;
    if (attr === 'href') {
      if (url === './') return `href="${entry(design)}"`;
      const detail = url.match(/^(about|activity|achievements)\.html(.*)$/);
      if (detail) return `href="${entry(design, detail[1])}${detail[2]}"`;
    }
    return `${attr}="../${url.replace(/^\.\//, '')}"`;
  });
}

function decorate(markup, design, page, styles = [], script = '') {
  const peer = design === 'first' ? 'second' : 'first';
  const switches = `<nav class="preview-switch" aria-label="デザインの切り替え">
  <a href="./">デザイン比較</a>
  <span aria-current="page">${designLabels[design]}</span>
  <a href="${entry(peer, page)}" data-preview-peer>${designLabels[peer]}を見る <span aria-hidden="true">↗</span></a>
</nav>`;
  const head = `<title>${pageLabels[page]}｜${designLabels[design]}｜∴やる</title>
  <meta name="robots" content="noindex">
  <link rel="stylesheet" href="preview.css">
  ${styles.map(file => `<link rel="stylesheet" href="${file}">`).join('\n  ')}
  <script src="preview-switch.js" defer></script>${script ? `\n  <script src="${script}" defer></script>` : ''}`;
  return previewPaths(markup.replace(/<!-- SEO 自動生成開始 -->[\s\S]*?<!-- SEO 自動生成終了 -->/, ''), design)
    .replace('</head>', () => `${head}\n</head>`)
    .replace('</header>', () => `</header>\n${switches}`);
}

const firstHome = home.replace(/<section class="home-hero"[^>]*>[\s\S]*?<\/section>/,
  () => hero.replace('class="two-hero"', 'class="two-hero design-two"'))
  .replace('class="home"', 'class="home first-preview"')
  .replace('class="about-activity-boundary"', 'class="about-activity-boundary two-story"')
  .replace(/(<h2 id="about-title">[^\n]*?<\/h2>)/, (_, title) =>
    `${title}\n        ${reason.replace('two-about-lead', 'first-about-reason')}`)
  .replaceAll('<div class="activity-copy"><h4>', '<div class="activity-copy"><h4><span class="first-action-mark" aria-hidden="true">∴</span>')
  .replace('<section id="news"', () => `${achievementSection.replace('class="two-achievements"', 'class="two-achievements design-two"')}\n\n    <section id="news"`);

const secondHome = home.replace(/<main id="main"[^>]*>[\s\S]*?<\/main>/, () => second.trim()
  .replace('<!-- 第二案のNEWS -->', () => news)
  .replace('<!-- 第二案のConnect -->', () => connect))
  .replace(/<script src="([^"\n]+)" defer><\/script>\r?\n/g, (tag, source) => source === 'connect-reveal.js' ? tag : '');

// 比較版のTryから開発実績へ進めるようにする。既存のリンクも使える。
const activityDetail = activity.replace(/(<section class="detail-activity-row" id="try"[\s\S]*?)(<\/div><\/section>)/,
  (section, body, end) => body.includes('href="achievements.html"') ? section :
    `${body}\n  <a class="detail-inline-link" href="achievements.html">メンバーの開発実績を見る <span aria-hidden="true">→</span></a>\n${end}`);
const secondaryDetails = {
  about: about.replace(/<img class="detail-orbit"[^>]*>/, () => `<div class="two-detail-origin">
      <span class="two-detail-origin-mark" aria-hidden="true">∵</span>
      ${reason.replace(' class="two-about-lead"', '')}
    </div>`),
  activity: activityDetail.replace(/<nav class="detail-flow"[\s\S]*?<\/nav>/, `<nav class="two-detail-activities" aria-label="3つの活動">
      <a href="#learning"><span class="two-detail-action"><span aria-hidden="true">∴</span>学ぶ。</span><span class="two-detail-action-label">Learning</span></a>
      <a href="#meetup"><span class="two-detail-action"><span aria-hidden="true">∴</span>交流する。</span><span class="two-detail-action-label">Meet Up</span></a>
      <a href="#try"><span class="two-detail-action"><span aria-hidden="true">∴</span>試す。</span><span class="two-detail-action-label">Try</span></a>
    </nav>`),
  achievements,
};

const files = new Map([
  ['index.html', landing],
  ['first.html', decorate(firstHome, 'first', 'home', ['design-02.css', 'home-preview.css'])],
  ['second.html', decorate(secondHome, 'second', 'home', ['design-02.css'], 'design-02-activity.js')],
]);
const secondDetails = new Map();
for (const [page, source] of Object.entries({ about, activity: activityDetail, achievements })) {
  files.set(entry('first', page), decorate(source, 'first', page));
  const redesigned = secondaryDetails[page].replace(/<body class="([^"]+)"/, (_, classes) =>
    `<body class="${classes} two-detail two-detail-${page}"`);
  secondDetails.set(`${page}.html`, redesigned);
  files.set(entry('second', page), decorate(redesigned, 'second', page, ['design-02-details.css']));
}

await mkdir(output, { recursive: true });
await Promise.all([
  ...[...files].map(([file, markup]) => writeFile(join(output, file), markup)),
  ...[...variantAssets, 'preview.css', 'preview-switch.js'].map(file => copyFile(join(drafts, file), join(output, file))),
]);
console.log(`デザイン比較 ${files.size}ページを生成しました。`);

if (publishSecond) {
  // 比較版と同じ本文を使い、通常URLでは公式サイトのリンクとSEO情報を保持する。
  const assets = basename(output);
  const site = dirname(output);
  const homeHead = `  <link rel="stylesheet" href="${assets}/design-02.css">
  <script src="${assets}/design-02-activity.js" defer></script>`;
  const detailHead = `  <link rel="stylesheet" href="${assets}/design-02-details.css">`;
  await Promise.all([
    writeFile(join(site, 'index.html'), secondHome.replace('</head>', `${homeHead}\n</head>`)),
    ...[...secondDetails].map(([file, markup]) =>
      writeFile(join(site, file), markup.replace('</head>', `${detailHead}\n</head>`))),
  ]);
  console.log('通常URL用に第二案の4ページを生成しました。');
}
