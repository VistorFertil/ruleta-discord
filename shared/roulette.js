// Reglas compartidas entre servidor y cliente (ruleta americana: 0 y 00; el 00 se guarda como 37).

// Orden real de la rueda americana (37 = "00")
export const WHEEL = [
  0, 28, 9, 26, 30, 11, 7, 20, 32, 17, 5, 22, 34, 15, 3, 24, 36, 13, 1,
  37, 27, 10, 25, 29, 12, 8, 19, 31, 18, 6, 21, 33, 16, 4, 23, 35, 14, 2,
];

export const label = (n) => (n === 37 ? '00' : String(n));

export const RED = [1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36];
const RED_SET = new Set(RED);

export const START_BALANCE = 1000;

export function colorOf(n) {
  if (n === 0 || n === 37) return 'green';
  return RED_SET.has(n) ? 'red' : 'black';
}

const inRange = (a, b) => (v) => Number.isInteger(v) && v >= a && v <= b;
const any = () => true;

// payout = cuánto paga por unidad apostada (35:1, 2:1, 1:1)
export const BET_TYPES = {
  n:     { payout: 35, valid: inRange(0, 37), wins: (v, r) => v === r },
  red:   { payout: 1,  valid: any, wins: (_, r) => colorOf(r) === 'red' },
  black: { payout: 1,  valid: any, wins: (_, r) => colorOf(r) === 'black' },
  even:  { payout: 1,  valid: any, wins: (_, r) => r >= 1 && r <= 36 && r % 2 === 0 },
  odd:   { payout: 1,  valid: any, wins: (_, r) => r >= 1 && r <= 36 && r % 2 === 1 },
  low:   { payout: 1,  valid: any, wins: (_, r) => r >= 1 && r <= 18 },
  high:  { payout: 1,  valid: any, wins: (_, r) => r >= 19 && r <= 36 },
  dozen: { payout: 2,  valid: inRange(1, 3), wins: (v, r) => r >= 1 && r <= 36 && Math.ceil(r / 12) === v },
  col:   { payout: 2,  valid: inRange(1, 3), wins: (v, r) => r >= 1 && r <= 36 && ((r - 1) % 3) + 1 === v },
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
