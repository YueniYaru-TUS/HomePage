import { connect } from 'cloudflare:sockets';
import { Buffer } from 'node:buffer';

const domain = 'yueniyaru.com';
const host = 'yueniyaru.sakura.ne.jp';
const timeoutMs = 10000;
const base64 = value => Buffer.from(value, 'utf8').toString('base64');
const smtpAddress = /^[a-z\d.!#$%&'*+/=?^_`{|}~-]+@[a-z\d-]+(?:\.[a-z\d-]+)+$/i;

function mimeWords(value) {
  const chunks = [];
  let chunk = '';
  for (const character of value) {
    if (Buffer.byteLength(chunk + character, 'utf8') > 45) {
      chunks.push(chunk);
      chunk = '';
    }
    chunk += character;
  }
  chunks.push(chunk);
  return chunks.map(part => `=?UTF-8?B?${base64(part)}?=`).join('\r\n ');
}

function withTimeout(operation) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('SMTP connection timed out')), timeoutMs);
  });
  return Promise.race([operation, timeout]).finally(() => clearTimeout(timer));
}

function plainMessage({ from, to, reply, subject, text }) {
  if (![from.email, to, reply].every(address => smtpAddress.test(address))) throw new Error('Invalid SMTP address');
  const body = base64(text.replace(/\r?\n/g, '\r\n')).match(/.{1,76}/g)?.join('\r\n') ?? '';
  return [
    `From: ${mimeWords(from.name)} <${from.email}>`,
    `To: <${to}>`,
    `Reply-To: <${reply}>`,
    `Subject: ${mimeWords(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomUUID()}@${domain}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    body,
    '.',
    '',
  ].join('\r\n');
}

export async function openSakuraSmtp(username, password) {
  const socket = connect({ hostname: host, port: 465 }, { secureTransport: 'on' });
  const reader = socket.readable.getReader();
  const writer = socket.writable.getWriter();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let pending = '';

  async function expect(step, ...expected) {
    for (;;) {
      const next = pending.indexOf('\r\n');
      if (next !== -1) {
        const line = pending.slice(0, next);
        pending = pending.slice(next + 2);
        if (!/^\d{3}(?:[- ]|$)/.test(line)) throw new Error('Invalid SMTP response');
        const status = Number(line.slice(0, 3));
        if (!expected.includes(status)) {
          const error = new Error(`Unexpected SMTP status ${status}`);
          error.step = step;
          error.smtpStatus = status;
          error.enhancedStatus = /^\d{3}[- ]([245]\.\d{1,3}\.\d{1,3})\b/.exec(line)?.[1];
          error.reason = /command rejected/i.test(line) ? 'command-rejected'
            : /sender address rejected|sender.*denied/i.test(line) ? 'sender-rejected'
            : /recipient address rejected|user unknown/i.test(line) ? 'recipient-rejected'
            : /authentication required|not authenticated/i.test(line) ? 'authentication-required'
            : /spam|relay|blocked|prohibit/i.test(line) ? 'policy' : undefined;
          throw error;
        }
        if (line[3] !== '-') return;
      } else {
        const { value, done } = await withTimeout(reader.read());
        if (done) throw new Error('SMTP connection closed');
        pending += decoder.decode(value, { stream: true });
        if (pending.length > 8192) throw new Error('SMTP response exceeds limit');
      }
    }
  }

  async function command(step, line, ...expected) {
    await withTimeout(writer.write(encoder.encode(line + '\r\n')));
    await expect(step, ...expected);
  }

  async function close() {
    reader.releaseLock();
    writer.releaseLock();
    await socket.close();
  }

  try {
    await withTimeout(socket.opened);
    await expect('greeting', 220);
    await command('ehlo', `EHLO ${domain}`, 250);
    await command('auth', `AUTH PLAIN ${base64(`\0${username}\0${password}`)}`, 235);
  } catch (error) {
    await close().catch(() => {});
    throw error;
  }

  return {
    async send(message) {
      const data = plainMessage(message);
      await command('envelope-from', `MAIL FROM:<${message.from.email}>`, 250);
      await command('envelope-to', `RCPT TO:<${message.to}>`, 250, 251);
      await command('data', 'DATA', 354);
      await withTimeout(writer.write(encoder.encode(data)));
      await expect('queued', 250);
    },
    close,
  };
}
