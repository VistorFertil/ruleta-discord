import { DiscordSDK } from '@discord/embedded-app-sdk';
import { colorOf, betWins, START_BALANCE, WHEEL, label } from '../shared/roulette.js';
import { drawWheel, wheelPose } from './wheel.js';
import * as sound from './audio.js';
import { Chaos } from './chaos.js';
import { GEO } from '../shared/chaos.js';

const SEG = (Math.PI * 2) / WHEEL.length;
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
let prevChip = 25;
let prevPhaseKey = null;
let hurrySaid = false;
let allInSaid = new Set();
let chaos = null;
let lastChaosSay = 0;
let ballOnTrack = true;
let ballLocked = false;
let lastFret = null;
let statsData = null;
let boardTab = 'rich';
let betMode = 'n'; // 'n' pleno, o 2/3/4/6 = caballo/calle/esquina/línea
const numCell = {};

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
    else if (m.t === 'stats') {
      statsData = m;
      renderStats();
    } else if (m.t === 'spin') {
      if (state?.phase === 'spinning') {
        chaos.onFrame(m);
      }
    } else if (m.t === 'state') {
      clockOffset = m.serverNow - Date.now();
      state = m;
      const key = `${m.phase}:${m.startedAt}`;
      if (key !== prevPhaseKey) {
        const prev = prevPhaseKey ? prevPhaseKey.split(':')[0] : null;
        prevPhaseKey = key;
        onPhase(prev);
      }
      if (m.phase === 'spinning' && m.spin && !chaos.frame) chaos.onFrame(m.spin);
      render();
      croupierTick();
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
    el.addEventListener('click', (e) => onCellClick(e, el, kind, value));
    if (kind === 'n') {
      numCell[value] = el;
      el.addEventListener('pointermove', (e) => highlight(betMode === 'n' ? null : groupAt(e, el, value)));
      el.addEventListener('pointerleave', () => highlight(null));
    }
    t.appendChild(el);
  };

  cell('00', 'n', 37, 'green num', 1, 1, 1, 3);
  cell('0', 'n', 0, 'green num', 1, 4, 1, 3);
  for (let c = 0; c < 12; c++) {
    for (let r = 0; r < 3; r++) {
      const n = 3 * c + (3 - r);
      cell(String(n), 'n', n, `${colorOf(n)} num`, c + 2, r * 2 + 1, 1, 2);
    }
  }
  for (let r = 0; r < 3; r++) cell('2:1', 'col', 3 - r, 'outside', 14, r * 2 + 1, 1, 2);
  ['1ª 12', '2ª 12', '3ª 12'].forEach((l, i) => cell(l, 'dozen', i + 1, 'outside', 2 + i * 4, 7, 4));
  [
    ['1-18', 'low'], ['PAR', 'even'], ['<i class="dia red"></i>', 'red'],
    ['<i class="dia black"></i>', 'black'], ['IMPAR', 'odd'], ['19-36', 'high'],
  ].forEach(([l, k], i) => cell(l, k, null, 'outside', 2 + i * 2, 8, 2));

  const gl = document.createElement('div');
  gl.id = 'glayer';
  t.appendChild(gl);

  // Selector de apuesta: pleno o internas
  const modes = document.createElement('div');
  modes.id = 'modes';
  modes.className = 'modes';
  [['n', 'Pleno', '35:1'], [2, 'Caballo', '17:1'], [3, 'Calle', '11:1'], [4, 'Esquina', '8:1'], [6, 'Línea', '5:1']].forEach(([m, l, p]) => {
    const b = document.createElement('button');
    b.className = 'mode';
    b.dataset.m = m;
    b.innerHTML = `${l}<small>${p}</small>`;
    b.addEventListener('click', () => { betMode = m; renderModes(); });
    modes.appendChild(b);
  });
  t.parentNode.insertBefore(modes, t);
  renderModes();
  addEventListener('resize', () => renderGroups());

  // Truco secreto: Ñ fuerza un 0 en la siguiente ruleta (solo quien la aprieta ve un guiño)
  addEventListener('keydown', (e) => {
    if (e.key?.toLowerCase() !== 'ñ' || e.repeat || e.target.closest?.('input, textarea')) return;
    send({ t: 'zero' });
    const b = $('balance');
    b.classList.add('psst');
    setTimeout(() => b.classList.remove('psst'), 700);
  });

  const chips = $('chips');
  for (const v of [...CHIPS, 'all']) {
    const b = document.createElement('button');
    b.className = v === 'all' ? 'chip chip-all' : `chip chip-${v}`;
    b.dataset.value = v;
    b.textContent = v === 'all' ? 'ALL IN' : v;
    b.addEventListener('click', () => {
      if (v !== 'all') prevChip = v;
      chip = v;
      renderChips();
    });
    chips.appendChild(b);
  }
  renderChips();

  for (const b of $('boardTabs').children) b.addEventListener('click', () => { boardTab = b.dataset.tab; renderStats(); });
  $('music').addEventListener('click', () => { sound.unlock(); sound.toggleMusic(); renderAudioButtons(); });
  $('sfx').addEventListener('click', () => { sound.unlock(); sound.toggleSfx(); renderAudioButtons(); });
  renderAudioButtons();

  $('clear').addEventListener('click', () => send({ t: 'clear' }));
  $('repeat').addEventListener('click', () => send({ t: 'repeat' }));
  $('rebuy').addEventListener('click', () => send({ t: 'rebuy' }));
}

function renderModes() {
  for (const b of $('modes').children) b.classList.toggle('on', b.dataset.m === String(betMode));
  $('table').classList.toggle('grpmode', betMode !== 'n');
}

// Grupo de números según el modo y dónde se tocó la casilla (cerca de un borde = ese vecino)
function groupFor(n, fx, fy) {
  if (n === 0 || n === 37) return betMode === 2 ? [0, 37] : null;
  const c = Math.floor((n - 1) / 3), rb = (n - 1) % 3;
  const dx = fx - 0.5, dy = fy - 0.5;
  const at = (col, row) => 3 * col + row + 1;
  const side = (v, d, max) => { const s = d > 0 ? v + 1 : v - 1; return s < 0 || s > max ? (d > 0 ? v - 1 : v + 1) : s; };
  const c2 = side(c, dx, 11);
  const r2 = side(rb, -dy, 2);
  let g = null;
  if (betMode === 2) g = Math.abs(dx) > Math.abs(dy) ? [n, at(c2, rb)] : [n, at(c, r2)];
  else if (betMode === 3) g = [at(c, 0), at(c, 1), at(c, 2)];
  else if (betMode === 4) g = [at(c, rb), at(c, r2), at(c2, rb), at(c2, r2)];
  else if (betMode === 6) g = [0, 1, 2].flatMap((r) => [at(c, r), at(c2, r)]);
  return g && g.sort((a, b) => a - b);
}

function groupAt(e, el, n) {
  const r = el.getBoundingClientRect();
  return groupFor(n, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
}

function highlight(g) {
  for (const [n, el] of Object.entries(numCell)) el.classList.toggle('grp', !!g && g.includes(Number(n)));
}

function onCellClick(e, el, kind, value) {
  if (kind === 'n' && betMode !== 'n') {
    const g = groupAt(e, el, value);
    if (g) return placeBet('g', g);
  }
  placeBet(kind, value);
}

// Fichas de apuestas internas, sobre el borde entre casillas
function renderGroups() {
  const gl = $('glayer');
  if (!gl || !state) return;
  const t = $('table');
  const tr = t.getBoundingClientRect();
  const agg = new Map();
  for (const p of state.players) {
    for (const b of p.bets) {
      if (b.kind !== 'g') continue;
      const k = b.value.join(',');
      const a = agg.get(k) || { v: b.value, mine: 0 };
      if (p.id === me) a.mine += b.amount;
      agg.set(k, a);
    }
  }
  gl.innerHTML = [...agg.values()].map(({ v, mine }) => {
    let x = 0, y = 0;
    for (const n of v) {
      const r = numCell[n].getBoundingClientRect();
      x += r.left + r.width / 2;
      y += r.top + r.height / 2;
    }
    x = x / v.length - tr.left - t.clientLeft;
    y = y / v.length - tr.top - t.clientTop;
    const win = state.phase === 'result' && v.includes(state.result);
    return `<span class="gchip ${mine ? '' : 'other'} ${win ? 'win' : ''}" style="left:${x}px;top:${y}px">${mine ? short(mine) : ''}</span>`;
  }).join('');
}

// ---------- El último toque cobra ----------

function fx() {
  let fl = $('flash');
  if (!fl) { fl = document.createElement('div'); fl.id = 'flash'; document.body.appendChild(fl); }
  fl.classList.remove('go');
  void fl.offsetWidth;
  fl.classList.add('go');
  sound.thunder(true);
  document.body.classList.remove('shake');
  void document.body.offsetWidth;
  document.body.classList.add('shake');
}

let lastLt = null;
function renderPot() {
  let el = $('pot');
  if (!el) {
    el = document.createElement('div');
    el.id = 'pot';
    el.className = 'pot';
    document.querySelector('.wheel-box').appendChild(el);
  }
  if (!state) return;
  const spinning = state.phase === 'spinning';
  const lt = spinning ? chaos.frame?.lt ?? null : state.lastTouch;
  const nameOf = (id) => (id === me ? 'TÚ' : state.players.find((p) => p.id === id)?.name || '?');
  const tail = state.phase === 'betting'
    ? 'El último toque cobra'
    : lt ? `<i style="background:${hue(lt)}"></i>Último toque: ${esc(nameOf(lt))}` : 'Último toque: el Zelada';
  const html = `<span class="pl">POZO</span><b>${short(state.pot ?? 0)}</b><span class="lt">${tail}</span>`;
  if (el.innerHTML !== html) el.innerHTML = html;
  el.classList.toggle('mine', !!lt && lt === me && state.phase !== 'betting');
  if (spinning && lt !== lastLt) {
    el.classList.remove('bump');
    void el.offsetWidth;
    el.classList.add('bump');
    if (lastLt === me && lt && lt !== me) { lastChaosSay = performance.now(); say(`¡${nameOf(lt)} te robó el último toque!`); }
  }
  lastLt = spinning ? lt : null;
}

function renderChips() {
  for (const b of $('chips').children) b.classList.toggle('active', b.dataset.value === String(chip));
}

function renderAudioButtons() {
  $('music').classList.toggle('off', !sound.isMusicOn());
  $('sfx').classList.toggle('off', !sound.isSfxOn());
  $('sfx').textContent = sound.isSfxOn() ? '🔊' : '🔇';
}

function placeBet(kind, value) {
  if (!state || state.phase !== 'betting') return;
  const mine = state.players.find((p) => p.id === me);
  if (!mine) return;
  let amount = chip;
  if (chip === 'all') {
    amount = mine.balance;
    if (!amount) return toast('No te quedan fichas');
    chip = prevChip;
    renderChips();
  } else if (amount > mine.balance) {
    return toast('No te alcanzan las fichas');
  }
  send({ t: 'bet', kind, value, amount });
  sound.chip();
}

// ---------- Croupier ----------

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
let speechTimer;
function say(text) {
  const el = $('speech');
  el.textContent = text;
  const c = $('croupier');
  c.classList.remove('talk');
  void c.getBBox();
  c.classList.add('talk');
  el.classList.remove('pop');
  void el.offsetWidth;
  el.classList.add('pop');
  clearTimeout(speechTimer);
  speechTimer = setTimeout(() => c.classList.remove('talk'), 1200);
}

// El globo de texto sigue al elefante mientras camina por la mesa
function placeSpeech() {
  const el = $('speech');
  const sc = chaos.screen;
  if (!sc) {
    if (el.classList.contains('float')) { el.classList.remove('float'); el.style.left = el.style.top = ''; }
    return;
  }
  el.classList.add('float');
  const w = el.offsetWidth, h = el.offsetHeight;
  const left = Math.min(Math.max(8, sc.x + sc.size * 0.45), innerWidth - w - 8);
  el.style.left = left + 'px';
  el.style.top = Math.max(8, sc.y - sc.size * 0.35 - h) + 'px';
}

function onPhase(prev) {
  const mine = state.players.find((p) => p.id === me);
  const now = serverNow();
  if (state.phase !== 'spinning') {
    chaos.stop();
    sound.rollStop();
    if (!chaos.ret) $('croupier').classList.remove('away');
  }
  if (state.phase === 'betting') {
    hurrySaid = false;
    allInSaid = new Set();
    if (prev) say(pick(['¡Hagan sus apuestas!', 'Fichas al paño, señores.', 'Nueva ronda, ¡a apostar!', '¿Quién se atreve con un pleno?']));
  } else if (state.phase === 'spinning') {
    chaos.start();
    sound.rollStart();
    ballOnTrack = true;
    ballLocked = false;
    lastFret = null;
    $('croupier').classList.add('away');
    say('¡No va más! El último que toque la bola puede llevarse el pozo.');
  } else if (state.phase === 'result') {
    const n = state.result;
    const nombre = { red: 'rojo', black: 'negro', green: 'verde' }[colorOf(n)];
    const winners = state.players.filter((p) => p.lastWin > 0).sort((a, b) => b.lastWin - a.lastWin);
    let line = `¡${label(n)} ${nombre}!`;
    if (winners.length) line += ` Bien ahí, ${winners[0].name}.`;
    else if (state.players.some((p) => p.lastBet)) line += ' La casa gana esta vez.';
    const pw = state.potWin;
    if (pw) {
      fx();
      say(`¡${pw.id === me ? 'TE LLEVASTE' : `${pw.name} SE LLEVA`} EL POZO DE ${pw.amount.toLocaleString('es-CL')}! ¡Mató todo!`);
      setTimeout(() => { if (state?.phase === 'result') say(line); }, 2800);
    } else if (winners.length) {
      // un jugador ganó: la casa pierde
      say('¡Mató todo!');
      setTimeout(() => { if (state?.phase === 'result') say(line); }, 1800);
    } else say(line);
    if (prev === 'spinning' && mine?.lastBet) {
      if (mine.lastWin > 0) sound.win(mine.lastWin >= mine.lastBet * 5);
      else sound.lose();
    }
  }
}

// De vez en cuando el elefante suelta su frase
let lastRandomSay = 0;
function randomSay() {
  if (!state || (state.phase !== 'betting' && state.phase !== 'spinning')) return;
  const t = performance.now();
  if (t - lastRandomSay < 30000 || Math.random() > 0.35) return;
  lastRandomSay = t;
  say('¡Mató todo Felipito 6 7!');
}
setInterval(randomSay, 5000);

function croupierTick() {
  if (!state || state.phase !== 'betting') return;
  const left = (state.endsAt - serverNow()) / 1000;
  if (!hurrySaid && left <= 5 && left > 0) {
    hurrySaid = true;
    say('Últimas apuestas…');
  }
  for (const p of state.players) {
    const onTable = p.bets.reduce((s, b) => s + b.amount, 0);
    if (onTable > 0 && p.balance === 0 && !allInSaid.has(p.id)) {
      allInSaid.add(p.id);
      say(`¡${p.name} va ALL IN con ${onTable.toLocaleString('es-CL')}!`);
    }
  }
}

function chaosEvent(e) {
  const name = (id) => (id === me ? 'tú' : state?.players.find((p) => p.id === id)?.name || 'alguien');
  const t = performance.now();
  const canSay = t - lastChaosSay > 900;
  if (e.type === 'shot') return;
  if (e.type === 'throw') return sound.whoosh();
  if (e.type === 'diamond') return sound.ping(e.s);
  if (e.type === 'fret') return sound.tick(0.05 + 0.1 * e.s);
  if (e.type === 'bounce') return sound.tick(0.08 + 0.12 * e.s);
  if (e.type === 'hit') {
    sound.hit();
    if (canSay) { lastChaosSay = t; say(e.by === me ? '¡Eh! ¡Deja esa bola tranquila!' : `¡${name(e.by)} le dio a la bola!`); }
  } else if (e.type === 'push') {
    sound.boing();
    lastChaosSay = t;
    say(e.who === me ? '¡Fuera de mi mesa!' : `¡Fuera de mi mesa, ${name(e.who)}!`);
  } else if (e.type === 'bonk') {
    sound.bonk();
    if (canSay) {
      lastChaosSay = t;
      if (e.who === me) say(`¡${name(e.by)} te noqueó!`);
      else if (e.by === me) say(`¡Noqueaste a ${name(e.who)}!`);
      else say(`¡${name(e.by)} noqueó a ${name(e.who)}!`);
    }
  } else if (e.type === 'block') {
    sound.bonk();
    if (canSay) { lastChaosSay = t; say(pick(['¡Ni lo intentes!', '¡Bloqueado!', 'Por aquí no pasas.'])); }
  }
}

// Sonido de la bola en vivo según su velocidad real
function chaosAudio(now) {
  const f = chaos.frame;
  if (!f || state?.phase !== 'spinning') return;
  const p = chaos.pose(now);
  if (!p) return;
  const onTrack = !f.locked && !f.hold && p.rho > GEO.track && p.ball.z < 0.012;
  sound.rollUpdate(chaos.ballSpeed(), onTrack);
  // divisores entre bolsillos
  if (!f.locked && !f.hold && p.rho < 0.82 && p.ball.z < 0.02) {
    const a = Math.atan2(p.ball.x, -p.ball.y);
    const cell = Math.floor((a - p.rot) / SEG + 0.5);
    if (lastFret !== null && cell !== lastFret && p.speed > 0.6) sound.tick(0.04 + 0.05 * Math.min(1, p.speed / 4));
    lastFret = cell;
  } else lastFret = null;
  if (ballOnTrack && !onTrack && !f.locked && !f.hold && p.rho < GEO.track) sound.drop();
  if (!f.hold) ballOnTrack = onTrack;
  if (f.locked && !ballLocked) { ballLocked = true; sound.clack(); }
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
  for (const el of $('table').querySelectorAll('.cell')) {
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
  renderGroups();

  const myTotal = mine ? mine.bets.reduce((s, b) => s + b.amount, 0) : 0;
  $('mytotal').textContent = myTotal.toLocaleString('es-CL');
  $('clear').disabled = !betting || !myTotal;
  $('repeat').disabled = !betting || myTotal > 0 || !mine?.canRepeat;
  $('rebuy').classList.toggle('hidden', !(mine && mine.balance === 0 && !myTotal && betting));
  $('rebuy').textContent = `Recargar ${START_BALANCE}`;

  // Historial
  $('history').innerHTML = state.history
    .map((n, i) => `<span class="h ${colorOf(n)} ${i === 0 ? 'last' : ''}">${label(n)}</span>`)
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
      const pw = state.potWin;
      const tag = pw ? `<div class="bolt-tag">🏆 ${pw.id === me ? 'Tu pozo' : esc(pw.name)} +${short(pw.amount)}</div>` : '';
      banner.innerHTML = `<div class="bn ${colorOf(n)}">${label(n)}</div><div class="bc">${nombre}</div>${tag}${line}`;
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
  const { rot, ball } = wheelPose(state, now, chaos);
  const lt = state?.phase === 'spinning' ? chaos.frame?.lt : null;
  if (ball && lt) ball.tint = hue(lt);
  drawWheel(ctx, rot, ball);
  renderPot();
  chaos.draw();
  placeSpeech();
  chaosAudio(now);

  if (state) {
    const left = Math.max(0, Math.ceil((state.endsAt - now) / 1000));
    const ph = $('phase');
    if (state.phase === 'betting') {
      ph.textContent = `Hagan sus apuestas · ${left}s`;
      ph.className = `phase open ${left <= 5 ? 'hurry' : ''}`;
    } else if (state.phase === 'spinning') {
      if (chaos.frame?.locked) ph.textContent = 'No va más';
      else if (chaos.frame?.hold) ph.textContent = 'El croupier va a lanzar la bola…';
      else ph.textContent = chaos.myStun() ? '¡Aturdido!' : 'Toca la bola al último: cobra el pozo';
      ph.className = 'phase closed chaos';
    } else {
      ph.textContent = `Próxima ronda en ${left}s`;
      ph.className = 'phase closed';
    }
  }
  croupierTick();
  requestAnimationFrame(frame);
}

// ---------- Estadísticas y clasificación ----------

function renderStats() {
  if (!statsData) return;
  const { total, counts, board } = statsData;
  const el = $('stats');
  if (!total) {
    el.innerHTML = '<div class="st-title">Estadísticas</div><div class="muted">Aún no hay jugadas guardadas</div>';
  } else {
    let red = 0, black = 0, green = 0;
    counts.forEach((c, n) => {
      const col = colorOf(n);
      if (col === 'red') red += c; else if (col === 'black') black += c; else green += c;
    });
    const pr = Math.round((red * 100) / total), pg = Math.round((green * 100) / total), pb = 100 - pr - pg;
    const ranked = counts.map((c, n) => [n, c]);
    const hot = [...ranked].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 5);
    const cold = [...ranked].sort((a, b) => a[1] - b[1] || a[0] - b[0]).slice(0, 5);
    const chips = (list) => list.map(([n, c]) => `<span class="h ${colorOf(n)}">${label(n)}<small>${c}</small></span>`).join('');
    el.innerHTML = `<div class="st-title">Últimas ${total} jugadas</div>
      <div class="st-bar"><i class="red" style="width:${pr}%"></i><i class="green" style="width:${pg}%"></i><i class="black" style="width:${pb}%"></i></div>
      <div class="st-legend"><span>Rojo ${pr}%</span><span>Verde ${pg}%</span><span>Negro ${pb}%</span></div>
      <div class="st-row"><b>Más salen</b>${chips(hot)}</div>
      <div class="st-row"><b>Menos salen</b>${chips(cold)}</div>`;
  }
  const rows = (board?.[boardTab] || [])
    .map((r, i) => `<li><span class="rk">${i + 1}</span><span class="bname">${esc(r.name)}</span><b>${r.v.toLocaleString('es-CL')}</b></li>`)
    .join('');
  $('board').innerHTML = rows || '<li class="muted">Sin datos todavía</li>';
  for (const b of $('boardTabs').children) b.classList.toggle('active', b.dataset.tab === boardTab);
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
chaos = new Chaos($('chaosLayer'), {
  send,
  serverNow,
  me: () => me,
  nameOf: (id) => state?.players.find((p) => p.id === id)?.name || '?',
  colorOf: hue,
  onEvent: chaosEvent,
});
chaos.setElephant($('croupier'));
chaos.restEl = $('croupier');
chaos.onHome = () => $('croupier').classList.remove('away');
window.__ruleta = { chaos }; // útil para depurar desde la consola
window.addEventListener('pointerdown', () => sound.unlock(), { capture: true });
requestAnimationFrame(frame);
start().catch((e) => {
  console.error(e);
  const msg = e?.message || (typeof e === 'object' ? JSON.stringify(e) : String(e));
  $('phase').textContent = `Error: ${msg}`.slice(0, 120);
});
