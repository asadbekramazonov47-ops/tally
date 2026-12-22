import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNote, parseAmount } from '../tally/parse.js';

const cases = [
  ["Karim akaga 2 ta non va yog', 45 ming nasiya", 'Karim aka', 'd', 45000, "2 ta non va yog'"],
  ["Dilnoza opaga 1 250 000 so'm muzlatgich uchun", 'Dilnoza opa', 'd', 1250000, 'muzlatgich'],
  ["Karim aka 20 ming to'ladi", 'Karim aka', 'p', 20000, ''],
  ['Sardorga 3 kg guruch 36k', 'Sardor', 'd', 36000, '3 kg guruch'],
  ['Кариму 2 хлеба, 1,5 млн в долг', 'Карим', 'd', 1500000, '2 хлеба'],
  ['karim akaga qirq besh ming nasiya', 'Karim aka', 'd', 45000, ''],
  ['Карим акага қирқ беш минг насия', 'Карим ака', 'd', 45000, ''],
  ['Карим ака йигирма минг тўлади', 'Карим ака', 'p', 20000, ''],
  ['Bobur bir yarim million qarzga oldi', 'Bobur', 'd', 1500000, ''],
  ['Karimdan 30 ming oldim', 'Karim', 'p', 30000, ''],
  ['Karim 30 ming berdi', 'Karim', 'p', 30000, ''],
  ['Karimga 30 ming berdim', 'Karim', 'd', 30000, ''],
  ["Aziz 50 ming non oldi keyin to'laydi", 'Aziz', 'd', 50000, 'non keyin'],
  ['Karim took 2 bread and oil, 45k on credit', 'Karim', 'd', 45000, '2 bread and oil'],
  ['Анна вернула сорок пять тысяч', 'Анна', 'p', 45000, ''],
  ['Анна не вернула 45 тысяч', 'Анна', 'd', 45000, null],
  ["Nodira 1 mln 200 ming to'ladi", 'Nodira', 'p', 1200000, ''],
  ["Olga 15000 so'm shakar", 'Olga', 'd', 15000, 'shakar'],
  ['Ozodbekka 12 ming', 'Ozodbek', 'd', 12000, ''],
  ['Karim aka 45 nasiya', 'Karim aka', 'd', 45000, ''],
  ['Karim 2 ta non', 'Karim', 'd', 0, '2 ta non'],
];
for (const [text, name, type, amount, note] of cases) test(text, () => {
  const r = parseNote(text);
  assert.deepEqual([r.name, r.type, r.amount], [name, type, amount]);
  if (note !== null) assert.equal(r.note, note);
});

test('known customers match across alphabets and endings', () => {
  assert.equal(parseNote('Кариму 45 тысяч', ['Karim', 'Dilnoza opa']).name, 'Karim');
  assert.equal(parseNote("45 ming dilnoza opaga", ['Karim', 'Dilnoza opa']).name, 'Dilnoza opa');
  assert.equal(parseNote('Karim akaga 5 ming', ['Karim']).name, 'Karim aka');
  assert.equal(parseNote('Дилнозе 5 тысяч', ['Дилноза']).name, 'Дилноза');
});
test('due dates', () => { // 2026-12-23 is a Wednesday
  for (const [text, due, amount, note] of [
    ["Karim akaga 45 ming nasiya, juma kuni to'laydi", '2026-12-25', 45000, ''],
    ['Карим акага 45 минг насия, жума куни тўлайди', '2026-12-25', 45000, ''],
    ["Karimga 45 ming ertaga beradi", '2026-12-24', 45000, ''],
    ["Karimga non 45 ming 25-yanvargacha", '2027-01-25', 45000, 'non'],
    ['Karimga 45 ming 5-sanagacha', '2027-01-05', 45000, ''],
    ['Karimga 45 ming 10 kundan keyin', '2027-01-02', 45000, ''],
    ['Karimga 45 ming bir haftadan keyin', '2026-12-30', 45000, ''],
    ['Karimga 45 ming oy oxirigacha', '2026-12-31', 45000, ''],
    ['Кариму 45 тысяч в долг, отдаст в пятницу', '2026-12-25', 45000, null],
    ['Кариму 45 тысяч, вернёт через неделю', '2026-12-30', 45000, null],
    ['Кариму 45 тысяч до 15 января', '2027-01-15', 45000, ''],
    ['Karim took 45k on credit, pays Friday', '2026-12-25', 45000, null],
    ['Karim 45k in 3 days', '2026-12-26', 45000, ''],
    ['Karim aka 45 ming nasiya', '', 45000, ''],
    ['Oyxon 45 ming non', '', 45000, 'non'],
  ]) { const r = parseNote(text, [], '2026-12-23'); assert.deepEqual([r.due, r.amount, r.type], [due, amount, 'd'], text); assert.match(r.name, /^(Karim|Карим|Oyxon)/, text); if (note !== null) assert.equal(r.note, note, text); }
});
test('amount field', () => {
  assert.equal(parseAmount('45'), 45000);
  assert.equal(parseAmount("700 so'm"), 700);
  assert.equal(parseAmount('45 ming'), 45000);
  assert.equal(parseAmount('1\u00a0250\u00a0000'), 1250000);
  assert.equal(parseAmount('2.5 mln'), 2500000);
  assert.equal(parseAmount('abc'), 0);
});
