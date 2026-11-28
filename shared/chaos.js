// Parámetros del modo caos (compartidos entre servidor y cliente).
// Coordenadas normalizadas: centro de la rueda = (0,0), borde de madera = radio 1.

export const CHAOS = {
  hitRadius: 0.17,      // qué tan cerca del bate tiene que estar la bola
  bonkRadius: 0.13,     // golpear el bate de otro jugador
  croupierReach: 0.16,  // el croupier empuja bates a esta distancia
  croupierBlock: 0.15,  // golpes cerca del croupier quedan bloqueados
  swingCooldown: 550,   // ms entre golpes
  stunHit: 1000,        // ms aturdido si otro te pega
  stunPush: 1400,       // ms aturdido si el croupier te empuja
  maxSpin: 16000,       // tope del giro
};

// Radio normalizado de la bola: 0 = dentro del bolsillo, 1 = en la pista
export const ballRadius = (r) => 0.67 + 0.225 * r;

// ---------- Modo 3D ----------
// La rueda mide 1 en coordenadas normalizadas; en 3D se escala por S3D (metros de juego).
export const S3D = 10;
export const EYE3D = 0.9;             // altura de los ojos del jugador
export const BALL3D = 0.3;            // radio de la bola
export const ballHeight3D = (r) => 0.3 + 0.35 * r; // altura del centro de la bola
export const SHOT = {
  cooldown: 400,
  range: 60,
  ballRadius: 0.75,                   // tolerancia generosa para acertarle a la bola
  playerRadius: 0.45, playerHeight: 0.5,
  croupierRadius: 1.3, croupierHeight: 1.5,
};
