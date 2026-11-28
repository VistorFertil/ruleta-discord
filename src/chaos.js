// Modo caos en el cliente: bates, croupier sobre la rueda y efectos.
import { WHEEL } from '../shared/roulette.js';
import { ballRadius } from '../shared/chaos.js';

const TAU = Math.PI * 2;
const SEG = TAU / WHEEL.length;

export class Chaos {
  constructor(canvas, { send, serverNow, me, nameOf, colorOf, onEvent }) {
    this.canvas = canvas;
    this.send = send;
    this.serverNow = serverNow;
    this.me = me;
    this.nameOf = nameOf;
    this.colorOf = colorOf;
    this.onEvent = onEvent;
    this.frame = null;
    this.active = false;
    this.mine = null;          // posición local de mi bate
    this.mySwingAt = 0;
    this.lastSent = 0;
    this.shown = new Map();    // id -> posición suavizada de cada bate
    this.croupier = { x: 0, y: 0, pushAt: 0, blockAt: 0 };
    this.fx = [];              // efectos flotantes
    this.elephant = null;
    this.bindInput();
  }

  setElephant(svgEl) {
    const xml = new XMLSerializer().serializeToString(svgEl);
    const img = new Image();
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
    this.elephant = img;
  }

  start() {
    this.active = true;
    this.frame = null;
    this.shown.clear();
    this.fx = [];
    this.croupier = { x: 0, y: 0, pushAt: 0, blockAt: 0 };
    this.canvas.classList.add('chaos');
  }

  stop() {
    this.active = false;
    this.canvas.classList.remove('chaos');
  }

  onFrame(f) {
    if (!this.active) this.start();
    this.frame = { ...f, recv: this.serverNow() };
    for (const e of f.ev || []) this.handleEvent(e);
  }

  handleEvent(e) {
    const now = performance.now();
    if (e.type === 'hit') {
      this.fx.push({ kind: 'hit', x: e.x, y: e.y, t: now, text: pick(['¡PUM!', '¡TOMA!', '¡ZAS!', '¡CRACK!']) });
    } else if (e.type === 'bonk') {
      this.fx.push({ kind: 'bonk', x: e.x, y: e.y, t: now, text: '¡BONK!' });
    } else if (e.type === 'block') {
      this.croupier.blockAt = now;
      this.fx.push({ kind: 'block', x: e.x, y: e.y - 0.2, t: now, text: '¡Bloqueado!' });
    } else if (e.type === 'push') {
      this.croupier.pushAt = now;
      this.fx.push({ kind: 'push', x: e.x, y: e.y - 0.22, t: now, text: '¡FUERA!' });
    }
    this.onEvent?.(e);
  }

  // Pose de rueda y bola extrapolada desde el último frame del servidor
  pose(now) {
    const f = this.frame;
    if (!f) return null;
    const dt = Math.max(0, Math.min(0.25, (now - f.ts) / 1000));
    const rot = f.rot + f.rw * dt;
    const angle = f.locked ? rot + f.pocket * SEG : f.a + f.w * dt;
    return { rot, ball: { angle, radius: f.r } };
  }

  ballSpeed() {
    const f = this.frame;
    if (!f || f.locked) return 0;
    return Math.min(1, Math.abs(f.w - f.rw) / 10);
  }

  // ---------- Entrada ----------

  toNorm(e) {
    const rect = this.canvas.getBoundingClientRect();
    const half = rect.width / 2;
    const R = (half / 1.3) * (294 / 300); // mismo radio que drawWheel (la capa es 1.3x la rueda)
    return {
      x: (e.clientX - rect.left - half) / R,
      y: (e.clientY - rect.top - rect.height / 2) / R,
    };
  }

  bindInput() {
    const c = this.canvas;
    c.addEventListener('pointermove', (e) => {
      if (!this.active) return;
      this.mine = this.toNorm(e);
      const t = performance.now();
      if (t - this.lastSent > 50) {
        this.lastSent = t;
        this.send({ t: 'bat', x: +this.mine.x.toFixed(3), y: +this.mine.y.toFixed(3) });
      }
    });
    c.addEventListener('pointerdown', (e) => {
      if (!this.active) return;
      e.preventDefault();
      this.mine = this.toNorm(e);
      this.mySwingAt = performance.now();
      this.onEvent?.({ type: 'myswing' });
      this.send({ t: 'swing', x: +this.mine.x.toFixed(3), y: +this.mine.y.toFixed(3) });
    });
    c.addEventListener('pointerleave', () => { this.mine = null; });
  }

  myStun() {
    return !!this.frame?.bats.find((b) => b.id === this.me())?.stun;
  }

  // ---------- Dibujo ----------

  draw() {
    const ctx = this.ctx || (this.ctx = this.canvas.getContext('2d'));
    const S = ctx.canvas.width;
    ctx.clearRect(0, 0, S, S);
    if (!this.active || !this.frame) return;
    const c = S / 2;
    const R = (c / 1.3) * (294 / 300);
    const now = performance.now();
    const me = this.me();
    const f = this.frame;

    ctx.save();
    ctx.translate(c, c);

    // Croupier (suavizado hacia la posición del servidor)
    const cp = this.croupier;
    cp.x += (f.c[0] - cp.x) * 0.35;
    cp.y += (f.c[1] - cp.y) * 0.35;
    if (this.elephant?.complete) {
      const pushK = Math.max(0, 1 - (now - cp.pushAt) / 300);
      const size = R * 0.42 * (1 + 0.25 * pushK);
      const bob = Math.sin(now / 90) * R * 0.012;
      ctx.save();
      ctx.translate(cp.x * R, cp.y * R + bob);
      ctx.rotate(Math.sin(now / 160) * 0.12 + pushK * 0.4);
      ctx.shadowColor = 'rgba(0,0,0,.55)';
      ctx.shadowBlur = 12;
      ctx.drawImage(this.elephant, -size / 2, -size * 0.6, size, size);
      ctx.restore();
    }

    // Bates de los demás (suavizados) y el mío (local)
    for (const b of f.bats) {
      if (b.id === me) continue;
      let s = this.shown.get(b.id);
      if (!s) this.shown.set(b.id, (s = { x: b.x, y: b.y }));
      s.x += (b.x - s.x) * 0.4;
      s.y += (b.y - s.y) * 0.4;
      drawBat(ctx, R, s.x, s.y, { color: this.colorOf(b.id), name: this.nameOf(b.id), stun: b.stun, swing: b.sw, now });
    }
    const mineSrv = f.bats.find((b) => b.id === me);
    const stunned = !!mineSrv?.stun;
    const pos = stunned ? mineSrv : this.mine;
    if (pos && !f.locked) {
      const swing = now - this.mySwingAt < 180 ? (now - this.mySwingAt) / 180 : 0;
      drawBat(ctx, R, pos.x, pos.y, { color: this.colorOf(me), name: stunned ? '¡Aturdido!' : 'Tú', stun: stunned, swingT: swing, now, mine: true });
    }

    // Efectos flotantes
    this.fx = this.fx.filter((e) => now - e.t < 800);
    for (const e of this.fx) {
      const k = (now - e.t) / 800;
      const x = e.x * R, y = e.y * R - k * R * 0.12;
      if (e.kind === 'hit') {
        ctx.beginPath();
        ctx.arc(e.x * R, e.y * R, R * (0.05 + k * 0.12), 0, TAU);
        ctx.strokeStyle = `rgba(255,230,120,${1 - k})`;
        ctx.lineWidth = 4;
        ctx.stroke();
      }
      ctx.globalAlpha = 1 - k;
      ctx.font = `900 ${Math.round(R * (e.kind === 'push' ? 0.1 : 0.085))}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.lineWidth = 5;
      ctx.strokeStyle = '#1a0f05';
      ctx.strokeText(e.text, x, y);
      ctx.fillStyle = e.kind === 'push' ? '#ff6b6b' : e.kind === 'block' ? '#7fd3ff' : '#ffe48a';
      ctx.fillText(e.text, x, y);
      ctx.globalAlpha = 1;
    }

    ctx.restore();
  }
}

function drawBat(ctx, R, x, y, { color, name, stun, swing, swingT = 0, now, mine }) {
  const L = R * 0.36;
  // ángulo base: mango abajo a la derecha, barril en (x, y)
  let ang = -3 * Math.PI / 4;
  if (swingT) ang += -1.4 + swingT * 1.8;
  else if (swing) ang += -0.6;
  if (stun) ang += Math.sin(now / 60) * 0.5;
  ctx.save();
  ctx.translate(x * R, y * R);
  ctx.rotate(ang + Math.PI);
  ctx.globalAlpha = stun ? 0.55 : 1;
  // barril (en el origen) hacia el mango (a lo largo de +x tras la rotación)
  const g = ctx.createLinearGradient(0, -10, 0, 10);
  g.addColorStop(0, '#e9c48a');
  g.addColorStop(0.5, '#c58b45');
  g.addColorStop(1, '#8a5a24');
  ctx.beginPath();
  ctx.moveTo(-R * 0.03, -R * 0.045);
  ctx.quadraticCurveTo(-R * 0.06, 0, -R * 0.03, R * 0.045);
  ctx.lineTo(L, R * 0.014);
  ctx.lineTo(L, -R * 0.014);
  ctx.closePath();
  ctx.fillStyle = g;
  ctx.fill();
  ctx.strokeStyle = mine ? '#fff6d0' : 'rgba(0,0,0,.5)';
  ctx.lineWidth = mine ? 2 : 1;
  ctx.stroke();
  // cinta del mango con el color del jugador
  ctx.fillStyle = color;
  ctx.fillRect(L * 0.72, -R * 0.018, L * 0.26, R * 0.036);
  ctx.restore();

  // nombre
  ctx.save();
  ctx.font = `700 ${Math.round(R * 0.05)}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.lineWidth = 4;
  ctx.strokeStyle = 'rgba(0,0,0,.75)';
  const ny = y * R - R * 0.09;
  ctx.strokeText(name, x * R, ny);
  ctx.fillStyle = stun ? '#ff9b9b' : '#fff';
  ctx.fillText(name, x * R, ny);
  if (stun) {
    for (let i = 0; i < 3; i++) {
      const a = now / 200 + (i * TAU) / 3;
      ctx.fillStyle = '#ffe48a';
      ctx.fillText('✦', x * R + Math.cos(a) * R * 0.06, y * R - R * 0.03 + Math.sin(a) * R * 0.025);
    }
  }
  ctx.restore();
}

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
