// Modo caos en el cliente: bates con inercia, croupier sobre la rueda y efectos.
import { WHEEL } from '../shared/roulette.js';
import { CHAOS, GEO, BAT, stepBat } from '../shared/chaos.js';

const TAU = Math.PI * 2;
const SEG = TAU / WHEEL.length;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerpAngle = (a, b, k) => a + ((((b - a + Math.PI) % TAU) + TAU) % TAU - Math.PI) * k;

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
    this.cursor = null;        // objetivo del mango (coordenadas normalizadas)
    this.bat = null;           // mi bate, simulado localmente para que se sienta fluido
    this.lastSent = 0;
    this.lastDraw = 0;
    this.shown = new Map();    // id -> estado suavizado de cada jugador
    this.croupier = { x: 0, y: 0, pushAt: 0, throwAt: 0 };
    this.fx = [];              // efectos flotantes
    this.elephant = null;
    this.restEl = null;        // elefante del DOM (su sitio de croupier)
    this.walk0 = 0;            // inicio del paseo hacia la rueda
    this.ret = null;           // regreso a su sitio al terminar
    this.elPos = null;         // posición actual del elefante (normalizada)
    this.screen = null;        // posición del elefante en pantalla (para el globo de texto)
    this.onHome = null;
    this.bindInput();
  }

  setElephant(svgEl) {
    const xml = new XMLSerializer().serializeToString(svgEl);
    const img = new Image();
    img.onload = () => {
      // se rasteriza una sola vez: dibujar el SVG en cada cuadro es lento
      const c = document.createElement('canvas');
      c.width = c.height = 256;
      c.getContext('2d').drawImage(img, 0, 0, 256, 256);
      c.complete = true;
      this.elephant = c;
    };
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
  }

  start() {
    this.active = true;
    this.frame = null;
    this.shown.clear();
    this.fx = [];
    this.bat = null;
    this.croupier = { x: 0, y: 0, pushAt: 0, throwAt: 0 };
    this.walk0 = 0;
    this.ret = null;
    document.body.classList.add('chaos-on');
  }

  stop() {
    if (this.active && this.elPos && !this.ret) this.ret = { ...this.elPos, t0: performance.now() };
    this.active = false;
    document.body.classList.remove('chaos-on');
  }

  onFrame(f) {
    if (!this.active) this.start();
    if (!this.walk0) this.walk0 = f.hold ? performance.now() : 1;   // si entro tarde, ya está en la mesa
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
      this.fx.push({ kind: 'block', x: e.x, y: e.y - 0.2, t: now, text: '¡Bloqueado!' });
    } else if (e.type === 'push') {
      this.croupier.pushAt = now;
      this.fx.push({ kind: 'push', x: e.x, y: e.y - 0.22, t: now, text: '¡FUERA!' });
    } else if (e.type === 'respin') {
      this.croupier.respinAt = now;
      this.fx.push({ kind: 'push', x: this.croupier.x, y: this.croupier.y - 0.22, t: now, text: '¡A girar!' });
    } else if (e.type === 'ehit') {
      this.fx.push({ kind: 'push', x: e.x, y: e.y - 0.22, t: now, text: '¡AY!' });
    } else if (e.type === 'throw') {
      this.croupier.throwAt = now;
    }
    this.onEvent?.(e);
  }

  // Pose de rueda y bola extrapolada desde el último frame del servidor
  pose(now) {
    const f = this.frame;
    if (!f) return null;
    const dt = Math.max(0, Math.min(0.12, (now - f.ts) / 1000));
    const rot = f.rot + f.rw * dt;
    if (f.hold && this.elPos) {
      // la bola va en la trompa del elefante, hacia afuera de la rueda
      const r = Math.hypot(this.elPos.x, this.elPos.y) || 1;
      const bx = this.elPos.x + (this.elPos.x / r) * 0.17, by = this.elPos.y + (this.elPos.y / r) * 0.17;
      const inside = Math.hypot(bx, by) < 1.02;
      return { rot, ball: inside ? { x: bx, y: by, z: 0.2 } : null, speed: 0, rho: 0.9, hold: true };
    }
    if (f.locked) {
      const a = rot + f.pocket * SEG;
      return { rot, ball: { x: Math.sin(a) * GEO.seat, y: -Math.cos(a) * GEO.seat, z: 0 }, speed: 0, rho: GEO.seat };
    }
    let x = f.bx + f.bvx * dt, y = f.by + f.bvy * dt;
    const r = Math.hypot(x, y) || 1e-6;
    const rc = clamp(r, f.bz > 0.03 ? 0 : GEO.cone + 0.032, GEO.wall - 0.032);
    x *= rc / r; y *= rc / r;
    return { rot, ball: { x, y, z: f.hold ? f.bz : Math.max(0, f.bz) }, speed: Math.hypot(f.bvx, f.bvy), rho: rc, hold: f.hold };
  }

  ballSpeed() {
    const f = this.frame;
    if (!f || f.locked) return 0;
    return Math.min(1, Math.hypot(f.bvx, f.bvy) / 9);
  }

  // ---------- Entrada ----------

  // Geometría de la rueda en la pantalla (la capa cubre toda la ventana)
  geom() {
    const w = this.wheelEl || (this.wheelEl = document.getElementById('wheel'));
    const wr = w.getBoundingClientRect();
    const dpr = this.dpr || 1;
    return { cx: (wr.left + wr.width / 2) * dpr, cy: (wr.top + wr.height / 2) * dpr, R: (wr.width / 2) * (294 / 300) * dpr, dpr };
  }

  fit() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = Math.round(window.innerWidth * dpr), H = Math.round(window.innerHeight * dpr);
    this.dpr = dpr;
    if (this.canvas.width !== W || this.canvas.height !== H) { this.canvas.width = W; this.canvas.height = H; }
  }

  toNorm(e) {
    const g = this.geom();
    return { x: (e.clientX * g.dpr - g.cx) / g.R, y: (e.clientY * g.dpr - g.cy) / g.R };
  }

  bindInput() {
    const move = (e) => {
      if (!this.active) return;
      const p = this.toNorm(e);
      const r = Math.hypot(p.x, p.y);
      const k = r > BAT.reach ? BAT.reach / r : 1;
      this.cursor = { x: p.x * k, y: p.y * k };
      this.sendCursor();
    };
    window.addEventListener('pointermove', move, { passive: true });
    window.addEventListener('pointerdown', move, { passive: true });
  }

  sendCursor(force) {
    if (!this.cursor) return;
    const t = performance.now();
    if (!force && t - this.lastSent < 33) return;
    this.lastSent = t;
    this.send({ t: 'bat', x: +this.cursor.x.toFixed(3), y: +this.cursor.y.toFixed(3) });
  }

  myStun() {
    return !!this.frame?.bats.find((b) => b.id === this.me())?.stun;
  }

  // Mi bate: simulación local con la misma física que el servidor
  stepMine(dt, srv) {
    if (!this.cursor && !srv) return null;
    if (!this.bat) {
      const s = srv || { x: this.cursor.x, y: this.cursor.y, a: Math.PI / 2 };
      this.bat = { tx: s.x, ty: s.y, x: s.x, y: s.y, vx: 0, vy: 0, ang: s.a ?? 0, om: 0 };
    }
    const b = this.bat;
    if (srv?.stun) {
      // aturdido: manda el servidor
      b.x = srv.x; b.y = srv.y; b.ang = srv.a; b.vx = b.vy = b.om = 0;
      b.tx = srv.x; b.ty = srv.y;
      return b;
    }
    if (this.cursor) { b.tx = this.cursor.x; b.ty = this.cursor.y; }
    const n = Math.max(1, Math.ceil(dt / 0.008));
    for (let i = 0; i < n; i++) stepBat(b, dt / n, false);
    return b;
  }

  // Posición (normalizada) y tamaño del elefante del DOM: su sitio de croupier
  homeNorm(g) {
    if (!this.restEl) return null;
    const rc = this.restEl.getBoundingClientRect();
    if (!rc.width) return null;
    const Rpx = g.R / g.dpr;
    const size = rc.width / Rpx;
    const wx = g.cx / g.dpr, wy = g.cy / g.dpr;
    return {
      x: (rc.left + rc.width / 2 - wx) / Rpx,
      y: (rc.top + rc.height / 2 - wy) / Rpx + size * 0.1,
      size,
    };
  }

  toScreen(g, x, y, size) {
    return { x: (g.cx + x * g.R) / g.dpr, y: (g.cy + y * g.R) / g.dpr, size: size / g.dpr };
  }

  // Termina el paseo de vuelta a su sitio y entrega la escena al elefante del DOM
  drawReturn(ctx, g) {
    const R = g.R;
    const home = this.homeNorm(g);
    const k = clamp((performance.now() - this.ret.t0) / 900, 0, 1);
    if (!home || !this.elephant?.complete || k >= 1) {
      this.ret = null; this.elPos = null; this.screen = null;
      this.onHome?.();
      return;
    }
    const e = k * k * (3 - 2 * k);
    const x = this.ret.x + (home.x - this.ret.x) * e;
    const y = this.ret.y + (home.y - this.ret.y) * e;
    const size = (R * 0.42) + (home.size * R - R * 0.42) * e;
    const now = performance.now();
    ctx.save();
    ctx.translate(g.cx, g.cy);
    ctx.translate(x * R, y * R - Math.abs(Math.sin(now / 95)) * R * 0.05);
    ctx.rotate(Math.sin(now / 95) * 0.16);
    ctx.drawImage(this.elephant, -size / 2, -size * 0.6, size, size);
    ctx.restore();
    this.elPos = { x, y };
    this.screen = this.toScreen(g, x, y, size);
  }

  // ---------- Dibujo ----------

  draw() {
    const ctx = this.ctx || (this.ctx = this.canvas.getContext('2d'));
    this.fit();
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    const g = this.geom();
    if (!this.active && this.ret) { this.drawReturn(ctx, g); return; }
    if (!this.active || !this.frame) { this.screen = null; return; }
    const R = g.R;
    const now = performance.now();
    const dt = this.lastDraw ? Math.min(0.05, (now - this.lastDraw) / 1000) : 0.016;
    this.lastDraw = now;
    const me = this.me();
    const f = this.frame;

    // Mantiene viva mi posición en el servidor aunque el cursor esté quieto
    if (this.cursor && now - this.lastSent > 150) this.sendCursor(true);

    ctx.save();
    ctx.translate(g.cx, g.cy);

    // Croupier: sale de su sitio, camina a la rueda, la hace girar y lanza la bola
    const cp = this.croupier;
    const home = this.homeNorm(g);
    let wk = 1;
    if (this.walk0 > 1) wk = clamp((now - this.walk0) / CHAOS.walkMs, 0, 1);
    const ease = wk * wk * (3 - 2 * wk);
    if (wk >= 1 || !home) {
      cp.x += (f.c[0] - cp.x) * 0.35;
      cp.y += (f.c[1] - cp.y) * 0.35;
    }
    if (this.elephant?.complete) {
      const pushK = Math.max(0, 1 - (now - cp.pushAt) / 300);
      const throwK = Math.max(0, 1 - (now - cp.throwAt) / 350);
      const baseSize = R * 0.42;
      let size = baseSize * (1 + 0.25 * pushK + (f.hold ? 0.12 : 0.18 * throwK));
      let px = cp.x, py = cp.y, bob = Math.sin(now / 90) * R * 0.012;
      let tilt = f.hold ? -0.45 + Math.sin(now / 70) * 0.06 : Math.sin(now / 160) * 0.12 + pushK * 0.4 + throwK * 0.7;
      if (this.croupier.respinAt && now - this.croupier.respinAt < 1500 && !f.cs) {
        const sr = now - this.croupier.respinAt;
        if (sr > 500) { tilt = 0.25 + Math.sin(sr / 85) * 0.22; size *= 1.08; }
      }
      if (f.cs) tilt = Math.sin(now / 90) * 0.3;
      if (f.hold && home && wk < 1) {
        // caminando: va del sitio de croupier al borde de la rueda, saltando
        size = home.size + (baseSize / R - home.size) * ease;
        size *= R;
        px = home.x + (f.c[0] - home.x) * ease;
        py = home.y + (f.c[1] - home.y) * ease;
        bob = -Math.abs(Math.sin(now / 95)) * R * 0.05;
        tilt = Math.sin(now / 95) * 0.16;
        cp.x = px; cp.y = py;
      } else if (f.hold && this.walk0 > 1) {
        // junto a la rueda: la empuja con la trompa y luego se echa atrás para lanzar
        const since = now - this.walk0 - CHAOS.walkMs;
        if (since < CHAOS.pushMs) {
          tilt = 0.25 + Math.sin(since / 85) * 0.22;
          size *= 1.08;
        }
      }
      this.elPos = { x: px, y: py };
      this.screen = this.toScreen(g, px, py, size);
      ctx.save();
      ctx.translate(px * R, py * R + bob);
      ctx.rotate(tilt);
      ctx.drawImage(this.elephant, -size / 2, -size * 0.6, size, size);
      ctx.restore();
      if (f.cs) {
        ctx.save();
        ctx.font = `900 ${Math.round(R * 0.07)}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.fillStyle = '#ffe48a';
        for (let i = 0; i < 3; i++) {
          const a = now / 220 + (i * TAU) / 3;
          ctx.fillText('✦', px * R + Math.cos(a) * size * 0.28, py * R - size * 0.55 + Math.sin(a) * size * 0.08);
        }
        ctx.restore();
      }
    }

    // Jugadores: los demás suavizados, el mío simulado localmente
    for (const b of f.bats) {
      if (b.id === me) continue;
      let s = this.shown.get(b.id);
      if (!s) this.shown.set(b.id, (s = { x: b.x, y: b.y, a: b.a }));
      s.x += (b.x - s.x) * 0.45;
      s.y += (b.y - s.y) * 0.45;
      s.a = lerpAngle(s.a, b.a, 0.5);
      if (b.m === 'g') drawToken(ctx, R, s.x, s.y, { color: this.colorOf(b.id), name: this.nameOf(b.id), stun: b.stun, now });
      else drawBat(ctx, R, s.x, s.y, s.a, { color: this.colorOf(b.id), name: this.nameOf(b.id), stun: b.stun, now, lead: f.lt === b.id });
    }
    const mineSrv = f.bats.find((b) => b.id === me);
    if (mineSrv?.m === 'g') {
      // estoy en modo 3D en otra pestaña: me dibujo como ficha
      drawToken(ctx, R, mineSrv.x, mineSrv.y, { color: this.colorOf(me), name: 'Tú', stun: mineSrv.stun, now });
    } else {
      const mb = f.locked ? null : this.stepMine(dt, mineSrv);
      if (mb) {
        const stunned = !!mineSrv?.stun;
        if (this.cursor && !stunned) {
          ctx.beginPath();
          ctx.arc(this.cursor.x * R, this.cursor.y * R, R * 0.014, 0, TAU);
          ctx.strokeStyle = 'rgba(255,246,208,.6)';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
        drawBat(ctx, R, mb.x, mb.y, mb.ang, { color: this.colorOf(me), name: stunned ? '¡Aturdido!' : 'Tú', stun: stunned, now, mine: true, lead: f.lt === me });
      }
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

// Bate: del mango (x, y) hacia el barril en la dirección del ángulo
function drawBat(ctx, R, x, y, ang, { color, name, stun, now, mine, lead }) {
  const L = BAT.L * R;
  ctx.save();
  ctx.translate(x * R, y * R);
  ctx.rotate(ang);
  ctx.globalAlpha = stun ? 0.55 : 1;
  const g = ctx.createLinearGradient(0, -R * 0.03, 0, R * 0.03);
  g.addColorStop(0, '#e9c48a');
  g.addColorStop(0.5, '#c58b45');
  g.addColorStop(1, '#8a5a24');
  const w0 = R * 0.011, w1 = R * 0.034;
  ctx.beginPath();
  ctx.moveTo(0, -w0);
  ctx.lineTo(L * 0.8, -w1 * 0.8);
  ctx.quadraticCurveTo(L * 1.04, 0, L * 0.8, w1 * 0.8);
  ctx.lineTo(0, w0);
  ctx.closePath();
  // el último que tocó la bola brilla en dorado
  if (lead) { ctx.shadowColor = '#ffd84a'; ctx.shadowBlur = R * 0.06; }
  ctx.fillStyle = g;
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = mine ? '#fff6d0' : 'rgba(0,0,0,.5)';
  ctx.lineWidth = mine ? 2 : 1;
  ctx.stroke();
  // cinta del mango con el color del jugador
  ctx.fillStyle = color;
  ctx.fillRect(0, -w0 * 1.5, L * 0.22, w0 * 3);
  ctx.beginPath();
  ctx.arc(0, 0, w0 * 1.7, 0, TAU);
  ctx.fill();
  ctx.restore();
  label(ctx, R, x, y, name, stun, now);
}

// Jugador en modo 3D visto desde 2D
function drawToken(ctx, R, x, y, { color, name, stun, now }) {
  ctx.save();
  ctx.globalAlpha = stun ? 0.55 : 1;
  ctx.beginPath();
  ctx.arc(x * R, y * R, R * 0.03, 0, TAU);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = '#fff6d0';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
  label(ctx, R, x, y, `${name} · 3D`, stun, now);
}

function label(ctx, R, x, y, name, stun, now) {
  ctx.save();
  ctx.font = `700 ${Math.round(R * 0.05)}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.lineWidth = 4;
  ctx.strokeStyle = 'rgba(0,0,0,.75)';
  const ny = y * R - R * 0.07;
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
