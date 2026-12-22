import { parseNote, parseAmount, nameKey } from './parse.js';
import { info as infoOf, fill } from './ledger.js';
import { L } from './i18n.js';
import { API } from './config.js';

const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LS = { get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }, set(k, v) { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch {} } };
const TG = window.Telegram?.WebApp, inTG = !!TG?.initData;

let lang = LS.get('tally.lang'); const langPicked = !!L[lang]; if (!langPicked) lang = 'uz';
const t = (k, v) => { let s = L[lang][k] ?? L.uz[k] ?? k; if (v) s = s.replace(/\{(\w+)\}/g, (_, x) => v[x] ?? ''); return s; };
const fmt = n => String(Math.round(Math.abs(n || 0))).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0');
const signed = n => (n < 0 ? '+' : '') + fmt(n);
const DAY = 864e5;
const TGI = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M21.9 4.3 18.7 19.4c-.2 1-.9 1.3-1.7.8l-4.8-3.6-2.3 2.2c-.3.3-.5.5-1 .5l.3-4.9 8.9-8c.4-.3-.1-.5-.6-.2L6.5 13.1 1.8 11.6c-1-.3-1-1 .2-1.5L20.5 3c.9-.3 1.6.2 1.4 1.3z"/></svg>';
// The shop's calendar is Tashkent's, wherever the browser is.
const ymd = ts => new Date(ts + 5 * 36e5).toISOString().slice(0, 10);
const dshort = ts => { const d = ymd(ts); return `${d.slice(8)}.${d.slice(5, 7)}`; };
const endToday = () => new Date(ymd(Date.now()) + 'T23:59:59+05:00').getTime();
const isToday = ts => new Date(ts + 5 * 36e5).toISOString().slice(0, 10) === new Date(Date.now() + 5 * 36e5).toISOString().slice(0, 10);

const S = { view: 'loading', kind: 'new', me: null, shop: null, members: [], bot: '', cust: {}, filter: 'all', q: '', open: null, draft: null, type: 'd', askDel: false, stale: false, qOpen: false, tone: null };
let token = LS.get('tally.token');

/* ---------- server ---------- */
class ApiError extends Error { constructor(c) { super(c); this.code = c; } }
async function api(op, body = {}) {
  let r, j;
  try { r = await fetch(API, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + (token || '') }, body: JSON.stringify({ op, ...body }), signal: AbortSignal.timeout(20000) }); j = await r.json(); }
  catch { throw new ApiError('net'); }
  if (!r.ok) {
    if (j.error === 'auth' && token) { token = null; LS.set('tally.token', null); S.view = 'login'; render(); }
    throw new ApiError(j.error);
  }
  return j;
}
const ERR = { net: 'wfail', bad_code: 'bad_code', slow: 'e_slow', dup: 'e_dup', forbidden: 'e_owner', reminded: 'e_reminded', undelivered: 'e_undelivered', need_name: 'need_name', bad_amount: 'bad_amt' };
const why = e => t(ERR[e.code] || 'e_server');
let seq = 0;
async function refresh() {
  const n = ++seq, s = await api('state');
  if (n !== seq) return; // a newer answer is on its way
  S.me = s.me; S.shop = s.shop; S.stale = false;
  if (!langPicked && !LS.get('tally.lang') && L[s.me.lang] && s.me.lang !== lang) { lang = s.me.lang; applyLang(); }
  if (s.shop) { S.members = s.members; S.bot = s.bot; S.cust = Object.fromEntries(s.customers.map(c => [c.id, c])); S.view = 'app'; }
  else { S.cust = {}; S.view = 'shop'; }
  render();
}
/** Change something, then show the book as the server now has it. */
async function act(op, body, undo) {
  try { const r = await api(op, body); await refresh().catch(() => {}); if (undo) toast(undo.msg, () => act(undo.op, undo.body)); return r; }
  catch (e) { toast(why(e)); if (e.code !== 'net') refresh().catch(() => {}); return null; }
}
// The shop may also be opened or joined in the bot while this page waits on the "new shop" form.
const live = () => S.view === 'app' || S.view === 'shop';
setInterval(() => { if (live() && !document.hidden) refresh().catch(() => { S.stale = true; render(); }); }, 15000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && live()) refresh().catch(() => {}); });

/* ---------- figures ---------- */
const info = c => infoOf(c, { late: S.shop.lateDays, every: S.shop.every });
function stat(x) {
  if (x.bal < 0) return t('over'); if (!x.bal) return t('f_clear');
  if (x.nextDue) return x.dueLate ? t('due_past', { d: t('days', { d: Math.floor((Date.now() - x.nextDue) / DAY) + 1 }) }) : t('due_on', { d: dshort(x.nextDue) });
  const d = x.days ? t('ago', { d: x.days }) : t('today');
  return x.lastPay ? `${t('last')}: ${d}` : x.days ? `${t('never')} · ${t('days', { d: x.days })}` : t('never');
}
const lastRem = x => x.rem ? t('last_rem', { d: isToday(x.rem) ? t('today') : t('ago', { d: Math.max(1, Math.floor((Date.now() - x.rem) / DAY)) }) }) : t('no_rem');

/* ---------- Telegram links and reminder wording ---------- */
const tgUser = v => { const u = String(v || '').trim().replace(/^https?:\/\/(t|telegram)\.me\//i, '').replace(/^@/, ''); return /^[A-Za-z]\w{3,31}$/.test(u) ? u : ''; };
const tgPhone = v => { let d = String(v || '').replace(/\D/g, ''); if (d.length === 9) d = '998' + d; return d.length >= 11 && d.length <= 15 ? d : ''; };
const share = txt => `https://t.me/share/url?url=${encodeURIComponent(' ')}&text=${encodeURIComponent(txt)}`;
const direct = c => tgUser(c.tg) ? 'https://t.me/' + tgUser(c.tg) : tgPhone(c.phone) ? 'https://t.me/+' + tgPhone(c.phone) : '';
const link = (c, txt) => direct(c) ? `${direct(c)}?text=${encodeURIComponent(txt)}` : share(txt);
const defTone = x => S.shop.tpl ? 'mine' : x.late ? 'firm' : 'soft';
function remText(c, x, tone = defTone(x)) {
  const mine = tone === 'mine' && S.shop.tpl, due = x.nextDue ? dshort(x.nextDue) : '';
  return fill(mine ? S.shop.tpl : t(tone === 'firm' ? 'rt_firm' : 'rt_soft'), { ism: c.name, summa: fmt(x.bal), dokon: S.shop.name, muddat: mine ? due : due && x.dueLate ? t('rt_due', { d: due }) : '' });
}
const inviteText = c => t('bot_invite', { ism: c.name, dokon: S.shop.name, url: `https://t.me/${S.bot}?start=c_${c.token}` });
const findCust = name => { const k = nameKey(name); return k ? Object.values(S.cust).find(c => nameKey(c.name) === k) || null : null; };

/* ---------- drawing ---------- */
function applyLang() {
  document.documentElement.lang = { uz: 'uz', uzc: 'uz-Cyrl', ru: 'ru', en: 'en' }[lang];
  $('#lang').value = lang;
  document.querySelectorAll('[data-i]').forEach(el => el.textContent = t(el.dataset.i));
  document.querySelectorAll('[data-ph]').forEach(el => el.placeholder = t(el.dataset.ph));
  document.querySelectorAll('[data-al]').forEach(el => el.setAttribute('aria-label', t(el.dataset.al)));
  render(); renderDraft(); if (!$('#settings').hidden) renderSettings();
}
function render() {
  for (const v of ['loading', 'fail', 'login', 'shop', 'app']) $('#v-' + v).hidden = S.view !== v;
  $('#setBtn').hidden = S.view !== 'app';
  $('#shopName').textContent = S.view === 'app' && S.shop ? S.shop.name : t('appTag');
  if (S.view === 'shop') {
    document.querySelectorAll('#kind button').forEach(b => b.setAttribute('aria-pressed', b.dataset.k === S.kind));
    $('#fShop').hidden = S.kind !== 'new'; $('#fCode').hidden = S.kind !== 'join';
  }
  if (S.view !== 'app') return;
  $('#slow').hidden = !S.stale;
  renderHero(); renderQueue(); renderList(); if (S.open) renderSheet();
}
function renderHero() {
  let tot = 0, td = 0, tp = 0, deb = 0, late = 0;
  for (const c of Object.values(S.cust)) {
    const x = info(c); if (x.bal > 0) { tot += x.bal; deb++; if (x.late) late++; }
    for (const e of c.entries) if (isToday(e.at)) e.t === 'd' ? td += e.a : tp += e.a;
  }
  $('#hero').innerHTML = `<div><span class="lbl">${esc(t('total'))}</span><span class="big hand">${fmt(tot)}<small>${esc(t('sum'))}</small></span></div>
  <dl class="kpis"><div><dt>${esc(t('today_d'))}</dt><dd class="hand">${td ? '+' : ''}${fmt(td)}</dd></div><div><dt>${esc(t('today_p'))}</dt><dd class="hand blu">${tp ? '−' : ''}${fmt(tp)}</dd></div>
  <div><dt>${esc(t('debtors'))}</dt><dd class="hand">${deb}</dd></div><div><dt>${esc(t('late'))}</dt><dd class="hand ${late ? 'red' : ''}">${late}</dd></div></dl>`;
}
function renderQueue() {
  const box = $('#queue'); if (!Object.keys(S.cust).length) { box.innerHTML = ''; return; }
  const q = Object.values(S.cust).map(c => ({ c, x: info(c) })).filter(o => o.x.need).sort((a, b) => b.x.bal - a.x.bal);
  const n = q.length, open = S.qOpen && n;
  box.innerHTML = `<div class="queue" ${open ? 'data-open' : ''}><button type="button" class="qhead" id="qToggle" aria-expanded="${!!open}" ${n ? '' : 'disabled style="cursor:default"'}><span class="bell">${TGI}</span><span><b>${esc(t('queue_h'))}</b><small>${esc(n ? t('queue_sub', { n, a: fmt(q.reduce((s, o) => s + o.x.bal, 0)) }) : t('queue_none'))}</small></span><span class="cnt hand">${n}</span>${n ? '<svg class="chev" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>' : ''}</button>
  ${open ? `<div class="qlist">${q.map(({ c, x }) => `<div class="qi"><div><button type="button" class="nm" data-open="${esc(c.id)}">${esc(c.name)}</button><small>${esc(stat(x))} · ${esc(lastRem(x))}</small></div><span class="amt hand">${fmt(x.bal)}</span>
    ${c.linked && S.shop.auto ? `<span class="auto">${esc(t('bot_q_auto', { h: S.shop.hour }))}</span>` : ''}
    <div class="act">${c.linked ? `<button type="button" class="tgb bot" data-botsend="${esc(c.id)}">${TGI}${esc(t('bot_send_now'))}</button>` : `<a class="tgb" href="${esc(link(c, remText(c, x)))}" target="_blank" rel="noopener" data-send="${esc(c.id)}">${TGI}${esc(t(direct(c) ? 'tg_chat' : 'tg_share'))}</a>`}<button type="button" class="ghost" data-snooze="${esc(c.id)}">${esc(t('snooze'))}</button></div></div>`).join('')}</div>` : ''}</div>`;
}
function renderList() {
  const all = Object.values(S.cust).map(c => ({ c, x: info(c) }));
  const is = { all: () => true, debt: o => o.x.bal > 0, late: o => o.x.late, clear: o => o.x.bal <= 0 };
  $('#chips').innerHTML = [['all', 'f_all'], ['debt', 'f_debt'], ['late', 'f_late'], ['clear', 'f_clear']].map(([k, l]) => `<button type="button" class="chip" data-f="${k}" aria-pressed="${S.filter === k}">${esc(t(l))} ${all.filter(is[k]).length}</button>`).join('');
  if (!all.length) { $('#list').innerHTML = `<div class="empty"><span class="hand">${esc(t('empty_h'))}</span>${esc(t('empty'))}</div>`; return; }
  const k = nameKey(S.q), d = S.q.replace(/\D/g, '');
  const arr = all.filter(is[S.filter]).filter(({ c }) => !k || nameKey(c.name).includes(k) || nameKey(c.tg).includes(k) || (d.length >= 3 && c.phone.replace(/\D/g, '').includes(d)));
  arr.sort((a, b) => (b.x.late - a.x.late) || (b.x.bal - a.x.bal) || (b.x.lastAt - a.x.lastAt));
  $('#list').innerHTML = arr.map(({ c, x }) => `<button type="button" class="row${x.late ? ' late' : ''}" data-id="${esc(c.id)}"><span class="av" aria-hidden="true">${esc([...c.name][0].toUpperCase())}${c.linked ? '<i></i>' : ''}</span><span class="who"><b>${esc(c.name)}</b><small>${esc(stat(x))}${c.phone ? ' · ' + esc(c.phone) : ''}</small></span><span class="amt hand ${x.late ? 'red' : x.bal > 0 ? '' : 'ok'}">${signed(x.bal)}</span></button>`).join('') || `<div class="empty">${esc(t('nores'))}</div>`;
}
function renderDraft() {
  const d = S.draft, box = $('#draft'); if (!d) { box.innerHTML = ''; return; }
  box.innerHTML = `<div class="draft" role="group" aria-label="${esc(t('confirm_title'))}"><h3>${esc(t(d.manual ? 'add_c' : 'confirm_title'))}</h3>
   <div class="two"><label class="fl"><span>${esc(t('f_name'))}</span><input id="dName" list="clist" maxlength="40" value="${esc(findCust(d.name)?.name || d.name)}"></label>
   <label class="fl"><span>${esc(t('f_amount'))}</span><input id="dAmt" inputmode="text" autocomplete="off" value="${d.a ? fmt(d.a) + (d.a < 1000 ? ' ' + esc(t('sum')) : '') : ''}"><span class="hint" id="dHint"></span></label></div>
   <span class="badge" id="dNew">${esc(t('new_c'))}</span>
   <div class="seg" id="dSeg">${['d', 'p'].map(k => `<button type="button" data-t="${k}" aria-pressed="${d.ty === k}">${esc(t(k === 'd' ? 'debt' : 'pay'))}</button>`).join('')}</div>
   <div class="two"><label class="fl"><span>${esc(t('f_note'))}</span><input id="dNote" maxlength="80" value="${esc(d.n)}"></label>
   <label class="fl" id="dDueL" ${d.ty === 'd' ? '' : 'hidden'}><span>${esc(t('due_opt'))}</span><input id="dDue" type="date" min="${ymd(Date.now())}" value="${esc(d.due || '')}"></label></div>
   <p class="err" id="dErr" role="alert"></p>
   <div class="qrow"><button type="button" id="dCancel" class="ghost">${esc(t('cancel'))}</button><button type="button" id="dSave" class="pri">${esc(t('save'))}</button></div></div>
   <datalist id="clist">${Object.values(S.cust).map(c => `<option value="${esc(c.name)}">`).join('')}</datalist>`;
  draftHints();
}
const hint = v => { const a = parseAmount(v); return a && String(a) !== v.replace(/\D/g, '') ? `= ${fmt(a)} ${t('sum')}` : ''; };
function draftHints() { const n = $('#dName').value; $('#dNew').hidden = !n.trim() || !!findCust(n); $('#dHint').textContent = hint($('#dAmt').value); }

function inviteBlock(c) {
  return `<div class="remind" style="border-style:dashed"><h4>${TGI}${esc(t('bot_link_h'))}</h4><p class="note">${esc(t('link_why'))}</p>
   <div class="btns"><a class="tgb" href="${esc(link(c, inviteText(c)))}" target="_blank" rel="noopener">${TGI}${esc(t('bot_send_inv'))}</a><button type="button" class="ghost" id="invCopy">${esc(t('bot_copy_inv'))}</button></div></div>`;
}
/** Redrawn only when something it shows has changed, so an edited text is not lost to the 15-second refresh. */
function renderRemind(c, x) {
  const box = $('#shRemind'), tone = S.tone || defTone(x), key = JSON.stringify([c.id, c.name, c.phone, c.tg, c.linked, x.bal, x.rem, x.nextDue, x.late, tone, lang, S.shop.name, S.shop.tpl]);
  if (box.dataset.key === key) return; box.dataset.key = key;
  if (x.bal <= 0) { box.innerHTML = c.linked ? '' : inviteBlock(c); return; }
  const txt = remText(c, x, tone), tones = [['soft', 'tone_soft'], ['firm', 'tone_firm'], ...(S.shop.tpl ? [['mine', 'tone_mine']] : [])];
  box.innerHTML = `<div class="remind"><h4>${TGI}${esc(t('remind_h'))}<small>${esc(lastRem(x))}</small></h4>
   ${c.linked ? `<div class="botline ok"><span class="dot"></span>${esc(t('linked'))}</div>` : ''}
   <div class="seg">${tones.map(([k, l]) => `<button type="button" data-tone="${k}" aria-pressed="${tone === k}">${esc(t(l))}</button>`).join('')}</div>
   <label class="sr" for="rmTxt">${esc(t('remind_h'))}</label><textarea id="rmTxt" class="msg" maxlength="700">${esc(txt)}</textarea>
   ${c.linked || direct(c) ? '' : `<p class="note">${esc(t('no_contact'))}</p>`}
   <div class="btns">${c.linked ? `<button type="button" class="tgb bot" id="rmBot">${TGI}${esc(t('bot_send_now'))}</button>` : `<a class="tgb" id="rmLink" href="${esc(link(c, txt))}" target="_blank" rel="noopener">${TGI}${esc(t(direct(c) ? 'tg_chat' : 'tg_share'))}</a>`}
   <button type="button" class="ghost" id="rmCopy">${esc(t('copy_txt'))}</button></div></div>${c.linked ? '' : inviteBlock(c)}`;
}
function renderSheet() {
  const c = S.cust[S.open]; if (!c) return closeSheet();
  const x = info(c), owner = S.me.role === 'owner';
  if (document.activeElement !== $('#shName')) $('#shName').value = c.name;
  if (document.activeElement !== $('#shPhone')) $('#shPhone').value = c.phone;
  if (document.activeElement !== $('#shTg')) $('#shTg').value = c.tg;
  $('#shInfo').innerHTML = `<div class="bal"><span class="lbl">${esc(t('balance'))}</span><span class="big hand ${x.late ? 'red' : x.bal > 0 ? '' : 'ok'}">${signed(x.bal)}<small>${esc(t('sum'))}</small></span><span class="lbl ${x.late ? 'red' : ''}">${esc(stat(x))}</span></div>`;
  document.querySelectorAll('#shSeg button').forEach(b => b.setAttribute('aria-pressed', b.dataset.t === S.type));
  $('#shDueL').hidden = S.type !== 'd'; $('#shDue').min = ymd(Date.now());
  renderRemind(c, x);
  $('#shHist').innerHTML = [...c.entries.map(e => ({ ...e, k: 'e' })), ...c.rem].sort((a, b) => b.at - a.at).map(e => {
    const d = new Date(e.at), time = `<time>${d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit' })}<br>${d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</time>`;
    if (!e.k) return `<div class="e r">${time}<span class="n">${esc(t('rem_log'))}<small>${esc(e.kind === 'auto' ? t('bot') : e.kind === 'bot' ? `${e.by} · ${t('bot')}` : e.by)}</small></span><span class="v">✓</span><span></span></div>`;
    const sub = [e.by, e.due ? `${t('due')}: ${dshort(e.due)}` : ''].filter(Boolean).join(' · ');
    return `<div class="e">${time}<span class="n">${esc(e.n || t(e.t === 'd' ? 'debt' : 'pay'))}<small>${esc(sub)}</small></span><span class="v hand ${e.t === 'd' ? '' : 'blu'}">${e.t === 'd' ? '+' : '−'}${fmt(e.a)}</span>${owner || e.by_tg === S.me.tg_id ? `<button type="button" data-del="${esc(e.id)}" aria-label="${esc(t('del_e'))}">×</button>` : '<span></span>'}</div>`;
  }).join('') || '<p class="note">—</p>';
  const unlink = c.linked ? `<button type="button" class="txt" id="unlink">${esc(t('unlink'))}</button>` : '';
  $('#shDel').innerHTML = unlink + (!owner ? '' : S.askDel ? `<div class="ask"><span>${esc(t('del_q', { n: c.name }))}</span><div class="btns"><button type="button" class="ghost" id="delNo">${esc(t('cancel'))}</button><button type="button" class="pri" id="delYes" style="background:var(--red)">${esc(t('yes_del'))}</button></div></div>` : `<button type="button" class="danger" id="delAsk">${esc(t('del_c'))}</button>`);
}
function renderSettings() {
  const owner = S.me.role === 'owner', s = S.shop, linked = Object.values(S.cust).filter(c => c.linked).length;
  const opt = (arr, v, label) => (arr.includes(v) ? arr : [...arr, v].sort((a, b) => a - b)).map(d => `<option value="${d}" ${d === v ? 'selected' : ''}>${esc(label(d))}</option>`).join('');
  $('#setBody').innerHTML = `<h2 id="setH">${esc(s.name)}</h2><dl>
   ${owner ? `<div><dt>${esc(t('code'))}</dt><dd><button type="button" class="code" id="copyCode" style="padding:6px 0">${esc(s.code)}</button></dd><dd class="note">${esc(t('share_code'))}</dd></div>` : ''}
   <div><dt>${esc(t('members'))}</dt><dd>${S.members.map(m => `<div class="mem"><span>${esc(m.name)}<small>${esc(t(m.role))}</small></span>${owner && m.role === 'seller' ? `<button type="button" class="txt" data-rm="${esc(m.tg_id)}">${esc(t('remove'))}</button>` : ''}</div>`).join('')}</dd></div>
   <div><dt>${esc(t('bot'))}</dt><dd><a href="https://t.me/${esc(S.bot)}" target="_blank" rel="noopener">@${esc(S.bot)}</a></dd><dd class="note">${esc(t('bot_why'))}</dd></div></dl>
   <h3>${esc(t('bot_h'))}</h3><p class="note">${esc(t('bot_intro', { n: linked }))}</p>
   ${owner ? `<form id="setForm" style="margin-top:12px">
    <label class="tog"><input type="checkbox" id="sAuto" ${s.auto ? 'checked' : ''}>${esc(t('bot_auto'))}</label>
    <label class="fl"><span>${esc(t('bot_hour'))}</span><select id="sHour" style="width:100%">${opt(Array.from({ length: 17 }, (_, i) => i + 6), s.hour, h => h + ':00')}</select></label>
    <div class="two"><label class="fl"><span>${esc(t('s_late'))}</span><select id="sLate" style="width:100%">${opt([7, 14, 30, 60, 90], s.lateDays, d => t('s_days', { d }))}</select></label>
    <label class="fl"><span>${esc(t('s_every'))}</span><select id="sEvery" style="width:100%">${opt([1, 2, 3, 7, 14], s.every, d => t('s_every_v', { d }))}</select></label></div>
    <label class="fl"><span>${esc(t('s_tpl'))}</span><textarea id="sTpl" maxlength="700" placeholder="${esc(t('rt_soft'))}">${esc(s.tpl)}</textarea></label>
    <p class="note">${esc(t('s_tpl_hint'))}</p><button type="submit" class="pri" id="sSave">${esc(t('s_save'))}</button></form>` : `<p class="note">${esc(t('only_owner'))}</p>`}
   <h3>${esc(t('s_data'))}</h3><p class="note">${esc(t('cloud_note'))}${owner ? ' ' + esc(t('imp_q')) : ''}</p>
   <div class="btns" style="margin-top:10px"><button type="button" class="ghost" id="csv">${esc(t(inTG ? 'copy_csv' : 'dl_csv'))}</button>${inTG ? '' : `<button type="button" class="ghost" id="bak">${esc(t('dl_bak'))}</button>`}${owner ? `<label class="ghost filebtn">${esc(t('imp'))}<input type="file" id="imp" accept=".json,application/json"></label>` : ''}</div>
   <div class="btns" style="margin-top:22px">${owner ? '' : `<button type="button" class="ghost" id="leave">${esc(t('leave'))}</button>`}${inTG ? '' : `<button type="button" class="ghost" id="logout">${esc(t('logout'))}</button>`}</div>`;
}
let tt;
function toast(msg, undo) {
  const el = $('#toast'); el.innerHTML = `<span>${esc(msg)}</span>` + (undo ? `<button type="button">${esc(t('undo'))}</button>` : '');
  if (undo) el.querySelector('button').onclick = () => { el.classList.remove('on'); undo(); };
  el.classList.add('on'); clearTimeout(tt); tt = setTimeout(() => el.classList.remove('on'), undo ? 6500 : 3200);
}

/* ---------- actions ---------- */
/** The id is made once per form, so pressing Save again after a lost connection cannot record twice. */
async function addEntry(id, who, type, amount, note, due, btn) {
  btn.disabled = true;
  const r = await act('entry.add', { id, ...who, type, amount, note, due: type === 'd' ? due : '' });
  btn.disabled = false;
  if (r) { const c = S.cust[r.customer_id]; toast(`${t('saved')}: ${c?.name || who.name || ''} ${type === 'd' ? '+' : '−'}${fmt(amount)} ${t('sum')}`, () => act('entry.del', { id })); TG?.HapticFeedback?.notificationOccurred?.('success'); }
  return !!r;
}
function quick(text) {
  text = text.trim(); if (!text) return;
  const r = parseNote(text, Object.values(S.cust).map(c => c.name), ymd(Date.now()));
  S.draft = { id: crypto.randomUUID(), name: r.name, ty: r.type, a: r.amount, n: r.note, due: r.due }; renderDraft();
  (!r.name ? $('#dName') : !r.amount ? $('#dAmt') : $('#dSave')).focus();
  $('#draft').scrollIntoView({ block: 'nearest' });
}
async function saveDraft() {
  const name = $('#dName').value.trim(), a = parseAmount($('#dAmt').value), err = $('#dErr'), c = findCust(name);
  if (!nameKey(name)) { err.textContent = t('need_cust'); $('#dName').focus(); return; }
  if (!a) { err.textContent = t('bad_amt'); $('#dAmt').focus(); return; }
  if (await addEntry(S.draft.id, c ? { customer_id: c.id } : { name }, S.draft.ty, a, $('#dNote').value, $('#dDue').value, $('#dSave'))) { S.draft = null; renderDraft(); $('#qin').value = ''; }
}
let formId, opener;
function openCust(id) { opener = document.activeElement; S.open = id; S.askDel = false; S.type = 'd'; S.tone = null; $('#shRemind').dataset.key = ''; formId = crypto.randomUUID(); $('#sheet').hidden = false; $('#shAmt').value = $('#shNote').value = $('#shDue').value = $('#shHint').textContent = ''; renderSheet(); $('#sheet .panel').scrollTop = 0; $('#sheet .icon').focus(); }
function closeSheet() { S.open = null; $('#sheet').hidden = true; if (opener?.isConnected) opener.focus(); }
function closeAll() { if (!$('#settings').hidden) { $('#settings').hidden = true; $('#setBtn').focus(); } else if (S.open) closeSheet(); }
function save(name, data, type) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([data], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
async function copy(txt) { try { await navigator.clipboard.writeText(txt); toast(t('copied')); } catch { toast(txt); } }
async function start() {
  S.view = 'loading'; render();
  try {
    if (inTG) { const r = await api('auth.tma', { initData: TG.initData }); token = r.token; }
    if (!token) { S.view = 'login'; render(); return; }
    await refresh();
  } catch (e) { if (S.view !== 'login') { S.view = e.code === 'auth' ? 'login' : 'fail'; render(); } }
}
let polling = 0;
async function login() {
  const b = $('#tgLogin'), err = $('#lgErr'); err.textContent = ''; b.disabled = true;
  try {
    const l = await api('login.start'), run = ++polling;
    $('#lgStep').hidden = false; $('#lgCode').textContent = l.code; $('#lgOpen').href = l.url;
    $('#lgStep').scrollIntoView({ block: 'nearest' }); $('#lgOpen').focus();
    while (run === polling) {
      await new Promise(r => setTimeout(r, 2500));
      if (document.hidden) continue;
      let r; try { r = await api('login.poll', { secret: l.secret }); } catch (e) { if (e.code === 'net') continue; throw e; }
      if (r.token) { token = r.token; LS.set('tally.token', token); $('#lgStep').hidden = true; await refresh(); break; }
    }
  } catch (e) { $('#lgStep').hidden = true; err.textContent = e.code === 'expired' ? t('e_expired') : e.code === 'net' ? t('fail') : why(e); }
  b.disabled = false;
}

/* ---------- dictation: the browser's own, where it has one ---------- */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
if (SR && !inTG) {
  const b = $('#mic'), lab = b.querySelector('span'); b.hidden = false; let rec = null;
  b.addEventListener('click', () => {
    if (rec) { rec.stop(); return; }
    rec = new SR(); rec.lang = { uz: 'uz-UZ', uzc: 'uz-UZ', ru: 'ru-RU', en: 'en-US' }[lang]; rec.interimResults = true;
    let done = false;
    rec.onresult = e => { $('#qin').value = [...e.results].map(r => r[0].transcript).join(' '); done = e.results[e.results.length - 1].isFinal; };
    rec.onerror = e => { if (e.error !== 'aborted' && e.error !== 'no-speech') toast(t('mic_no')); };
    rec.onend = () => { rec = null; b.classList.remove('on'); lab.textContent = t('mic'); if (done) quick($('#qin').value); };
    try { rec.start(); b.classList.add('on'); lab.textContent = t('listening'); } catch { rec = null; toast(t('mic_no')); }
  });
}

/* ---------- events ---------- */
const on = (s, ev, f) => $(s).addEventListener(ev, f);
on('#lang', 'change', e => { lang = e.target.value; LS.set('tally.lang', lang); applyLang(); if (token) api('lang', { lang }).catch(() => {}); });
on('#retry', 'click', start);
on('#tgLogin', 'click', login);
on('#kind', 'click', e => { const b = e.target.closest('button'); if (b) { S.kind = b.dataset.k; $('#suErr').textContent = ''; render(); } });
on('#shopForm', 'submit', async e => {
  e.preventDefault(); const v = (S.kind === 'new' ? $('#suShop') : $('#suCode')).value.trim(), err = $('#suErr'); err.textContent = '';
  if (!v) { err.textContent = t(S.kind === 'new' ? 'need_shop' : 'bad_code'); return; }
  $('#suBtn').disabled = true;
  try {
    // Already in a shop (opened in the bot meanwhile): show that one.
    await (S.kind === 'new' ? api('shop.create', { name: v }) : api('shop.join', { code: v })).catch(x => { if (x.code !== 'has_shop') throw x; });
    await refresh();
  } catch (x) { err.textContent = x.code === 'net' ? t('fail') : why(x); }
  $('#suBtn').disabled = false;
});
on('#qform', 'submit', e => { e.preventDefault(); quick($('#qin').value); });
on('#qin', 'keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); quick(e.target.value); } });
on('#ex', 'click', () => { $('#qin').value = t('ex1'); quick(t('ex1')); });
on('#draft', 'click', e => {
  const b = e.target.closest('#dSeg button');
  if (b) { S.draft.ty = b.dataset.t; $('#dDueL').hidden = b.dataset.t !== 'd'; document.querySelectorAll('#dSeg button').forEach(x => x.setAttribute('aria-pressed', x === b)); }
  else if (e.target.id === 'dCancel') { S.draft = null; renderDraft(); $('#qin').focus(); }
  else if (e.target.id === 'dSave') saveDraft();
});
on('#draft', 'input', draftHints);
on('#draft', 'keydown', e => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); if (!$('#dSave').disabled) saveDraft(); } });
on('#search', 'input', e => { S.q = e.target.value; renderList(); });
on('#chips', 'click', e => { const b = e.target.closest('[data-f]'); if (b) { S.filter = b.dataset.f; renderList(); } });
on('#list', 'click', e => { const r = e.target.closest('.row'); if (r) openCust(r.dataset.id); });
on('#addc', 'click', () => { S.draft = { id: crypto.randomUUID(), manual: true, name: '', ty: 'd', a: 0, n: '', due: '' }; renderDraft(); $('#dName').focus(); });
document.querySelectorAll('[data-close]').forEach(el => el.addEventListener('click', closeAll));
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') return closeAll();
  if (e.key !== 'Tab') return;
  const p = !$('#settings').hidden ? $('#settings .panel') : S.open ? $('#sheet .panel') : null; if (!p) return;
  const f = [...p.querySelectorAll('button,a[href],input,select,textarea')].filter(x => !x.disabled && x.offsetParent), a = document.activeElement;
  if (e.shiftKey && (a === f[0] || !p.contains(a))) { e.preventDefault(); f.at(-1).focus(); } else if (!e.shiftKey && (a === f.at(-1) || !p.contains(a))) { e.preventDefault(); f[0].focus(); }
});
on('#shName', 'change', async e => { const c = S.cust[S.open], v = e.target.value.trim(); if (!c || !v || v === c.name || !await act('cust.edit', { id: c.id, name: v })) if (c) e.target.value = c.name; });
on('#shPhone', 'change', e => { const c = S.cust[S.open]; if (c && e.target.value.trim() !== c.phone) act('cust.edit', { id: c.id, phone: e.target.value.trim() }); });
on('#shTg', 'change', e => { const c = S.cust[S.open], v = tgUser(e.target.value), nv = v ? '@' + v : ''; if (c && nv !== c.tg) act('cust.edit', { id: c.id, tg: nv }); e.target.value = nv; });
on('#shSeg', 'click', e => { const b = e.target.closest('button'); if (b) { S.type = b.dataset.t; renderSheet(); } });
on('#shAmt', 'input', e => { $('#shHint').textContent = hint(e.target.value); });
on('#shForm', 'submit', async e => {
  e.preventDefault(); const a = parseAmount($('#shAmt').value); if (!a) { toast(t('bad_amt')); $('#shAmt').focus(); return; }
  if (await addEntry(formId, { customer_id: S.open }, S.type, a, $('#shNote').value, $('#shDue').value, $('#shSave'))) { formId = crypto.randomUUID(); $('#shAmt').value = $('#shNote').value = $('#shDue').value = $('#shHint').textContent = ''; }
});
on('#sheet', 'click', async e => {
  const c = S.cust[S.open], id = e.target.id, del = e.target.closest('[data-del]')?.dataset.del; if (!c) return;
  if (del) act('entry.del', { id: del }, { msg: t('deleted'), op: 'entry.restore', body: { id: del } });
  else if (e.target.closest('[data-tone]')) { S.tone = e.target.closest('[data-tone]').dataset.tone; renderSheet(); }
  else if (id === 'rmCopy') copy($('#rmTxt').value);
  else if (id === 'invCopy') copy(inviteText(c));
  else if (e.target.closest('#rmLink')) reminded(c);
  else if (e.target.closest('#rmBot')) botSend(c, $('#rmTxt').value, e.target.closest('#rmBot'));
  else if (id === 'unlink') act('cust.unlink', { id: c.id });
  else if (id === 'delAsk' || id === 'delNo') { S.askDel = id === 'delAsk'; renderSheet(); }
  else if (id === 'delYes') { closeSheet(); act('cust.del', { id: c.id }, { msg: t('deleted'), op: 'cust.restore', body: { id: c.id } }); }
});
on('#sheet', 'input', e => { if (e.target.id === 'rmTxt' && $('#rmLink')) $('#rmLink').href = link(S.cust[S.open], e.target.value); });
const reminded = c => setTimeout(() => act('rem.add', { id: c.id }, { msg: t('reminded', { n: c.name }), op: 'rem.undo', body: { id: c.id } }), 400);
async function botSend(c, text, btn) { btn.disabled = true; if (await act('remind', { id: c.id, text })) toast(t('bot_sent', { n: c.name })); btn.disabled = false; }
on('#queue', 'click', e => {
  const at = k => { const el = e.target.closest(`[data-${k}]`); return el && S.cust[el.dataset[k]]; }; let c;
  if (e.target.closest('#qToggle')) { S.qOpen = !S.qOpen; renderQueue(); $('#qToggle').focus(); }
  else if (c = at('open')) openCust(c.id);
  else if (c = at('botsend')) botSend(c, remText(c, info(c)), e.target.closest('button'));
  else if (c = at('send')) reminded(c);
  else if (c = at('snooze')) act('cust.edit', { id: c.id, snooze: endToday() }, { msg: t('snoozed'), op: 'cust.edit', body: { id: c.id, snooze: 0 } });
});
// Inside Telegram its own links must be opened by Telegram.
if (inTG) document.addEventListener('click', e => { const a = e.target.closest('a[href^="https://t.me/"]'); if (a) { e.preventDefault(); TG.openTelegramLink(a.href); } });
on('#setBody', 'submit', async e => {
  e.preventDefault(); $('#sSave').disabled = true;
  if (await act('shop.set', { auto: $('#sAuto').checked, hour: +$('#sHour').value, lateDays: +$('#sLate').value, every: +$('#sEvery').value, tpl: $('#sTpl').value })) toast(t('s_saved'));
  $('#sSave').disabled = false;
});
on('#setBody', 'change', async e => {
  const f = e.target.id === 'imp' && e.target.files[0]; if (!f) return;
  let d; try { d = JSON.parse(await f.text()); } catch {}
  const cs = d?.app === 'tally' && d.cust && typeof d.cust === 'object' ? Object.values(d.cust) : null; e.target.value = '';
  if (!cs) { toast(t('imp_bad')); return; }
  let n = 0; for (let i = 0; i < cs.length; i += 100) { const r = await act('import', { customers: cs.slice(i, i + 100) }); if (!r) return; n += r.n; }
  toast(t('imp_ok', { n }));
});
on('#setBtn', 'click', () => { renderSettings(); $('#settings').hidden = false; $('#settings .icon').focus(); });
on('#setBody', 'click', async e => {
  const id = e.target.id, rm = e.target.dataset.rm;
  if (id === 'copyCode') copy(S.shop.code);
  if (rm) { if (e.target.dataset.sure) { await act('member.remove', { tg_id: rm }); if (S.view === 'app') renderSettings(); } else { e.target.dataset.sure = 1; e.target.textContent = t('sure'); } }
  if (id === 'csv') {
    const cell = v => { v = String(v); if (/^[=+\-@]/.test(v) && !/^[+-]?\d+$/.test(v)) v = "'" + v; return `"${v.replace(/"/g, '""')}"`; };
    const rows = [[t('f_name'), t('phone'), 'Telegram', t('balance'), t('due')], ...Object.values(S.cust).map(c => [c.name, c.phone, c.tg, info(c).bal, info(c).nextDue ? ymd(info(c).nextDue) : ''])].map(r => r.map(cell).join(',')).join('\r\n');
    if (inTG) return copy(rows);
    save('tally.csv', '\ufeff' + rows, 'text/csv');
  }
  if (id === 'bak') save(`tally-${ymd(Date.now())}.json`, JSON.stringify({ app: 'tally', v: 3, at: Date.now(), shop: { name: S.shop.name }, cust: S.cust }), 'application/json');
  if (id === 'leave') { $('#settings').hidden = true; act('shop.leave'); }
  if (id === 'logout') { await api('logout').catch(() => {}); token = null; LS.set('tally.token', null); S.cust = {}; S.view = 'login'; $('#settings').hidden = true; render(); }
});

if (inTG) { document.documentElement.dataset.theme = TG.colorScheme; TG.onEvent('themeChanged', () => { document.documentElement.dataset.theme = TG.colorScheme; }); TG.ready(); TG.expand(); }
applyLang();
start();
