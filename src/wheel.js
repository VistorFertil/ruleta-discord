import { WHEEL, colorOf, label } from '../shared/roulette.js';
import { GEO, diamondPsi } from '../shared/chaos.js';

const TAU = Math.PI * 2;
const SEG = TAU / WHEEL.length;
const COLORS = { red: '#b3121f', black: '#141414', green: '#0b7a3b' };

// Rotación de la rueda que deja el número n bajo el puntero (arriba)
export function restAngle(n) {
  return -WHEEL.indexOf(n) * SEG;
}

// Calcula rotación de rueda y posición de bola para un instante dado.
// Durante el giro la pose viene en vivo del servidor (modo caos).
export function wheelPose(state, now, live) {
  if (!state) return { rot: 0, ball: null };
  if (state.phase === 'spinning') {
    const p = live?.pose(now);
    if (p) return p;
  }
  const rot = state.wheelRot ?? 0;
  const n = state.phase === 'result' ? state.result : state.history[0];
  if (n == null) return { rot, ball: null };
  const a = rot + WHEEL.indexOf(n) * SEG;
  return { rot, ball: { x: Math.sin(a) * GEO.seat, y: -Math.cos(a) * GEO.seat, z: 0 } };
}

const layerCache = new WeakMap();
function layersFor(canvas, S, c, R) {
  let L = layerCache.get(canvas);
  if (L && L.S === S) return L;
  const mk = (fn) => {
    const cv = document.createElement('canvas');
    cv.width = cv.height = S;
    const x = cv.getContext('2d');
    x.translate(c, c);
    fn(x);
    return cv;
  };
  const rTrack = R * 0.95, rOut = R * 0.84, rNum = R * 0.70, rIn = R * 0.56;
  L = { S };
  L.bg = mk((x) => {
    const wood = x.createRadialGradient(0, 0, R * 0.8, 0, 0, R);
    wood.addColorStop(0, '#3b2210');
    wood.addColorStop(0.6, '#6b3d1c');
    wood.addColorStop(1, '#2b170a');
    disc(x, R, wood);
    disc(x, rTrack, '#1d130b');
    ring(x, rTrack, '#c9a24a', 2);
  });
  L.pk = mk((x) => {
    x.font = `bold ${Math.round(R * 0.068)}px system-ui, sans-serif`;
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    WHEEL.forEach((n, i) => {
      const mid = -Math.PI / 2 + i * SEG;
      const a0 = mid - SEG / 2;
      const a1 = mid + SEG / 2;
      x.beginPath();
      x.arc(0, 0, rOut, a0, a1);
      x.arc(0, 0, rIn, a1, a0, true);
      x.closePath();
      x.fillStyle = COLORS[colorOf(n)];
      x.fill();
      x.strokeStyle = '#c9a24a';
      x.lineWidth = 1.2;
      x.stroke();
      x.save();
      x.rotate(i * SEG);
      x.fillStyle = '#f3ead2';
      x.fillText(label(n), 0, -(rOut + rNum) / 2 - R * 0.02);
      x.restore();
    });
    ring(x, rNum - R * 0.03, 'rgba(201,162,74,.7)', 1);
  });
  L.cone = mk((x) => {
    const cone = x.createRadialGradient(-R * 0.1, -R * 0.1, R * 0.05, 0, 0, rIn);
    cone.addColorStop(0, '#8a5a2b');
    cone.addColorStop(1, '#3a2110');
    disc(x, rIn, cone);
    ring(x, rIn, '#c9a24a', 2);
  });
  layerCache.set(canvas, L);
  return L;
}

export function drawWheel(ctx, rot, ball, { pointer = true, bolts = null } = {}) {
  const S = ctx.canvas.width;
  const c = S / 2;
  const R = c - 6;
  const rTrack = R * 0.95;
  const rOut = R * 0.84;
  const rNum = R * 0.70;
  const rIn = R * 0.56;

  ctx.clearRect(0, 0, S, S);
  ctx.save();
  ctx.translate(c, c);

  // Capas estáticas pre-dibujadas: dibujar 37 bolsillos con texto en cada cuadro era lo que trababa la rueda
  const L = layersFor(ctx.canvas, S, c, R);
  ctx.drawImage(L.bg, -c, -c);
  ctx.save();
  ctx.rotate(rot);
  ctx.drawImage(L.pk, -c, -c);
  ctx.restore();
  ctx.drawImage(L.cone, -c, -c);

  // Rayos del Zelada: números electrificados brillan con su multiplicador
  if (bolts?.length) {
    const t = performance.now() / 1000;
    ctx.save();
    ctx.rotate(rot);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `900 ${Math.round(R * 0.05)}px system-ui, sans-serif`;
    for (const b of bolts) {
      const i = WHEEL.indexOf(b.n);
      if (i < 0) continue;
      const mega = b.x >= 67;
      const mid = -Math.PI / 2 + i * SEG;
      ctx.beginPath();
      ctx.arc(0, 0, rOut, mid - SEG / 2, mid + SEG / 2);
      ctx.arc(0, 0, rIn, mid + SEG / 2, mid - SEG / 2, true);
      ctx.closePath();
      const a = 0.35 + 0.25 * Math.sin(t * (mega ? 10 : 6) + i);
      ctx.fillStyle = mega ? `rgba(255,80,220,${a})` : `rgba(255,225,70,${a})`;
      ctx.fill();
      ctx.save();
      ctx.rotate(i * SEG);
      ctx.fillStyle = '#1a0f05';
      ctx.fillText(`x${b.x}`, 1, -rIn - R * 0.052);
      ctx.fillStyle = mega ? '#ffd6f6' : '#fff6b0';
      ctx.fillText(`x${b.x}`, 0, -rIn - R * 0.055);
      ctx.restore();
    }
    ctx.restore();
  }

  // Torreta dorada
  ctx.save();
  ctx.rotate(rot);
  ctx.strokeStyle = '#d8b45a';
  ctx.lineWidth = R * 0.025;
  ctx.lineCap = 'round';
  for (let k = 0; k < 4; k++) {
    ctx.rotate(Math.PI / 2);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, -rIn * 0.55);
    ctx.stroke();
  }
  ctx.restore();
  const gold = ctx.createRadialGradient(-R * 0.02, -R * 0.02, 1, 0, 0, R * 0.08);
  gold.addColorStop(0, '#fff1c1');
  gold.addColorStop(1, '#b08a32');
  disc(ctx, R * 0.07, gold);

  // Deflectores metálicos (giran con la rueda)
  for (let k = 0; k < GEO.diamonds; k++) {
    const th = rot + diamondPsi(k) - Math.PI / 2;
    ctx.save();
    ctx.translate(Math.cos(th) * GEO.diamondRho * R, Math.sin(th) * GEO.diamondRho * R);
    ctx.rotate(th);                       // eje x = radial
    const a = GEO.diamondR * R * 1.0;     // semieje radial
    const w = GEO.diamondR * R * 0.62;    // semieje tangencial
    // cuatro facetas con luz desde arriba-izquierda
    const facets = [
      [[a, 0], [0, -w], '#fff3c4'],
      [[0, -w], [-a, 0], '#e2bd62'],
      [[-a, 0], [0, w], '#a77f2a'],
      [[0, w], [a, 0], '#c9a043'],
    ];
    for (const [p1, p2, col] of facets) {
      ctx.beginPath();
      ctx.moveTo(0, 0); ctx.lineTo(p1[0], p1[1]); ctx.lineTo(p2[0], p2[1]); ctx.closePath();
      ctx.fillStyle = col;
      ctx.fill();
    }
    ctx.beginPath();
    ctx.moveTo(a, 0); ctx.lineTo(0, -w); ctx.lineTo(-a, 0); ctx.lineTo(0, w); ctx.closePath();
    ctx.strokeStyle = 'rgba(40,25,0,.7)';
    ctx.lineWidth = 0.8;
    ctx.stroke();
    ctx.restore();
  }

  // Bola (x, y, z normalizados; z = altura de un salto)
  if (ball) {
    const z = Math.min(0.3, ball.z || 0);
    const x = ball.x * R;
    const y = ball.y * R - z * R * 0.55;
    ctx.save();
    // sombra sobre la rueda
    ctx.beginPath();
    ctx.ellipse(ball.x * R + z * R * 0.15, ball.y * R + R * 0.012, R * 0.032, R * 0.02, 0, 0, TAU);
    ctx.fillStyle = `rgba(0,0,0,${0.45 - z * 0.8})`;
    ctx.fill();
    const rb = R * 0.032 * (1 + z * 1.1);
    const bg = ctx.createRadialGradient(x - rb * 0.35, y - rb * 0.35, 1, x, y, rb * 1.1);
    bg.addColorStop(0, '#ffffff');
    bg.addColorStop(1, '#bdbdbd');
    ctx.beginPath();
    ctx.arc(x, y, rb, 0, TAU);
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.restore();
  }

  // Puntero
  if (pointer) {
  ctx.beginPath();
  ctx.moveTo(0, -rTrack + R * 0.07);
  ctx.lineTo(-R * 0.035, -R - 2);
  ctx.lineTo(R * 0.035, -R - 2);
  ctx.closePath();
  ctx.fillStyle = '#e8c766';
  ctx.fill();
  }

  ctx.restore();
}

function disc(ctx, r, fill) {
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, TAU);
  ctx.fillStyle = fill;
  ctx.fill();
}

function ring(ctx, r, stroke, w) {
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, TAU);
  ctx.strokeStyle = stroke;
  ctx.lineWidth = w;
  ctx.stroke();
}
