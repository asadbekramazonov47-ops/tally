import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { world, button } from './harness.mjs';
const w = await world(); const { say, tap, api } = w;
const txt = ms => ms.map(m => m.text || '').join('\n').replace(/\u00a0/g, ' ');
let tok, code;

test('owner opens a shop and records by chat', async () => {
  let m = await say(1, 'Aziz', '/start'); await tap(1, 'Aziz', button(m, /ochish/));
  m = await say(1, 'Aziz', 'Baraka'); assert.match(txt(m), /Baraka/);
  m = await say(1, 'Aziz', "Karim akaga 2 ta non, 45 ming nasiya");
  assert.match(txt(m), /Karim aka \(yangi mijoz\)[\s\S]*Nasiya: 45 000 so'm[\s\S]*2 ta non/);
  const save = button(m, /Saqlash/);
  m = await tap(1, 'Aziz', save); assert.match(txt(m), /Qarzi: 45 000/);
  m = await tap(1, 'Aziz', save); assert.match(txt(m), /eskirgan/);
  m = await say(1, 'Aziz', "Карим ака 20 минг тўлади"); assert.doesNotMatch(txt(m), /yangi/);
  m = await tap(1, 'Aziz', button(m, /Saqlash/)); assert.match(txt(m), /Qarzi: 25 000/);
  const undo = button(m, /Qaytarish/);
  await tap(1, 'Aziz', undo); m = await say(1, 'Aziz', 'karim aka'); assert.match(txt(m), /Qarzi: 45 000/);
});
test('missing amount and name are asked for; short name offers known people; type flips', async () => {
  let m = await say(1, 'Aziz', 'Karim 2 ta non'); assert.match(txt(m), /summa qancha/);
  m = await say(1, 'Aziz', '7 ming'); assert.match(txt(m), /Karim \(yangi/);
  m = await tap(1, 'Aziz', button(m, /Karim aka/)); assert.match(txt(m), /👤 Karim aka\n/);
  m = await tap(1, 'Aziz', button(m, /to'lov/)); assert.match(txt(m), /To'lov: 7 000/);
  m = await tap(1, 'Aziz', button(m, /Bekor/)); assert.match(txt(m), /Bekor/);
  m = await say(1, 'Aziz', '50 ming'); assert.match(txt(m), /Kimga/);
  m = await say(1, 'Aziz', 'Dilnoza'); assert.match(txt(m), /Dilnoza \(yangi/); await tap(1, 'Aziz', button(m, /Saqlash/));
  m = await say(1, 'Aziz', 'rahmat'); assert.match(txt(m), /Tushunolmadim/);
  m = await say(1, 'Aziz', '📋 Qarzdorlar'); assert.match(txt(m), /95 000/); m = await tap(1, 'Aziz', button(m, /Dilnoza/)); assert.match(txt(m), /50 000/);
  m = await say(1, 'Aziz', '/bugun'); assert.match(txt(m), /95 000/);
  assert.match(txt(await say(1, 'Aziz', undefined, { voice: {} })), /Klaviatura/);
});
test('browser login: approved once, by the right person', async () => {
  const s = await api('', 'login.start'); assert.match(s.url, /start=login_/);
  assert.equal((await api('', 'login.poll', { secret: s.secret })).pending, true);
  const m = await say(1, 'Aziz', '/start ' + s.url.split('start=')[1]); assert.match(txt(m), new RegExp(s.code));
  await tap(1, 'Aziz', button(m, /Ha/));
  tok = (await api('', 'login.poll', { secret: s.secret })).token; assert.ok(tok);
  assert.equal((await api('', 'login.poll', { secret: s.secret })).error, 'expired');
  const st = await api(tok, 'state'); assert.equal(st.shop.name, 'Baraka'); assert.equal(st.customers.length, 2); code = st.shop.code;
  const k = st.customers.find(c => c.name === 'Karim aka'); assert.equal(k.entries.length, 1); assert.equal(typeof k.entries[0].a, 'number'); assert.equal(typeof k.entries[0].at, 'number');
});
test('mini app login checks the signature and its age', async () => {
  assert.ok((await api('', 'auth.tma', { initData: w.initData(1, 'Aziz') })).token);
  assert.equal((await api('', 'auth.tma', { initData: w.initData(1, 'Aziz').replace('Aziz', 'Vali') })).status, 401);
  assert.equal((await api('', 'auth.tma', { initData: w.initData(1, 'Aziz', 90000) })).status, 401);
  assert.equal((await api('', 'auth.tma', {})).status, 401);
  assert.equal((await api('nope', 'state')).status, 401);
  assert.equal((await w.handle(new Request('http://x/tally/webhook', { method: 'POST', body: '{}' }))).status, 401);
});
test('sellers share the book but cannot erase the owner\'s entries; shops are separate', async () => {
  const t2 = (await api('', 'auth.tma', { initData: w.initData(2, 'Vali') })).token;
  assert.equal((await api(t2, 'shop.join', { code: 'WRONG' })).error, 'bad_code');
  assert.ok(!(await api(t2, 'shop.join', { code: code.toLowerCase() })).error);
  const st = await api(t2, 'state'), k = st.customers.find(c => c.name === 'Karim aka');
  assert.equal((await api(t2, 'entry.del', { id: k.entries[0].id })).error, 'forbidden');
  assert.equal((await api(t2, 'cust.del', { id: k.id })).error, 'forbidden');
  const id = randomUUID(); for (let i = 0; i < 2; i++) await api(t2, 'entry.add', { id, name: 'КАРИМ ака', type: 'd', amount: 1000, note: '' });
  assert.equal((await api(tok, 'state')).customers.find(c => c.name === 'Karim aka').entries.length, 2);
  await api(t2, 'entry.del', { id }); await api(t2, 'entry.restore', { id }); await api(t2, 'entry.del', { id });
  assert.equal((await api(tok, 'state')).customers.find(c => c.name === 'Karim aka').entries.length, 1);
  const t3 = (await api('', 'auth.tma', { initData: w.initData(3, 'Begona') })).token; await api(t3, 'shop.create', { name: 'Boshqa' });
  assert.equal((await api(t3, 'state')).customers.length, 0);
  for (const [op, b] of [['entry.del', { id: k.entries[0].id }], ['cust.edit', { id: k.id, name: 'x' }], ['remind', { id: k.id }], ['entry.add', { id: randomUUID(), customer_id: k.id, type: 'p', amount: 5 }]]) assert.equal((await api(t3, op, b)).error, 'not_found', op);
  await api(t3, 'cust.del', { id: k.id }); await api(t3, 'cust.unlink', { id: k.id }); assert.ok((await api(tok, 'state')).customers.some(c => c.id === k.id && c.token === k.token));
  await api(tok, 'member.remove', { tg_id: 2 }); assert.equal((await api(t2, 'state')).shop, null);
  assert.equal((await api(t2, 'shop.join', { code })).error, 'bad_code');
  for (let i = 0; i < 9; i++) await api(t2, 'shop.join', { code: 'X' + i }); assert.equal((await api(t2, 'shop.join', { code: 'Y' })).error, 'slow');
});
test('customer connects, hears of entries, gets one reminder, can stop', async () => {
  const k = (await api(tok, 'state')).customers.find(c => c.name === 'Karim aka');
  const r = await api(tok, 'remind', { id: k.id }); assert.equal(r.linked, false);
  let m = await say(9, 'Karim', '/start ' + r.url.split('start=')[1]); await tap(9, 'Karim', button(m, /kelsin/));
  assert.match(txt(await say(8, 'Ogri', '/start c_' + k.token)), /ishlamaydi/);
  w.sent.length = 0; await api(tok, 'entry.add', { id: randomUUID(), customer_id: k.id, type: 'p', amount: 5000 });
  assert.match(txt(w.sent), /Baraka: To'lov −5 000 so'm\nQarzingiz: 40 000/);
  assert.equal((await api(tok, 'remind', { id: k.id })).linked, true); assert.match(txt(w.sent), /Karim aka!.*40 000/);
  assert.equal((await api(tok, 'remind', { id: k.id })).error, 'reminded');
  assert.match(txt(await say(9, 'Karim', '/qarzim')), /Baraka: Qarzi: 40 000/);
  await say(9, 'Karim', '/stop'); assert.equal((await api(tok, 'remind', { id: k.id })).linked, false);
});
test('edits, deletes, bad input', async () => {
  const cs = (await api(tok, 'state')).customers, k = cs.find(c => c.name === 'Karim aka');
  assert.equal((await api(tok, 'cust.edit', { id: k.id, name: 'Dilnoza' })).error, 'dup');
  await api(tok, 'cust.edit', { id: k.id, phone: '+998901234567' });
  await api(tok, 'cust.del', { id: k.id }); assert.equal((await api(tok, 'state')).customers.length, 1);
  await api(tok, 'cust.restore', { id: k.id }); const s = (await api(tok, 'state')).customers; assert.equal(s.length, 2); assert.equal(s.find(c => c.id === k.id).phone, '+998901234567');
  for (const a of [0, -5, 'x', 1e12, null]) assert.equal((await api(tok, 'entry.add', { id: randomUUID(), name: 'A', type: 'd', amount: a })).error, 'bad_amount');
  assert.equal((await api(tok, 'constructor')).error, 'bad_request');
  assert.equal((await api(tok, 'cust.edit', { id: "' or 1=1" })).error, 'not_found');
  const id = randomUUID(); await api(tok, 'entry.add', { id, name: 'Yangi', type: 'd', amount: 5000 }); await api(tok, 'entry.del', { id });
  assert.ok(!(await api(tok, 'state')).customers.some(c => c.name === 'Yangi'));
  await api(tok, 'entry.restore', { id }); assert.ok((await api(tok, 'state')).customers.some(c => c.name === 'Yangi'));
});

test('late customers get automatic reminders at the shop\'s hour, once', async () => {
  const hour = new Date(Date.now() + 5 * 36e5).getUTCHours();
  const m0 = await say(1, 'Aziz', "Botir akaga 80 ming nasiya, ertaga to'laydi"); assert.match(txt(m0), /Muddat: \d\d\.\d\d/); await tap(1, 'Aziz', button(m0, /Saqlash/));
  const c = (await api(tok, 'state')).customers.find(x => x.name === 'Botir aka'); assert.ok(c.entries[0].due > Date.now());
  const m = await say(11, 'Botir', '/start c_' + c.token); await tap(11, 'Botir', button(m, /kelsin/));
  await api(tok, 'shop.set', { hour }); assert.equal((await w.cron()).sent, 0);
  await w.db.query(`update tallybook.entries set due=current_date-3 where id=$1`, [c.entries[0].id]);
  assert.equal((await w.cron('bad')).status, 401);
  await api(tok, 'shop.set', { auto: false }); assert.equal((await w.cron()).sent, 0); await api(tok, 'shop.set', { auto: true });
  const r = await w.cron(); assert.equal(r.sent, 1); assert.match(txt(r.out), /Botir aka\. Baraka do'konidagi 80 000 so'm nasiyangiz muddati o'tdi \(\d\d\.\d\d\)[\s\S]*Avtomatik/);
  assert.equal((await w.cron()).sent, 0);
  await w.db.query(`delete from tallybook.reminders`); await api(tok, 'shop.set', { tpl: '{ism}: {summa} {dokon} {muddat}', lateDays: 14, every: 7 });
  assert.match(txt((await w.cron()).out), /^Botir aka: 80 000 Baraka \d\d\.\d\d/);
  const s = (await api(tok, 'state')).shop; assert.deepEqual([s.lateDays, s.every, s.hour, s.auto], [14, 7, hour, true]);
  await w.db.query(`delete from tallybook.reminders`); await api(tok, 'cust.edit', { id: c.id, snooze: Date.now() + 36e5 }); assert.equal((await w.cron()).sent, 0);
});
test('backup restores once; website-made ids; shop settings are the owner\'s', async () => {
  const at = Date.now() - 40 * 864e5, customers = [{ name: 'Eski mijoz', phone: '90', entries: [{ id: 'a', t: 'd', a: 5000, at, n: 'non', by: 'A', due: at + 864e5 }, { id: 'b', t: 'p', a: 2000, at: at + 1 }, { t: 'z' }] }, null];
  for (let i = 0; i < 2; i++) assert.equal((await api(tok, 'import', { customers })).n, 1);
  const c = (await api(tok, 'state')).customers.find(x => x.name === 'Eski mijoz'); assert.equal(c.entries.length, 2); assert.equal(c.entries[0].at, at);
  const cid = randomUUID(); await api(tok, 'entry.add', { id: randomUUID(), customer_id: cid, name: 'Web', type: 'd', amount: 5, due: '2027-01-05' });
  const x = (await api(tok, 'state')).customers.find(y => y.id === cid); assert.equal(new Date(x.entries[0].due).toISOString(), '2027-01-05T18:59:00.000Z');
  await api(tok, 'entry.add', { id: randomUUID(), customer_id: randomUUID(), name: 'WEB', type: 'd', amount: 5 }); assert.equal((await api(tok, 'state')).customers.find(y => y.id === cid).entries.length, 2);
  await api(tok, 'rem.add', { id: cid }); assert.equal((await api(tok, 'state')).customers.find(y => y.id === cid).rem.length, 1); await api(tok, 'rem.undo', { id: cid }); assert.equal((await api(tok, 'state')).customers.find(y => y.id === cid).rem.length, 0);
  const t2 = (await api('', 'auth.tma', { initData: w.initData(2, 'Vali') })).token; assert.equal((await api(t2, 'shop.set', { hour: 1 })).error, 'forbidden'); assert.equal((await api(t2, 'import', { customers })).error, 'forbidden');
});

after(() => w.close());
