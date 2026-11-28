// Simulación del giro con bates: la bola tiene física real en el servidor
// y el número ganador es el bolsillo donde termina cayendo.
import { WHEEL } from '../shared/roulette.js';
import { CHAOS, ballRadius, S3D, EYE3D, ballHeight3D, SHOT } from '../shared/chaos.js';

const TAU = Math.PI * 2;
const SEG = TAU / WHEEL.length;
const mod = (a, m) => ((a % m) + m) % m;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const dist = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by);

export class Spin {
  constructor(now, wheelRot) {
    this.t0 = now;
    this.rot = wheelRot;          // rotación de la rueda (rad)
    this.rw = -1.1;               // velocidad de la rueda (gira al revés que la bola)
    this.a = Math.random() * TAU; // ángulo de la bola en pantalla
    this.w = 8.5 + Math.random() * 1.5;
    this.r = 1;
    this.locked = false;
    this.pocket = null;           // índice en WHEEL
    this.lockedAt = 0;
    this.bats = new Map();        // id -> { x, y, stunUntil, lastSwing, seen }
    this.c = { x: 0, y: 0, cool: 0 };
    this.events = [];
  }

  get result() {
    return this.locked ? WHEEL[this.pocket] : null;
  }

  ball() {
    const R = ballRadius(this.r);
    return [Math.sin(this.a) * R, -Math.cos(this.a) * R];
  }

  step(dt, now) {
    this.rw *= Math.exp(-0.08 * dt);
    this.rot += this.rw * dt;
    if (this.locked) {
      this.a = this.rot + this.pocket * SEG;
    } else {
      const elapsed = now - this.t0;
      const k = elapsed > 12000 ? 1.4 : 0.22; // si se alarga mucho, frena fuerte
      this.w *= Math.exp(-k * dt);
      this.a += this.w * dt;
      if (Math.abs(this.w) < 2.4 || elapsed > 14000) this.r = Math.max(0, this.r - 1.3 * dt);
      if (this.r === 0 || elapsed > CHAOS.maxSpin) this.lock(now);
    }
    this.moveCroupier(dt, now);
  }

  lock(now) {
    this.pocket = Math.round(mod(this.a - this.rot, TAU) / SEG) % WHEEL.length;
    this.r = 0;
    this.locked = true;
    this.lockedAt = now;
    this.events.push({ type: 'lock', n: WHEEL[this.pocket] });
  }

  done(now) {
    return this.locked && now - this.lockedAt > 1500;
  }

  getBat(id, now) {
    let b = this.bats.get(id);
    if (!b) this.bats.set(id, (b = { x: 0, y: 1.2, stunUntil: 0, lastSwing: 0, seen: now }));
    return b;
  }

  moveBat(id, x, y, now) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const b = this.getBat(id, now);
    b.seen = now;
    if (b.stunUntil > now) return; // aturdido: el bate sigue donde salió volando
    b.x = clamp(x, -1.15, 1.15);
    b.y = clamp(y, -1.15, 1.15);
  }

  swing(id, x, y, now) {
    if (this.locked) return;
    this.moveBat(id, x, y, now);
    const b = this.getBat(id, now);
    if (b.stunUntil > now || now - b.lastSwing < CHAOS.swingCooldown) return;
    b.lastSwing = now;
    this.events.push({ type: 'swing', by: id });

    // El croupier bloquea golpes cerca de él
    if (dist(b.x, b.y, this.c.x, this.c.y) < CHAOS.croupierBlock) {
      this.events.push({ type: 'block', by: id, x: this.c.x, y: this.c.y });
      return;
    }

    // Golpear el bate de otro jugador
    for (const [oid, o] of this.bats) {
      if (oid === id || o.stunUntil > now || now - o.seen > 1500) continue;
      if (dist(b.x, b.y, o.x, o.y) < CHAOS.bonkRadius) {
        o.stunUntil = now + CHAOS.stunHit;
        this.knock(o, b.x, b.y, 0.35);
        this.events.push({ type: 'bonk', by: id, who: oid, x: o.x, y: o.y });
      }
    }

    // Golpear la bola
    const [bx, by] = this.ball();
    if (dist(b.x, b.y, bx, by) < CHAOS.hitRadius) {
      const tx = Math.cos(this.a), ty = Math.sin(this.a); // tangente en el sentido de giro
      const push = (bx - b.x) * tx + (by - b.y) * ty;
      const dir = Math.abs(push) < 0.02 ? (Math.random() < 0.5 ? -1 : 1) : Math.sign(push);
      const mag = 2.6 + Math.random() * 2.4;
      this.w = clamp(this.w + dir * mag, -14, 14);
      this.r = 1; // vuelve a la pista
      this.events.push({ type: 'hit', by: id, x: bx, y: by, dir });
    }
  }

  // Modo 3D: disparo desde la posición del jugador en la dirección (dx, dy, dz).
  // El servidor decide qué tocó primero: el croupier, la bola u otro jugador.
  shoot(id, dir, now) {
    if (this.locked) return;
    const b = this.getBat(id, now);
    if (b.stunUntil > now || now - b.lastSwing < SHOT.cooldown) return;
    let [dx, dy, dz] = (dir || []).map(Number);
    const len = Math.hypot(dx, dy, dz);
    if (!len || !Number.isFinite(len)) return;
    dx /= len; dy /= len; dz /= len;
    b.lastSwing = now;
    b.seen = now;
    const O = [b.x * S3D, EYE3D, b.y * S3D];
    const D = [dx, dy, dz];

    let best = { t: SHOT.range, kind: null };
    const test = (C, r, kind, extra) => {
      const t = raySphere(O, D, C, r);
      if (t !== null && t < best.t) best = { t, kind, ...extra };
    };
    test([this.c.x * S3D, SHOT.croupierHeight, this.c.y * S3D], SHOT.croupierRadius, 'croupier');
    const [bx, by] = this.ball();
    test([bx * S3D, ballHeight3D(this.r), by * S3D], SHOT.ballRadius, 'ball');
    for (const [oid, o] of this.bats) {
      if (oid === id || o.stunUntil > now || now - o.seen > 1500) continue;
      test([o.x * S3D, SHOT.playerHeight, o.y * S3D], SHOT.playerRadius, 'player', { oid, o });
    }

    const hit = [O[0] + D[0] * best.t, O[1] + D[1] * best.t, O[2] + D[2] * best.t].map((v) => +v.toFixed(2));
    this.events.push({ type: 'shot', by: id, o: O.map((v) => +v.toFixed(2)), p: hit, k: best.kind });

    if (best.kind === 'croupier') {
      this.events.push({ type: 'block', by: id, x: this.c.x, y: this.c.y });
    } else if (best.kind === 'ball') {
      const tx = Math.cos(this.a), ty = Math.sin(this.a);
      const push = dx * tx + dz * ty;
      const d = Math.abs(push) < 0.05 ? (Math.random() < 0.5 ? -1 : 1) : Math.sign(push);
      this.w = clamp(this.w + d * (2.6 + Math.random() * 2.4), -14, 14);
      this.r = 1;
      this.events.push({ type: 'hit', by: id, x: bx, y: by, dir: d });
    } else if (best.kind === 'player') {
      best.o.stunUntil = now + CHAOS.stunHit;
      this.knock(best.o, b.x, b.y, 0.25);
      this.events.push({ type: 'bonk', by: id, who: best.oid, x: best.o.x, y: best.o.y });
    }
  }

  // Manda un bate a volar alejándolo del punto (fx, fy)
  knock(b, fx, fy, amount) {
    let dx = b.x - fx, dy = b.y - fy;
    const d = Math.hypot(dx, dy) || 1;
    dx /= d; dy /= d;
    b.x = clamp(b.x + dx * amount, -1.15, 1.15);
    b.y = clamp(b.y + dy * amount, -1.15, 1.15);
  }

  moveCroupier(dt, now) {
    const [bx, by] = this.ball();
    let target = null, best = Infinity, active = 0;
    for (const [id, b] of this.bats) {
      if (b.stunUntil > now || now - b.seen > 1500) continue;
      active++;
      const d = dist(b.x, b.y, bx, by);
      if (d < 0.55 && d < best) { best = d; target = { id, b }; }
    }
    const tx = target ? target.b.x : 0;
    const ty = target ? target.b.y : 0;
    const speed = Math.min(2.2, 1.4 + 0.1 * active);
    const dx = tx - this.c.x, dy = ty - this.c.y;
    const d = Math.hypot(dx, dy);
    if (d > 0.001) {
      const s = Math.min(d, speed * dt);
      this.c.x += (dx / d) * s;
      this.c.y += (dy / d) * s;
    }
    if (target && d < CHAOS.croupierReach && now > this.c.cool) {
      target.b.stunUntil = now + CHAOS.stunPush;
      this.knock(target.b, this.c.x, this.c.y, 0.55);
      this.c.cool = now + 700;
      this.events.push({ type: 'push', who: target.id, x: this.c.x, y: this.c.y });
    }
  }

  frame(now, drain = true) {
    const f = {
      t: 'spin',
      ts: now,
      a: +this.a.toFixed(4),
      w: +this.w.toFixed(3),
      r: +this.r.toFixed(3),
      rot: +this.rot.toFixed(4),
      rw: +this.rw.toFixed(3),
      locked: this.locked,
      pocket: this.pocket,
      c: [+this.c.x.toFixed(3), +this.c.y.toFixed(3)],
      bats: [...this.bats].filter(([, b]) => now - b.seen < 3000).map(([id, b]) => ({
        id, x: +b.x.toFixed(3), y: +b.y.toFixed(3), stun: b.stunUntil > now, sw: now - b.lastSwing < 200,
      })),
      ev: drain ? this.events.splice(0) : [],
    };
    return f;
  }
}

// Distancia a lo largo del rayo hasta la esfera, o null si no la toca
function raySphere(O, D, C, r) {
  const L = [C[0] - O[0], C[1] - O[1], C[2] - O[2]];
  const tca = L[0] * D[0] + L[1] * D[1] + L[2] * D[2];
  const d2 = L[0] * L[0] + L[1] * L[1] + L[2] * L[2] - tca * tca;
  if (d2 > r * r) return null;
  const thc = Math.sqrt(r * r - d2);
  let t = tca - thc;
  if (t < 0) t = tca + thc;
  return t < 0 ? null : t;
}
