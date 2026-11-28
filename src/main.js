import { DiscordSDK } from '@discord/embedded-app-sdk';
import { colorOf, betWins, START_BALANCE } from '../shared/roulette.js';
import { drawWheel, wheelPose } from './wheel.js';
import './style.css';

const CLIENT_ID = import.meta.env.VITE_DISCORD_CLIENT_ID;
const params = new URLSearchParams(location.search);
const inDiscord = params.has('frame_id');

const $ = (id) => document.getElementById(id);
const CHIPS = [10, 25, 100, 500];

let socket = null;
let me = null;
let state = null;
let clockOffset = 0;
let chip = 25;
let lastResultShown = null;

// ---------- Conexión ----------

async function start() {
  let join;
  if (inDiscord) {
    const sdk = new DiscordSDK(CLIENT_ID);
    await sdk.ready();
    const { code } = await sdk.commands.authorize({
      client_id: CLIENT_ID,
      response_type: 'code',
      state: '',
      prompt: 'none',
      scope: ['identify'],
    });
    const r = await fetch('/api/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    if (!r.ok) {
      const err = await r.json().catch(() => ({}));
      throw new Error(err.error || `Token ${r.status}`);
    }
    const { access_token } = await r.json();
    await sdk.commands.authenticate({ access_token });
    join = { instanceId: sdk.instanceId, access_token };
  } else {
    // Modo navegador para probar sin Discord: http://localhost:5173/?name=Ana&room=prueba
    const guestId = Math.random().toString(36).slice(2, 10);
    const name = params.get('name') || `Invitado ${guestId.slice(0, 3).toUpperCase()}`;
    join = { instanceId: params.get('room') || 'local', guestId, name };
  }
  connect(join);
}

function connect(join) {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/ws`);
  socket = ws;
  let fatal = false;

  ws.onopen = () => ws.send(JSON.stringify({ t: 'join', ...join }));
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'welcome') me = m.you;
    else if (m.t === 'state') {
      clockOffset = m.serverNow - Date.now();
      state = m;
      render();
    } else if (m.t === 'error') {
      toast(m.msg);
      if (m.fatal) fatal = true;
    }
  };
  ws.onclose = () => {
    if (fatal) return;
    $('phase').textContent = 'Reconectando…';
    setTimeout(() => connect(join), 1500);
  };
}

const send = (o) => socket?.readyState === 1 && socket.send(JSON.stringify(o));
const serverNow = () => Date.now() + clockOffset;

// ---------- Mesa ----------

function buildTable() {
  const t = $('table');
  const cell = (label, kind, value, cls, col, row, colSpan = 1, rowSpan = 1) => {
    const el = document.createElement('button');
    el.className = `cell ${cls}`;
    el.dataset.kind = kind;
    if (value != null) el.dataset.value = value;
    el.style.gridColumn = `${col} / span ${colSpan}`;
    el.style.gridRow = `${row} / span ${rowSpan}`;
    el.innerHTML = `<span class="label">${label}</span><span class="stack"></span><span class="others"></span>`;
    el.addEventListener('click', () => send({ t: 'bet', kind, value, amount: chip }));
    t.appendChild(el);
  };

  cell('0', 'n', 0, 'green num', 1, 1, 1, 3);
  for (let c = 0; c < 12; c++) {
    for (let r = 0; r < 3; r++) {
      const n = 3 * c + (3 - r);
      cell(String(n), 'n', n, `${colorOf(n)} num`, c + 2, r + 1);
    }
  }
  for (let r = 0; r < 3; r++) cell('2:1', 'col', 3 - r, 'outside', 14, r + 1);
  ['1ª 12', '2ª 12', '3ª 12'].forEach((l, i) => cell(l, 'dozen', i + 1, 'outside', 2 + i * 4, 4, 4));
  [
    ['1-18', 'low'], ['PAR', 'even'], ['<i class="dia red"></i>', 'red'],
    ['<i class="dia black"></i>', 'black'], ['IMPAR', 'odd'], ['19-36', 'high'],
  ].forEach(([l, k], i) => cell(l, k, null, 'outside', 2 + i * 2, 5, 2));

  const chips = $('chips');
  for (const v of CHIPS) {
    const b = document.createElement('button');
    b.className = `chip chip-${v}`;
    b.textContent = v;
    b.addEventListener('click', () => {
      chip = v;
      renderChips();
    });
    chips.appendChild(b);
  }
  renderChips();

  $('clear').addEventListener('click', () => send({ t: 'clear' }));
  $('repeat').addEventListener('click', () => send({ t: 'repeat' }));
  $('rebuy').addEventListener('click', () => send({ t: 'rebuy' }));
}

function renderChips() {
  for (const b of $('chips').children) b.classList.toggle('active', Number(b.textContent) === chip);
}

const betKey = (kind, value) => `${kind}:${value ?? ''}`;

function render() {
  if (!state) return;
  const mine = state.players.find((p) => p.id === me);
  const betting = state.phase === 'betting';

  $('balance').textContent = mine ? mine.balance.toLocaleString('es-CL') : '—';

  // Fichas en el paño
  const myBets = new Map();
  const otherBets = new Map();
  for (const p of state.players) {
    for (const b of p.bets) {
      const k = betKey(b.kind, b.value);
      const m = p.id === me ? myBets : otherBets;
      m.set(k, (m.get(k) || 0) + b.amount);
    }
  }
  for (const el of $('table').children) {
    const kind = el.dataset.kind;
    const value = el.dataset.value != null ? Number(el.dataset.value) : null;
    const k = betKey(kind, value);
    const amt = myBets.get(k);
    const stack = el.querySelector('.stack');
    stack.textContent = amt ? short(amt) : '';
    stack.classList.toggle('show', !!amt);
    el.querySelector('.others').classList.toggle('show', otherBets.has(k));
    el.classList.toggle('win', state.phase === 'result' && betWins(kind, value, state.result));
    el.disabled = !betting;
  }

  const myTotal = mine ? mine.bets.reduce((s, b) => s + b.amount, 0) : 0;
  $('mytotal').textContent = myTotal.toLocaleString('es-CL');
  $('clear').disabled = !betting || !myTotal;
  $('repeat').disabled = !betting || myTotal > 0 || !mine?.canRepeat;
  $('rebuy').classList.toggle('hidden', !(mine && mine.balance === 0 && !myTotal && betting));
  $('rebuy').textContent = `Recargar ${START_BALANCE}`;

  // Historial
  $('history').innerHTML = state.history
    .map((n, i) => `<span class="h ${colorOf(n)} ${i === 0 ? 'last' : ''}">${n}</span>`)
    .join('');

  // Jugadores
  $('players').innerHTML = [...state.players]
    .sort((a, b) => b.balance - a.balance)
    .map((p) => {
      const onTable = p.bets.reduce((s, b) => s + b.amount, 0);
      const extra = state.phase === 'result' && p.lastBet
        ? (p.lastWin > 0 ? `<span class="up">+${short(p.lastWin)}</span>` : `<span class="down">−${short(p.lastBet)}</span>`)
        : onTable ? `<span class="muted">apuesta ${short(onTable)}</span>` : '';
      return `<li class="${p.id === me ? 'me' : ''}">
        <span class="av" style="background:${hue(p.id)}">${initials(p.name)}</span>
        <span class="pname">${esc(p.name)}</span>
        <span class="pbal">${short(p.balance)}</span>
        <span class="pextra">${extra}</span>
      </li>`;
    })
    .join('');

  // Cartel de resultado
  const banner = $('banner');
  if (state.phase === 'result') {
    if (lastResultShown !== state.startedAt) {
      lastResultShown = state.startedAt;
      const n = state.result;
      const nombre = { red: 'ROJO', black: 'NEGRO', green: 'VERDE' }[colorOf(n)];
      let line = '';
      if (mine?.lastBet) line = mine.lastWin > 0 ? `<div class="up">Ganaste ${mine.lastWin.toLocaleString('es-CL')}</div>` : `<div class="down">Perdiste ${mine.lastBet.toLocaleString('es-CL')}</div>`;
      banner.innerHTML = `<div class="bn ${colorOf(n)}">${n}</div><div class="bc">${nombre}</div>${line}`;
      banner.classList.remove('hidden');
    }
  } else {
    banner.classList.add('hidden');
  }
}

// ---------- Bucle de animación ----------

const ctx = $('wheel').getContext('2d');
function frame() {
  const now = serverNow();
  const { rot, ball } = wheelPose(state, now);
  drawWheel(ctx, rot, ball);

  if (state) {
    const left = Math.max(0, Math.ceil((state.endsAt - now) / 1000));
    const ph = $('phase');
    if (state.phase === 'betting') {
      ph.textContent = `Hagan sus apuestas · ${left}s`;
      ph.className = `phase open ${left <= 5 ? 'hurry' : ''}`;
    } else if (state.phase === 'spinning') {
      ph.textContent = 'No va más';
      ph.className = 'phase closed';
    } else {
      ph.textContent = `Próxima ronda en ${left}s`;
      ph.className = 'phase closed';
    }
  }
  requestAnimationFrame(frame);
}

// ---------- Utilidades ----------

function short(n) {
  if (n >= 1e6) return `${+(n / 1e6).toFixed(1)}M`;
  if (n >= 1e4) return `${+(n / 1e3).toFixed(1)}k`;
  return String(n);
}
function initials(name) {
  return esc(name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase() || '?');
}
function hue(id) {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return `hsl(${h} 55% 42%)`;
}
function esc(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 2200);
}

buildTable();
requestAnimationFrame(frame);
start().catch((e) => {
  console.error(e);
  const msg = e?.message || (typeof e === 'object' ? JSON.stringify(e) : String(e));
  $('phase').textContent = `Error: ${msg}`.slice(0, 120);
});
