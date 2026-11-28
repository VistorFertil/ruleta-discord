// Reglas compartidas entre servidor y cliente (ruleta europea, un solo cero).

export const WHEEL = [
  0, 32, 15, 19, 4, 21, 2, 25, 17, 34, 6, 27, 13, 36, 11, 30, 8, 23, 10,
  5, 24, 16, 33, 1, 20, 14, 31, 9, 22, 18, 29, 7, 28, 12, 35, 3, 26,
];

export const RED = [1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36];
const RED_SET = new Set(RED);

export const START_BALANCE = 1000;

export function colorOf(n) {
  if (n === 0) return 'green';
  return RED_SET.has(n) ? 'red' : 'black';
}

const inRange = (a, b) => (v) => Number.isInteger(v) && v >= a && v <= b;
const any = () => true;

// payout = cuánto paga por unidad apostada (35:1, 2:1, 1:1)
export const BET_TYPES = {
  n:     { payout: 35, valid: inRange(0, 36), wins: (v, r) => v === r },
  red:   { payout: 1,  valid: any, wins: (_, r) => colorOf(r) === 'red' },
  black: { payout: 1,  valid: any, wins: (_, r) => colorOf(r) === 'black' },
  even:  { payout: 1,  valid: any, wins: (_, r) => r !== 0 && r % 2 === 0 },
  odd:   { payout: 1,  valid: any, wins: (_, r) => r % 2 === 1 },
  low:   { payout: 1,  valid: any, wins: (_, r) => r >= 1 && r <= 18 },
  high:  { payout: 1,  valid: any, wins: (_, r) => r >= 19 },
  dozen: { payout: 2,  valid: inRange(1, 3), wins: (v, r) => r !== 0 && Math.ceil(r / 12) === v },
  col:   { payout: 2,  valid: inRange(1, 3), wins: (v, r) => r !== 0 && ((r - 1) % 3) + 1 === v },
};

export function betWins(kind, value, result) {
  const t = BET_TYPES[kind];
  return !!t && t.wins(value, result);
}

export const PHASE_MS = {
  betting: 15000,
  spinning: 16000, // tope; el giro termina cuando la bola cae
  result: 5000,
};
