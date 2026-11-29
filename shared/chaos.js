// Parámetros del modo caos (compartidos entre servidor y cliente).
// Coordenadas normalizadas: centro de la rueda = (0,0), borde exterior de la rueda = radio 1.
// Convención de ángulo: posición = (sin a, -cos a) * radio; a crece en sentido horario.

export const CHAOS = {
  hold: 2500,          // ms: camina (0-0.9s), gira la rueda (0.9-1.8s), lanza
  walkMs: 900,
  pushMs: 900,           // ms que el croupier sostiene la bola antes de lanzarla
  croupierReach: 0.15,  // el croupier empuja bates a esta distancia
  stunHit: 1000,        // ms aturdido si otro te pega fuerte
  stunPush: 1400,       // ms aturdido si el croupier te empuja
  stunCroupier: 2200,   // ms aturdido el elefante si la bola lo golpea
  maxSpin: 180000,      // seguro: la bola gira hasta asentarse, sin límite práctico
};

// Geometría de la rueda (misma que dibuja drawWheel)
export const GEO = {
  wall: 0.95,           // borde de la pista
  track: 0.84,          // la pista inclinada empieza aquí
  rest: 0.67,           // radio de reposo
  seat: 0.755,          // centro de la casilla numerada
  cone: 0.56,           // cono central
  diamondRho: 0.885,    // deflectores metálicos
  diamondR: 0.028,
  diamonds: 12,
  diamondOffset: 0.13,
  frets: 38,
};
export const BALL_R = 0.032;
// Cada deflector queda centrado sobre un bolsillo (giran con la rueda)
export const diamondPsi = (k) => (Math.round((k * GEO.frets) / GEO.diamonds) * Math.PI * 2) / GEO.frets;

export const BAT = {
  L: 0.21,              // largo del bate
  r: 0.026,             // radio de colisión
  kp: 75,              // resorte mango -> cursor
  kd: 11,
  damp: 2.6,            // fricción del giro
  align: 1.6,           // el bate tiende a quedar "arrastrado" detrás de la mano
  maxOm: 26,
  reach: 6,             // hasta dónde llega la mano (toda la pantalla)
};

// Un paso de física del bate: el mango sigue al cursor con un resorte y la varilla
// gira libre sujeta del mango. b = { tx, ty, x, y, vx, vy, ang, om }.
export function stepBat(b, h, free) {
  let ax, ay;
  if (free) { // aturdido: el mango va por inercia
    ax = -1.8 * b.vx; ay = -1.8 * b.vy;
  } else {
    ax = BAT.kp * (b.tx - b.x) - BAT.kd * b.vx;
    ay = BAT.kp * (b.ty - b.y) - BAT.kd * b.vy;
  }
  b.vx += ax * h; b.vy += ay * h;
  b.x += b.vx * h; b.y += b.vy * h;
  const hr = Math.hypot(b.x, b.y);
  if (hr > BAT.reach) {
    const k = BAT.reach / hr;
    b.x *= k; b.y *= k;
    const vr = (b.vx * b.x + b.vy * b.y) / BAT.reach;
    if (vr > 0) { b.vx -= (vr * b.x) / BAT.reach; b.vy -= (vr * b.y) / BAT.reach; }
  }
  // Varilla articulada en el mango: la aceleración del mango la hace girar
  const nx = -Math.sin(b.ang), ny = Math.cos(b.ang);
  let alpha = -(3 / (2 * BAT.L)) * (ax * nx + ay * ny) - BAT.damp * b.om;
  const sp = Math.hypot(b.vx, b.vy);
  if (sp > 0.05) alpha -= BAT.align * sp * Math.sin(b.ang - (Math.atan2(b.vy, b.vx) + Math.PI));
  b.om = Math.max(-BAT.maxOm, Math.min(BAT.maxOm, b.om + alpha * h));
  b.ang += b.om * h;
  if (b.ang > Math.PI * 4 || b.ang < -Math.PI * 4) b.ang %= Math.PI * 2;
}

// ---------- Modo 3D ----------
// La rueda mide 1 en coordenadas normalizadas; en 3D se escala por S3D (metros de juego).
export const S3D = 10;
export const EYE3D = 0.9;             // altura de los ojos del jugador
export const BALL3D = 0.32;           // radio de la bola (BALL_R * S3D)
// Altura del centro de la bola sobre la pista según su radio normalizado
export const ballHeight3D = (rho) => 0.3 + 0.35 * Math.max(0, Math.min(1, (rho - 0.67) / 0.225));
export const SHOT = {
  cooldown: 400,
  range: 60,
  ballRadius: 0.75,                   // tolerancia generosa para acertarle a la bola
  playerRadius: 0.45, playerHeight: 0.5,
  croupierRadius: 1.3, croupierHeight: 1.5,
};
