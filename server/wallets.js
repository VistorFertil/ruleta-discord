// Carteras de fichas por usuario de Discord, compartidas entre todas las mesas.
// Con DATABASE_URL se guardan en Postgres; sin ella viven solo en memoria.
import pg from 'pg';
import { START_BALANCE } from '../shared/roulette.js';

const url = process.env.DATABASE_URL;
export const pool = url
  ? new pg.Pool({
      connectionString: url,
      ssl: /localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false },
      max: 3,
    })
  : null;

const cache = new Map(); // id -> { id, name, balance, dirty, persist }
let ready = null;

export const persistent = !!pool;

export function init() {
  if (!pool) return Promise.resolve();
  ready ??= pool.query(`
    CREATE TABLE IF NOT EXISTS wallets (
      user_id    TEXT PRIMARY KEY,
      name       TEXT NOT NULL,
      balance    BIGINT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
  return ready;
}

// Los invitados (modo navegador) no se guardan
export async function getWallet(id, name) {
  let w = cache.get(id);
  if (w) {
    w.name = name;
    return w;
  }
  const persist = !!pool && !id.startsWith('guest-');
  let balance = START_BALANCE;
  if (persist) {
    await init();
    const r = await pool.query('SELECT balance FROM wallets WHERE user_id = $1', [id]);
    if (r.rows[0]) balance = Number(r.rows[0].balance);
  }
  // Otra conexión pudo haberla creado mientras esperábamos
  w = cache.get(id);
  if (w) return w;
  w = { id, name, balance, dirty: persist, persist };
  cache.set(id, w);
  return w;
}

export function markDirty(w) {
  if (w.persist) w.dirty = true;
}

let flushing = null;
export async function flush() {
  if (!pool) return;
  if (flushing) return flushing;
  const batch = [...cache.values()].filter((w) => w.dirty);
  if (!batch.length) return;
  for (const w of batch) w.dirty = false;
  flushing = (async () => {
    try {
      await init();
      for (const w of batch) {
        await pool.query(
          `INSERT INTO wallets (user_id, name, balance, updated_at) VALUES ($1, $2, $3, now())
           ON CONFLICT (user_id) DO UPDATE SET name = EXCLUDED.name, balance = EXCLUDED.balance, updated_at = now()`,
          [w.id, w.name, w.balance],
        );
      }
    } catch (e) {
      for (const w of batch) w.dirty = true; // se reintenta en el próximo ciclo
      console.error('No se pudieron guardar las fichas:', e.message);
    } finally {
      flushing = null;
    }
  })();
  return flushing;
}

export async function close() {
  await flush();
  await pool?.end();
}

// Jugadores con más fichas (para la clasificación)
export async function top(n = 5) {
  if (pool) {
    await init();
    const r = await pool.query('SELECT name, balance FROM wallets ORDER BY balance DESC LIMIT $1', [n]);
    return r.rows.map((x) => ({ name: x.name, v: Number(x.balance) }));
  }
  return [...cache.values()].filter((w) => !w.id.startsWith('guest-')).sort((a, b) => b.balance - a.balance).slice(0, n).map((w) => ({ name: w.name, v: w.balance }));
}
