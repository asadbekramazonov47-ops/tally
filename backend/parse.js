// Reads one spoken-style note ("Karim akaga 2 ta non, 45 ming nasiya") without any AI service.
// Shared by the website and the Telegram bot: keep it free of browser and Deno APIs.

const APOS = /[ʻʼ‘’`´]/g;
const CYR = { а:'a',б:'b',в:'v',г:'g',д:'d',е:'e',ё:'yo',ж:'j',з:'z',и:'i',й:'y',к:'k',л:'l',м:'m',н:'n',о:'o',п:'p',р:'r',с:'s',т:'t',у:'u',ф:'f',х:'x',ц:'ts',ч:'ch',ш:'sh',щ:'sh',ъ:'',ы:'i',ь:'',э:'e',ю:'yu',я:'ya',ў:"o'",қ:'q',ғ:"g'",ҳ:'h' };
const low = s => String(s || '').replace(APOS, "'").toLowerCase();
const lat = s => low(s).replace(/[а-яёўқғҳ]/g, c => CYR[c] ?? c);

/** Comparison key: same for Latin and Cyrillic spellings of one name. */
export const nameKey = s => lat(s).replace(/'/g, '').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();

// All tables below are keyed by the Latin transliteration, so Cyrillic input needs no second copy.
const NUM = {
  bir:1,ikki:2,uch:3,"to'rt":4,tort:4,besh:5,olti:6,yetti:7,etti:7,sakkiz:8,"to'qqiz":9,toqqiz:9,"o'n":10,on:10,yigirma:20,"o'ttiz":30,ottiz:30,qirq:40,ellik:50,oltmish:60,yetmish:70,etmish:70,sakson:80,"to'qson":90,toqson:90,
  odin:1,odna:1,odnu:1,dva:2,dve:2,tri:3,chetire:4,pyat:5,shest:6,sem:7,vosem:8,devyat:9,desyat:10,odinnadtsat:11,dvenadtsat:12,trinadtsat:13,chetirnadtsat:14,pyatnadtsat:15,shestnadtsat:16,semnadtsat:17,vosemnadtsat:18,devyatnadtsat:19,
  dvadtsat:20,tridtsat:30,sorok:40,pyatdesyat:50,shestdesyat:60,semdesyat:70,vosemdesyat:80,devyanosto:90,sto:100,dvesti:200,trista:300,chetiresta:400,pyatsot:500,shestsot:600,semsot:700,vosemsot:800,devyatsot:900
};
const HUNDRED = new Set(['yuz']);
const HALF = new Set(['yarim', 'yarm', 'polovinoy']);
const MULT = { ming:1e3,min:1e3,tis:1e3,tisyach:1e3,tisyacha:1e3,tisyachi:1e3,tisyachu:1e3,k:1e3,thousand:1e3,mln:1e6,million:1e6,milion:1e6,millions:1e6,milliona:1e6,millionov:1e6 };
const CURR = /^(so'm|som|sum|uzs|soum|suma|sumov|so'mga|so'mlik|so'mni)$/;
const MEASURE = /^(ta|dona|kg|kilo|kilogramm|gr|gramm|g|l|litr|litra|sht|shtuk|shtuki|pachka|pachki|quti|metr|m|pcs|x|banka|qop|blok|bottle|bottles)$/;
const HONOR = /^(aka|opa|uka|xola|amaki|aya|bobo|buvi|singil|ota|ona|domla|usta|hoji|xoji|akam|opam|toga|tog'a|kelin|kelinoyi|yanga)$/;

const STRONG_PAY = /^(to'la(di|b|gan|dim|dilar)|tola(di|b|gan)|to'lov|tolov|qaytar(di|ib|gan|dilar|ildi)|uzdi|oplat\S*|zaplat\S*|vernul\S*|vozvrat\S*|otdal\S*|pogasi\S*|paid|repaid|returned|pays|payment)$/;
const DEBT = /^(nasiya\S*|qarzga|qarz|dolg|oldi|oldilar|olgan|olib|berdim|vzyal\S*|took|credit|borrowed|owes)$/;
const WEAK_PAY = /^(berdi|berdilar|bergan|gave)$/;
const NOISE = /^(nasiya\S*|qarz\S*|dolg\S*|v|na|oldi|oldim|oldilar|olgan|olib|ketdi|berdi|berdim|berdilar|bergan|berib|to'la\S*|tola(di|b|gan)|to'lov|qaytar\S*|uzdi|oplat\S*|zaplat\S*|vernul\S*|otdal\S*|pogasi\S*|vzyal\S*|took|paid|repaid|returned|gave|on|credit|owes|yoz|yozing|zapishi|uchun|for)$/;

const strip = w => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}']+$/gu, '');
const multOf = w => MULT[w] || MULT[w.replace(/(ga|ni|lik|dan|cha)$/, '')] || 0;

function tokenize(text) {
  const s = String(text || '').replace(APOS, "'").replace(/\u00a0|\u202f/g, ' ')
    // 1 250 000 / 1.250.000 / 1,250,000 -> 1250000
    .replace(/(?<![\d.,])\d{1,3}(?:([ .,])\d{3})(?:\1\d{3})*(?!\d)/g, m => m.replace(/[ .,]/g, ''))
    // 45ming, 45k, 45000so'm -> two tokens
    .replace(/(\d)(?=\p{L})/gu, '$1 ');
  return s.split(/\s+/).filter(Boolean).map(raw => {
    const o = strip(raw);
    return { o, l: lat(o), end: /[,;:.!?]$/.test(raw), up: /^\p{Lu}/u.test(o) };
  }).filter(t => t.o);
}

const WEEK = [/^(yakshanba|voskresen|sunday)/, /^(dushanba|ponedelnik|monday)/, /^(seshanba|vtornik|tuesday)/, /^(chorshanba|sred[aui]$|wednesday)/, /^(payshanba|chetverg|thursday)/, /^(juma|pyatnits|friday)/, /^(shanba|subbot|saturday)/];
const MONTH = [/^(yanvar|january)/, /^(fevral|february)/, /^(mart|march)/, /^(aprel|april)/, /^(may)/, /^(iyun|june)/, /^(iyul|july)/, /^(avgust|august)/, /^(sentyabr|sentabr|september)/, /^(oktyabr|oktabr|october)/, /^(noyabr|november)/, /^(dekabr|december)/];
const UNITS = [[/^(kun|den|dnya|dney|day)/, 1], [/^(hafta|nedel|week)/, 7], [/^(oy|mesyats|month)/, 30]];
const PROMISE = /^(to'la(ydi|yman|shi|r)|tolaydi|bera(di|man)|beradi|qaytaradi|otdast|vernyot|vernet|zaplatit|oplatit|pays|will|pay|keyin|kuni|gacha|do|by|until|on|v|vo|da|due)$/;

/** Finds "juma kuni", "25-yanvargacha", "через неделю", "in 3 days"; takes those words out of T. -> 'YYYY-MM-DD' or '' */
function takeDue(T, today) {
  const base = new Date(today + 'T00:00:00Z'), num = w => /^\d{1,2}$/.test(w) ? +w : NUM[w];
  const plus = n => new Date(base.getTime() + n * 864e5);
  let d = null, from = 0, to = 0;
  for (let i = 0; i < T.length && !d; i++) {
    const w = T[i].l, w1 = T[i + 1]?.l || '', w2 = T[i + 2]?.l || ''; from = i; to = i + 1;
    const day = w.match(/^(\d{1,2})-?([a-z']*)$/);
    if (/^(ertaga|zavtra|tomorrow)/.test(w)) d = plus(1);
    else if (/^(indinga|poslezavtra)/.test(w)) d = plus(2);
    else if (/^oy$/.test(w) && /^oxiri/.test(w1)) { d = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + 1, 0)); to = i + 2; }
    else if (/^kontsa?$/.test(w) && /^mesyatsa/.test(w1)) { d = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + 1, 0)); to = i + 2; }
    else if (WEEK.some(r => r.test(w))) { const k = WEEK.findIndex(r => r.test(w)); d = plus((k - base.getUTCDay() + 6) % 7 + 1); }
    else if (/^(cherez|in)$/.test(w)) {
      const n = num(w1) ?? (/^(a|an)$/.test(w1) ? 1 : null), u = UNITS.find(([r]) => r.test(n ? w2 : w1));
      if (u) { d = plus((n || 1) * u[1]); to = i + (n ? 3 : 2); }
    } else if (num(w) && /^(kun|hafta|oy)dan$/.test(w1)) { d = plus(num(w) * UNITS.find(([r]) => r.test(w1))[1]); to = i + 2; }
    else if (/^(hafta|oy)dan$/.test(w) && w1 === 'keyin') { d = plus(w[0] === 'h' ? 7 : 30); to = i + 2; }
    else if (day) {
      const inOne = MONTH.findIndex(r => r.test(day[2])), next = day[2] ? -1 : MONTH.findIndex(r => r.test(w1)), m = inOne >= 0 ? inOne : next;
      const sana = /^sana/.test(day[2]) || (!day[2] && /^(sana|chislo|chisla)/.test(w1)), n = +day[1];
      if (n >= 1 && n <= 31 && (m >= 0 || sana)) {
        const y = base.getUTCFullYear(); d = new Date(Date.UTC(y, m >= 0 ? m : base.getUTCMonth(), n));
        if (d < base) d = m >= 0 ? new Date(Date.UTC(y + 1, m, n)) : new Date(Date.UTC(y, base.getUTCMonth() + 1, n));
        if (d.getUTCDate() !== n) d = null; else if (!day[2]) to = i + 2;
      }
    }
  }
  if (!d) return '';
  while (from > 0 && /^(v|vo|do|on|by|until|k|ko|bir)$/.test(T[from - 1].l)) from--;
  while (to < T.length && PROMISE.test(T[to].l)) to++;
  if (from > 0) T[from - 1].end = true;
  T.splice(from, to - from);
  return d.toISOString().slice(0, 10);
}

/** Every run of number tokens: [{from, to, value, unit, curr, qty}] */
function spans(T) {
  const out = [];
  for (let i = 0; i < T.length;) {
    let j = i, total = 0, cur = 0, seen = false, digit = false, unit = false;
    for (; j < T.length; j++) {
      const w = T[j].l;
      if (j > i && T[j - 1].end) break;
      if (/^\d+([.,]\d+)?$/.test(w)) { if (digit) break; cur += parseFloat(w.replace(',', '.')); digit = seen = true; }
      else if (w === 'on' && T[j + 1] && /^(credit|the|tab|account)$/.test(T[j + 1].l)) break;
      else if (NUM[w] !== undefined) { if (digit) break; cur += NUM[w]; seen = true; }
      else if (HUNDRED.has(w)) { cur = (cur || 1) * 100; seen = true; }
      else if (HALF.has(w)) { cur += 0.5; seen = true; }
      else if (multOf(w) && (seen || w === 'ming' || w === 'million')) { total += (cur || 1) * multOf(w); cur = 0; digit = false; seen = unit = true; }
      else break;
    }
    if (!seen) { i++; continue; }
    let to = j, curr = false;
    const glued = T[to - 1].end;
    if (!glued && T[to] && CURR.test(T[to].l)) { curr = true; to++; }
    const qty = !curr && !unit && !glued && !!T[to] && MEASURE.test(T[to].l);
    out.push({ from: i, to, value: Math.round(total + cur), unit, curr, qty });
    i = to;
  }
  return out;
}

// Nobody lends 45 so'm: a bare "45" means 45 thousand. "45 so'm" stays 45.
const inSom = x => (x.unit || x.curr || x.value >= 1000 ? x.value : x.value * 1000);

/** Amount typed into a money field: any number counts. */
export function parseAmount(s) {
  const all = spans(tokenize(s));
  const best = all.sort((a, b) => b.value - a.value)[0];
  return best ? inSom(best) : 0;
}

function stem(w) {
  // Case endings on a name: Karimga, Karimdan, Karimning, Ozodbekka, Sodiqqa
  const m = w.match(/^(.{3,}?)(ga|dan|ning|га|дан|нинг)$/i) || w.match(/^(.{2,}[kк])(ka|ка)$/i) || w.match(/^(.{2,}[qқ])(qa|қа)$/i);
  if (m) return m[1];
  const r = w.match(/^(.{2,}[бвгджзклмнпрстфхцчшщ])у$/i); // Кариму
  return r ? r[1] : null;
}

function sameName(token, want) {
  const k = nameKey(token);
  if (k === want) return true;
  const s = stem(token);
  if (s && nameKey(s) === want) return true;
  // Дилнозе / Дилнозу for Дилноза
  return want.length > 3 && k.length === want.length && k.slice(0, -1) === want.slice(0, -1) && /[eu]$/.test(k) && /a$/.test(want);
}

function knownName(T, names) {
  let best = null;
  for (const name of names) {
    const parts = nameKey(name).split(' ').filter(Boolean);
    if (!parts.length) continue;
    for (let i = 0; i + parts.length <= T.length; i++) {
      if (parts.every((p, k) => sameName(T[i + k].o, p)) && (!best || parts.length > best.len)) best = { name, from: i, len: parts.length };
    }
  }
  // "Karim aka" must not be taken for a known plain "Karim"
  if (best && T[best.from + best.len] && HONOR.test(lat(stem(T[best.from + best.len].o) || T[best.from + best.len].o))) return null;
  return best;
}

/** -> {name, type: 'd'|'p', amount, note, due, known}; name '' or amount 0 when not found. today: 'YYYY-MM-DD' */
export function parseNote(text, names = [], today = new Date().toISOString().slice(0, 10)) {
  const T = tokenize(text), due = takeDue(T, today), S = spans(T);
  // Bare small numbers are item counts ("2 non"), not money.
  const money = S.filter(x => !x.qty && (x.unit || x.curr || x.value >= 1000));
  money.sort((a, b) => (b.curr - a.curr) || (b.value - a.value));
  let amt = money[0] || null;
  if (!amt) {
    // "Karim 45", "Karim aka 45 nasiya": a lone number with nothing but keywords after it
    const last = S[S.length - 1];
    if (last && !last.qty && last.value >= 5 && T.slice(last.to).every(t => NOISE.test(t.l))) amt = last;
  }
  const inNum = i => S.some(x => i >= x.from && i < x.to);

  let name = '', from = 0, len = 0;
  const kn = knownName(T, names);
  if (kn) { name = kn.name; from = kn.from; len = kn.len; }
  else {
    const parts = [];
    while (from < T.length && (inNum(from) || NOISE.test(T[from].l) || MEASURE.test(T[from].l))) from++;
    for (let i = from; i < T.length && parts.length < 3; i++) {
      const t = T[i], st = stem(t.o), base = st || t.o;
      if (inNum(i) || NOISE.test(t.l)) break;
      if (parts.length && !(t.up || HONOR.test(lat(base)))) { if (!(st && i === from + 1 && !T[from].up)) break; }
      parts.push(base);
      if (st || t.end || HONOR.test(lat(base))) break;
    }
    name = parts.join(' '); len = parts.length;
    if (name) name = name.charAt(0).toUpperCase() + name.slice(1);
  }

  const words = T.map(t => t.l);
  const negated = i => /^(ne|not|didn't|hasn't)$/.test(words[i - 1] || '');
  const has = re => words.some((w, i) => re.test(w) && !negated(i));
  const fromThem = len && /(dan|дан)$/i.test(T[from + len - 1].o) && words.includes('oldim');
  const type = due ? 'd' : has(STRONG_PAY) || fromThem ? 'p' : has(DEBT) ? 'd' : has(WEAK_PAY) ? 'p' : 'd';

  const note = [];
  T.forEach((t, i) => {
    if (i >= from && i < from + len) return;
    if (amt && i >= amt.from && i < amt.to) return;
    if (NOISE.test(t.l) || CURR.test(t.l) || (due && PROMISE.test(t.l))) return;
    note.push(t.o + (t.end && i < T.length - 1 ? ',' : ''));
  });
  return { name: name.slice(0, 40), type, amount: amt ? inSom(amt) : 0, note: note.join(' ').replace(/,\s*$/, '').slice(0, 80), due, known: !!kn };
}
