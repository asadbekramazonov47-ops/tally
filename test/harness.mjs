import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { createHash, createHmac } from 'node:crypto';
import { createApp } from '../backend/core.js';
export const TOKEN = '1:TEST-ONLY';
export async function world(webUrl = 'http://localhost:8765/') {
  const db = new PGlite();
  await db.exec(readFileSync(new URL('../backend/schema.sql', import.meta.url), 'utf8'));
  // WIRE=1: go through postgres.js over a socket, exactly as the deployed function does.
  let run = async (s, p = []) => (await db.query(s, p)).rows, close = async () => {};
  if (process.env.WIRE) {
    const { PGLiteSocketServer } = await import('@electric-sql/pglite-socket'), postgres = (await import('postgres')).default;
    const port = 20000 + process.pid % 20000, srv = new PGLiteSocketServer({ db, port, host: '127.0.0.1' }); await srv.start();
    const sql = postgres(`postgres://postgres:postgres@127.0.0.1:${port}/postgres`, { prepare: false, max: 1 });
    run = (s, p = []) => sql.unsafe(s, p); close = async () => { await sql.end(); await srv.stop(); };
  }
  const sent = []; let mid = 100; const blocked = new Set();
  const tg = async (m, b) => {
    if (m === 'getMe') return { username: 'tally_test_bot' };
    if (blocked.has(b.chat_id)) throw new Error('blocked');
    if (b.reply_markup?.inline_keyboard) for (const x of b.reply_markup.inline_keyboard.flat()) if (x.callback_data && Buffer.byteLength(x.callback_data) > 64) throw new Error('callback_data too long ' + x.callback_data);
    sent.push({ m, ...b }); return { message_id: ++mid };
  };
  const handle = createApp({ q: run, tg, botToken: TOKEN, cronKey: 'CK', webUrl, selfUrl: 'http://x/tally' });
  const secret = createHash('sha256').update('tally-webhook:' + TOKEN).digest('hex');
  const hook = async up => { sent.length = 0; const r = await handle(new Request('http://x/tally/webhook', { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': secret }, body: JSON.stringify(up) })); if (r.status !== 200) throw new Error('hook ' + r.status); return [...sent]; };
  const who = (id, name, lang = 'uz') => ({ id, first_name: name, language_code: lang });
  const say = (id, name, text, extra = {}) => hook({ message: { chat: { id, type: 'private' }, from: who(id, name), text, ...extra } });
  const tap = (id, name, data) => hook({ callback_query: { id: 'q', from: who(id, name), data, message: { message_id: 1, chat: { id, type: 'private' } } } });
  const api = async (token, op, body = {}) => { const r = await handle(new Request('http://x/tally/api', { method: 'POST', headers: { authorization: 'Bearer ' + token }, body: JSON.stringify({ op, ...body }) })); return { status: r.status, ...(await r.json()) }; };
  const initData = (id, name, age = 0) => { const p = { auth_date: String(Math.floor(Date.now() / 1000) - age), query_id: 'x', user: JSON.stringify(who(id, name)) }; const s = Object.keys(p).sort().map(k => `${k}=${p[k]}`).join('\n'); const k = createHmac('sha256', 'WebAppData').update(TOKEN).digest(); return new URLSearchParams({ ...p, hash: createHmac('sha256', k).update(s).digest('hex') }).toString(); };
  const cron = async (key = 'CK') => { sent.length = 0; const r = await handle(new Request('http://x/tally/cron', { method: 'POST', headers: { 'x-cron-key': key } })); return { status: r.status, ...(await r.json()), out: [...sent] }; };
  return { close, cron, db, handle, sent, blocked, hook, say, tap, api, initData };
}
export const button = (msgs, re) => { for (const m of msgs) for (const b of (m.reply_markup?.inline_keyboard || []).flat()) if (re.test(b.text)) return b.callback_data || b.url || b.web_app?.url; throw new Error('no button ' + re + ' in ' + JSON.stringify(msgs)); };
