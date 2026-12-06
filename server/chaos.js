// Simulación del giro: la bola tiene física real (pendiente de la pista, pared, deflectores
// metálicos, divisores de bolsillos, rebotes) y el número ganador es el bolsillo donde se asienta.
// Los jugadores la golpean con bates (2D) o disparos (3D); el croupier la lanza y la defiende.
import { WHEEL } from '../shared/roulette.js';
import { CHAOS, GEO, BALL_R, BAT, stepBat, diamondPsi, S3D, EYE3D, ballHeight3D, SHOT } from '../shared/chaos.js';

const TAU = Math.PI * 2;
const SEG = TAU / WHEEL.length;
const mod = (a, m) => ((a % m) + m) % m;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const dist = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by);

const G_SLOPE = 5.5;      // aceleración hacia adentro en la pista inclinada
const TRACK_DRAG = 0.23;  // roce de la bola rodando sobre la pista
const WHEEL_DRAG = 2.6;   // roce con la rueda (la arrastra hacia su velocidad)
const POCKET_K = 9;      // fuerza que mete la bola en los bolsillos
const RADIAL_K = 45, RADIAL_C = 7;
const GRAV = 2.0;         // gravedad vertical (unidades normalizadas)
const MAX_SPEED = 12;
const WALL_R = GEO.wall - BALL_R;
const CONE_R = GEO.cone + BALL_R;
const HOLD_RHO = 0.7;     // el croupier espera el lanzamiento aquí
const HOLD_Z = 0.2;       // altura de la bola en su trompa

export class Spin {
  constructor(now, wheelRot) {
    this.t0 = now;
    this.rot = wheelRot;          // rotación de la rueda (rad)
    this.rw = 0;                  // la rueda parte quieta: la pone en marcha el croupier
    this.rwTarget = -1.7;         // velocidad final (gira al revés que la bola)
    const a0 = Math.random() * TAU;
    this.a0 = a0;
    this.hold = true;             // el croupier sostiene la bola
    this.releaseAt = now + CHAOS.hold;
    this.releasedAt = 0;
    this.enterAt = 0;
    this.respin = null;           // el elefante vuelve a girar la rueda si se frena
    this.lt = null;               // último jugador que tocó la bola (null = el elefante)
    this.force = null;            // truco: bolsillo donde debe terminar (null = libre)
    this.slide = null;
    this.steer = 0;               // ajuste de velocidad de la rueda por el truco (rad/s)
    this.c = { x: Math.sin(a0) * HOLD_RHO, y: -Math.cos(a0) * HOLD_RHO, cool: 0, stunUntil: 0 };
    this.freeUntil = 0;           // tras un golpe la bola rueda libre un rato
    this.ball = { x: Math.sin(a0) * 0.88, y: -Math.cos(a0) * 0.88, vx: 0, vy: 0, z: HOLD_Z, vz: 0 };
    this.locked = false;
    this.pocket = null;           // índice en WHEEL
    this.lockedAt = 0;
    this.still = 0;
    this.lastFret = null;
    this.bats = new Map();        // id -> jugador (bate 'b' o pistola 'g')
    this.events = [];
    this.evCool = {};
    this.now = now;
  }

  get result() {
    return this.locked ? WHEEL[this.pocket] : null;
  }

  // Cantidad limitada de eventos por tipo para no inundar los frames
  emit(ev, key, gap, now) {
    if (key) {
      if (now - (this.evCool[key] || 0) < gap) return;
      this.evCool[key] = now;
    }
    this.events.push(ev);
  }

  step(dt, now) {
    this.now = now;
    const n = Math.max(1, Math.ceil(dt / 0.008));
    const h = dt / n;
    for (let i = 0; i < n; i++) this.sub(h, now);
    if (!this.hold) this.moveCroupier(dt, now);
  }

  sub(h, now) {
    if (this.hold) {
      // el croupier empuja la rueda: acelera suavemente tras llegar
      const k = Math.max(0, Math.min(1, (now - this.t0 - CHAOS.walkMs) / CHAOS.pushMs));
      this.rw = this.rwTarget * k * k * (3 - 2 * k);
    } else if (this.locked) this.rw *= Math.exp(-0.08 * h);
    else if (this.respin) {
      // el elefante llega a la rueda (0.5 s) y la empuja de nuevo
      const k = Math.max(0, Math.min(1, (now - this.respin.t0 - 500) / 900));
      this.rw = this.respin.from + (this.rwTarget - this.respin.from) * k * k * (3 - 2 * k);
      if (now - this.respin.t0 > 1500) this.respin = null;
    } else {
      this.rw *= Math.exp(-0.05 * h);
      if (Math.abs(this.rw) < 0.35 && now - this.releasedAt > 3000) {
        this.respin = { t0: now, from: this.rw };
        this.events.push({ type: 'respin' });
      }
    }
    this.rot += this.rw * h;
    for (const b of this.bats.values()) this.stepPlayer(b, h, now);
    const B = this.ball;
    if (this.locked) {
      const a = this.rot + this.pocket * SEG;
      B.x = Math.sin(a) * GEO.seat; B.y = -Math.cos(a) * GEO.seat;
      B.vx = -this.rw * B.y; B.vy = this.rw * B.x; B.z = 0; B.vz = 0;
      return;
    }
    if (this.hold) {
      if (now >= this.releaseAt) this.release(now);
      return;
    }
    if (this.slide) return this.slideStep(now);
    this.batHits(now);
    this.stepBall(h, now);
    // truco: cuando la bola ya anda entre los bolsillos, la rueda acelera o frena apenas
    // para dejar el bolsillo forzado bajo la bola (hasta ±1.2 rad/s)
    const Bf = this.ball;
    const we = this.rw - this.steer;
    const loose = Bf.z > 0.004 || Math.hypot(Bf.vx + we * Bf.y, Bf.vy - we * Bf.x) > 0.6;
    this.steer = 0;
    if (this.force != null && loose && Math.hypot(Bf.x, Bf.y) < 0.9) {
      const a = Math.atan2(this.ball.x, -this.ball.y);
      const d = mod(this.force * SEG - mod(a - this.rot, TAU) + Math.PI, TAU) - Math.PI;
      this.steer = Math.max(-1.2, Math.min(1.2, d * 3));
      this.rot -= this.steer * h;
    }
    this.ballElephant(now);
    this.batBat(now);
  }

  // El croupier lanza la bola a lo largo de la pista
  release(now) {
    const B = this.ball;
    const w = 8.5 + Math.random() * 1.5;
    const a = this.a0;
    const rho = 0.9;
    B.x = Math.sin(a) * rho; B.y = -Math.cos(a) * rho;
    B.vx = Math.cos(a) * w * rho; B.vy = Math.sin(a) * w * rho;
    B.z = HOLD_Z; B.vz = 0.5;
    this.hold = false;
    this.releasedAt = now;
    this.events.push({ type: 'throw', x: +B.x.toFixed(3), y: +B.y.toFixed(3) });
  }

  stepBall(h, now) {
    const B = this.ball;
    const elapsed = now - this.t0;
    const air = B.z > 0.006 || B.vz > 0.06;
    if (!air) { B.z = 0; B.vz = 0; }
    let rho = Math.hypot(B.x, B.y) || 1e-6;
    let nx = B.x / rho, ny = B.y / rho;
    const wvx = -this.rw * B.y, wvy = this.rw * B.x;       // velocidad de la rueda bajo la bola

    if (!air) {
      // s = 1 en la pista inclinada, 0 sobre los bolsillos
      const s = clamp((rho - 0.8) / 0.04, 0, 1);
      let ax = 0, ay = 0;
      // pista: pendiente hacia adentro y roce con el suelo fijo
      const drag = elapsed > 12000 ? 1.4 : TRACK_DRAG;
      ax += s * (-G_SLOPE * nx - drag * B.vx);
      ay += s * (-G_SLOPE * ny - drag * B.vy);
      // rueda: roce hacia su velocidad, pozos de los bolsillos y resorte radial
      const fr0 = clamp((this.freeUntil - now) / 1600, 0, 1);
      const w = (1 - s) * (1 - 0.85 * fr0);
      if (w > 0) {
        // al caer a los bolsillos la bola rebota libre un rato; si tarda demasiado, la rueda la va arrastrando
        if (!this.enterAt) this.enterAt = now;
        const since = now - this.enterAt;
        const wd = WHEEL_DRAG * (since < 4500 ? 0.3 : since < 8000 ? 1 : since < 14000 ? 3 : 5);   // con el tiempo la rueda termina arrastrando a la bola
        ax += w * -wd * (B.vx - wvx);
        ay += w * -wd * (B.vy - wvy);
        const a = Math.atan2(B.x, -B.y);
        const fr = (a - this.rot) / SEG;
        const off = fr - Math.round(fr);
        const ft = -POCKET_K * Math.sin(TAU * off);
        ax += w * ft * Math.cos(a); ay += w * ft * Math.sin(a);
        const vr = B.vx * nx + B.vy * ny;
        const fr2 = -RADIAL_K * (rho - GEO.seat) - RADIAL_C * vr;
        ax += w * fr2 * nx; ay += w * fr2 * ny;
      }
      B.vx += ax * h; B.vy += ay * h;
    }

    const prevA = Math.atan2(B.x, -B.y);
    if (rho > 0.86) this.enterAt = 0;
    B.x += B.vx * h; B.y += B.vy * h;

    // vertical: hops sobre divisores y deflectores
    if (air) {
      B.vz -= GRAV * h;
      B.z += B.vz * h;
      if (B.z <= 0) {
        B.z = 0;
        if (B.vz < -0.08) {
          this.emit({ type: 'bounce', s: +Math.min(1, -B.vz / 0.6).toFixed(2), x: +B.x.toFixed(3), y: +B.y.toFixed(3) }, 'bounce', 120, now);
          B.vz = -B.vz * 0.55;
        } else B.vz = 0;
      }
    }

    rho = Math.hypot(B.x, B.y) || 1e-6;
    nx = B.x / rho; ny = B.y / rho;


    // los deflectores metálicos son solo decoración: la bola pasa por encima sin chocar

    // divisores entre bolsillos
    if (!air || B.z < 0.03) {
      if (rho < 0.82 && rho > GEO.cone) {
        const a = Math.atan2(B.x, -B.y);
        const f0 = (prevA - this.rot) / SEG, f1 = (a - this.rot) / SEG;
        const c0 = Math.floor(f0 + 0.5), c1 = Math.floor(f1 + 0.5);
        if (c0 !== c1 && Math.abs(f1 - f0) < 0.9) {
          const tx = Math.cos(a), ty = Math.sin(a);
          const vrt = (B.vx - -this.rw * B.y) * tx + (B.vy - this.rw * B.x) * ty;
          const av = Math.abs(vrt);
          if (av > 0.6) {
            this.emit({ type: 'fret', s: +Math.min(1, av / 6).toFixed(2) }, 'fret', 60, now);
            if (av > 0.7 && B.z < 0.02) {
              // rebota contra el divisor
              B.vx -= 1.7 * vrt * tx; B.vy -= 1.7 * vrt * ty;
              B.vz = Math.max(B.vz, 0.3);
              const ex = (f1 > f0 ? -1 : 1) * 0.004;
              B.x += tx * ex; B.y += ty * ex;
            } else {
              B.vx -= 0.18 * vrt * tx; B.vy -= 0.18 * vrt * ty;
              if (av > 1.2) B.vz = Math.max(B.vz, Math.min(0.2, 0.05 * av));
            }
          }
        }
      }
    }

    // pared exterior y cono central (después de los obstáculos)
    rho = Math.hypot(B.x, B.y) || 1e-6;
    nx = B.x / rho; ny = B.y / rho;
    // pared exterior
    if (rho > WALL_R) {
      B.x = nx * WALL_R; B.y = ny * WALL_R;
      const vr = B.vx * nx + B.vy * ny;
      if (vr > 0) {
        const speed = Math.hypot(B.vx, B.vy);
        if (vr < 0.25 * speed) {
          // roce con la pared: se queda en la pista y conserva su rapidez
          const tx = B.vx - vr * nx, ty = B.vy - vr * ny;
          const tl = Math.hypot(tx, ty) || 1;
          B.vx = (tx / tl) * speed; B.vy = (ty / tl) * speed;
        } else { B.vx -= 1.3 * vr * nx; B.vy -= 1.3 * vr * ny; }
      }
    }
    // cono central
    if (rho < CONE_R && B.z < 0.06) {
      B.x = nx * CONE_R; B.y = ny * CONE_R;
      const vr = B.vx * nx + B.vy * ny;
      if (vr < 0) { B.vx -= 1.4 * vr * nx; B.vy -= 1.4 * vr * ny; }
    }

    const sp = Math.hypot(B.vx, B.vy);
    if (sp > MAX_SPEED) { B.vx *= MAX_SPEED / sp; B.vy *= MAX_SPEED / sp; }

    // ¿se asentó en un bolsillo?
    rho = Math.hypot(B.x, B.y);
    const wEff = this.rw - this.steer;
    const rvx = B.vx - -wEff * B.y, rvy = B.vy - wEff * B.x;
    if (rho < 0.78 && rho > GEO.cone && B.z < 0.004 && Math.hypot(rvx, rvy) < 0.4) this.still += h;
    else this.still = 0;
    if (this.still > 0.45 || elapsed > CHAOS.maxSpin) {
      if (this.force != null && !this.nudge(now)) return;
      this.lock(now);
    }
  }

  // Truco: si se asienta en otro bolsillo, la bola se suelta y salta casilla por casilla hasta el forzado
  nudge(now) {
    const B = this.ball;
    const a = Math.atan2(B.x, -B.y);
    const rel = mod(a - this.rot, TAU);
    const d = mod(this.force * SEG - rel + Math.PI, TAU) - Math.PI;
    if (Math.abs(d) < SEG * 0.45) return true;
    this.slide = { t0: now, rel, d, rho: Math.hypot(B.x, B.y), T: 500 + (220 * Math.abs(d)) / SEG };
    return false;
  }

  slideStep(now) {
    const S = this.slide, B = this.ball;
    const u = Math.min(1, (now - S.t0) / S.T);
    const e = u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) * (1 - u);
    const k = Math.max(1, Math.round(Math.abs(S.d) / SEG));
    const a = this.rot + S.rel + S.d * e;
    const rho = S.rho + (GEO.seat - S.rho) * u;
    const w = this.rw + (S.d * 4 * Math.min(u, 1 - u)) / (S.T / 1000);
    B.x = Math.sin(a) * rho; B.y = -Math.cos(a) * rho;
    B.vx = Math.cos(a) * w * rho; B.vy = Math.sin(a) * w * rho;
    B.z = 0.03 * Math.abs(Math.sin(Math.PI * k * e)) * (1 - u * 0.5); B.vz = 0;
    if (u >= 1) { this.slide = null; this.lock(now); }
  }

  lock(now) {
    const B = this.ball;
    const a = Math.atan2(B.x, -B.y);
    this.pocket = Math.round(mod(a - this.rot, TAU) / SEG) % WHEEL.length;
    this.locked = true;
    this.lockedAt = now;
    this.events.push({ type: 'lock', n: WHEEL[this.pocket] });
  }

  done(now) {
    return this.locked && now - this.lockedAt > 1500;
  }

  // ---------- Jugadores ----------

  getBat(id, now, mode = 'b') {
    let b = this.bats.get(id);
    if (!b) {
      // aparece en el borde, mirando hacia adentro
      const a = Math.random() * TAU;
      const x = Math.sin(a) * 1.0, y = -Math.cos(a) * 1.0;
      b = { id, m: mode, tx: x, ty: y, x, y, vx: 0, vy: 0, ang: a + Math.PI * 0.5, om: 0, stunUntil: 0, lastShot: 0, lastHit: 0, bonkAt: 0, seen: now };
      this.bats.set(id, b);
    }
    return b;
  }

  // Bate (2D): el cursor es el objetivo del mango
  moveBat(id, x, y, now) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const b = this.getBat(id, now, 'b');
    b.m = 'b';
    b.seen = now;
    const r = Math.hypot(x, y);
    const k = r > BAT.reach ? BAT.reach / r : 1;
    b.tx = x * k; b.ty = y * k;
  }

  // Jugador 3D: posición en el mundo (el cliente ya la convierte desde la rueda)
  setPos(id, x, y, now) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const b = this.getBat(id, now, 'g');
    b.m = 'g';
    b.seen = now;
    if (b.stunUntil > now) return;
    const r = Math.hypot(x, y);
    const k = r > BAT.reach ? BAT.reach / r : 1;
    b.x = b.tx = x * k; b.y = b.ty = y * k;
  }

  stepPlayer(b, h, now) {
    if (b.m === 'g') return;
    stepBat(b, h, b.stunUntil > now);
  }

  active(b, now) {
    return b.stunUntil <= now && now - b.seen < 2500;
  }

  // Colisiones bate-bola
  batHits(now) {
    const B = this.ball;
    const pb = this.bprev || { x: B.x, y: B.y };
    for (const b of this.bats.values()) {
      if (b.m !== 'b' || !this.active(b, now)) continue;
      const pp = b.pp || { x: b.x, y: b.y, ang: b.ang };
      b.pp = { x: b.x, y: b.y, ang: b.ang };
      // barrido: se revisa todo el trayecto del cuadro, no solo el punto final (si no, la bola "atraviesa" el bate)
      const R = BALL_R + BAT.r + 0.015;
      const dA = Math.atan2(Math.sin(b.ang - pp.ang), Math.cos(b.ang - pp.ang));
      let hit = null;
      for (const f of [0.2, 0.4, 0.6, 0.8, 1]) {
        const bx = pp.x + (b.x - pp.x) * f, by = pp.y + (b.y - pp.y) * f, an = pp.ang + dA * f;
        const qx = pb.x + (B.x - pb.x) * f, qy = pb.y + (B.y - pb.y) * f;
        const dx = Math.cos(an), dy = Math.sin(an);
        const s = clamp(((qx - bx) * dx + (qy - by) * dy) / BAT.L, 0, 1);
        const px = bx + dx * s * BAT.L, py = by + dy * s * BAT.L;
        const d = dist(qx, qy, px, py);
        if (d < R) { hit = { px, py, d, s, dx, dy, qx, qy }; break; }
      }
      if (!hit) continue;
      const { px, py, d, s, dx, dy } = hit;
      let nx, ny;
      if (d > 1e-6) { nx = (hit.qx - px) / d; ny = (hit.qy - py) / d; } else { nx = -dy; ny = dx; }
      const vpx = b.vx - b.om * dy * s * BAT.L, vpy = b.vy + b.om * dx * s * BAT.L;
      const un = (B.vx - vpx) * nx + (B.vy - vpy) * ny;
      B.x = px + nx * R; B.y = py + ny * R;
      if (un < 0) {
        const j = -(1 + 0.9) * un * 1.08;
        if (j > 0.3) this.lt = b.id;
        B.vx += j * nx; B.vy += j * ny;
        // sigue el barrido del bate: la bola sale hacia donde lo llevaba
        B.vx += 0.5 * vpx; B.vy += 0.5 * vpy;
        B.vz = Math.max(B.vz, Math.min(0.85, 0.09 * j));
        this.freeUntil = now + 1600;
        if (j > 0.7 && now - b.lastHit > 150) {
          b.lastHit = now;
          this.events.push({ type: 'hit', by: b.id, x: +B.x.toFixed(3), y: +B.y.toFixed(3), f: +Math.min(1, j / 8).toFixed(2) });
        }
      }
    }
    this.bprev = { x: B.x, y: B.y };
  }

  // Colisiones bate-bate
  batBat(now) {
    const list = [...this.bats.values()].filter((b) => b.m === 'b' && this.active(b, now));
    for (let i = 0; i < list.length; i++) {
      for (let k = i + 1; k < list.length; k++) {
        const A = list[i], C = list[k];
        if (dist(A.x, A.y, C.x, C.y) > BAT.L * 2 + 0.1) continue;
        let best = null;
        for (let p = 0; p <= 4; p++) {
          for (let q = 0; q <= 4; q++) {
            const sa = p / 4, sc = q / 4;
            const ax = A.x + Math.cos(A.ang) * sa * BAT.L, ay = A.y + Math.sin(A.ang) * sa * BAT.L;
            const cx = C.x + Math.cos(C.ang) * sc * BAT.L, cy = C.y + Math.sin(C.ang) * sc * BAT.L;
            const d = dist(ax, ay, cx, cy);
            if (!best || d < best.d) best = { d, sa, sc, ax, ay, cx, cy };
          }
        }
        if (!best || best.d >= BAT.r * 2 || best.d < 1e-6) continue;
        const nx = (best.cx - best.ax) / best.d, ny = (best.cy - best.ay) / best.d;
        const vA = [A.vx - A.om * Math.sin(A.ang) * best.sa * BAT.L, A.vy + A.om * Math.cos(A.ang) * best.sa * BAT.L];
        const vC = [C.vx - C.om * Math.sin(C.ang) * best.sc * BAT.L, C.vy + C.om * Math.cos(C.ang) * best.sc * BAT.L];
        const un = (vC[0] - vA[0]) * nx + (vC[1] - vA[1]) * ny;
        if (un >= 0) continue;
        const j = (-(1 + 0.7) * un) / 2;
        A.vx -= 0.5 * j * nx; A.vy -= 0.5 * j * ny;
        C.vx += 0.5 * j * nx; C.vy += 0.5 * j * ny;
        const nA = -Math.sin(A.ang) * nx + Math.cos(A.ang) * ny;
        const nC = -Math.sin(C.ang) * nx + Math.cos(C.ang) * ny;
        A.om = clamp(A.om - (3 * best.sa * j * nA) / BAT.L, -BAT.maxOm, BAT.maxOm);
        C.om = clamp(C.om + (3 * best.sc * j * nC) / BAT.L, -BAT.maxOm, BAT.maxOm);
        if (-un > 3.2 && now - Math.max(A.bonkAt, C.bonkAt) > 500) {
          // el golpe fuerte noquea al más lento
          const sA = Math.hypot(...vA), sC = Math.hypot(...vC);
          const [by, who, victim] = sA >= sC ? [A, C, C] : [C, A, A];
          victim.stunUntil = now + CHAOS.stunHit;
          victim.vx += (victim === C ? nx : -nx) * 3; victim.vy += (victim === C ? ny : -ny) * 3;
          victim.om += (Math.random() < 0.5 ? -1 : 1) * 10;
          A.bonkAt = C.bonkAt = now;
          this.events.push({ type: 'bonk', by: by.id, who: victim.id, x: +best.ax.toFixed(3), y: +best.ay.toFixed(3) });
        }
      }
    }
  }

  // Modo 3D: disparo desde la posición del jugador en la dirección (dx, dy, dz) del mundo.
  // El servidor decide qué tocó primero: el croupier, la bola u otro jugador.
  shoot(id, dir, now) {
    if (this.locked) return;
    const b = this.getBat(id, now, 'g');
    if (b.stunUntil > now || now - b.lastShot < SHOT.cooldown) return;
    let [dx, dy, dz] = (dir || []).map(Number);
    const len = Math.hypot(dx, dy, dz);
    if (!len || !Number.isFinite(len)) return;
    dx /= len; dy /= len; dz /= len;
    b.lastShot = now;
    b.seen = now;
    const O = [b.x * S3D, EYE3D, b.y * S3D];
    const D = [dx, dy, dz];
    const B = this.ball;

    let best = { t: SHOT.range, kind: null };
    const test = (C, r, kind, extra) => {
      const t = raySphere(O, D, C, r);
      if (t !== null && t < best.t) best = { t, kind, ...extra };
    };
    test([this.c.x * S3D, SHOT.croupierHeight, this.c.y * S3D], SHOT.croupierRadius, 'croupier');
    if (!this.hold) {
      const rho = Math.hypot(B.x, B.y);
      test([B.x * S3D, ballHeight3D(rho) + B.z * S3D, B.y * S3D], SHOT.ballRadius, 'ball');
    }
    for (const [oid, o] of this.bats) {
      if (oid === id || o.stunUntil > now || now - o.seen > 1500) continue;
      test([o.x * S3D, SHOT.playerHeight, o.y * S3D], SHOT.playerRadius, 'player', { oid, o });
    }

    const hit = [O[0] + D[0] * best.t, O[1] + D[1] * best.t, O[2] + D[2] * best.t].map((v) => +v.toFixed(2));
    this.events.push({ type: 'shot', by: id, o: O.map((v) => +v.toFixed(2)), p: hit, k: best.kind });

    if (best.kind === 'croupier') {
      this.events.push({ type: 'block', by: id, x: this.c.x, y: this.c.y });
    } else if (best.kind === 'ball') {
      const hl = Math.hypot(dx, dz) || 1;
      const j = 3.2 + Math.random() * 2.4;
      B.vx += (dx / hl) * j; B.vy += (dz / hl) * j;
      B.vz = Math.max(B.vz, 0.3);
      const sp = Math.hypot(B.vx, B.vy);
      if (sp > MAX_SPEED) { B.vx *= MAX_SPEED / sp; B.vy *= MAX_SPEED / sp; }
      this.events.push({ type: 'hit', by: id, x: +B.x.toFixed(3), y: +B.y.toFixed(3), f: 0.5 });
    } else if (best.kind === 'player') {
      this.stun(best.o, CHAOS.stunHit, b.x, b.y, 0.25);
      this.events.push({ type: 'bonk', by: id, who: best.oid, x: best.o.x, y: best.o.y });
    }
  }

  // Aturde a un jugador y lo empuja lejos del punto (fx, fy)
  stun(p, ms, fx, fy, amount) {
    p.stunUntil = this.now + ms;
    let dx = p.x - fx, dy = p.y - fy;
    const d = Math.hypot(dx, dy) || 1;
    dx /= d; dy /= d;
    if (p.m === 'g') {
      p.x = clamp(p.x + dx * amount, -BAT.reach, BAT.reach);
      p.y = clamp(p.y + dy * amount, -BAT.reach, BAT.reach);
    } else {
      p.vx += dx * amount * 14; p.vy += dy * amount * 14;
      p.om += (Math.random() < 0.5 ? -1 : 1) * 14;
    }
  }

  // La bola es lo único que aturde al elefante
  ballElephant(now) {
    if (this.hold || this.locked) return;
    const B = this.ball, C = this.c;
    if (B.z > 0.25) return;
    const d = dist(B.x, B.y, C.x, C.y);
    const R = 0.1 + BALL_R;
    if (d >= R || d < 1e-6) return;
    const nx = (B.x - C.x) / d, ny = (B.y - C.y) / d;
    const vn = B.vx * nx + B.vy * ny;
    // una bola lenta no queda atrapada contra el elefante: solo rebota si llega con fuerza
    if (vn > -0.5) return;
    B.x = C.x + nx * R; B.y = C.y + ny * R;
    B.vx -= 1.8 * vn * nx; B.vy -= 1.8 * vn * ny;
    B.vz = Math.max(B.vz, Math.min(0.5, 0.08 * -vn));
    this.lt = null;
    if (now >= C.stunUntil) {
      C.stunUntil = now + CHAOS.stunCroupier;
      this.events.push({ type: 'ehit', x: +C.x.toFixed(3), y: +C.y.toFixed(3) });
    }
  }

  moveCroupier(dt, now) {
    if (now < this.c.stunUntil) return;
    if (this.respin) {
      // va al borde de la rueda a empujarla
      const r = Math.hypot(this.c.x, this.c.y) || 1;
      const tx = (this.c.x / r) * 0.97, ty = (this.c.y / r) * 0.97;
      const d = Math.hypot(tx - this.c.x, ty - this.c.y);
      if (d > 0.001) {
        const s = Math.min(d, 2.6 * dt);
        this.c.x += ((tx - this.c.x) / d) * s; this.c.y += ((ty - this.c.y) / d) * s;
      }
      return;
    }
    const B = this.ball;
    let target = null, best = Infinity, activeN = 0;
    for (const p of this.bats.values()) {
      if (!this.active(p, now)) continue;
      activeN++;
      const d = dist(p.x, p.y, B.x, B.y);
      if (Math.hypot(p.x, p.y) > 1.2) continue;   // solo ataca dentro de la rueda y un poco más allá
      if (d < best) { best = d; target = p; }
    }
    const tx = target ? target.x : this.c.x;
    const ty = target ? target.y : this.c.y;
    const speed = Math.min(3.4, 2.4 + 0.2 * activeN);
    const dx = tx - this.c.x, dy = ty - this.c.y;
    const d = Math.hypot(dx, dy);
    if (d > 0.001) {
      const s = Math.min(d, speed * dt);
      this.c.x += (dx / d) * s;
      this.c.y += (dy / d) * s;
    }
    if (!target || now <= this.c.cool) return;
    // distancia al jugador (al bate completo si es de bate)
    let dd = dist(this.c.x, this.c.y, target.x, target.y);
    if (target.m === 'b') {
      const ex = Math.cos(target.ang), ey = Math.sin(target.ang);
      const s = clamp(((this.c.x - target.x) * ex + (this.c.y - target.y) * ey) / BAT.L, 0, 1);
      dd = dist(this.c.x, this.c.y, target.x + ex * s * BAT.L, target.y + ey * s * BAT.L);
    }
    if (dd < CHAOS.croupierReach) {
      this.stun(target, CHAOS.stunPush, this.c.x, this.c.y, target.m === 'g' ? 0.55 : 0.5);
      this.c.cool = now + 500;
      this.events.push({ type: 'push', who: target.id, x: +this.c.x.toFixed(3), y: +this.c.y.toFixed(3) });
    }
  }

  frame(now, drain = true) {
    const B = this.ball;
    return {
      t: 'spin',
      ts: now,
      bx: +B.x.toFixed(4), by: +B.y.toFixed(4),
      bvx: +B.vx.toFixed(3), bvy: +B.vy.toFixed(3),
      bz: +B.z.toFixed(4),
      rot: +this.rot.toFixed(4),
      rw: +this.rw.toFixed(3),
      locked: this.locked,
      pocket: this.pocket,
      hold: this.hold,
      cs: this.c.stunUntil > now,
      lt: this.lt,
      c: [+this.c.x.toFixed(3), +this.c.y.toFixed(3)],
      bats: [...this.bats.values()].filter((b) => now - b.seen < 3000).map((b) => ({
        id: b.id, m: b.m, x: +b.x.toFixed(3), y: +b.y.toFixed(3), a: +b.ang.toFixed(3), stun: b.stunUntil > now,
      })),
      ev: drain ? this.events.splice(0) : [],
    };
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
