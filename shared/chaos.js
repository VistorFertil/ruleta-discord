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
