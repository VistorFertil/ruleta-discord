import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Room } from './game.js';
import * as wallets from './wallets.js';
import * as stats from './stats.js';

const PORT = Number(process.env.PORT) || 3001;
const CLIENT_ID = process.env.VITE_DISCORD_CLIENT_ID;
const CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET;
const ALLOW_GUESTS = process.env.ALLOW_GUESTS !== 'false';

const app = express();
app.use(express.json());

// Intercambia el "code" de OAuth2 por un access_token (el secret nunca va al cliente)
app.post('/api/token', async (req, res) => {
  const code = req.body?.code;
  if (!code) return res.status(400).json({ error: 'Falta code' });
  try {
    const r = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        grant_type: 'authorization_code',
        code,
      }),
    });
    const data = await r.json();
    if (!r.ok) {
      console.error('OAuth falló:', r.status, data.error, data.error_description || '');
      return res.status(400).json({ error: `OAuth falló: ${data.error || r.status}` });
    }
    res.json({ access_token: data.access_token });
  } catch (e) {
    console.error('Error contactando a Discord:', e.message);
    res.status(500).json({ error: 'Error contactando a Discord' });
  }
});

app.get('/ping', (_req, res) => res.send('ok'));

// En producción el mismo servidor entrega el front compilado
const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
app.use(express.static(dist));
app.get('*', (_req, res, next) => res.sendFile(path.join(dist, 'index.html'), (err) => err && next()));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

const rooms = new Map();
function getRoom(id) {
  let room = rooms.get(id);
  if (!room) rooms.set(id, (room = new Room(id)));
  return room;
}

function broadcast(room) {
  const data = JSON.stringify(room.snapshot());
  for (const c of wss.clients) if (c.room === room && c.readyState === 1) c.send(data);
}

const clean = (s, max = 32) => String(s ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, max);

async function identify(msg) {
  if (msg.access_token) {
    const r = await fetch('https://discord.com/api/users/@me', {
      headers: { Authorization: `Bearer ${msg.access_token}` },
    });
    if (!r.ok) throw new Error('Token inválido');
    const u = await r.json();
    return { id: u.id, name: clean(u.global_name || u.username) };
  }
  if (!ALLOW_GUESTS) throw new Error('Se requiere iniciar sesión con Discord');
  const gid = clean(msg.guestId, 40).replace(/[^\w-]/g, '') || randomUUID();
  return { id: `guest-${gid}`, name: clean(msg.name) || 'Invitado' };
}

wss.on('connection', (ws) => {
  const send = (o) => ws.readyState === 1 && ws.send(JSON.stringify(o));

  ws.on('message', async (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (msg.t === 'join') {
      if (ws.room) return;
      try {
        const user = await identify(msg);
        const wallet = await wallets.getWallet(user.id, user.name);
        if (ws.readyState !== 1) return;
        const room = getRoom(clean(msg.instanceId, 100) || 'local');
        room.addPlayer(user, wallet);
        ws.room = room;
        ws.userId = user.id;
        send({ t: 'welcome', you: user.id });
        send(stats.snapshot());
        broadcast(room);
      } catch (e) {
        send({ t: 'error', msg: e.message, fatal: true });
        ws.close();
      }
      return;
    }

    const room = ws.room;
    if (!room) return;

    // Modo caos: cursor del bate (2D), posición (3D) y disparos (3D); sin respuesta, se ven en los frames
    if (msg.t === 'shoot') {
      if (Array.isArray(msg.d)) room.shoot(ws.userId, msg.d.slice(0, 3));
      return;
    }
    if (msg.t === 'bat' || msg.t === 'pos') {
      const now = Date.now();
      if (now - (ws.lastBat || 0) < 20) return;
      ws.lastBat = now;
      const x = Number(msg.x), y = Number(msg.y);
      if (msg.t === 'bat') room.moveBat(ws.userId, x, y);
      else room.setPos(ws.userId, x, y);
      return;
    }

    let err = null;
    if (msg.t === 'bet') err = room.placeBet(ws.userId, { kind: msg.kind, value: msg.value, amount: msg.amount });
    else if (msg.t === 'clear') err = room.clearBets(ws.userId);
    else if (msg.t === 'repeat') err = room.repeatBets(ws.userId);
    else if (msg.t === 'rebuy') err = room.rebuy(ws.userId);
    else if (msg.t === 'zero') return room.rigZero();
    else return;

    if (err) send({ t: 'error', msg: err });
    else broadcast(room);
  });

  ws.on('close', () => {
    if (!ws.room) return;
    ws.room.removePlayer(ws.userId);
    broadcast(ws.room);
  });
});

// Estadísticas y clasificación a todos los de la mesa
async function broadcastStats(room) {
  await stats.refresh();
  const data = JSON.stringify(stats.snapshot());
  for (const c of wss.clients) if (c.room === room && c.readyState === 1) c.send(data);
}

// Reloj de rondas y física (20 veces por segundo; un frame del giro por cada paso)
let lastLoop = Date.now();
setInterval(() => {
  const now = Date.now();
  const dt = Math.min(0.1, (now - lastLoop) / 1000);
  lastLoop = now;
  for (const [id, room] of rooms) {
    if (room.onlineCount === 0) {
      if (now - room.lastActive > 30 * 60 * 1000) rooms.delete(id);
      continue;
    }
    room.step(dt, now);
    if (room.spin) {
      const data = JSON.stringify(room.spin.frame(now));
      for (const c of wss.clients) if (c.room === room && c.readyState === 1) c.send(data);
    }
    if (room.tick(now)) {
      broadcast(room);
      if (room.phase === 'result') {
        wallets.flush();
        broadcastStats(room);
      }
    }
  }
}, 50);

// Guardado periódico y al apagar (Render duerme el servicio gratis tras 15 min)
setInterval(() => wallets.flush(), 5000);
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => {
    await wallets.close().catch(() => {});
    process.exit(0);
  });
}
wallets.init().then(
  () => console.log(wallets.persistent ? 'Fichas guardadas en Postgres' : 'Sin DATABASE_URL: las fichas se pierden al reiniciar'),
  (e) => console.error('Error conectando a la base de datos:', e.message),
);
stats.init().then(
  () => console.log('Estadísticas listas'),
  (e) => console.error('Error cargando estadísticas:', e.message),
);

// Render (plan gratis) apaga el servicio tras 15 min sin visitas y tarda ~50 s en volver.
// Un ping propio cada 10 min lo mantiene despierto.
if (process.env.RENDER_EXTERNAL_URL) {
  setInterval(() => fetch(`${process.env.RENDER_EXTERNAL_URL}/ping`).catch(() => {}), 10 * 60 * 1000);
}

server.listen(PORT, () => {
  console.log(`Servidor de la ruleta en http://localhost:${PORT}`);
  if (!CLIENT_ID || !CLIENT_SECRET) console.warn('Aviso: faltan VITE_DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET en .env (solo funcionará el modo invitado)');
});
