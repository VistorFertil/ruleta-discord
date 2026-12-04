// Sonidos sintetizados con Web Audio (sin archivos externos).

let ctx = null;
let master, sfxBus, musicBus, noiseBuf;
let musicOn = load('musicOn', true);
let sfxOn = load('sfxOn', true);
let musicTimer = null;
let spinNodes = [];

function load(k, d) {
  try { const v = localStorage.getItem(k); return v === null ? d : v === '1'; } catch { return d; }
}
function save(k, v) {
  try { localStorage.setItem(k, v ? '1' : '0'); } catch {}
}

// El navegador solo permite audio después de una interacción del usuario
export function unlock() {
  if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  ctx = new AC();
  master = ctx.createGain(); master.gain.value = 0.9; master.connect(ctx.destination);
  sfxBus = ctx.createGain(); sfxBus.gain.value = sfxOn ? 1 : 0; sfxBus.connect(master);
  musicBus = ctx.createGain(); musicBus.gain.value = musicOn ? 0.5 : 0; musicBus.connect(master);
  noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  startMusic();
}

export const isMusicOn = () => musicOn;
export const isSfxOn = () => sfxOn;

export function toggleMusic() {
  musicOn = !musicOn; save('musicOn', musicOn);
  if (ctx) musicBus.gain.setTargetAtTime(musicOn ? 0.5 : 0, ctx.currentTime, 0.2);
  return musicOn;
}
export function toggleSfx() {
  sfxOn = !sfxOn; save('sfxOn', sfxOn);
  if (ctx) sfxBus.gain.setTargetAtTime(sfxOn ? 1 : 0, ctx.currentTime, 0.05);
  return sfxOn;
}

function noise(t, dur, { type = 'bandpass', freq = 3000, q = 1, gain = 0.3, attack = 0.002 } = {}, out = sfxBus) {
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  src.loop = true;
  const f = ctx.createBiquadFilter();
  f.type = type; f.frequency.value = freq; f.Q.value = q;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(gain, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f).connect(g).connect(out);
  src.start(t, Math.random() * 1.5);
  src.stop(t + dur + 0.02);
  return src;
}

function tone(t, freq, dur, { type = 'sine', gain = 0.2, out = sfxBus, attack = 0.01 } = {}) {
  const o = ctx.createOscillator();
  o.type = type; o.frequency.value = freq;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(gain, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(out);
  o.start(t); o.stop(t + dur + 0.05);
  return o;
}

// Ficha cayendo sobre el paño
export function chip() {
  if (!ctx) return;
  const t = ctx.currentTime;
  noise(t, 0.05, { freq: 4200, q: 3, gain: 0.35 });
  noise(t + 0.045, 0.04, { freq: 3400, q: 3, gain: 0.22 });
}

// Bola rodando: se programa todo el giro de una vez, sincronizado con el servidor
export function spin(durationSec, offsetSec = 0) {
  if (!ctx) return;
  stopSpin();
  const now = ctx.currentTime;
  const t0 = now - offsetSec;
  const end = t0 + durationSec;

  // Rumor continuo de la bola en la pista
  const rumbleEnd = t0 + durationSec * 0.8;
  if (rumbleEnd > now) {
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf; src.loop = true;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 0.8;
    const g = ctx.createGain();
    f.frequency.setValueAtTime(1400, Math.max(now, t0));
    f.frequency.linearRampToValueAtTime(500, rumbleEnd);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.16, Math.max(now + 0.05, t0 + 0.3));
    g.gain.linearRampToValueAtTime(0.05, rumbleEnd - 0.4);
    g.gain.exponentialRampToValueAtTime(0.0001, rumbleEnd);
    src.connect(f).connect(g).connect(sfxBus);
    src.start(now); src.stop(rumbleEnd + 0.05);
    spinNodes.push(src);
  }

  // Tic-tic de la bola: cada vez más lento
  let t = t0;
  while (t < t0 + durationSec * 0.72) {
    const p = (t - t0) / durationSec;
    if (t >= now) spinNodes.push(noise(t, 0.025, { freq: 2600 + Math.random() * 800, q: 4, gain: 0.05 + 0.05 * (1 - p) }));
    t += 0.035 + p * p * 0.35;
  }

  // Rebotes al caer en los bolsillos
  const bounces = [0.74, 0.79, 0.835, 0.87, 0.9, 0.92, 0.935];
  bounces.forEach((b, i) => {
    const tb = t0 + durationSec * b;
    if (tb >= now) spinNodes.push(noise(tb, 0.06, { freq: 1800 + Math.random() * 600, q: 2.5, gain: 0.32 - i * 0.035 }));
  });
  // Clack final
  const tf = t0 + durationSec * 0.95;
  if (tf >= now) {
    spinNodes.push(noise(tf, 0.12, { freq: 1200, q: 1.5, gain: 0.35 }));
    spinNodes.push(tone(tf, 180, 0.1, { gain: 0.12 }));
  }
  return end;
}

export function stopSpin() {
  for (const n of spinNodes) { try { n.stop(); } catch {} }
  spinNodes = [];
}

export function win(big = false) {
  if (!ctx) return;
  const t = ctx.currentTime + 0.05;
  const notes = big ? [523, 659, 784, 1047, 1319] : [659, 784, 1047];
  notes.forEach((f, i) => {
    tone(t + i * 0.09, f, 0.5, { type: 'triangle', gain: 0.16 });
    tone(t + i * 0.09, f * 2, 0.3, { type: 'sine', gain: 0.04 });
  });
}

export function lose() {
  if (!ctx) return;
  const t = ctx.currentTime + 0.05;
  tone(t, 330, 0.35, { type: 'triangle', gain: 0.1 });
  tone(t + 0.16, 262, 0.5, { type: 'triangle', gain: 0.1 });
}

// ---------- Música de fondo: loop lounge suave ----------
const BPM = 84;
const BEAT = 60 / BPM;
// Acordes (Hz): Am9 - D9 - Gmaj9 - Cmaj9 - F#m7b5 - B7 - Em9 - Em9
const CHORDS = [
  [220.0, 261.6, 329.6, 392.0, 493.9],
  [146.8, 261.6, 370.0, 440.0, 329.6],
  [196.0, 246.9, 370.0, 440.0, 293.7],
  [130.8, 246.9, 329.6, 392.0, 293.7],
  [185.0, 220.0, 261.6, 329.6, 392.0],
  [123.5, 233.1, 311.1, 370.0, 440.0],
  [164.8, 196.0, 293.7, 370.0, 246.9],
  [164.8, 196.0, 293.7, 370.0, 246.9],
];
const BASS = [
  [110, 130.8, 164.8, 130.8], [73.4, 92.5, 110, 92.5], [98, 123.5, 146.8, 123.5], [65.4, 82.4, 98, 110],
  [92.5, 110, 130.8, 110], [61.7, 77.8, 92.5, 103.8], [82.4, 98, 123.5, 98], [82.4, 73.4, 69.3, 77.8],
];
const MELODY = [
  [659, null, 587, 523], [null, 494, 523, null], [587, null, 494, 440], [494, null, null, null],
  [440, 523, 494, 440], [415, null, 370, null], [392, null, 440, 494], [null, null, null, null],
];

let nextBarTime = 0;
let bar = 0;

function startMusic() {
  if (musicTimer) return;
  nextBarTime = ctx.currentTime + 0.3;
  musicTimer = setInterval(scheduleMusic, 200);
  scheduleMusic();
}

function scheduleMusic() {
  if (!ctx) return;
  while (nextBarTime < ctx.currentTime + 1.2) {
    playBar(nextBarTime, bar % CHORDS.length);
    nextBarTime += BEAT * 4;
    bar++;
  }
}

function playBar(t, i) {
  const barLen = BEAT * 4;
  // Pad: acordes suaves con filtro
  const pad = ctx.createBiquadFilter();
  pad.type = 'lowpass'; pad.frequency.value = 1100; pad.Q.value = 0.5;
  const padGain = ctx.createGain();
  padGain.gain.setValueAtTime(0.0001, t);
  padGain.gain.linearRampToValueAtTime(0.05, t + 0.4);
  padGain.gain.setValueAtTime(0.05, t + barLen - 0.3);
  padGain.gain.linearRampToValueAtTime(0.0001, t + barLen + 0.2);
  pad.connect(padGain).connect(musicBus);
  for (const f of CHORDS[i]) {
    for (const det of [-4, 4]) {
      const o = ctx.createOscillator();
      o.type = 'triangle'; o.frequency.value = f; o.detune.value = det;
      o.connect(pad); o.start(t); o.stop(t + barLen + 0.3);
    }
  }
  // Bajo caminante
  BASS[i].forEach((f, b) => tone(t + b * BEAT, f, BEAT * 0.9, { gain: 0.18, out: musicBus, attack: 0.02 }));
  // Platillo con escobilla (swing)
  for (let b = 0; b < 4; b++) {
    noise(t + b * BEAT, 0.09, { type: 'highpass', freq: 7000, q: 0.5, gain: 0.035 }, musicBus);
    noise(t + b * BEAT + BEAT * 0.66, 0.06, { type: 'highpass', freq: 8000, q: 0.5, gain: 0.02 }, musicBus);
  }
  // Melodía tipo vibráfono
  MELODY[i].forEach((f, b) => {
    if (!f) return;
    const tt = t + b * BEAT;
    tone(tt, f, BEAT * 1.6, { type: 'sine', gain: 0.06, out: musicBus, attack: 0.005 });
    tone(tt, f * 4, BEAT * 0.4, { type: 'sine', gain: 0.008, out: musicBus, attack: 0.002 });
  });
}

// ---------- Modo caos: bola en vivo y golpes ----------
let roll = null;

export function rollStart() {
  if (!ctx || roll) return;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf; src.loop = true;
  const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 0.8; f.frequency.value = 900;
  const g = ctx.createGain(); g.gain.value = 0;
  src.connect(f).connect(g).connect(sfxBus);
  src.start();
  roll = { src, f, g };
}

// speed: 0..1, onTrack: la bola va por la pista (no cayendo)
export function rollUpdate(speed, onTrack) {
  if (!roll) return;
  const t = ctx.currentTime;
  roll.g.gain.setTargetAtTime(onTrack ? 0.03 + 0.13 * speed : 0, t, 0.08);
  roll.f.frequency.setTargetAtTime(450 + 1100 * speed, t, 0.1);
}

export function rollStop() {
  if (!roll) return;
  const r = roll; roll = null;
  r.g.gain.setTargetAtTime(0, ctx.currentTime, 0.05);
  setTimeout(() => { try { r.src.stop(); } catch {} }, 300);
}

export function tick(vol = 0.06) {
  if (!ctx) return;
  noise(ctx.currentTime, 0.025, { freq: 2600 + Math.random() * 800, q: 4, gain: vol });
}

export function drop() {
  if (!ctx) return;
  const t0 = ctx.currentTime;
  [0, 0.12, 0.22, 0.3, 0.37, 0.42].forEach((d, i) =>
    noise(t0 + d, 0.06, { freq: 1800 + Math.random() * 600, q: 2.5, gain: 0.3 - i * 0.04 }));
}

export function clack() {
  if (!ctx) return;
  const t = ctx.currentTime;
  noise(t, 0.12, { freq: 1200, q: 1.5, gain: 0.35 });
  tone(t, 180, 0.1, { gain: 0.12 });
}

// Trueno de los rayos del Zelada
export function thunder(big = false) {
  if (!ctx) return;
  const t = ctx.currentTime;
  tone(t, 2400, 0.06, { type: 'square', gain: 0.12, attack: 0.001 });
  noise(t, 0.25, { type: 'highpass', freq: 2500, q: 0.5, gain: 0.45 });
  noise(t + 0.05, big ? 2.4 : 1.6, { type: 'lowpass', freq: big ? 500 : 380, q: 0.8, gain: big ? 0.9 : 0.65, attack: 0.04 });
  tone(t + 0.05, 55, big ? 1.8 : 1.2, { type: 'sawtooth', gain: 0.12, attack: 0.05 });
  if (big) [523, 659, 784, 1046].forEach((f, i) => tone(t + 0.4 + i * 0.12, f, 0.35, { type: 'triangle', gain: 0.12 }));
}

export function hit() {
  if (!ctx) return;
  const t = ctx.currentTime;
  noise(t, 0.08, { type: 'highpass', freq: 1500, q: 0.7, gain: 0.5 });
  tone(t, 140, 0.15, { type: 'triangle', gain: 0.35 });
  tone(t, 900, 0.05, { type: 'square', gain: 0.05 });
}

export function whoosh() {
  if (!ctx) return;
  const t = ctx.currentTime;
  const src = ctx.createBufferSource(); src.buffer = noiseBuf;
  const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 2;
  f.frequency.setValueAtTime(400, t); f.frequency.exponentialRampToValueAtTime(2500, t + 0.15);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.12, t + 0.05); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
  src.connect(f).connect(g).connect(sfxBus); src.start(t); src.stop(t + 0.2);
}

export function boing() {
  if (!ctx) return;
  const t = ctx.currentTime;
  const o = ctx.createOscillator(); o.type = 'sine';
  o.frequency.setValueAtTime(420, t); o.frequency.exponentialRampToValueAtTime(110, t + 0.45);
  const lfo = ctx.createOscillator(); lfo.frequency.value = 18;
  const lg = ctx.createGain(); lg.gain.value = 25; lfo.connect(lg).connect(o.frequency);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.25, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
  o.connect(g).connect(sfxBus); o.start(t); lfo.start(t); o.stop(t + 0.55); lfo.stop(t + 0.55);
}

export function bonk() {
  if (!ctx) return;
  const t = ctx.currentTime;
  tone(t, 520, 0.12, { type: 'square', gain: 0.08 });
  tone(t + 0.05, 260, 0.18, { type: 'triangle', gain: 0.15 });
}

export function shot() {
  if (!ctx) return;
  const t = ctx.currentTime;
  noise(t, 0.1, { type: 'bandpass', freq: 1800, q: 0.6, gain: 0.45 });
  const o = ctx.createOscillator(); o.type = 'square';
  o.frequency.setValueAtTime(900, t); o.frequency.exponentialRampToValueAtTime(120, t + 0.12);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.12, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
  o.connect(g).connect(sfxBus); o.start(t); o.stop(t + 0.16);
}

// Clink metálico de la bola contra un deflector
export function ping(s = 0.5) {
  if (!ctx) return;
  const t = ctx.currentTime;
  tone(t, 1900 + Math.random() * 500, 0.09, { type: 'triangle', gain: 0.04 + 0.08 * s });
  noise(t, 0.03, { freq: 5000, q: 3, gain: 0.05 + 0.06 * s });
}
