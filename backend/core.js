// Tally backend: one request handler for the website's API and the Telegram webhook.
// Database, Telegram and the clock are passed in, so the same code runs in Deno and in tests.
import { parseNote, parseAmount, nameKey } from './parse.js';
import { info, fill } from './ledger.js';
import { say, isLang, menuOf, money } from './text.js';

const enc = new TextEncoder();
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const rand = n => hex(crypto.getRandomValues(new Uint8Array(n)));
const sha = async s => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
async function hmac(key, msg) {
  const k = await crypto.subtle.importKey('raw', typeof key === 'string' ? enc.encode(key) : key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', k, enc.encode(msg));
}
function same(a, b) {
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
const ZONE = 'Asia/Tashkent'; // UTC+5 all year
const todayUz = () => new Date(Date.now() + 5 * 36e5).toISOString().slice(0, 10);
const ddmm = d => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
const isDay = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && !isNaN(new Date(d));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const clean = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
class Fail extends Error { constructor(code, status = 400) { super(code); this.code = code; this.status = status; } }

/** q(sql, params) -> rows; tg(method, body) -> result, throws on refusal */
export function createApp({ q, tg, botToken, cronKey, webUrl, selfUrl }) {
  const one = async (s, p) => (await q(s, p))[0] || null;
  const hookSecret = () => sha('tally-webhook:' + botToken);
  let botName = null;
  const bot = async () => botName ||= (await tg('getMe', {})).username;

  /* ---------- shared rules ---------- */
  const balance = async id => Number((await one(`select coalesce(sum(case when type='d' then amount else -amount end),0)::float8 b from tallybook.entries where customer_id=$1 and deleted_at is null`, [id])).b);
  const needShop = u => { if (!u.shop_id) throw new Fail('no_shop'); };
  const customer = (u, id) => UUID.test(id || '') ? one(`select c.*, s.name shop from tallybook.customers c join tallybook.shops s on s.id=c.shop_id where c.id=$1 and c.shop_id=$2 and c.deleted_at is null`, [id, u.shop_id]) : null;

  async function upsertUser(from) {
    const l = String(from.language_code || '');
    const lang = l.startsWith('ru') ? 'ru' : l.startsWith('en') ? 'en' : 'uz';
    return one(`insert into tallybook.users(tg_id,name,lang) values($1,$2,$3) on conflict(tg_id) do update set name=excluded.name returning *, tg_id::float8 tg_id`, [from.id, clean(from.first_name, 30) || 'Tally', lang]);
  }
  async function createShop(u, name) {
    name = clean(name, 40);
    if (!name) throw new Fail('need_name');
    if (u.shop_id) throw new Fail('has_shop');
    const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const code = [...crypto.getRandomValues(new Uint8Array(8))].map(x => A[x % 32]).join('');
    const s = await one(`insert into tallybook.shops(code,name) values($1,$2) returning id,name`, [code, name]);
    await q(`update tallybook.users set shop_id=$2, role='owner', state=null where tg_id=$1`, [u.tg_id, s.id]);
    return s;
  }
  async function joinShop(u, code) {
    if (u.shop_id) throw new Fail('has_shop');
    // A code opens a whole book, so guessing is limited to 10 tries an hour.
    const t = await one(`update tallybook.users set tries=case when tries_at<now()-interval '1 hour' then 1 else tries+1 end, tries_at=case when tries_at<now()-interval '1 hour' then now() else tries_at end where tg_id=$1 returning tries`, [u.tg_id]);
    if (t.tries > 10) throw new Fail('slow', 429);
    const s = await one(`select id,name from tallybook.shops where code=$1`, [String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '')]);
    if (!s) throw new Fail('bad_code');
    await q(`update tallybook.users set shop_id=$2, role='seller', state=null, tries=0 where tg_id=$1`, [u.tg_id, s.id]);
    for (const o of await q(`select tg_id::float8 tg_id, lang from tallybook.users where shop_id=$1 and role='owner'`, [s.id]))
      await quiet('sendMessage', { chat_id: o.tg_id, text: say(o.lang, 'joined', { n: u.name }) });
    return s;
  }
  async function quiet(m, b) { try { await tg(m, b); return true; } catch { return false; } }

  /** Customers who connected see every entry, as both halves of a tally stick did. */
  async function tellCustomer(id, k, e) {
    const c = await one(`select c.tg_id::float8 tg_id, s.name shop, coalesce(u.lang,'uz') lang from tallybook.customers c join tallybook.shops s on s.id=c.shop_id left join tallybook.users u on u.tg_id=c.tg_id where c.id=$1 and c.tg_id is not null`, [id]);
    if (!c) return;
    const sum = n => `${money(n)} ${say(c.lang, 'sum')}`, b = await balance(id);
    await quiet('sendMessage', { chat_id: c.tg_id, text: say(c.lang, k, { shop: c.shop, t: say(c.lang, e.type === 'd' ? 'debt' : 'pay'), a: (e.type === 'd' ? '+' : '−') + sum(e.amount), note: (e.note ? ` (${e.note})` : '') + (e.due ? `\n${say(c.lang, 'due')}: ${ddmm(e.due)}` : ''), b: b > 0 ? sum(b) : '0' }) });
  }
  async function addEntry(u, { id, customer_id, name, type, amount, note, due }) {
    needShop(u);
    amount = Math.round(Number(amount)); note = clean(note, 80);
    if (!UUID.test(id || '') || !['d', 'p'].includes(type)) throw new Fail('bad_request');
    if (!(amount >= 1 && amount <= 1e11)) throw new Fail('bad_amount');
    let cid, created = false;
    due = type === 'd' && isDay(due) ? due : null;
    if (customer_id) cid = (await customer(u, customer_id))?.id;
    if (!cid) {
      // The website names the customer it is creating; if a colleague just added the same name, use theirs.
      if (customer_id && !name) throw new Fail('not_found', 404);
      const nid = UUID.test(customer_id || '') && !await one(`select 1 from tallybook.customers where id=$1`, [customer_id]) ? customer_id : crypto.randomUUID();
      name = clean(name, 40); const key = nameKey(name);
      if (!key) throw new Fail('need_name');
      const r = await one(`insert into tallybook.customers(shop_id,name,key,link_token,id) values($1,$2,$3,$4,$5) on conflict(shop_id,key) where deleted_at is null do update set key=excluded.key returning id,(xmax=0) created`, [u.shop_id, name, key, rand(12), nid]);
      cid = r.id; created = r.created;
    }
    // A repeated id is the same tap sent twice: record it once.
    const e = await one(`insert into tallybook.entries(id,customer_id,type,amount,note,by_tg,by_name,due) values($1,$2,$3,$4,$5,$6,$7,$8::date) on conflict(id) do nothing returning id`, [id, cid, type, amount, note, u.tg_id, u.name, due]);
    if (e && type === 'p') await q(`update tallybook.customers set snooze=null where id=$1 and snooze is not null`, [cid]);
    if (e) await tellCustomer(cid, 'n_entry', { type, amount, note, due });
    return { id, customer_id: cid, created };
  }
  async function voidEntry(u, id, restore) {
    needShop(u);
    const e = UUID.test(id || '') && await one(`select e.id,e.customer_id,e.type,e.amount::float8 amount,e.note,e.by_tg::float8 by_tg,e.deleted_at from tallybook.entries e join tallybook.customers c on c.id=e.customer_id where e.id=$1 and c.shop_id=$2`, [id, u.shop_id]);
    if (!e) throw new Fail('not_found', 404);
    if (u.role !== 'owner' && e.by_tg !== u.tg_id) throw new Fail('forbidden', 403);
    if (!!e.deleted_at === !restore) return e;
    await q(`update tallybook.entries set deleted_at=${restore ? 'null' : 'now()'}, deleted_by=$2 where id=$1`, [id, restore ? null : u.tg_id]);
    await tellCustomer(e.customer_id, restore ? 'n_entry' : 'n_void', e);
    // Undoing the only entry of a brand-new customer leaves no empty page behind.
    if (!restore) await q(`update tallybook.customers c set deleted_at=now() where id=$1 and phone='' and tg_id is null and not exists(select 1 from tallybook.entries e where e.customer_id=c.id and (e.deleted_at is null or e.id<>$2))`, [e.customer_id, id]);
    else await q(`update tallybook.customers set deleted_at=null where id=$1 and deleted_at is not null and not exists(select 1 from tallybook.customers x where x.shop_id=tallybook.customers.shop_id and x.key=tallybook.customers.key and x.deleted_at is null)`, [e.customer_id]);
    return e;
  }
  const linkUrl = async c => `https://t.me/${await bot()}?start=c_${c.link_token}`;
  async function remind(u, id, text) {
    needShop(u);
    const c = await customer(u, id); if (!c) throw new Fail('not_found', 404);
    const b = await balance(c.id); if (b <= 0) throw new Fail('no_debt');
    if (!c.tg_id) return { linked: false, url: await linkUrl(c) };
    const got = await one(`insert into tallybook.reminders(customer_id,kind,by_name) select $1,'bot',$2 where not exists(select 1 from tallybook.reminders where customer_id=$1 and kind<>'hand' and at>now()-interval '12 hours') returning id::text id`, [c.id, u.name]);
    if (!got) throw new Fail('reminded');
    const l = (await one(`select lang from tallybook.users where tg_id=$1`, [c.tg_id]))?.lang || 'uz';
    if (!await quiet('sendMessage', { chat_id: Number(c.tg_id), text: String(text || '').trim().slice(0, 700) || say(l, 'remind', { n: c.name, shop: c.shop, a: `${money(b)} ${say(l, 'sum')}` }) })) {
      await q(`delete from tallybook.reminders where id::text=$1`, [got.id]);
      throw new Fail('undelivered');
    }
    return { linked: true };
  }
  const BOOK = `jsonb_build_object('id',c.id,'name',c.name,'phone',c.phone,'tg',c.tg,'linked',c.tg_id is not null,'token',c.link_token,'created',floor(extract(epoch from c.created_at)*1000),'snooze',coalesce(floor(extract(epoch from c.snooze)*1000),0),
    'rem',(select coalesce(jsonb_agg(jsonb_build_object('at',floor(extract(epoch from r.at)*1000),'by',r.by_name,'kind',r.kind) order by r.at),'[]') from (select * from tallybook.reminders r where r.customer_id=c.id order by at desc limit 30) r),
    'entries',(select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'t',e.type,'a',e.amount,'n',e.note,'at',floor(extract(epoch from e.created_at)*1000),'by',e.by_name,'by_tg',e.by_tg,'due',case when e.due is null then 0 else floor(extract(epoch from (e.due+time '23:59') at time zone '${ZONE}')*1000) end) order by e.created_at),'[]') from tallybook.entries e where e.customer_id=c.id and e.deleted_at is null))`;

  /** Hourly: shops whose hour has come send reminders to late customers who connected to the bot. */
  async function runDue() {
    const hour = new Date(Date.now() + 5 * 36e5).getUTCHours(); let n = 0;
    for (const s of await q(`select id,name,late_days,every_days,tpl from tallybook.shops where auto and hour=$1`, [hour])) {
      const rows = await q(`select ${BOOK} j, c.tg_id::float8 tg_id, coalesce(u.lang,'uz') lang from tallybook.customers c left join tallybook.users u on u.tg_id=c.tg_id where c.shop_id=$1 and c.deleted_at is null and c.tg_id is not null`, [s.id]), done = [];
      for (const { j, tg_id, lang } of rows) {
        const x = info(j, { late: s.late_days, every: s.every_days }); if (!x.need) continue;
        // Logged first, so a second run in the same hour cannot send it again.
        const r = await one(`insert into tallybook.reminders(customer_id,kind) select $1,'auto' where not exists(select 1 from tallybook.reminders where customer_id=$1 and at>now()-interval '12 hours') returning id::text id`, [j.id]); if (!r) continue;
        const due = x.nextDue ? ddmm(new Date(x.nextDue + 5 * 36e5).toISOString()) : '';
        const text = fill(s.tpl || say(lang, 'firm', { ism: '{ism}', summa: '{summa}', dokon: '{dokon}', muddat: '{muddat}' }), { ism: j.name, summa: money(x.bal), dokon: s.name, muddat: s.tpl || !due ? due : ` (${due})` });
        if (await quiet('sendMessage', { chat_id: tg_id, text })) { n++; done.push(`${j.name}: ${money(x.bal)}`); }
        else await q(`delete from tallybook.reminders where id::text=$1`, [r.id]);
      }
      if (done.length) for (const o of await q(`select tg_id::float8 tg_id,lang from tallybook.users where shop_id=$1 and role='owner'`, [s.id])) await quiet('sendMessage', { chat_id: o.tg_id, text: `${say(o.lang, 'auto_done')}\n${done.slice(0, 50).join('\n')}` });
    }
    return { sent: n };
  }

  /* ---------- website API ---------- */
  async function session(tgId) {
    const token = rand(32);
    await q(`delete from tallybook.sessions where expires_at<now()`);
    await q(`insert into tallybook.sessions(token_hash,tg_id,expires_at) values($1,$2,now()+interval '60 days')`, [await sha(token), tgId]);
    return token;
  }
  async function miniAppUser(initData) {
    const p = new URLSearchParams(String(initData || '')), hash = p.get('hash') || '';
    p.delete('hash');
    const check = [...p].map(([k, v]) => `${k}=${v}`).sort().join('\n');
    const want = hex(await hmac(await hmac('WebAppData', botToken), check));
    const age = Date.now() / 1000 - Number(p.get('auth_date'));
    if (!same(want, hash) || !(age < 86400)) throw new Fail('auth', 401);
    return upsertUser(JSON.parse(p.get('user')));
  }
  const OPEN = {
    async 'auth.tma'({ initData }) { const u = await miniAppUser(initData); return { token: await session(u.tg_id) }; },
    async 'login.start'() {
      await q(`delete from tallybook.logins where created_at<now()-interval '10 minutes'`);
      const id = rand(12), secret = rand(24), code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 9000 + 1000);
      await q(`insert into tallybook.logins(id,secret_hash,code) values($1,$2,$3)`, [id, await sha(secret), code]);
      return { secret, code, url: `https://t.me/${await bot()}?start=login_${id}` };
    },
    async 'login.poll'({ secret }) {
      const h = await sha(String(secret || ''));
      const l = await one(`select tg_id::float8 tg_id from tallybook.logins where secret_hash=$1 and created_at>now()-interval '10 minutes'`, [h]);
      if (!l) throw new Fail('expired');
      if (!l.tg_id) return { pending: true };
      const d = await one(`delete from tallybook.logins where secret_hash=$1 returning id`, [h]);
      if (!d) throw new Fail('expired');
      return { token: await session(l.tg_id) };
    }
  };
  const OPS = {
    async state(u) {
      const me = { tg_id: u.tg_id, name: u.name, lang: u.lang, role: u.role };
      if (!u.shop_id) return { me, shop: null };
      const r = await one(`select jsonb_build_object(
        'shop',(select jsonb_build_object('name',name,'code',code,'lateDays',late_days,'every',every_days,'tpl',tpl,'auto',auto,'hour',hour) from tallybook.shops where id=$1),
        'members',(select coalesce(jsonb_agg(jsonb_build_object('tg_id',tg_id,'name',name,'role',role) order by role,name),'[]') from tallybook.users where shop_id=$1),
        'customers',(select coalesce(jsonb_agg(${BOOK}),'[]') from tallybook.customers c where c.shop_id=$1 and c.deleted_at is null)) j`, [u.shop_id]);
      return { me, bot: await bot(), ...r.j };
    },
    async 'shop.create'(u, b) { await createShop(u, b.name); },
    async 'shop.join'(u, b) { await joinShop(u, b.code); },
    async 'shop.leave'(u) {
      if (u.role === 'owner') throw new Fail('forbidden', 403);
      await q(`update tallybook.users set shop_id=null, role=null where tg_id=$1`, [u.tg_id]);
    },
    async 'member.remove'(u, b) {
      if (u.role !== 'owner') throw new Fail('forbidden', 403);
      await q(`update tallybook.users set shop_id=null, role=null where tg_id=$1 and shop_id=$2 and role='seller'`, [Number(b.tg_id), u.shop_id]);
      // The removed seller still knows the old code.
      await q(`update tallybook.shops set code=upper(substr(md5(gen_random_uuid()::text),1,8)) where id=$1`, [u.shop_id]);
    },
    async 'shop.set'(u, b) {
      if (u.role !== 'owner') throw new Fail('forbidden', 403);
      const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi ? v : null;
      await q(`update tallybook.shops set late_days=coalesce($2::int,late_days), every_days=coalesce($3::int,every_days), hour=coalesce($4::int,hour), auto=coalesce($5::boolean,auto), tpl=coalesce($6::text,tpl) where id=$1`, [u.shop_id, int(b.lateDays, 1, 365), int(b.every, 1, 60), int(b.hour, 0, 23), typeof b.auto === 'boolean' ? b.auto : null, typeof b.tpl === 'string' ? b.tpl.trim().slice(0, 700) : null]);
    },
    /** Brings in a backup file from the earlier Tally. Entries already here are left alone. */
    async import(u, b) {
      if (u.role !== 'owner') throw new Fail('forbidden', 403);
      const cs = Array.isArray(b.customers) ? b.customers.slice(0, 2000) : []; let n = 0;
      for (const c of cs) {
        const name = clean(c?.name, 40), key = nameKey(name); if (!key || !Array.isArray(c.entries)) continue;
        const { id } = await one(`insert into tallybook.customers(shop_id,name,key,phone,tg,link_token) values($1,$2,$3,$4,$5,$6) on conflict(shop_id,key) where deleted_at is null do update set phone=case when tallybook.customers.phone='' then excluded.phone else tallybook.customers.phone end returning id`, [u.shop_id, name, key, clean(c.phone, 20), clean(c.tg, 33), rand(12)]);
        const es = [];
        for (const e of c.entries.slice(0, 5000)) {
          const a = Math.round(Number(e?.a)), at = Number(e?.at);
          if (!['d', 'p'].includes(e?.t) || !(a >= 1 && a <= 1e11) || !(at > 1e12 && at < Date.now() + 864e5)) continue;
          // The same backup restored twice gives the same ids.
          const h = await sha(`${u.shop_id}|${key}|${e.id}|${at}`);
          es.push({ id: `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`, t: e.t, a, n: clean(e.n, 80), at, by: clean(e.by, 30), due: Number(e.due) > 1e12 ? new Date(Number(e.due) + 5 * 36e5).toISOString().slice(0, 10) : null });
        }
        await q(`insert into tallybook.entries(id,customer_id,type,amount,note,by_tg,by_name,created_at,due) select (x->>'id')::uuid,$1,x->>'t',(x->>'a')::bigint,x->>'n',$2,x->>'by',to_timestamp((x->>'at')::float8/1000),(x->>'due')::date from jsonb_array_elements($3::text::jsonb) x on conflict(id) do nothing`, [id, u.tg_id, JSON.stringify(es)]);
        n++;
      }
      return { n };
    },
    async 'rem.add'(u, b) { needShop(u); const c = await customer(u, b.id); if (!c) throw new Fail('not_found', 404); await q(`insert into tallybook.reminders(customer_id,kind,by_name) values($1,'hand',$2)`, [c.id, u.name]); await q(`update tallybook.customers set snooze=null where id=$1`, [c.id]); },
    async 'rem.undo'(u, b) { needShop(u); const c = await customer(u, b.id); if (c) await q(`delete from tallybook.reminders where id=(select id from tallybook.reminders where customer_id=$1 and kind='hand' and by_name=$2 and at>now()-interval '5 minutes' order by at desc limit 1)`, [c.id, u.name]); },
    'entry.add': (u, b) => addEntry(u, b),
    async 'entry.del'(u, b) { await voidEntry(u, b.id, false); },
    async 'entry.restore'(u, b) { await voidEntry(u, b.id, true); },
    async 'cust.edit'(u, b) {
      needShop(u); const c = await customer(u, b.id); if (!c) throw new Fail('not_found', 404);
      const name = clean(b.name ?? c.name, 40), key = nameKey(name);
      if (!key) throw new Fail('need_name');
      if (await one(`select 1 from tallybook.customers where shop_id=$1 and key=$2 and id<>$3 and deleted_at is null`, [u.shop_id, key, c.id])) throw new Fail('dup');
      await q(`update tallybook.customers set name=$2,key=$3,phone=$4,tg=$5,snooze=case when $6::float8 is null then snooze when $6::float8=0 then null else to_timestamp($6::float8/1000) end where id=$1`, [c.id, name, key, clean(b.phone ?? c.phone, 20), clean(b.tg ?? c.tg, 33), Number.isFinite(b.snooze) ? Math.min(b.snooze, Date.now() + 7 * 864e5) : null]);
    },
    async 'cust.del'(u, b) {
      if (u.role !== 'owner') throw new Fail('forbidden', 403);
      await q(`update tallybook.customers set deleted_at=now() where id::text=$1 and shop_id=$2 and deleted_at is null`, [String(b.id), u.shop_id]);
    },
    async 'cust.restore'(u, b) {
      if (u.role !== 'owner') throw new Fail('forbidden', 403);
      if (await one(`select 1 from tallybook.customers a join tallybook.customers b on b.shop_id=a.shop_id and b.key=a.key and b.id<>a.id and b.deleted_at is null where a.id::text=$1`, [String(b.id)])) throw new Fail('dup');
      await q(`update tallybook.customers set deleted_at=null where id::text=$1 and shop_id=$2`, [String(b.id), u.shop_id]);
    },
    async 'cust.unlink'(u, b) { needShop(u); await q(`update tallybook.customers set tg_id=null, link_token=$3 where id::text=$1 and shop_id=$2`, [String(b.id), u.shop_id, rand(12)]); },
    remind: (u, b) => remind(u, b.id, b.text),
    async lang(u, b) { if (isLang(b.lang)) await q(`update tallybook.users set lang=$2 where tg_id=$1`, [u.tg_id, b.lang]); },
    async logout(u, b, hash) { await q(`delete from tallybook.sessions where token_hash=$1`, [hash]); }
  };
  async function api(req) {
    let b; try { b = await req.json(); } catch { throw new Fail('bad_request'); }
    if (Object.hasOwn(OPEN, b.op)) return OPEN[b.op](b);
    if (!Object.hasOwn(OPS, b.op)) throw new Fail('bad_request');
    const hash = await sha((req.headers.get('authorization') || '').replace(/^Bearer /, ''));
    const u = await one(`select u.*, u.tg_id::float8 tg_id from tallybook.sessions s join tallybook.users u on u.tg_id=s.tg_id where s.token_hash=$1 and s.expires_at>now()`, [hash]);
    if (!u) throw new Fail('auth', 401);
    return (await OPS[b.op](u, b, hash)) || {};
  }

  /* ---------- Telegram ---------- */
  const btn = (text, data) => ({ text, callback_data: data });
  const kb = rows => ({ inline_keyboard: rows.filter(r => r.length) });
  const mainKb = l => ({ keyboard: [[say(l, 'm_list'), say(l, 'm_day'), say(l, 'm_app')].map(text => ({ text }))], resize_keyboard: true, is_persistent: true });
  const send = (id, text, reply_markup) => tg('sendMessage', { chat_id: id, text, ...(reply_markup && { reply_markup }) });
  const setState = (u, s) => q(`update tallybook.users set state=$2::text::jsonb where tg_id=$1`, [u.tg_id, s ? JSON.stringify(s) : null]);
  const som = (u, n) => `${money(n)} ${say(u.lang, 'sum')}`;
  const balLine = (u, b) => b > 0 ? `${say(u.lang, 'owes')}: ${som(u, b)}` : b < 0 ? `${say(u.lang, 'over')}: ${som(u, b)}` : say(u.lang, 'clear');
  const appBtn = u => ({ text: say(u.lang, 'open'), web_app: { url: webUrl } });

  const names = async u => (await q(`select name from tallybook.customers where shop_id=$1 and deleted_at is null`, [u.shop_id])).map(x => x.name);
  const byName = (u, name) => one(`select id,name from tallybook.customers where shop_id=$1 and key=$2 and deleted_at is null`, [u.shop_id, nameKey(name)]);

  async function draftView(u, d) {
    const p = d.payload, l = u.lang, c = await byName(u, p.name);
    const text = `${say(l, 'confirm')}\n\n👤 ${c ? c.name : `${p.name} (${say(l, 'isnew')})`}\n${p.type === 'd' ? '🔴' : '🔵'} ${say(l, p.type === 'd' ? 'debt' : 'pay')}: ${som(u, p.amount)}${p.due ? `\n📅 ${say(l, 'due')}: ${ddmm(p.due)}` : ''}${p.note ? `\n📝 ${p.note}` : ''}`;
    // A short name may mean someone already in the book.
    const k = nameKey(p.name);
    const like = c ? [] : (p.like = (await names(u)).filter(n => nameKey(n).startsWith(k + ' ') || k.startsWith(nameKey(n) + ' ')).slice(0, 4));
    if (like.length) await q(`update tallybook.drafts set payload=$2::text::jsonb where id=$1`, [d.id, JSON.stringify(p)]);
    return { text, reply_markup: kb([[btn(say(l, 'b_save'), 's:' + d.id)], ...like.map((n, i) => [btn('👤 ' + n, `n:${d.id}:${i}`)]), [btn(say(l, p.type === 'd' ? 'b_topay' : 'b_todebt'), 't:' + d.id), btn(say(l, 'b_cancel'), 'x:' + d.id)]]) };
  }
  async function proceed(u, d) {
    const p = d.payload;
    if (!p.name) { await setState(u, { s: 'name', d: d.id }); return send(u.tg_id, say(u.lang, 'ask_name')); }
    if (!p.amount) { await setState(u, { s: 'amt', d: d.id }); return send(u.tg_id, say(u.lang, 'ask_amt', { n: p.name })); }
    await setState(u, null);
    const v = await draftView(u, d);
    return tg('sendMessage', { chat_id: u.tg_id, ...v });
  }
  const getDraft = (u, id) => UUID.test(id) ? one(`select * from tallybook.drafts where id=$1 and tg_id=$2`, [id, u.tg_id]) : null;

  async function card(u, id) {
    const c = await customer(u, id); if (!c) return;
    const es = await q(`select type,amount::float8 amount,note,to_char(created_at at time zone '${ZONE}','DD.MM') d from tallybook.entries where customer_id=$1 and deleted_at is null order by created_at desc limit 8`, [c.id]);
    const b = await balance(c.id), l = u.lang;
    const rows = es.map(e => `${e.d}  ${e.type === 'd' ? '+' : '−'}${money(e.amount)}${e.note ? '  ' + e.note : ''}`);
    let act = [];
    if (b > 0) {
      if (c.tg_id) act = [btn(say(l, 'b_remind'), 'r:' + c.id)];
      else act = [{ text: say(l, 'b_share'), url: `https://t.me/share/url?url=${encodeURIComponent(await linkUrl(c))}&text=${encodeURIComponent(say(l, 'remind', { n: c.name, shop: c.shop, a: som(u, b) }))}` }];
    }
    return send(u.tg_id, `👤 ${c.name}${c.phone ? '\n📞 ' + c.phone : ''}\n${balLine(u, b)}${rows.length ? '\n\n' + rows.join('\n') : ''}`, act.length ? kb([act]) : undefined);
  }
  async function debtors(u) {
    const r = await q(`select c.id,c.name,sum(case when e.type='d' then e.amount else -e.amount end)::float8 b from tallybook.customers c join tallybook.entries e on e.customer_id=c.id and e.deleted_at is null where c.shop_id=$1 and c.deleted_at is null group by c.id having sum(case when e.type='d' then e.amount else -e.amount end)>0 order by b desc`, [u.shop_id]);
    if (!r.length) return send(u.tg_id, say(u.lang, 'nodebt'));
    const top = r.slice(0, 20), rest = r.length - top.length;
    return send(u.tg_id, `${say(u.lang, 'total')}: ${som(u, r.reduce((a, x) => a + x.b, 0))}${rest ? '\n' + say(u.lang, 'more', { k: rest }) : ''}`, kb(top.map(x => [btn(`${x.name}: ${money(x.b)}`, 'c:' + x.id)])));
  }
  async function today(u) {
    const r = await one(`select coalesce(sum(e.amount) filter(where e.type='d'),0)::float8 d, coalesce(sum(e.amount) filter(where e.type='p'),0)::float8 p from tallybook.entries e join tallybook.customers c on c.id=e.customer_id where c.shop_id=$1 and c.deleted_at is null and e.deleted_at is null and (e.created_at at time zone '${ZONE}')::date=(now() at time zone '${ZONE}')::date`, [u.shop_id]);
    return send(u.tg_id, `${say(u.lang, 'given')}: ${som(u, r.d)}\n${say(u.lang, 'back')}: ${som(u, r.p)}`);
  }
  async function mine(u) {
    const r = await q(`select c.id,s.name from tallybook.customers c join tallybook.shops s on s.id=c.shop_id where c.tg_id=$1 and c.deleted_at is null order by s.name`, [u.tg_id]);
    if (!r.length) return send(u.tg_id, say(u.lang, 'mine_none'));
    const lines = []; for (const c of r) lines.push(`${c.name}: ${balLine(u, await balance(c.id))}`);
    return send(u.tg_id, lines.join('\n'));
  }
  const langKb = () => kb([[btn("O'zbekcha", 'L:uz'), btn('Ўзбекча', 'L:uzc')], [btn('Русский', 'L:ru'), btn('English', 'L:en')]]);
  const hello = u => send(u.tg_id, say(u.lang, 'hello'), kb([[btn(say(u.lang, 'b_new'), 'new')], [btn(say(u.lang, 'b_join'), 'join')]]));
  const ready = (u, shop) => send(u.tg_id, say(u.lang, 'ready', { shop }), mainKb(u.lang));

  async function onMessage(m) {
    if (m.chat?.type !== 'private' || !m.from || m.from.is_bot) return;
    const u = await upsertUser(m.from), l = u.lang, text = String(m.text || '').trim().slice(0, 300);
    if (!text) return m.voice || m.audio ? send(u.tg_id, say(l, 'voice')) : u.shop_id ? send(u.tg_id, say(l, 'help')) : hello(u);

    const cmd = text.match(/^\/([a-z]+)(?:@\w+)?(?:\s+(.*))?$/i);
    if (cmd) {
      const arg = cmd[2] || '';
      await setState(u, null);
      switch (cmd[1].toLowerCase()) {
        case 'start': {
          if (arg.startsWith('login_')) {
            const g = await one(`select id,code from tallybook.logins where id=$1 and tg_id is null and created_at>now()-interval '10 minutes'`, [arg.slice(6)]);
            return g ? send(u.tg_id, say(l, 'login', { c: g.code }), kb([[btn(say(l, 'b_yes'), 'ly:' + g.id), btn(say(l, 'b_no'), 'ln:' + g.id)]])) : send(u.tg_id, say(l, 'expired'));
          }
          if (arg.startsWith('c_')) {
            const c = await one(`select s.name shop,c.tg_id::float8 tg_id from tallybook.customers c join tallybook.shops s on s.id=c.shop_id where c.link_token=$1 and c.deleted_at is null`, [arg.slice(2)]);
            if (c && c.tg_id === u.tg_id) return mine(u);
            return c && !c.tg_id ? send(u.tg_id, say(l, 'link_ask', { shop: c.shop }), kb([[btn(say(l, 'b_link'), 'k:' + arg.slice(2)), btn(say(l, 'b_no'), 'no')]])) : send(u.tg_id, say(l, 'link_bad'));
          }
          if (u.shop_id) return ready(u, (await one(`select name from tallybook.shops where id=$1`, [u.shop_id])).name);
          return hello(u);
        }
        case 'til': case 'lang': return send(u.tg_id, say(l, 'lang'), langKb());
        case 'qarzim': return mine(u);
        case 'stop': await q(`update tallybook.customers set tg_id=null where tg_id=$1`, [u.tg_id]); return send(u.tg_id, say(l, 'stop_ok'));
      }
      if (!u.shop_id) return hello(u);
      switch (cmd[1].toLowerCase()) {
        case 'qarzdorlar': return debtors(u);
        case 'bugun': return today(u);
        case 'ilova': return send(u.tg_id, say(l, 'm_app'), kb([[appBtn(u)]]));
        case 'kod': return u.role === 'owner' ? send(u.tg_id, say(l, 'code', { c: (await one(`select code from tallybook.shops where id=$1`, [u.shop_id])).code })) : send(u.tg_id, say(l, 'noright'));
        default: return send(u.tg_id, say(l, 'help'), mainKb(l));
      }
    }

    const st = u.state;
    if (!u.shop_id) {
      try {
        if (st?.s === 'shop') return ready(u, (await createShop(u, text)).name);
        if (st?.s === 'code') return ready(u, (await joinShop(u, text)).name);
      } catch (e) { if (e instanceof Fail && ['slow', 'bad_code'].includes(e.code)) return send(u.tg_id, say(l, e.code)); throw e; }
      return hello(u);
    }
    const menu = menuOf(text);
    if (menu) {
      await setState(u, null);
      return menu === 'm_list' ? debtors(u) : menu === 'm_day' ? today(u) : send(u.tg_id, say(l, 'm_app'), kb([[appBtn(u)]]));
    }

    const all = await names(u), p = parseNote(text, all, todayUz());
    if (st?.d) {
      const d = await getDraft(u, st.d);
      if (d && st.s === 'amt' && !p.name) { const a = parseAmount(text); if (a > 0) d.payload.amount = a; }
      else if (d && st.s === 'name' && !/\d/.test(text)) d.payload.name = p.known ? p.name : clean(text, 40);
      if (d && ((st.s === 'amt' && d.payload.amount) || (st.s === 'name' && d.payload.name))) {
        await q(`update tallybook.drafts set payload=$2::text::jsonb where id=$1`, [d.id, JSON.stringify(d.payload)]);
        return proceed(u, d);
      }
      await setState(u, null);
    }
    if (!p.amount && !/\d/.test(text)) {
      // Only a name: show that page of the book.
      const k = nameKey(p.name), hits = k ? all.filter(n => nameKey(n) === k || nameKey(n).startsWith(k + ' ')) : [];
      if (hits.length === 1 && !p.note) return card(u, (await byName(u, hits[0])).id);
      if (hits.length > 1 && !p.note) return send(u.tg_id, say(l, 'ask_name'), kb(await Promise.all(hits.slice(0, 10).map(async n => [btn(n, 'c:' + (await byName(u, n)).id)]))));
      if (!hits.length || !p.name) return send(u.tg_id, say(l, 'unclear'));
    }
    if (p.amount > 1e11 || (!p.name && !p.amount)) return send(u.tg_id, say(l, 'unclear'));
    await q(`delete from tallybook.drafts where created_at<now()-interval '2 days'`);
    const d = await one(`insert into tallybook.drafts(tg_id,payload) values($1,$2::text::jsonb) returning *`, [u.tg_id, JSON.stringify({ name: p.name, type: p.type, amount: p.amount, note: p.note, due: p.due })]);
    return proceed(u, d);
  }

  async function onButton(cq) {
    const u = await upsertUser(cq.from), l = u.lang, [k, id = '', extra] = String(cq.data || '').split(':');
    const msg = cq.message, edit = (text, reply_markup) => msg ? quiet('editMessageText', { chat_id: msg.chat.id, message_id: msg.message_id, text, ...(reply_markup && { reply_markup }) }) : null;
    const ack = (text, show_alert) => quiet('answerCallbackQuery', { callback_query_id: cq.id, ...(text && { text, show_alert }) });
    if (msg && msg.chat.type !== 'private') return ack();
    switch (k) {
      case 'no': await edit(say(l, 'cancelled')); return ack();
      case 'L': if (isLang(id)) { await q(`update tallybook.users set lang=$2 where tg_id=$1`, [u.tg_id, id]); await send(u.tg_id, say(id, 'lang_ok'), u.shop_id ? mainKb(id) : undefined); if (!u.shop_id) await hello({ ...u, lang: id }); } return ack();
      case 'ly': case 'ln': {
        const g = await one(k === 'ly' ? `update tallybook.logins set tg_id=$2 where id=$1 and tg_id is null and created_at>now()-interval '10 minutes' returning id` : `delete from tallybook.logins where id=$1 and $2::bigint is not null returning id`, [id, u.tg_id]);
        await edit(say(l, !g ? 'expired' : k === 'ly' ? 'login_ok' : 'cancelled')); return ack();
      }
      case 'k': {
        const c = await one(`update tallybook.customers set tg_id=$2 where link_token=$1 and tg_id is null and deleted_at is null returning id`, [id, u.tg_id]);
        await edit(say(l, c ? 'link_ok' : 'link_bad')); if (c) await mine(u); return ack();
      }
      case 'new': case 'join': if (u.shop_id) return ack(say(l, 'expired')); await setState(u, { s: k === 'new' ? 'shop' : 'code' }); await send(u.tg_id, say(l, k === 'new' ? 'ask_shop' : 'ask_code')); return ack();
    }
    if (!u.shop_id) return ack(say(l, 'expired'));
    if (k === 'c') { await card(u, id); return ack(); }
    if (k === 'r') {
      try { const r = await remind(u, id); return ack(say(l, r.linked ? 'r_ok' : 'expired')); }
      catch (e) { if (!(e instanceof Fail)) throw e; return ack(say(l, { reminded: 'r_soon', undelivered: 'r_fail' }[e.code] || 'expired'), true); }
    }
    if (k === 'u') {
      try { await voidEntry(u, id, false); await edit('↩️ ' + say(l, 'cancelled')); return ack(); }
      catch (e) { if (!(e instanceof Fail)) throw e; return ack(say(l, e.code === 'forbidden' ? 'noright' : 'expired'), true); }
    }
    const d = await getDraft(u, id);
    if (!d) return ack(say(l, 'expired'));
    if (k === 'x') { await q(`delete from tallybook.drafts where id=$1`, [id]); await edit(say(l, 'cancelled')); return ack(); }
    if (k === 't' || k === 'n') {
      if (k === 't') d.payload.type = d.payload.type === 'd' ? 'p' : 'd'; else d.payload.name = d.payload.like?.[Number(extra)] || d.payload.name;
      await q(`update tallybook.drafts set payload=$2::text::jsonb where id=$1`, [id, JSON.stringify(d.payload)]);
      const v = await draftView(u, d); await edit(v.text, v.reply_markup); return ack();
    }
    if (k === 's') {
      // The draft's id becomes the entry's id, so a double tap cannot record twice.
      const p = d.payload, r = await addEntry(u, { id: d.id, ...p });
      await q(`delete from tallybook.drafts where id=$1`, [id]);
      const c = await customer(u, r.customer_id);
      await edit(`${say(l, 'saved')}: ${c.name} ${p.type === 'd' ? '+' : '−'}${som(u, p.amount)}${p.note ? `\n📝 ${p.note}` : ''}\n${balLine(u, await balance(c.id))}`, kb([[btn(say(l, 'b_undo'), 'u:' + d.id), btn('👤 ' + c.name, 'c:' + c.id)]]));
    }
    return ack();
  }

  async function webhook(req) {
    if (!same(req.headers.get('x-telegram-bot-api-secret-token') || '', await hookSecret())) return new Response('no', { status: 401 });
    const up = await req.json(), from = (up.message || up.callback_query)?.from;
    try {
      if (up.message) await onMessage(up.message);
      else if (up.callback_query) await onButton(up.callback_query);
    } catch (e) {
      console.error('webhook', e?.message || e);
      if (from) await quiet('sendMessage', { chat_id: from.id, text: say(String(from.language_code || '').startsWith('ru') ? 'ru' : 'uz', 'oops') });
    }
    return new Response('ok'); // Telegram repeats anything else
  }

  /** Points the bot at this server. Safe to open any number of times. */
  async function setup() {
    await tg('setWebhook', { url: selfUrl + '/webhook', secret_token: await hookSecret(), allowed_updates: ['message', 'callback_query'] });
    await tg('setMyCommands', { commands: [['qarzdorlar', "Qarzdorlar ro'yxati"], ['bugun', 'Bugungi hisob'], ['ilova', 'Ilovani ochish'], ['kod', "Sotuvchi qo'shish kodi"], ['qarzim', 'Mening qarzim'], ['til', 'Til / Язык / Language'], ['yordam', 'Yordam']].map(([command, description]) => ({ command, description })) });
    await tg('setChatMenuButton', { menu_button: { type: 'web_app', text: 'Tally', web_app: { url: webUrl } } });
    return { ok: true, bot: '@' + await bot() };
  }

  const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'POST, GET, OPTIONS' };
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, 'content-type': 'application/json', 'cache-control': 'no-store' } });
  return async function handle(req) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const path = new URL(req.url).pathname.split('/').pop();
    try {
      if (path === 'webhook' && req.method === 'POST') return await webhook(req);
      if (path === 'cron' && req.method === 'POST') return same(req.headers.get('x-cron-key') || '', cronKey) ? json(await runDue()) : json({ error: 'auth' }, 401);
      if (path === 'setup' && req.method === 'POST') return same(req.headers.get('x-cron-key') || '', cronKey) ? json(await setup()) : json({ error: 'auth' }, 401);
      if (path === 'api' && req.method === 'POST') return json(await api(req));
      return json({ error: 'not_found' }, 404);
    } catch (e) {
      if (e instanceof Fail) return json({ error: e.code }, e.status);
      console.error(path, e?.message || e);
      return json({ error: 'server' }, 500);
    }
  };
}
