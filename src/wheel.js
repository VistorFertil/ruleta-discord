import { WHEEL, colorOf } from '../shared/roulette.js';

const TAU = Math.PI * 2;
const SEG = TAU / WHEEL.length;
const COLORS = { red: '#b3121f', black: '#141414', green: '#0b7a3b' };

// Rotación de la rueda que deja el número n bajo el puntero (arriba)
export function restAngle(n) {
  return -WHEEL.indexOf(n) * SEG;
}

const easeOut = (p) => 1 - Math.pow(1 - p, 3);
const easeOutQuart = (p) => 1 - Math.pow(1 - p, 4);
const clamp = (p) => Math.max(0, Math.min(1, p));

// Calcula rotación de rueda y posición de bola para un instante dado
export function wheelPose(state, now) {
  if (!state) return { rot: 0, ball: null };
  const last = state.history[0] ?? 0;

  if (state.phase === 'spinning') {
    const from = restAngle(state.prev);
    const to = restAngle(state.result);
    let delta = (to - from) % TAU;
    if (delta > 0) delta -= TAU;
    delta -= 5 * TAU;
    const p = clamp((now - state.startedAt) / (state.endsAt - state.startedAt));
    const rot = from + delta * easeOut(p);
    // La bola gira en sentido contrario y cae al bolsillo al final
    const ballAngle = 9 * TAU * (1 - easeOutQuart(p));
    const drop = clamp((p - 0.72) / 0.22);
    return { rot, ball: { angle: ballAngle, radius: 1 - drop } };
  }

  const n = state.phase === 'result' ? state.result : last;
  return { rot: restAngle(n), ball: state.history.length || state.phase === 'result' ? { angle: 0, radius: 0 } : null };
}

export function drawWheel(ctx, rot, ball) {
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

  // Aro de madera
  const wood = ctx.createRadialGradient(0, 0, R * 0.8, 0, 0, R);
  wood.addColorStop(0, '#3b2210');
  wood.addColorStop(0.6, '#6b3d1c');
  wood.addColorStop(1, '#2b170a');
  disc(ctx, R, wood);
  disc(ctx, rTrack, '#1d130b');
  ring(ctx, rTrack, '#c9a24a', 2);

  // Bolsillos
  ctx.font = `bold ${Math.round(R * 0.068)}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  WHEEL.forEach((n, i) => {
    const mid = -Math.PI / 2 + rot + i * SEG;
    const a0 = mid - SEG / 2;
    const a1 = mid + SEG / 2;
    ctx.beginPath();
    ctx.arc(0, 0, rOut, a0, a1);
    ctx.arc(0, 0, rIn, a1, a0, true);
    ctx.closePath();
    ctx.fillStyle = COLORS[colorOf(n)];
    ctx.fill();
    ctx.strokeStyle = '#c9a24a';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.save();
    ctx.rotate(rot + i * SEG);
    ctx.fillStyle = '#f3ead2';
    ctx.fillText(String(n), 0, -(rOut + rNum) / 2 - R * 0.02);
    ctx.restore();
  });
  ring(ctx, rNum - R * 0.03, 'rgba(201,162,74,.7)', 1);

  // Cono central
  const cone = ctx.createRadialGradient(-R * 0.1, -R * 0.1, R * 0.05, 0, 0, rIn);
  cone.addColorStop(0, '#8a5a2b');
  cone.addColorStop(1, '#3a2110');
  disc(ctx, rIn, cone);
  ring(ctx, rIn, '#c9a24a', 2);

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

  // Bola
  if (ball) {
    const rRest = (rNum + rIn) / 2 + R * 0.04;
    const rSpin = (rTrack + rOut) / 2;
    const r = rRest + (rSpin - rRest) * ball.radius;
    const x = Math.sin(ball.angle) * r;
    const y = -Math.cos(ball.angle) * r;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,.6)';
    ctx.shadowBlur = 6;
    const bg = ctx.createRadialGradient(x - 3, y - 3, 1, x, y, R * 0.035);
    bg.addColorStop(0, '#ffffff');
    bg.addColorStop(1, '#bdbdbd');
    ctx.beginPath();
    ctx.arc(x, y, R * 0.032, 0, TAU);
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.restore();
  }

  // Puntero
  ctx.beginPath();
  ctx.moveTo(0, -rTrack + R * 0.07);
  ctx.lineTo(-R * 0.035, -R - 2);
  ctx.lineTo(R * 0.035, -R - 2);
  ctx.closePath();
  ctx.fillStyle = '#e8c766';
  ctx.fill();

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
