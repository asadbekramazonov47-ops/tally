// Who owes what and who is late. Shared by the website and the bot so both always agree.
const DAY = 864e5;

/** c: {entries:[{t:'d'|'p', a, at, due?}], rem:[{at}], snooze?}; rules: {late, every} in days. Times are in ms. */
export function info(c, rules, now = Date.now()) {
  const es = (c.entries || []).slice().sort((a, b) => a.at - b.at);
  let bal = 0, lastPay = 0, lastAt = 0, credit = 0; const open = [];
  for (const e of es) {
    lastAt = Math.max(lastAt, e.at);
    if (e.t === 'd') { bal += e.a; const use = Math.min(credit, e.a); credit -= use; if (e.a > use) open.push({ at: e.at, due: e.due || 0, left: e.a - use }); }
    else {
      // A payment settles the oldest debts first; anything over is kept for the next one.
      bal -= e.a; lastPay = Math.max(lastPay, e.at); let p = e.a;
      while (p > 0 && open.length) { const k = Math.min(open[0].left, p); open[0].left -= k; p -= k; if (!open[0].left) open.shift(); }
      credit += p;
    }
  }
  const ref = Math.max(lastPay, open.length ? open[0].at : 0);
  const days = bal > 0 && ref ? Math.max(0, Math.floor((now - ref) / DAY)) : 0;
  const dues = open.filter(o => o.due).map(o => o.due), nextDue = dues.length ? Math.min(...dues) : 0;
  const dueLate = bal > 0 && !!nextDue && nextDue < now;
  const late = bal > 0 && (dueLate || (!nextDue && days > rules.late));
  const rem = (c.rem || []).reduce((m, r) => Math.max(m, r.at || 0), 0);
  const need = late && !((c.snooze || 0) > now) && (!rem || now - rem >= rules.every * DAY - 36e5);
  return { bal, lastPay, days, late, lastAt, nextDue, dueLate, rem, need };
}

/** Fills {ism} {summa} {dokon} {muddat} in a shop's own reminder text. */
export const fill = (tpl, v) => tpl.replace(/\{(ism|summa|dokon|muddat)\}/g, (_, k) => v[k] ?? '');
