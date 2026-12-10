import { openSakuraSmtp } from './smtp.mjs';

const address = 'contact@yueniyaru.com';
const from = { name: '∴やる', email: address };
const categories = {
  student: '学生・参加希望の方',
  partner: '社会人・企業・団体の方',
  other: 'その他のお問い合わせ',
};
const topics = {
  student: { visit: '参加・見学', membership: '入会', activities: '活動について', other: 'その他' },
  partner: { development: '開発・DX・AI活用', talk: '登壇・講演', exchange: '学生との交流', project: 'イベント・共同企画', other: 'その他' },
  other: {},
};

function feedback(message, status) {
  return new Response(message, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

async function readForm(request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let length = 0;
  let contents = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return new URLSearchParams(contents + decoder.decode());
    length += value.byteLength;
    if (length > 48000) {
      await reader.cancel();
      return null;
    }
    contents += decoder.decode(value, { stream: true });
  }
}

async function verifyTurnstile(token, hostname, secret) {
  if (!token || token.length > 2048) return false;
  const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: new URLSearchParams({ response: token, secret }),
    signal: AbortSignal.timeout(8000),
  });
  const result = await response.json();
  return response.ok && result.success === true && result.hostname === hostname && result.action === 'contact';
}

async function contact(request, env, url) {
  if (request.method !== 'POST') return feedback('このURLはフォームの送信専用です。', 405);
  if (request.headers.get('Origin') !== url.origin) return feedback('お問い合わせページから送信してください。', 403);
  if (!request.headers.get('Content-Type')?.startsWith('application/x-www-form-urlencoded')) {
    return feedback('送信形式が正しくありません。', 415);
  }
  if (!env.SAKURA_SMTP_PASSWORD || !env.TURNSTILE_SECRET_KEY) {
    return feedback('フォームは準備中です。メール窓口 contact@yueniyaru.com をご利用ください。', 503);
  }
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  if (!(await env.CONTACT_LIMIT.limit({ key: ip })).success) {
    return feedback('送信回数が上限に達しました。時間をおいて再度お試しください。', 429);
  }
  const form = await readForm(request);
  if (!form) return feedback('入力内容が長すぎます。', 413);
  const category = form.get('category');
  const name = form.get('name')?.trim();
  const email = form.get('email')?.trim();
  const message = form.get('message')?.trim();
  const affiliation = form.get(category === 'student' ? 'school' : 'organization')?.trim() ?? '';
  const topic = form.get('topic') ?? '';
  if (!Object.hasOwn(categories, category) || !name || name.length > 100 || !message || message.length > 3000
    || !email || email.length > 254 || !/^[a-z\d.!#$%&'*+/=?^_`{|}~-]+@[a-z\d-]+(?:\.[a-z\d-]+)+$/i.test(email)
    || affiliation.length > 150 || (topic && !Object.hasOwn(topics[category], topic))) {
    return feedback('入力内容をご確認ください。ブラウザーで前のページに戻れます。', 400);
  }
  const checked = await verifyTurnstile(form.get('cf-turnstile-response'), url.hostname, env.TURNSTILE_SECRET_KEY).catch(() => false);
  if (!checked) return feedback('スパム防止の確認に失敗しました。前のページに戻り、確認をやり直してください。', 403);

  const body = [
    '公式サイトからお問い合わせが届きました。',
    '',
    `種類：${categories[category]}`,
    `お名前：${name}`,
    `メールアドレス：${email}`,
    ...(affiliation && category !== 'other' ? [`所属：${affiliation}`] : []),
    ...(topic ? [`相談内容の分類：${topics[category][topic]}`] : []),
    '', 'お問い合わせ内容', message,
  ].join('\n');
  let mailer;
  let received = false;
  let stage = 'connect';
  try {
    mailer = await openSakuraSmtp(env.SAKURA_SMTP_USERNAME || address, env.SAKURA_SMTP_PASSWORD);
    stage = 'office';
    await mailer.send({ from, to: address, reply: email, subject: '【∴やる】公式サイトからのお問い合わせ', text: body });
    received = true;
    stage = 'receipt';
    await mailer.send({
      from, to: email, reply: address, subject: '【∴やる】お問い合わせを受け付けました',
      text: '∴やるへのお問い合わせを受け付けました。\n内容を確認し、担当者よりご連絡いたします。\n\n∴やる\ncontact@yueniyaru.com',
    });
  } catch (error) {
    const detail = String(error?.message ?? '');
    const code = error?.smtpStatus
      ?? (/TLS|certificate/i.test(detail) ? 'tls' : /timed out/i.test(detail) ? 'timeout' : /closed/i.test(detail) ? 'closed' : 'connection');
    const signature = [stage, error?.step, code, error?.enhancedStatus, error?.reason].filter(Boolean).join(' ');
    console.warn('Contact SMTP failed', signature);
    if (received) return feedback('お問い合わせは受け付けました。受付完了メールの送信に失敗しました。お問い合わせの再送は不要です。', 200);
    const diagnostic = env.PREVIEW_SMTP_DIAGNOSTICS === '1' && url.hostname.endsWith('.workers.dev') ? `\n${signature}` : '';
    return feedback('お問い合わせを送信できませんでした。時間をおいて再度お試しいただくか、メール窓口をご利用ください。' + diagnostic, 502);
  } finally {
    await mailer?.close().catch(() => {});
  }
  return Response.redirect(new URL('/connect/thanks.html', url), 303);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/contact') return contact(request, env, url);
    if (request.method !== 'GET' && request.method !== 'HEAD') return feedback('このURLでは送信できません。', 405);
    // 現行の .html URL とディレクトリーの index.html を扱う。
    if (url.pathname.endsWith('/')) {
      url.pathname += 'index.html';
      return env.ASSETS.fetch(new Request(url, request));
    }
    if (!url.pathname.split('/').at(-1).includes('.')) {
      url.pathname += '/index.html';
      const index = await env.ASSETS.fetch(new Request(url, request));
      if (index.ok) {
        url.pathname = url.pathname.slice(0, -'index.html'.length);
        return Response.redirect(url, 307);
      }
    }
    return env.ASSETS.fetch(request);
  },
};
