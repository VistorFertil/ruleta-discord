// Modo 3D: arena en primera persona sobre una ruleta gigante.
// Usa la misma física del servidor que el modo caos 2D; aquí solo se dibuja
// y se mandan movimiento ('bat') y disparos ('shoot').
import * as THREE from 'three';
import { WHEEL } from '../shared/roulette.js';
import { GEO, BAT, S3D, EYE3D, BALL3D, ballHeight3D, diamondPsi } from '../shared/chaos.js';
import { drawWheel } from './wheel.js';

const TAU = Math.PI * 2;
const SEG = TAU / WHEEL.length;
const MOVE_SPEED = 3.2; // unidades de mundo por segundo
const LIMIT = 1.12;     // límite de movimiento (coordenadas normalizadas)
const CONE_H = 1.1;     // altura del cono central

// Altura del cono central a un radio normalizado (0 fuera del cono)
const coneHeightAt = (rho) => CONE_H * Math.max(0, Math.min(1, (GEO.cone * S3D - rho * S3D) / (GEO.cone * S3D - 1.2)));

export class Arena3D {
  constructor(root, { send, serverNow, me, nameOf, colorOf, onEvent }) {
    this.root = root;
    this.send = send;
    this.serverNow = serverNow;
    this.me = me;
    this.nameOf = nameOf;
    this.colorOf = colorOf;
    this.onEvent = onEvent;
    this.active = false;
    this.frame = null;
    this.avatars = new Map();
    this.tracers = [];
    this.keys = new Set();
    this.yaw = 0;
    this.pitch = -0.08;
    this.pos = { x: 0, y: 1.08 };
    this.lastSent = 0;
    this.lastShot = 0;
    this.locked = false;
    this.fallback = false; // sin pointer lock: arrastrar para mirar, clic para disparar
    this.drag = null;
    this.touch = { move: null, look: null };
    this.tmp = new THREE.Vector3();
    this.buildDom();
    this.buildScene();
    this.bindInput();
  }

  // ---------- DOM y HUD ----------

  buildDom() {
    const r = this.root;
    r.innerHTML = `
      <canvas class="a3-canvas"></canvas>
      <div class="a3-cross"></div>
      <div class="a3-top"><span class="a3-phase">¡A disparar!</span></div>
      <div class="a3-feed"></div>
      <div class="a3-pops"></div>
      <div class="a3-help">WASD para moverte · mouse para apuntar · clic para disparar</div>
      <div class="a3-stun hidden">¡ATURDIDO!</div>
      <div class="a3-result hidden"></div>
      <button class="a3-exit">Volver a 2D</button>
      <div class="a3-joy hidden"><div class="a3-knob"></div></div>`;
    this.canvas = r.querySelector('.a3-canvas');
    this.$ = (s) => r.querySelector(s);
    this.$('.a3-exit').addEventListener('click', (e) => {
      e.stopPropagation();
      this.onEvent?.({ type: 'exit3d' });
    });
  }

  // ---------- Escena ----------

  buildScene() {
    const renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true });
    renderer.setPixelRatio(Math.min(1.5, window.devicePixelRatio || 1));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer = renderer;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x061209);
    scene.fog = new THREE.Fog(0x061209, 18, 55);
    this.scene = scene;

    this.camera = new THREE.PerspectiveCamera(72, 1, 0.05, 200);

    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.25;
    scene.add(new THREE.HemisphereLight(0xfff1d6, 0x1d4a30, 1.4));
    scene.add(new THREE.AmbientLight(0xffffff, 0.35));
    const sun = new THREE.DirectionalLight(0xfff0d0, 2.4);
    sun.position.set(8, 22, 6);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    Object.assign(sun.shadow.camera, { left: -14, right: 14, top: 14, bottom: -14, near: 1, far: 60 });
    scene.add(sun);
    const glow = new THREE.PointLight(0xffd27a, 60, 40, 1.6);
    glow.position.set(0, 7, 0);
    scene.add(glow);

    // Paño de la mesa
    const felt = new THREE.Mesh(
      new THREE.CircleGeometry(60, 64),
      new THREE.MeshStandardMaterial({ color: 0x0d5c34, roughness: 0.95 }),
    );
    felt.rotation.x = -Math.PI / 2;
    felt.position.y = -0.02;
    felt.receiveShadow = true;
    scene.add(felt);

    // Rueda: textura generada con el mismo dibujo del modo 2D
    const tex = document.createElement('canvas');
    tex.width = tex.height = 1024;
    drawWheel(tex.getContext('2d'), 0, null, { pointer: false });
    const texture = new THREE.CanvasTexture(tex);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 8;
    const discR = S3D * (512 / 506); // drawWheel deja 6 px de margen
    const disc = new THREE.Mesh(
      new THREE.CircleGeometry(discR, 128),
      new THREE.MeshStandardMaterial({ map: texture, roughness: 0.55, metalness: 0.1 }),
    );
    disc.rotation.x = -Math.PI / 2;
    disc.receiveShadow = true;
    this.wheel = new THREE.Group();
    this.wheel.add(disc);

    // Cono central (la bola no puede subir) con anillos dorados
    const gold = new THREE.MeshStandardMaterial({ color: 0xd8b45a, metalness: 0.85, roughness: 0.25 });
    const cone = new THREE.Mesh(
      new THREE.CylinderGeometry(1.2, GEO.cone * S3D, CONE_H, 64),
      new THREE.MeshStandardMaterial({ color: 0x6b3d1c, roughness: 0.55, metalness: 0.15 }),
    );
    cone.position.y = CONE_H / 2;
    cone.castShadow = true;
    cone.receiveShadow = true;
    this.wheel.add(cone);
    for (const [r, y] of [[1.2, CONE_H], [GEO.cone * S3D, 0.03]]) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(r, 0.07, 8, 64), gold);
      ring.rotation.x = Math.PI / 2;
      ring.position.y = y;
      this.wheel.add(ring);
    }
    const knob = new THREE.Mesh(new THREE.SphereGeometry(0.3, 16, 12), gold);
    knob.position.y = CONE_H + 0.05;
    this.wheel.add(knob);

    // Divisores entre bolsillos (metálicos, giran con la rueda)
    const fretLen = (GEO.track - GEO.cone) * S3D - 0.1;
    const fretGeo = new THREE.BoxGeometry(0.05, 0.13, fretLen);
    for (let i = 0; i < GEO.frets; i++) {
      const psi = ((i + 0.5) * Math.PI * 2) / GEO.frets;
      const fret = new THREE.Mesh(fretGeo, gold);
      const rc = ((GEO.track + GEO.cone) / 2) * S3D;
      fret.position.set(Math.sin(psi) * rc, 0.06, -Math.cos(psi) * rc);
      fret.rotation.y = Math.PI - psi;
      this.wheel.add(fret);
    }
    // Deflectores en forma de diamante
    const diaGeo = new THREE.OctahedronGeometry(GEO.diamondR * S3D * 1.05);
    for (let k = 0; k < GEO.diamonds; k++) {
      const psi = diamondPsi(k);
      const d = new THREE.Mesh(diaGeo, gold);
      d.scale.y = 0.85;
      d.position.set(Math.sin(psi) * GEO.diamondRho * S3D, 0.28, -Math.cos(psi) * GEO.diamondRho * S3D);
      d.castShadow = true;
      this.wheel.add(d);
    }
    scene.add(this.wheel);

    // Pista inclinada y aro de madera (fijos)
    const wood = new THREE.MeshStandardMaterial({ color: 0x5a3418, roughness: 0.6, metalness: 0.05 });
    const track = new THREE.Mesh(
      new THREE.CylinderGeometry(S3D * 1.0, S3D * 0.86, 0.75, 128, 1, true),
      new THREE.MeshStandardMaterial({ color: 0x24170c, roughness: 0.8, side: THREE.DoubleSide }),
    );
    track.position.y = 0.3;
    track.receiveShadow = true;
    scene.add(track);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(S3D * 1.0, 0.35, 16, 128), wood);
    rim.rotation.x = Math.PI / 2;
    rim.position.y = 0.68;
    rim.castShadow = true;
    scene.add(rim);
    const rimGold = new THREE.Mesh(new THREE.TorusGeometry(S3D * 0.86, 0.06, 8, 128), gold);
    rimGold.rotation.x = Math.PI / 2;
    rimGold.position.y = 0.0;
    scene.add(rimGold);

    // Bola
    this.ball = new THREE.Mesh(
      new THREE.SphereGeometry(BALL3D, 32, 24),
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.15, metalness: 0.2, emissive: 0x333333 }),
    );
    this.ball.castShadow = true;
    scene.add(this.ball);
    const halo = new THREE.Mesh(
      new THREE.RingGeometry(BALL3D * 1.4, BALL3D * 1.9, 32),
      new THREE.MeshBasicMaterial({ color: 0xffe48a, transparent: true, opacity: 0.6, side: THREE.DoubleSide }),
    );
    halo.rotation.x = -Math.PI / 2;
    this.halo = halo;
    scene.add(halo);

    // Croupier gigante
    this.elephant = buildElephant();
    this.elephant.scale.setScalar(1.25);
    scene.add(this.elephant);
    this.eleState = { x: 0, y: 0, face: 0, pushAt: 0, throwAt: 0 };
    this.rotNow = 0;

    // Mi pistola (pegada a la cámara)
    this.gun = buildGun(0xd9b65c);
    this.gun.scale.setScalar(0.7);
    this.gun.position.set(0.24, -0.2, -0.5);
    this.camera.add(new THREE.PointLight(0xffffff, 1.2, 2));
    this.camera.add(this.gun);
    this.rig = new THREE.Group();   // la cámara va sobre la rueda: giras con ella
    this.wheel.add(this.rig);
    this.rig.add(this.camera);

    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  resize() {
    const w = this.root.clientWidth || window.innerWidth;
    const h = this.root.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  // ---------- Ciclo ----------

  start() {
    this.active = true;
    this.frame = null;
    this.root.classList.remove('hidden');
    this.$('.a3-result').classList.add('hidden');
    this.$('.a3-feed').innerHTML = '';
    // Aparece en un punto al azar del borde, mirando al centro
    const a = Math.random() * TAU;
    this.pos = { x: Math.sin(a) * 0.62, y: -Math.cos(a) * 0.62 };
    this.yaw = Math.atan2(this.pos.x, this.pos.y);
    this.pitch = -0.12;
    this.resize();
    this.sendPos(true);
    const coarse = window.matchMedia?.('(pointer: coarse)').matches;
    this.$('.a3-joy').classList.toggle('hidden', !coarse);
    this.$('.a3-help').textContent = coarse
      ? 'Joystick para moverte · arrastra para mirar · toca para disparar'
      : this.fallback
        ? 'WASD para moverte · arrastra para mirar · clic para disparar'
        : 'Clic para capturar el mouse · WASD para moverte · clic para disparar';
    this.$('.a3-help').classList.remove('fade');
    clearTimeout(this.helpTimer);
    this.helpTimer = setTimeout(() => this.$('.a3-help').classList.add('fade'), 4500);
    this.last = performance.now();
    cancelAnimationFrame(this.raf);
    const loop = () => {
      if (!this.active) return;
      this.tick();
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  // Muestra el número ganador y cierra la arena
  finish(n, colorName) {
    if (!this.active) return;
    const el = this.$('.a3-result');
    el.innerHTML = `<div class="a3-num ${colorName}">${n}</div>`;
    el.classList.remove('hidden');
    clearTimeout(this.closeTimer);
    this.closeTimer = setTimeout(() => this.stop(), 2200);
  }

  stop() {
    this.active = false;
    cancelAnimationFrame(this.raf);
    this.root.classList.add('hidden');
    if (document.pointerLockElement === this.canvas) document.exitPointerLock?.();
    this.keys.clear();
  }

  onFrame(f) {
    this.frame = f;
    for (const e of f.ev || []) this.handleEvent(e);
  }

  handleEvent(e) {
    const name = (id) => (id === this.me() ? 'Tú' : this.nameOf(id));
    if (e.type === 'shot') {
      this.addTracer(e.o, e.p, e.by === this.me() ? 0xffe48a : new THREE.Color(this.colorOf(e.by)).getHex());
    } else if (e.type === 'hit') {
      this.pop(new THREE.Vector3(e.x * S3D, 1.0, e.y * S3D), pick(['¡PUM!', '¡TOMA!', '¡ZAS!']), '#ffe48a');
      this.feed(`${name(e.by)} le dio a la bola`);
    } else if (e.type === 'bonk') {
      this.pop(new THREE.Vector3(e.x * S3D, 1.2, e.y * S3D), '¡BONK!', '#ffe48a');
      this.feed(`${name(e.by)} noqueó a ${e.who === this.me() ? 'ti' : this.nameOf(e.who)}`);
    } else if (e.type === 'block') {
      this.pop(new THREE.Vector3(e.x * S3D, 3.4, e.y * S3D), '¡Bloqueado!', '#7fd3ff');
    } else if (e.type === 'throw') {
      this.eleState.throwAt = performance.now();
    } else if (e.type === 'push') {
      this.eleState.pushAt = performance.now();
      this.pop(new THREE.Vector3(e.x * S3D, 3.6, e.y * S3D), '¡FUERA!', '#ff6b6b');
      this.feed(`El croupier sacó a ${e.who === this.me() ? 'ti' : this.nameOf(e.who)}`);
    }
  }

  // ---------- Entrada ----------

  bindInput() {
    const c = this.canvas;
    c.addEventListener('mousedown', (e) => {
      if (!this.active || e.button !== 0) return;
      if (this.locked) return this.shoot();
      if (!this.fallback && c.requestPointerLock) {
        try {
          const p = c.requestPointerLock();
          if (p?.catch) p.catch(() => { this.fallback = true; });
        } catch { this.fallback = true; }
      }
      this.drag = { x: e.clientX, y: e.clientY, moved: false };
    });
    window.addEventListener('mousemove', (e) => {
      if (!this.active) return;
      if (this.locked) {
        this.look(e.movementX, e.movementY);
      } else if (this.drag) {
        const dx = e.clientX - this.drag.x, dy = e.clientY - this.drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 4) this.drag.moved = true;
        if (this.drag.moved) this.look(dx, dy);
        this.drag.x = e.clientX; this.drag.y = e.clientY;
      }
    });
    window.addEventListener('mouseup', (e) => {
      if (!this.active || !this.drag) return;
      const d = this.drag;
      this.drag = null;
      if (!d.moved && !this.locked && this.fallback) this.shoot(e.clientX, e.clientY);
    });
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === c;
    });
    document.addEventListener('pointerlockerror', () => { this.fallback = true; });
    window.addEventListener('keydown', (e) => {
      if (!this.active) return;
      this.keys.add(e.code);
      if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
      if (e.code === 'Space') this.shoot();
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));

    // Táctil: joystick a la izquierda, mirar/disparar a la derecha
    const joy = this.$('.a3-joy');
    c.addEventListener('touchstart', (e) => {
      if (!this.active) return;
      for (const t of e.changedTouches) {
        if (!this.touch.look) this.touch.look = { id: t.identifier, x: t.clientX, y: t.clientY, moved: false };
      }
      e.preventDefault();
    }, { passive: false });
    joy.addEventListener('touchstart', (e) => {
      const t = e.changedTouches[0];
      const r = joy.getBoundingClientRect();
      this.touch.move = { id: t.identifier, cx: r.left + r.width / 2, cy: r.top + r.height / 2, dx: 0, dy: 0 };
      e.preventDefault();
      e.stopPropagation();
    }, { passive: false });
    window.addEventListener('touchmove', (e) => {
      if (!this.active) return;
      for (const t of e.changedTouches) {
        const m = this.touch.move, l = this.touch.look;
        if (m && t.identifier === m.id) {
          m.dx = Math.max(-1, Math.min(1, (t.clientX - m.cx) / 50));
          m.dy = Math.max(-1, Math.min(1, (t.clientY - m.cy) / 50));
          this.$('.a3-knob').style.transform = `translate(${m.dx * 30}px, ${m.dy * 30}px)`;
        } else if (l && t.identifier === l.id) {
          const dx = t.clientX - l.x, dy = t.clientY - l.y;
          if (Math.abs(dx) + Math.abs(dy) > 6) l.moved = true;
          if (l.moved) this.look(dx * 1.5, dy * 1.5);
          l.x = t.clientX; l.y = t.clientY;
        }
      }
    }, { passive: true });
    window.addEventListener('touchend', (e) => {
      for (const t of e.changedTouches) {
        if (this.touch.move?.id === t.identifier) {
          this.touch.move = null;
          this.$('.a3-knob').style.transform = '';
        }
        if (this.touch.look?.id === t.identifier) {
          if (!this.touch.look.moved) this.shoot(t.clientX, t.clientY);
          this.touch.look = null;
        }
      }
    });
  }

  look(dx, dy) {
    this.yaw -= dx * 0.0032;
    this.pitch = Math.max(-1.2, Math.min(1.0, this.pitch - dy * 0.0032));
  }

  stunned() {
    return !!this.frame?.bats.find((b) => b.id === this.me())?.stun;
  }

  // Dispara por el centro de la mira, o por el punto (sx, sy) de la pantalla
  shoot(sx, sy) {
    if (!this.active || !this.frame || this.frame.locked || this.stunned()) return;
    const t = performance.now();
    if (t - this.lastShot < 400) return;
    this.lastShot = t;
    const ray = new THREE.Raycaster();
    let ndc = new THREE.Vector2(0, 0);
    if (sx != null && !this.locked) {
      const r = this.canvas.getBoundingClientRect();
      ndc = new THREE.Vector2(((sx - r.left) / r.width) * 2 - 1, -((sy - r.top) / r.height) * 2 + 1);
    }
    this.scene.updateMatrixWorld(true);
    ray.setFromCamera(ndc, this.camera);
    const d = ray.ray.direction;
    this.sendPos(true);
    this.send({ t: 'shoot', d: [+d.x.toFixed(4), +d.y.toFixed(4), +d.z.toFixed(4)] });
    this.recoil = 1;
    this.onEvent?.({ type: 'myshot' });
  }

  // La rueda te arrastra, así que el servidor recibe tu posición en el mundo (no la local)
  sendPos(force) {
    const t = performance.now();
    if (!force && t - this.lastSent < 40) return;
    this.lastSent = t;
    const w = toWorld(this.pos.x, this.pos.y, this.rotNow);
    this.send({ t: 'pos', x: +w.x.toFixed(3), y: +w.y.toFixed(3) });
  }

  // ---------- Cuadro a cuadro ----------

  tick() {
    const now = performance.now();
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    const f = this.frame;
    const me = this.me();
    const meSrv = f?.bats.find((b) => b.id === me);
    const stun = !!meSrv?.stun;

    // Rueda (extrapolada). El jugador y la cámara viven en su marco de referencia.
    const sdt = f ? Math.max(0, Math.min(0.12, (this.serverNow() - f.ts) / 1000)) : 0;
    const rot = f ? f.rot + f.rw * sdt : 0;
    this.rotNow = rot;
    this.wheel.rotation.y = -rot;

    // Movimiento
    if (stun && meSrv) {
      const l = toLocal(meSrv.x, meSrv.y, rot);
      this.pos.x += (l.x - this.pos.x) * 0.25;
      this.pos.y += (l.y - this.pos.y) * 0.25;
    } else {
      let fx = 0, fz = 0;
      const k = this.keys;
      if (k.has('KeyW') || k.has('ArrowUp')) fz -= 1;
      if (k.has('KeyS') || k.has('ArrowDown')) fz += 1;
      if (k.has('KeyA')) fx -= 1;
      if (k.has('KeyD')) fx += 1;
      if (k.has('ArrowLeft')) this.yaw += 2.2 * dt;
      if (k.has('ArrowRight')) this.yaw -= 2.2 * dt;
      if (this.touch.move) { fx += this.touch.move.dx; fz += this.touch.move.dy; }
      const len = Math.hypot(fx, fz);
      if (len > 0) {
        fx /= Math.max(1, len); fz /= Math.max(1, len);
        const s = Math.sin(this.yaw), c = Math.cos(this.yaw);
        const wx = fx * c + fz * s;
        const wz = -fx * s + fz * c;
        this.pos.x = clamp(this.pos.x + (wx * MOVE_SPEED * dt) / S3D, -LIMIT, LIMIT);
        this.pos.y = clamp(this.pos.y + (wz * MOVE_SPEED * dt) / S3D, -LIMIT, LIMIT);
      }
    }
    this.sendPos();

    // Cámara (hija de la rueda)
    const bob = stun ? Math.sin(now / 50) * 0.08 : 0;
    this.camera.position.set(this.pos.x * S3D, EYE3D + bob, this.pos.y * S3D);
    this.camera.rotation.set(this.pitch + (stun ? Math.sin(now / 80) * 0.15 : 0), this.yaw, stun ? Math.sin(now / 70) * 0.2 : 0, 'YXZ');
    this.recoil = Math.max(0, (this.recoil || 0) - dt * 6);
    this.gun.position.z = -0.5 + this.recoil * 0.08;
    this.gun.rotation.x = this.recoil * 0.35;

    if (f) {
      // Croupier
      const es = this.eleState;
      const mvx = f.c[0] - es.x, mvy = f.c[1] - es.y;
      es.x += mvx * 0.3; es.y += mvy * 0.3;
      if (f.hold) es.face = Math.atan2(es.x, es.y);          // mira hacia afuera para lanzar
      else if (Math.hypot(mvx, mvy) > 0.002) es.face = Math.atan2(mvx, mvy);
      const pushK = Math.max(0, 1 - (now - es.pushAt) / 350);
      const throwK = Math.max(0, 1 - (now - es.throwAt) / 450);
      const el = this.elephant;
      el.position.set(es.x * S3D, coneHeightAt(Math.hypot(es.x, es.y)) + (f.hold ? 0 : Math.abs(Math.sin(now / 140)) * 0.25), es.y * S3D);
      el.rotation.y = lerpAngle(el.rotation.y, es.face, f.hold ? 0.3 : 0.15);
      const u = el.userData;
      u.trunk.rotation.x = f.hold ? -1.35 + Math.sin(now / 55) * 0.07 : -0.4 - pushK * 1.2 + Math.sin(now / 200) * 0.15 + throwK * 1.3;
      u.head.rotation.x = f.hold ? -0.3 : throwK * 0.45;
      u.earL.rotation.y = 0.3 + Math.sin(now / 110) * 0.25;
      u.earR.rotation.y = -0.3 - Math.sin(now / 110) * 0.25;
      el.updateMatrixWorld(true);

      // Bola: extrapolada con su velocidad; mientras la sostiene va en la punta de la trompa
      let bx, by, bz, rho;
      if (f.locked) {
        const a = rot + f.pocket * SEG;
        bx = Math.sin(a) * GEO.rest; by = -Math.cos(a) * GEO.rest; bz = 0;
      } else {
        bx = f.bx + f.bvx * sdt; by = f.by + f.bvy * sdt; bz = Math.max(0, f.bz);
      }
      rho = Math.hypot(bx, by) || 1e-6;
      if (!f.locked) {
        const rc = clamp(rho, GEO.cone + 0.032, GEO.wall - 0.032);
        bx *= rc / rho; by *= rc / rho; rho = rc;
      }
      if (f.hold) {
        u.tip.getWorldPosition(this.tmp);
        this.ball.position.copy(this.tmp);
        this.ball.position.y += BALL3D * 0.8;
      } else {
        this.ball.position.set(bx * S3D, ballHeight3D(rho) + bz * S3D, by * S3D);
      }
      this.halo.position.set(this.ball.position.x, 0.02 + (rho > 0.84 ? 0.3 : 0), this.ball.position.z);
      this.halo.material.opacity = f.locked || f.hold ? 0 : 0.35 + 0.25 * Math.sin(now / 120);
      this.halo.visible = !f.hold;

      // Otros jugadores
      const seen = new Set();
      for (const b of f.bats) {
        if (b.id === me) continue;
        seen.add(b.id);
        let av = this.avatars.get(b.id);
        if (!av) {
          av = buildAvatar(this.colorOf(b.id), this.nameOf(b.id));
          av.position.set(b.x * S3D, 0, b.y * S3D);
          this.scene.add(av);
          this.avatars.set(b.id, av);
        }
        const px = av.position.x, pz = av.position.z;
        av.position.x += (b.x * S3D - px) * 0.4;
        av.position.z += (b.y * S3D - pz) * 0.4;
        const toBall = Math.atan2(this.ball.position.x - av.position.x, this.ball.position.z - av.position.z);
        av.rotation.y = lerpAngle(av.rotation.y, toBall + Math.PI, 0.2);
        av.userData.body.rotation.z = b.stun ? Math.sin(now / 60) * 0.5 : 0;
        av.userData.stars.visible = b.stun;
        av.userData.stars.rotation.y = now / 200;
        // los de bate (2D) cargan un bate gigante; los de pistola, su arma
        const isBat = b.m === 'b';
        av.userData.batHolder.visible = isBat;
        av.userData.gun.visible = !isBat;
        if (isBat) av.userData.batHolder.rotation.y = -b.a - av.rotation.y;
      }
      for (const [id, av] of this.avatars) {
        if (!seen.has(id)) { this.scene.remove(av); this.avatars.delete(id); }
      }

      // HUD
      this.$('.a3-phase').textContent = f.locked ? 'No va más' : f.hold ? 'El croupier va a lanzar la bola…' : stun ? '¡Aturdido!' : '¡A disparar! Pégale a la bola';
      this.$('.a3-stun').classList.toggle('hidden', !stun);
      this.$('.a3-cross').classList.toggle('hidden', !(this.locked || window.matchMedia?.('(pointer: coarse)').matches));
    }

    // Trazas de disparo
    this.tracers = this.tracers.filter((t) => {
      const k = (now - t.t0) / 180;
      if (k >= 1) { this.scene.remove(t.line); t.line.geometry.dispose(); return false; }
      t.line.material.opacity = 1 - k;
      return true;
    });

    this.renderer.render(this.scene, this.camera);
  }

  addTracer(o, p, color) {
    const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(o[0], o[1] - 0.15, o[2]), new THREE.Vector3(...p)]);
    const line = new THREE.Line(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 1 }));
    this.scene.add(line);
    this.tracers.push({ line, t0: performance.now() });
  }

  // Texto flotante en la posición 3D proyectada a la pantalla
  pop(v, text, color) {
    const p = v.clone().project(this.camera);
    if (p.z > 1) return;
    const el = document.createElement('div');
    el.className = 'a3-pop';
    el.textContent = text;
    el.style.color = color;
    el.style.left = `${(p.x * 0.5 + 0.5) * 100}%`;
    el.style.top = `${(-p.y * 0.5 + 0.5) * 100}%`;
    this.$('.a3-pops').appendChild(el);
    setTimeout(() => el.remove(), 800);
  }

  feed(text) {
    const box = this.$('.a3-feed');
    const el = document.createElement('div');
    el.textContent = text;
    box.prepend(el);
    while (box.children.length > 5) box.lastChild.remove();
    setTimeout(() => el.remove(), 4000);
  }
}

// ---------- Modelos ----------

function buildElephant() {
  const g = new THREE.Group();
  const skin = new THREE.MeshStandardMaterial({ color: 0xa3a3ae, roughness: 0.85 });
  const inner = new THREE.MeshStandardMaterial({ color: 0xece6da, roughness: 0.9 });
  const white = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3 });
  const black = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.3 });

  const body = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 18), skin);
  body.scale.set(0.95, 0.85, 0.85);
  body.position.y = 0.95;
  body.castShadow = true;
  g.add(body);

  // Poncho de retazos con la franja morada
  const poncho = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 1.05, 0.95, 24, 1, true), new THREE.MeshStandardMaterial({ map: ponchoTexture(), roughness: 0.9, side: THREE.DoubleSide }));
  poncho.position.y = 1.0;
  poncho.castShadow = true;
  g.add(poncho);
  const hood = new THREE.Mesh(new THREE.SphereGeometry(0.42, 16, 12, 0, Math.PI), new THREE.MeshStandardMaterial({ color: 0x2f7d7d, roughness: 0.9 }));
  hood.position.set(0.55, 1.55, -0.2);
  hood.rotation.y = -0.6;
  g.add(hood);

  // Patas
  for (const [x, z] of [[-0.45, 0.35], [0.45, 0.35], [-0.45, -0.35], [0.45, -0.35]]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.25, 0.6, 14), skin);
    leg.position.set(x, 0.3, z);
    leg.castShadow = true;
    g.add(leg);
  }

  // Cabeza
  const head = new THREE.Group();
  head.position.set(0, 2.15, 0.35);
  g.add(head);
  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.75, 24, 18), skin);
  skull.castShadow = true;
  head.add(skull);
  const tuft = new THREE.Mesh(new THREE.TorusGeometry(0.12, 0.03, 8, 16, Math.PI * 1.4), black);
  tuft.position.set(0, 0.78, 0);
  tuft.rotation.z = 0.5;
  head.add(tuft);

  const ear = (side) => {
    const e = new THREE.Group();
    e.position.set(0.62 * side, 0.1, -0.05);
    const outer = new THREE.Mesh(new THREE.SphereGeometry(0.62, 18, 12), skin);
    outer.scale.set(0.15, 1, 0.85);
    outer.position.x = 0.35 * side;
    e.add(outer);
    const inn = new THREE.Mesh(new THREE.SphereGeometry(0.5, 18, 12), inner);
    inn.scale.set(0.1, 0.85, 0.7);
    inn.position.set(0.38 * side, 0, 0.06);
    e.add(inn);
    head.add(e);
    return e;
  };
  const earL = ear(-1);
  const earR = ear(1);

  // Ojos saltones
  for (const side of [-1, 1]) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.2, 16, 12), white);
    eye.position.set(0.27 * side, 0.15, 0.6);
    head.add(eye);
    const pupil = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 10), black);
    pupil.position.set(0.27 * side, 0.12, 0.76);
    head.add(pupil);
  }

  // Trompa respingada
  const trunk = new THREE.Group();
  trunk.position.set(0, -0.15, 0.6);
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, -0.35, 0.25), new THREE.Vector3(0, -0.45, 0.6), new THREE.Vector3(0, -0.2, 0.8),
  ]);
  const trunkMesh = new THREE.Mesh(new THREE.TubeGeometry(curve, 20, 0.16, 12), skin);
  trunkMesh.castShadow = true;
  trunk.add(trunkMesh);
  head.add(trunk);
  const tip = new THREE.Object3D();   // punta de la trompa: ahí sostiene la bola
  tip.position.set(0, -0.2, 0.85);
  trunk.add(tip);

  g.userData = { trunk, earL, earR, head, tip };
  return g;
}

function ponchoTexture() {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 256;
  const x = c.getContext('2d');
  x.fillStyle = '#d9c79a'; x.fillRect(0, 0, 512, 256);
  x.fillStyle = '#6b3418'; x.fillRect(260, 40, 200, 216);
  x.fillStyle = '#f0eee8'; x.fillRect(0, 0, 512, 48);
  x.fillStyle = '#7a3a7a'; x.fillRect(0, 10, 512, 10);
  x.fillStyle = '#222';
  for (let i = 0; i < 512; i += 12) x.fillRect(i, 30, 6, 6);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function buildGun(color) {
  const g = new THREE.Group();
  const metal = new THREE.MeshStandardMaterial({ color: 0x6a6a74, metalness: 0.5, roughness: 0.4 });
  const accent = new THREE.MeshStandardMaterial({ color, metalness: 0.6, roughness: 0.3 });
  const barrel = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.1, 0.42), metal);
  barrel.position.z = -0.1;
  g.add(barrel);
  const tip = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.08, 12), accent);
  tip.rotation.x = Math.PI / 2;
  tip.position.z = -0.34;
  g.add(tip);
  const grip = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.18, 0.09), accent);
  grip.position.set(0, -0.12, 0.05);
  grip.rotation.x = 0.25;
  g.add(grip);
  return g;
}

function buildAvatar(color, name) {
  const g = new THREE.Group();
  const body = new THREE.Group();
  g.add(body);
  const mat = new THREE.MeshStandardMaterial({ color: new THREE.Color(color), roughness: 0.6 });
  const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.28, 0.6, 16), mat);
  torso.position.y = 0.4;
  torso.castShadow = true;
  body.add(torso);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.2, 16, 12), new THREE.MeshStandardMaterial({ color: 0xf1d2b0, roughness: 0.7 }));
  head.position.y = 0.88;
  head.castShadow = true;
  body.add(head);
  const gun = buildGun(new THREE.Color(color).getHex());
  gun.scale.setScalar(0.9);
  gun.position.set(0.22, 0.5, -0.2);
  body.add(gun);
  const batHolder = new THREE.Group();
  const batMesh = new THREE.Mesh(
    new THREE.CapsuleGeometry(0.2, BAT.L * S3D - 0.4, 6, 12),
    new THREE.MeshStandardMaterial({ color: 0xc58b45, roughness: 0.6 }),
  );
  batMesh.rotation.z = Math.PI / 2;
  batMesh.position.set((BAT.L * S3D) / 2, 0.7, 0);
  batMesh.castShadow = true;
  batHolder.add(batMesh);
  batHolder.visible = false;
  g.add(batHolder);
  const label = nameSprite(name, color);
  label.position.y = 1.35;
  g.add(label);
  const stars = new THREE.Group();
  for (let i = 0; i < 3; i++) {
    const s = new THREE.Mesh(new THREE.OctahedronGeometry(0.06), new THREE.MeshBasicMaterial({ color: 0xffe48a }));
    s.position.set(Math.cos((i * TAU) / 3) * 0.3, 1.15, Math.sin((i * TAU) / 3) * 0.3);
    stars.add(s);
  }
  stars.visible = false;
  g.add(stars);
  g.userData = { body, stars, batHolder, gun };
  return g;
}

function nameSprite(name, color) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 64;
  const x = c.getContext('2d');
  x.font = '700 30px system-ui, sans-serif';
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  x.lineWidth = 6;
  x.strokeStyle = 'rgba(0,0,0,.8)';
  x.strokeText(name, 128, 32);
  x.fillStyle = '#fff';
  x.fillText(name, 128, 32);
  x.fillStyle = color;
  x.fillRect(78, 54, 100, 5);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false }));
  s.scale.set(1.2, 0.3, 1);
  return s;
}

// Coordenadas normalizadas entre el marco de la rueda (local) y el mundo
function toWorld(x, y, rot) {
  const a = Math.atan2(x, -y) + rot, r = Math.hypot(x, y);
  return { x: Math.sin(a) * r, y: -Math.cos(a) * r };
}
function toLocal(x, y, rot) {
  const a = Math.atan2(x, -y) - rot, r = Math.hypot(x, y);
  return { x: Math.sin(a) * r, y: -Math.cos(a) * r };
}

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
function lerpAngle(a, b, k) {
  let d = ((b - a + Math.PI) % TAU + TAU) % TAU - Math.PI;
  return a + d * k;
}
