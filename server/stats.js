// Estadísticas de la mesa y clasificación de jugadores. Con DATABASE_URL se guardan en Postgres.
import { pool, top } from './wallets.js';

const MAX_SPINS = 300;
let spins = [];                 // últimas jugadas (la más nueva primero)
const records = new Map();      // id -> { id, name, bet, win, loss }
let rich = [];
let inserted = 0;

export async function init() {
  if (!pool) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS spin_log (
    id BIGSERIAL PRIMARY KEY, n SMALLINT NOT NULL, at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await pool.query(`CREATE TABLE IF NOT EXISTS records (
    user_id TEXT PRIMARY KEY, name TEXT NOT NULL,
    best_bet BIGINT NOT NULL DEFAULT 0, best_win BIGINT NOT NULL DEFAULT 0, worst_loss BIGINT NOT NULL DEFAULT 0)`);
  const s = await pool.query('SELECT n FROM spin_log ORDER BY id DESC LIMIT $1', [MAX_SPINS]);
  spins = s.rows.map((r) => r.n);
  const r = await pool.query('SELECT user_id, name, best_bet, best_win, worst_loss FROM records');
  for (const row of r.rows) {
    records.set(row.user_id, { id: row.user_id, name: row.name, bet: Number(row.best_bet), win: Number(row.best_win), loss: Number(row.worst_loss) });
  }
  await refresh();
}

export function addSpin(n) {
  spins.unshift(n);
  if (spins.length > MAX_SPINS) spins.length = MAX_SPINS;
  if (!pool) return;
  pool.query('INSERT INTO spin_log (n) VALUES ($1)', [n]).catch((e) => console.error('No se pudo guardar la jugada:', e.message));
  if (++inserted % 50 === 0) {
    pool.query('DELETE FROM spin_log WHERE id < (SELECT id FROM spin_log ORDER BY id DESC OFFSET 999 LIMIT 1)').catch(() => {});
  }
}

// Registra el resultado de una ronda de un jugador (apostó `bet`, recibió `win`)
export function recordRound(id, name, bet, win) {
  if (!bet) return;
  const net = win - bet;
  let r = records.get(id);
  if (!r) records.set(id, (r = { id, name, bet: 0, win: 0, loss: 0 }));
  r.name = name;
  let changed = false;
  if (bet > r.bet) { r.bet = bet; changed = true; }
  if (net > r.win) { r.win = net; changed = true; }
  if (-net > r.loss) { r.loss = -net; changed = true; }
  if (changed && pool && !id.startsWith('guest-')) {
    pool.query(
      `INSERT INTO records (user_id, name, best_bet, best_win, worst_loss) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (user_id) DO UPDATE SET name = EXCLUDED.name, best_bet = EXCLUDED.best_bet,
         best_win = EXCLUDED.best_win, worst_loss = EXCLUDED.worst_loss`,
      [id, name, r.bet, r.win, r.loss],
    ).catch((e) => console.error('No se pudo guardar el récord:', e.message));
  }
}

export async function refresh() {
  try { rich = await top(5); } catch (e) { console.error('No se pudo leer el ranking de fichas:', e.message); }
}

const best = (key) =>
  [...records.values()].filter((r) => r[key] > 0).sort((a, b) => b[key] - a[key]).slice(0, 5).map((r) => ({ name: r.name, v: r[key] }));

export function snapshot() {
  const counts = new Array(37).fill(0);
  for (const n of spins) counts[n]++;
  return {
    t: 'stats',
    total: spins.length,
    counts,
    board: { rich, bet: best('bet'), win: best('win'), loss: best('loss') },
  };
}
