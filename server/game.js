import { BET_TYPES, START_BALANCE, PHASE_MS, WHEEL, payoutOf, groupKey, POT_BASE, POT_STEP, POT_CUT } from '../shared/roulette.js';

const betId = (kind, value) => `${kind}:${Array.isArray(value) ? groupKey(value) : value}`;
import { markDirty } from './wallets.js';
import { Spin } from './chaos.js';
import * as stats from './stats.js';

const MAX_BETS_PER_ROUND = 200;

export class Room {
  constructor(id) {
    this.id = id;
    this.players = new Map();
    this.history = [];
    this.result = null;
    this.prev = 0;
    this.wheelRot = 0;
    this.spin = null;
    this.pot = POT_BASE;
    this.potWin = null;
    this.lastTouch = null;
    this.forceZero = false;   // truco de la Ñ
    this.lastActive = Date.now();
    this.setPhase('betting', Date.now());
  }

  setPhase(phase, now) {
    this.phase = phase;
    this.startedAt = now;
    this.endsAt = now + PHASE_MS[phase];
  }

  get onlineCount() {
    let n = 0;
    for (const p of this.players.values()) if (p.online > 0) n++;
    return n;
  }

  // wallet: cartera compartida entre mesas (ver wallets.js)
  addPlayer(user, wallet) {
    let p = this.players.get(user.id);
    if (!p) {
      p = {
        id: user.id, name: user.name, bets: [], prevBets: [], lastWin: 0, lastBet: 0, online: 0,
        get balance() { return wallet.balance; },
        set balance(v) { wallet.balance = v; markDirty(wallet); },
      };
      this.players.set(user.id, p);
    }
    p.name = user.name;
    p.online++;
    this.lastActive = Date.now();
    return p;
  }

  removePlayer(id) {
    const p = this.players.get(id);
    if (p) p.online = Math.max(0, p.online - 1);
    this.lastActive = Date.now();
  }

  placeBet(id, { kind, value, amount }) {
    const p = this.players.get(id);
    if (!p) return 'Jugador no encontrado';
    if (this.phase !== 'betting') return 'Apuestas cerradas';
    const type = BET_TYPES[kind];
    if (!type) return 'Apuesta inválida';
    if (!['n', 'dozen', 'col', 'g'].includes(kind)) value = null;
    if (kind === 'g') value = Array.isArray(value) ? value.map(Number).sort((a, b) => a - b) : null;
    if (!type.valid(value)) return 'Apuesta inválida';
    if (!Number.isInteger(amount) || amount <= 0) return 'Monto inválido';
    if (amount > p.balance) return 'No te alcanzan las fichas';
    if (p.bets.length >= MAX_BETS_PER_ROUND) return 'Demasiadas apuestas';

    const existing = p.bets.find((b) => betId(b.kind, b.value) === betId(kind, value));
    if (existing) existing.amount += amount;
    else p.bets.push({ kind, value, amount });
    p.balance -= amount;
    return null;
  }

  clearBets(id) {
    const p = this.players.get(id);
    if (!p || this.phase !== 'betting') return 'Apuestas cerradas';
    for (const b of p.bets) p.balance += b.amount;
    p.bets = [];
    return null;
  }

  repeatBets(id) {
    const p = this.players.get(id);
    if (!p || this.phase !== 'betting') return 'Apuestas cerradas';
    if (!p.prevBets.length) return 'No hay apuesta anterior';
    const total = p.prevBets.reduce((s, b) => s + b.amount, 0);
    if (total > p.balance) return 'No te alcanzan las fichas';
    for (const b of p.prevBets) this.placeBet(id, { ...b });
    return null;
  }

  // Truco secreto: la siguiente ruleta cae en 0
  rigZero() {
    this.forceZero = true;
  }

  rebuy(id) {
    const p = this.players.get(id);
    if (!p) return 'Jugador no encontrado';
    if (p.balance > 0 || p.bets.length) return 'Solo puedes recargar con 0 fichas';
    p.balance = START_BALANCE;
    return null;
  }

  // Física del giro (se llama seguido mientras la bola está en juego)
  step(dt, now) {
    this.spin?.step(dt, now);
  }

  moveBat(id, x, y) {
    if (this.spin && this.players.has(id)) this.spin.moveBat(id, x, y, Date.now());
  }

  setPos(id, x, y) {
    if (this.spin && this.players.has(id)) this.spin.setPos(id, x, y, Date.now());
  }

  shoot(id, dir) {
    if (this.spin && this.players.has(id)) this.spin.shoot(id, dir, Date.now());
  }

  // Devuelve true si cambió de fase
  tick(now) {
    if (this.phase === 'spinning') {
      if (!this.spin.done(now)) return false;
    } else if (now < this.endsAt) {
      return false;
    }
    if (this.phase === 'betting') {
      this.prev = this.history[0] ?? 0;
      this.result = null;
      this.spin = new Spin(now, this.wheelRot);
      if (this.forceZero) { this.spin.force = WHEEL.indexOf(0); this.forceZero = false; }
      this.setPhase('spinning', now);
    } else if (this.phase === 'spinning') {
      this.result = this.spin.result;
      this.wheelRot = ((this.spin.rot % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      this.lastTouch = this.spin.lt;
      this.spin = null;
      this.settle();
      stats.addSpin(this.result);
      this.history.unshift(this.result);
      this.history.length = Math.min(this.history.length, 16);
      this.setPhase('result', now);
    } else {
      for (const p of this.players.values()) p.bets = [];
      this.potWin = null;
      this.lastTouch = null;
      this.setPhase('betting', now);
    }
    return true;
  }

  settle() {
    const r = this.result;
    let lost = 0;
    // El último toque cobra: si quien tocó la bola al final apostó al número que salió, se lleva el pozo
    const lt = this.players.get(this.lastTouch);
    const ltWins = !!lt && lt.bets.some((b) => BET_TYPES[b.kind].wins(b.value, r));
    for (const p of this.players.values()) {
      let win = 0;
      let bet = 0;
      for (const b of p.bets) {
        bet += b.amount;
        if (BET_TYPES[b.kind].wins(b.value, r)) win += b.amount * (payoutOf(b.kind, b.value) + 1);
        else lost += b.amount;
      }
      if (p === lt && ltWins) {
        win += this.pot;
        this.potWin = { id: p.id, name: p.name, amount: this.pot };
      }
      p.balance += win;
      p.lastWin = win;
      p.lastBet = bet;
      if (p.bets.length) p.prevBets = p.bets.map((b) => ({ ...b }));
      stats.recordRound(p.id, p.name, bet, win);
    }
    if (this.potWin) this.pot = POT_BASE;
    this.pot += POT_STEP + Math.round(lost * POT_CUT);
  }

  snapshot() {
    return {
      t: 'state',
      phase: this.phase,
      startedAt: this.startedAt,
      endsAt: this.endsAt,
      serverNow: Date.now(),
      result: this.phase === 'result' ? this.result : null,
      prev: this.prev,
      wheelRot: this.wheelRot,
      spin: this.spin ? this.spin.frame(Date.now(), false) : null,
      history: this.history,
      pot: this.pot,
      potWin: this.phase === 'result' ? this.potWin : null,
      lastTouch: this.phase === 'result' ? this.lastTouch : null,
      players: [...this.players.values()]
        .filter((p) => p.online > 0 || p.bets.length)
        .map((p) => ({
          id: p.id,
          name: p.name,
          balance: p.balance,
          bets: p.bets,
          lastWin: p.lastWin,
          lastBet: p.lastBet,
          canRepeat: p.prevBets.length > 0,
        })),
    };
  }
}
