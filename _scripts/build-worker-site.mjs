import { execFileSync } from 'node:child_process';
import { copyFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { html } from './site-seo.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = join(root, '_site-worker');
const preview = process.argv.includes('--preview');
const siteKey = process.env.CF_TURNSTILE_SITE_KEY?.trim();
if (!preview && !siteKey) throw new Error('本番ビルドには CF_TURNSTILE_SITE_KEY が必要です。');

function run(script, ...args) {
  execFileSync(process.execPath, [script, ...args], { cwd: root, stdio: 'inherit' });
}

run('_scripts/build-achievements.mjs');
run('_scripts/build-news.mjs');

if (dirname(output) !== resolve(root)) throw new Error('公開ディレクトリの親が一致しません。');
await rm(output, { recursive: true, force: true });
await mkdir(output);

// 公開対象は GitHub Pages と同じファイルに限定する。
const tracked = execFileSync('git', [
  'ls-files', '-z', '--', ':(top,glob)*.html', ':(top,glob)*.css',
  ':(top,glob)*.js', 'assets/', 'connect/', ':!:assets/news/.gitkeep',
], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
const directories = new Set(tracked.map(file => dirname(join(output, file))));
for (const directory of directories) await mkdir(directory, { recursive: true });
await Promise.all(tracked.map(file => copyFile(join(root, file), join(output, file))));
await copyFile(join(root, 'sitemap.xml'), join(output, 'sitemap.xml'));
await cp(join(root, 'news'), join(output, 'news'), { recursive: true }).catch(error => {
  if (error.code !== 'ENOENT') throw error;
});
run('_scripts/build-design-preview.mjs', join(output, 'design-preview'), '--publish-second');

const formFile = join(output, 'connect', 'index.html');
let form = await readFile(formFile, 'utf8');
if (!form.includes('action="https://formsubmit.co/contact@yueniyaru.com"')) {
  throw new Error('お問い合わせフォームの送信先を特定できません。');
}
form = form
  .replace('action="https://formsubmit.co/contact@yueniyaru.com"', 'action="/api/contact"')
  .replace(/^[ \t]*<input type="hidden" name="_(?:url|subject|autoresponse|next)"[^>]*>\r?\n/gm, '')
  .replace('フォームの送信と受付完了メールの配信には FormSubmit を利用します。',
    siteKey ? '送信の際に、スパム防止の確認が表示される場合があります。' : 'このプレビューでは、フォームのメール送信は準備中です。')
  .replace('受付完了メールを、お問い合わせ内容の控えとともに入力したアドレスへお送りします。',
    '受付完了メールを入力したアドレスにお送りします。');
if (siteKey) {
  form = form
    .replace('</head>', '  <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>\n</head>')
    .replace('<div class="contact-actions">', `<div class="contact-actions">\n            <div class="cf-turnstile" data-sitekey="${html(siteKey)}" data-action="contact"></div>`);
} else {
  form = form.replace('<button class="contact-check" type="submit">', '<button class="contact-check" type="button" disabled>');
}
await writeFile(formFile, form);
await writeFile(join(output, '_headers'), preview ? '/*\n  X-Robots-Tag: noindex\n' : '');
