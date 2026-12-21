import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import {
  ISLAND_HALF, WATER_LEVEL, addGlowRim, createCrystalGeometry, createFireflyGeometry, heightAt,
} from './Terrarium.js';
import { poolDistance } from './LiquidShader.js';

/* ================================================================== */
/* Tunables                                                            */
/* ================================================================== */

export const MAX_ENTITIES = 320;
const MAX_SPAWN_PER_CALL = 200;
const MAX_SPEED = 60;
const ESCAPE_RADIUS = 34;
const CALLBACK_BUDGET_MS = 220; // a single script call may never block longer than this
const SLOW_FRAME_MS = 26; // sustained per-rule cost that trips the breaker
const SLOW_FRAME_LIMIT = 24;

const { clamp } = THREE.MathUtils;

/** Every environment value a law can bend: default, and the range it is held to. */
const ENV_SCHEMA = {
  'gravity': { value: new THREE.Vector3(0, -9.81, 0), min: -60, max: 60 },
  'timeScale': { value: 1, min: 0, max: 4 },
  'walls': { value: 1, min: 0, max: 1 },
  'liquid.colorDeep': { value: new THREE.Color('#0b2a34') },
  'liquid.colorShallow': { value: new THREE.Color('#a9bdc4') },
  'liquid.metalness': { value: 0.8, min: 0, max: 1 },
  'liquid.waveSpeed': { value: 0.8, min: 0, max: 8 },
  'liquid.waveHeight': { value: 0.17, min: 0, max: 1.4 },
  'liquid.viscosity': { value: 0.6, min: 0, max: 1 },
  'liquid.emissiveColor': { value: new THREE.Color('#1fb7ad') },
  'liquid.emissiveStrength': { value: 0.03, min: 0, max: 5 },
  'atmosphere.background': { value: new THREE.Color('#173443') },
  'atmosphere.fogColor': { value: new THREE.Color('#0e2530') },
  'atmosphere.fogDensity': { value: 0.0055, min: 0, max: 0.05 },
  'atmosphere.sunColor': { value: new THREE.Color('#cfe4ff') },
  'atmosphere.sunIntensity': { value: 2.4, min: 0, max: 8 },
  'atmosphere.ambientColor': { value: new THREE.Color('#8fb4c8') },
  'atmosphere.ambientIntensity': { value: 0.7, min: 0, max: 4 },
  'atmosphere.bloomStrength': { value: 0.5, min: 0, max: 2.5 },
};

const ATMOSPHERE_ALIASES = {
  backgroundColor: 'background', bloom: 'bloomStrength', fog: 'fogColor',
  lightColor: 'sunColor', lightIntensity: 'sunIntensity', ambient: 'ambientColor',
};

const SHAPES = ['sphere', 'icosahedron', 'octahedron', 'box', 'torus', 'crystal', 'firefly'];

/* ================================================================== */
/* Input sanitising                                                    */
/* ================================================================== */

const num = (v, fallback = 0) => (Number.isFinite(+v) && v !== null && v !== '' ? +v : fallback);

/** Accepts (x, y, z), a Vector3-like object or an array; never yields NaN. */
function readVec(target, x, y, z, limit = 1e4) {
  if (Array.isArray(x)) [x, y, z] = x;
  else if (x && typeof x === 'object') ({ x, y, z } = x);
  return target.set(clamp(num(x), -limit, limit), clamp(num(y), -limit, limit), clamp(num(z), -limit, limit));
}

function readColor(value, fallback = '#ffffff') {
  if (value?.isColor) return value.clone();
  if (Array.isArray(value) && value.length >= 3) return new THREE.Color(num(value[0]), num(value[1]), num(value[2]));
  try {
    return new THREE.Color(value ?? fallback);
  } catch {
    return new THREE.Color(fallback);
  }
}

const finite3 = (v) => Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);

/* ================================================================== */
/* Script compilation: loop guard + accidental-global shadowing        */
/* ================================================================== */

const loopGuard = {
  deadline: 0,
  ticks: 0,
  begin() {
    this.deadline = performance.now() + CALLBACK_BUDGET_MS;
    this.ticks = 0;
  },
  /** Injected into loop conditions; throws once a script overruns its budget. */
  check() {
    if ((++loopGuard.ticks & 511) === 0 && performance.now() > loopGuard.deadline) {
      throw new Error('Loop ran too long and was stopped (possible infinite loop)');
    }
    return true;
  },
};

/** Marks which characters of `src` are real code rather than strings, comments or regexes. */
function codeMask(src) {
  const mask = new Uint8Array(src.length);
  const templateDepths = [];
  let depth = 0;
  let i = 0;
  let lastSignificant = '';
  const skipQuoted = (quote) => {
    i++;
    while (i < src.length && src[i] !== quote) i += src[i] === '\\' ? 2 : 1;
    i++;
    lastSignificant = quote;
  };
  const skipTemplate = () => {
    while (i < src.length) {
      if (src[i] === '\\') i += 2;
      else if (src[i] === '`') { i++; lastSignificant = '`'; return; }
      else if (src[i] === '$' && src[i + 1] === '{') { templateDepths.push(depth++); i += 2; lastSignificant = '{'; return; }
      else i++;
    }
  };
  while (i < src.length) {
    const ch = src[i];
    if (ch === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (ch === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? src.length : e + 2; continue; }
    if (ch === '"' || ch === "'") { skipQuoted(ch); continue; }
    if (ch === '`') { i++; skipTemplate(); continue; }
    if (ch === '/' && /[(,=:[!&|?{};+\-*%<>~^]|^$/.test(lastSignificant)) {
      let inClass = false;
      i++;
      while (i < src.length && src[i] !== '\n' && (inClass || src[i] !== '/')) {
        if (src[i] === '\\') i++;
        else if (src[i] === '[') inClass = true;
        else if (src[i] === ']') inClass = false;
        i++;
      }
      i++;
      lastSignificant = ')';
      continue;
    }
    if (ch === '{') depth++;
    if (ch === '}') {
      depth--;
      if (templateDepths.length && templateDepths[templateDepths.length - 1] === depth) {
        templateDepths.pop();
        i++;
        skipTemplate();
        continue;
      }
    }
    mask[i] = 1;
    if (!/\s/.test(ch)) lastSignificant = ch;
    i++;
  }
  return mask;
}

/** Rewrites `while (c)` and `for (a; c; b)` so each iteration passes the guard. */
export function guardLoops(src) {
  const mask = codeMask(src);
  const inserts = [];
  const pattern = /\b(while|for)\b\s*\(/g;
  for (let m; (m = pattern.exec(src)); ) {
    if (!mask[m.index] || src[m.index - 1] === '.') continue;
    const open = m.index + m[0].length - 1;
    let depth = 0;
    let close = -1;
    const semis = [];
    for (let i = open; i < src.length; i++) {
      if (!mask[i]) continue;
      if ('([{'.includes(src[i])) depth++;
      else if (')]}'.includes(src[i])) { if (--depth === 0) { close = i; break; } }
      else if (src[i] === ';' && depth === 1) semis.push(i);
    }
    if (close < 0) continue;
    if (m[1] === 'while') inserts.push([open + 1, '__tick() && ('], [close, ')']);
    else if (semis.length === 2) {
      const empty = !src.slice(semis[0] + 1, semis[1]).trim();
      inserts.push([semis[0] + 1, empty ? ' __tick()' : ' __tick() && ('], [semis[1], empty ? '' : ')']);
    }
  }
  inserts.sort((a, b) => b[0] - a[0]);
  let out = src;
  for (const [at, text] of inserts) out = out.slice(0, at) + text + out.slice(at);
  return out;
}

// Generated code only needs `world` and `THREE`. Shadowing the rest catches honest
// mistakes (timers that would escape the circuit breaker, DOM or storage access).
// It is a guard rail, not a security boundary: `new Function` cannot provide one.
const SHADOWED = [
  'window', 'self', 'globalThis', 'document', 'localStorage', 'sessionStorage', 'indexedDB', 'fetch',
  'XMLHttpRequest', 'WebSocket', 'Worker', 'navigator', 'location', 'parent', 'top', 'Function',
  'setTimeout', 'setInterval', 'requestAnimationFrame', 'alert', 'prompt', 'confirm',
];

export function compileScript(code) {
  const wrap = (body) => `let ${SHADOWED.join(', ')};\n{\n${body}\n}`;
  // Compile the untouched source first so syntax errors describe the author's code.
  const plain = new Function('world', 'THREE', wrap(code));
  try {
    const guarded = new Function('world', 'THREE', '__tick', wrap(guardLoops(code)));
    return (world, three) => guarded(world, three, loopGuard.check);
  } catch {
    return plain;
  }
}

/* ================================================================== */
/* Ribbon trails                                                       */
/* ================================================================== */

/** All trails of one spawn batch, drawn as camera-facing ribbons in one call. */
class TrailBatch {
  constructor(entities, colors, { length = 30, width = 0.05 }) {
    this.points = clamp(Math.round(length), 4, 90);
    this.entities = entities;
    this.clock = 0;
    const n = this.points;
    const verts = entities.length * n * 2;
    this.pos = new Float32Array(verts * 3);
    this.dir = new Float32Array(verts * 3);
    const side = new Float32Array(verts);
    const fade = new Float32Array(verts);
    const color = new Float32Array(verts * 3);
    const index = [];
    this.history = entities.map((e) => {
      const h = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) e.position.toArray(h, i * 3);
      return h;
    });
    entities.forEach((_, e) => {
      for (let i = 0; i < n; i++) {
        for (let s = 0; s < 2; s++) {
          const v = (e * n + i) * 2 + s;
          side[v] = s ? 1 : -1;
          fade[v] = 1 - i / (n - 1);
          colors[e].toArray(color, v * 3);
        }
        if (i < n - 1) {
          const a = (e * n + i) * 2;
          index.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
        }
      }
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aDir', new THREE.BufferAttribute(this.dir, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aSide', new THREE.BufferAttribute(side, 1));
    g.setAttribute('aFade', new THREE.BufferAttribute(fade, 1));
    g.setAttribute('aColor', new THREE.BufferAttribute(color, 3));
    g.setIndex(index);
    this.material = new THREE.ShaderMaterial({
      uniforms: { uWidth: { value: width } },
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec3 aDir; attribute float aSide; attribute float aFade; attribute vec3 aColor;
        uniform float uWidth;
        varying vec3 vColor; varying float vSide; varying float vFade;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vec3 d = (modelViewMatrix * vec4(aDir, 0.0)).xyz;
          vec3 across = cross(d, normalize(-mv.xyz));
          float len = length(across);
          if (len > 1e-5) mv.xyz += across / len * aSide * uWidth * (0.25 + 0.75 * aFade);
          vColor = aColor; vSide = aSide; vFade = aFade;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vColor; varying float vSide; varying float vFade;
        void main() {
          // MSAA can extrapolate varyings past their range; pow() of a negative is NaN.
          float edge = clamp(1.0 - abs(vSide), 0.0, 1.0);
          float a = pow(clamp(vFade, 0.0, 1.0), 1.7) * (pow(edge, 1.4) * 1.15 + 0.12 * edge);
          gl_FragColor = vec4(vColor * a, 1.0);
        }`,
    });
    this.mesh = new THREE.Mesh(g, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
  }

  reset(entity) {
    const h = this.history[this.entities.indexOf(entity)];
    if (h) for (let i = 0; i < this.points; i++) entity.position.toArray(h, i * 3);
  }

  update(dt) {
    this.clock += dt;
    const push = this.clock >= 1 / 40;
    if (push) this.clock %= 1 / 40;
    const n = this.points;
    const { pos, dir } = this;
    this.entities.forEach((entity, e) => {
      const h = this.history[e];
      if (push) h.copyWithin(3, 0, (n - 1) * 3);
      entity.position.toArray(h, 0);
      for (let i = 0; i < n; i++) {
        const a = Math.max(i - 1, 0) * 3;
        const b = Math.min(i + 1, n - 1) * 3;
        for (let s = 0; s < 2; s++) {
          const v = ((e * n + i) * 2 + s) * 3;
          for (let k = 0; k < 3; k++) {
            pos[v + k] = h[i * 3 + k];
            dir[v + k] = h[a + k] - h[b + k];
          }
        }
      }
    });
    this.mesh.geometry.attributes.position.needsUpdate = true;
    this.mesh.geometry.attributes.aDir.needsUpdate = true;
  }

  dispose() {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}

/* ================================================================== */
/* Entities                                                            */
/* ================================================================== */

/** Rigid-body facade: rejects NaN and use-after-free, both of which abort the WASM. */
class SafeBody {
  #raw;
  constructor(raw) { this.#raw = raw; }
  _raw() { return this.#raw; }
  _replace(raw) { this.#raw = raw; }
  isValid() { return Boolean(this.#raw); }
  translation() { return this.#raw ? this.#raw.translation() : { x: 0, y: 0, z: 0 }; }
  rotation() { return this.#raw ? this.#raw.rotation() : { x: 0, y: 0, z: 0, w: 1 }; }
  linvel() { return this.#raw ? this.#raw.linvel() : { x: 0, y: 0, z: 0 }; }
  angvel() { return this.#raw ? this.#raw.angvel() : { x: 0, y: 0, z: 0 }; }
  mass() { return this.#raw ? this.#raw.mass() : 0; }
  isKinematic() { return this.#raw ? this.#raw.isKinematic() : false; }
  isDynamic() { return this.#raw ? this.#raw.isDynamic() : false; }
  setTranslation(v) { this.#raw?.setTranslation(readVec(new THREE.Vector3(), v, 0, 0, 500), true); }
  setRotation(q) {
    const r = new THREE.Quaternion(num(q?.x), num(q?.y), num(q?.z), num(q?.w, 1));
    if (r.lengthSq() > 1e-6) this.#raw?.setRotation(r.normalize(), true);
  }
  setLinvel(v) { this.#raw?.setLinvel(readVec(new THREE.Vector3(), v, 0, 0, MAX_SPEED), true); }
  setAngvel(v) { this.#raw?.setAngvel(readVec(new THREE.Vector3(), v, 0, 0, 50), true); }
  applyImpulse(v) { this.#raw?.applyImpulse(readVec(new THREE.Vector3(), v, 0, 0, 1e4), true); }
  applyTorqueImpulse(v) { this.#raw?.applyTorqueImpulse(readVec(new THREE.Vector3(), v, 0, 0, 1e3), true); }
  setGravityScale(s) { this.#raw?.setGravityScale(clamp(num(s, 1), -10, 10), true); }
  setLinearDamping(d) { this.#raw?.setLinearDamping(clamp(num(d), 0, 100)); }
  setAngularDamping(d) { this.#raw?.setAngularDamping(clamp(num(d), 0, 100)); }
  wakeUp() { this.#raw?.wakeUp(); }
}

class Entity {
  constructor({ mesh, groupId, index, config }) {
    this.mesh = mesh;
    this.position = mesh.position; // shared on purpose: moving one moves the other
    this.velocity = new THREE.Vector3();
    this.userData = {};
    this.groupId = groupId;
    this.index = index;
    this.size = config.size;
    this.mass = config.mass;
    this.isKinematic = config.isKinematic;
    this.body = null;
    // Engine bookkeeping, kept off enumeration so scripts see a clean object.
    const hidden = { force: new THREE.Vector3(), impulse: new THREE.Vector3(), lastPos: new THREE.Vector3(), lastVel: new THREE.Vector3(), config, wet: false, alive: true, teleported: false };
    Object.defineProperty(this, '_', { value: hidden });
  }

  /** Continuous push for this frame (scaled by dt). Accepts (x, y, z) or a vector. */
  applyForce(x, y, z) { this._.force.add(readVec(_v1, x, y, z)); }

  /** Instant change of momentum. Accepts (x, y, z) or a vector. */
  applyImpulse(x, y, z) { this._.impulse.add(readVec(_v1, x, y, z)); }

  setPosition(x, y, z) {
    readVec(this.position, x, y, z, 500);
    this._.teleported = true;
  }
}

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _forward = new THREE.Vector3(0, 0, 1);

/* ================================================================== */
/* Engine                                                              */
/* ================================================================== */

export class WorldEngine {
  /**
   * @param {object} deps
   * @param {THREE.Scene} deps.scene
   * @param {import('./Terrarium.js').Terrarium} deps.terrarium
   * @param {(event: object) => void} deps.onEvent  'laws' | 'fault' | 'notice' | 'env'
   */
  static async create(deps) {
    await RAPIER.init();
    return new WorldEngine(deps);
  }

  constructor({ scene, terrarium, onEvent }) {
    this.scene = scene;
    this.terrarium = terrarium;
    this.emit = onEvent ?? (() => {});
    this.root = new THREE.Group();
    this.root.name = 'entities';
    scene.add(this.root);

    this.batches = [];
    this.rules = new Map();
    this.laws = []; // active mutations, oldest first
    this.manual = new Map(); // tweaks made by hand in the control panel
    this.context = null; // law id currently executing
    this.nextLawId = 1;
    this.time = 0;
    this.stats = { physicsMs: 0, scriptMs: 0 };
    this.cursor = { position: new THREE.Vector3(0, 1.2, 0), isDown: false, onIsland: false };

    this.current = {};
    this.target = {};
    for (const [key, spec] of Object.entries(ENV_SCHEMA)) {
      this.current[key] = spec.value.clone ? spec.value.clone() : spec.value;
      this.target[key] = spec.value.clone ? spec.value.clone() : spec.value;
    }

    this.buildState();
    this.buildFacade();
    this.createPhysics();
    this.seedNativeLife();
    this.applyEnvironment();
  }

  /* ---------------------------- public facade ------------------------ */

  /** The only object generated code ever receives. */
  buildFacade() {
    const env = (prefix, aliases = {}) => (options = {}) => {
      for (const [name, value] of Object.entries(options ?? {})) {
        const key = `${prefix}.${aliases[name] ?? name}`;
        if (ENV_SCHEMA[key]) this.setEnv(key, value);
        else console.warn(`[world] unknown ${prefix} option "${name}" ignored`);
      }
    };
    this.world = Object.freeze({
      setGravity: (x, y, z) => this.setEnv('gravity', readVec(new THREE.Vector3(), x, y, z, 60)),
      setTimeScale: (scale) => this.setEnv('timeScale', scale),
      setWalls: (enabled) => this.setEnv('walls', enabled ? 1 : 0),
      setLiquid: env('liquid'),
      setAtmosphere: env('atmosphere', ATMOSPHERE_ALIASES),
      spawnEntities: (config) => this.spawnEntities(config),
      clearEntities: (groupId) => this.clearEntities(groupId),
      getEntities: (groupId) => this.getEntities(groupId),
      addRule: (ruleId, name, updateFn) => this.addRule(ruleId, name, updateFn),
      removeRule: (ruleId) => this.removeRule(ruleId),
      ripple: (x, z, strength = 1) => this.terrarium.liquid.ripple(num(x), num(z), num(strength, 1)),
      getHeightAt: (x, z) => heightAt(clamp(num(x), -10, 10), clamp(num(z), -10, 10)),
      reset: () => this.reset(),
      state: this.state,
    });
  }

  /**
   * Read-only view handed to scripts. Vectors are private copies refreshed before
   * every callback, so `state.cursorPos.sub(...)` in one behaviour cannot corrupt
   * what the next behaviour sees.
   */
  buildState() {
    const engine = this;
    const cursorPos = new THREE.Vector3();
    const gravity = new THREE.Vector3();
    this.entityList = Object.freeze([]);
    this.groupCache = new Map();
    this.refreshState = () => {
      cursorPos.copy(engine.cursor.position);
      gravity.copy(engine.current.gravity);
    };
    this.state = Object.freeze({
      cursorPos,
      gravity,
      get time() { return engine.time; },
      get isMouseDown() { return engine.cursor.isDown; },
      get isCursorOnIsland() { return engine.cursor.onIsland; },
      get timeScale() { return engine.current.timeScale; },
      get entities() { return engine.entityList; },
      waterLevel: WATER_LEVEL,
      halfSize: ISLAND_HALF,
    });
  }

  /* --------------------------- environment --------------------------- */

  coerce(key, value) {
    const spec = ENV_SCHEMA[key];
    if (spec.value.isColor) return readColor(value, `#${spec.value.getHexString()}`);
    if (spec.value.isVector3) return readVec(new THREE.Vector3(), value, 0, 0, spec.max);
    return clamp(num(value, spec.value), spec.min, spec.max);
  }

  setEnv(key, value) {
    const coerced = this.coerce(key, value);
    const law = this.laws.find((l) => l.id === this.context);
    if (law) {
      law.env.set(key, coerced);
      this.manual.delete(key); // a new law overrides an older hand-set value
    } else {
      this.manual.set(key, coerced);
    }
    this.resolveEnv(key);
  }

  /** Hand-tuned values from the control panel sit on top of every law. */
  setManual(key, value) {
    this.manual.set(key, this.coerce(key, value));
    this.resolveEnv(key);
  }

  /** target = defaults, overlaid by each active law in order, then manual tweaks. */
  resolveEnv(onlyKey) {
    for (const key of onlyKey ? [onlyKey] : Object.keys(ENV_SCHEMA)) {
      let value = ENV_SCHEMA[key].value;
      for (const law of this.laws) if (law.env.has(key)) value = law.env.get(key);
      if (this.manual.has(key)) value = this.manual.get(key);
      if (value.clone) this.target[key].copy(value);
      else this.target[key] = value;
    }
  }

  lerpEnvironment(dt) {
    const k = 1 - Math.exp(-dt * 2.6);
    for (const key of Object.keys(ENV_SCHEMA)) {
      const target = this.target[key];
      if (target.clone) this.current[key].lerp(target, k);
      else {
        const next = this.current[key] + (target - this.current[key]) * k;
        this.current[key] = Math.abs(target - next) < 1e-4 ? target : next;
      }
    }
  }

  applyEnvironment() {
    const section = (prefix) => {
      const out = {};
      for (const key of Object.keys(ENV_SCHEMA)) {
        if (key.startsWith(`${prefix}.`)) out[key.slice(prefix.length + 1)] = this.current[key];
      }
      return out;
    };
    const atmosphere = section('atmosphere');
    this.terrarium.applyAtmosphere(atmosphere);
    this.terrarium.liquid.apply(section('liquid'), atmosphere);
    this.emit({ type: 'env', bloomStrength: atmosphere.bloomStrength });
  }

  /* ----------------------------- physics ----------------------------- */

  createPhysics() {
    this.physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });

    // Terrain collider: a coarser copy of the same height function that is drawn.
    const seg = 72;
    const vertices = new Float32Array((seg + 1) ** 2 * 3);
    const indices = new Uint32Array(seg * seg * 6);
    for (let j = 0, v = 0; j <= seg; j++) {
      for (let i = 0; i <= seg; i++) {
        const x = (i / seg) * 2 * ISLAND_HALF - ISLAND_HALF;
        const z = (j / seg) * 2 * ISLAND_HALF - ISLAND_HALF;
        vertices[v++] = x;
        vertices[v++] = heightAt(x, z);
        vertices[v++] = z;
      }
    }
    for (let j = 0, k = 0; j < seg; j++) {
      for (let i = 0; i < seg; i++) {
        const a = j * (seg + 1) + i;
        const c = a + seg + 1;
        indices.set([a, c, a + 1, a + 1, c, c + 1], k);
        k += 6;
      }
    }
    this.physics.createCollider(
      RAPIER.ColliderDesc.trimesh(vertices, indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
        .setFriction(0.8).setRestitution(0.2),
    );
    // Backstop under the basin in case something tunnels through the surface.
    this.physics.createCollider(RAPIER.ColliderDesc.cuboid(ISLAND_HALF, 1, ISLAND_HALF).setTranslation(0, -3.6, 0));

    this.wallColliders = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([x, z]) =>
      this.physics.createCollider(
        RAPIER.ColliderDesc.cuboid(x ? 1 : ISLAND_HALF + 2, 14, z ? 1 : ISLAND_HALF + 2)
          .setTranslation(x * (ISLAND_HALF + 0.8), 10, z * (ISLAND_HALF + 0.8))
          .setRestitution(0.5).setFriction(0.1),
      ));
    this.wallsEnabled = true;
  }

  createBody(entity) {
    const c = entity._.config;
    const p = entity.position;
    const desc = (c.isKinematic ? RAPIER.RigidBodyDesc.kinematicPositionBased() : RAPIER.RigidBodyDesc.dynamic())
      .setTranslation(p.x, p.y, p.z)
      .setRotation(entity.mesh.quaternion)
      .setLinearDamping(c.linearDamping)
      .setAngularDamping(0.4)
      .setCcdEnabled(!c.isKinematic);
    const body = this.physics.createRigidBody(desc);
    const [sx, sy, sz] = c.stretch;
    const round = sx === sy && sy === sz;
    let collider = null;
    if (c.shape === 'box') collider = RAPIER.ColliderDesc.cuboid((c.size * sx) / 2, (c.size * sy) / 2, (c.size * sz) / 2);
    else if (!round || ['octahedron', 'torus', 'crystal'].includes(c.shape)) {
      collider = RAPIER.ColliderDesc.convexHull(new Float32Array(entity.mesh.geometry.attributes.position.array));
    }
    collider ??= RAPIER.ColliderDesc.ball(c.size * (c.shape === 'firefly' ? 0.5 : 1) * Math.max(sx, sy, sz));
    collider.setMass(c.mass).setFriction(c.friction).setRestitution(c.restitution)
      .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Max);
    this.physics.createCollider(collider, body);
    return body;
  }

  /** Last resort if the WASM solver ever aborts: rebuild it around the live scene. */
  rebuildPhysics() {
    this.createPhysics();
    for (const batch of this.batches) {
      for (const entity of batch.entities) {
        if (!finite3(entity.position)) entity.position.set(0, 6, 0);
        entity.velocity.set(0, 0, 0);
        entity.body._replace(this.createBody(entity));
      }
    }
  }

  stepPhysics(dt) {
    if (dt < 1e-5) return;
    const walls = this.current.walls > 0.5;
    if (walls !== this.wallsEnabled) {
      this.wallColliders.forEach((c) => c.setEnabled(walls));
      this.wallsEnabled = walls;
    }
    const g = this.current.gravity;
    this.physics.gravity = { x: g.x, y: g.y, z: g.z };
    // The step length follows the time scale, so slow motion stays perfectly smooth.
    const steps = clamp(Math.ceil(dt / (1 / 60) - 0.05), 1, 6);
    this.physics.timestep = dt / steps;
    try {
      for (let i = 0; i < steps; i++) this.physics.step();
    } catch (error) {
      console.error('[world] physics solver restarted', error);
      this.emit({ type: 'notice', title: 'Physics restarted', message: 'The solver hit an impossible state and was rebuilt.' });
      this.rebuildPhysics();
    }
  }

  /* ----------------------------- entities ---------------------------- */

  normaliseSpawn(input) {
    const c = { ...(input ?? {}) };
    const shape = SHAPES.includes(c.shape) ? c.shape : 'sphere';
    const stretch = readVec(new THREE.Vector3(), c.stretch ?? [1, 1, 1], 1, 1, 12);
    const kinematic = Boolean(c.isKinematic);
    return {
      groupId: String(c.groupId ?? 'entities'),
      count: Math.round(clamp(num(c.count, 10), 1, MAX_SPAWN_PER_CALL)),
      shape,
      size: clamp(num(c.size, 0.3), 0.03, 4),
      stretch: stretch.toArray().map((v) => Math.max(Math.abs(v), 0.05)),
      colors: (Array.isArray(c.color) && typeof c.color[0] !== 'number' ? c.color : [c.color ?? '#7fe9e0']).slice(0, 8).map((v) => readColor(v)),
      emissives: c.emissive === undefined ? null
        : (Array.isArray(c.emissive) && typeof c.emissive[0] !== 'number' ? c.emissive : [c.emissive]).slice(0, 8).map((v) => readColor(v)),
      emissiveIntensity: clamp(num(c.emissiveIntensity, 0.8), 0, 12),
      metalness: clamp(num(c.metalness, 0.1), 0, 1),
      roughness: clamp(num(c.roughness, 0.3), 0, 1),
      iridescence: clamp(num(c.iridescence, 0), 0, 1),
      opacity: clamp(num(c.opacity, 1), 0.02, 1),
      mass: clamp(num(c.mass, 1), 0.01, 500),
      restitution: clamp(num(c.restitution, 0.4), 0, 1.6),
      friction: clamp(num(c.friction, 0.6), 0, 4),
      linearDamping: clamp(num(c.linearDamping, kinematic ? 0.6 : 0.08), 0, 50),
      buoyancy: clamp(num(c.buoyancy, 1), 0, 4),
      isKinematic: kinematic,
      orient: c.orient ?? shape === 'firefly',
      hasTrail: Boolean(c.hasTrail),
      trailLength: num(c.trailLength, 30),
      trailWidth: clamp(num(c.trailWidth, 0.055), 0.005, 0.6),
      position: c.position,
      spread: c.spread === undefined ? null : clamp(num(c.spread, 2), 0, 14),
      velocity: c.velocity,
      behavior: typeof c.behavior === 'function' ? c.behavior : null,
    };
  }

  createGeometry({ shape, size, stretch }) {
    const s = size;
    const geometry = {
      sphere: () => new THREE.SphereGeometry(s, 24, 16),
      icosahedron: () => new THREE.IcosahedronGeometry(s, 0),
      octahedron: () => new THREE.OctahedronGeometry(s, 0),
      box: () => new THREE.BoxGeometry(s, s, s),
      torus: () => new THREE.TorusGeometry(s, s * 0.32, 12, 28),
      crystal: () => createCrystalGeometry(s * 0.42, s * 2, { centered: true }),
      firefly: () => createFireflyGeometry(s),
    }[shape]();
    geometry.scale(...stretch);
    return geometry;
  }

  spawnEntities(input) {
    const config = this.normaliseSpawn(input);
    this.makeRoom(config);
    const free = MAX_ENTITIES - this.entityList.length;
    if (free <= 0) throw new Error(`Entity limit reached (${MAX_ENTITIES})`);
    config.count = Math.min(config.count, free);

    const geometry = this.createGeometry(config);
    const materials = config.colors.map((color, i) => {
      const emissive = config.emissives ? config.emissives[i % config.emissives.length] : color;
      const options = {
        color, emissive, emissiveIntensity: config.emissiveIntensity,
        metalness: config.metalness, roughness: config.roughness,
        transparent: config.opacity < 1 || config.shape === 'firefly',
        opacity: config.opacity, envMapIntensity: 1.6,
        side: config.shape === 'firefly' ? THREE.DoubleSide : THREE.FrontSide,
      };
      const material = config.iridescence > 0
        ? new THREE.MeshPhysicalMaterial({ ...options, iridescence: config.iridescence, iridescenceIOR: 1.6, iridescenceThicknessMinimum: 180, iridescenceThicknessMaximum: 620 })
        : new THREE.MeshStandardMaterial(options);
      if (config.shape === 'firefly') material.depthWrite = false;
      return addGlowRim(material, { strength: 0.6, edges: config.shape === 'crystal', wings: config.shape === 'firefly', box: config.shape === 'box' });
    });

    const batch = {
      groupId: config.groupId, lawId: this.context, behavior: config.behavior,
      geometry, materials, entities: [], trails: null, slowFrames: 0,
    };
    for (let i = 0; i < config.count; i++) {
      const mesh = new THREE.Mesh(geometry, materials[i % materials.length]);
      mesh.castShadow = config.shape !== 'firefly';
      this.placeSpawn(mesh.position, config, i);
      // Slabs and boxes that fly start upright; everything else tumbles in.
      const upright = config.orient || (config.shape === 'box' && (config.isKinematic || config.stretch[1] > config.stretch[0]));
      if (!upright) mesh.quaternion.random();
      const entity = new Entity({ mesh, groupId: config.groupId, index: i, config });
      if (config.velocity) readVec(entity.velocity, typeof config.velocity === 'function' ? config.velocity(i, config.count) : config.velocity, 0, 0, MAX_SPEED);
      entity.body = new SafeBody(this.createBody(entity));
      if (!config.isKinematic) entity.body.setLinvel(entity.velocity);
      this.root.add(mesh);
      batch.entities.push(entity);
    }
    if (config.hasTrail) {
      const tints = batch.entities.map((_, i) => {
        const e = config.emissives ? config.emissives[i % config.emissives.length] : config.colors[i % config.colors.length];
        return e.clone();
      });
      batch.trails = new TrailBatch(batch.entities, tints, { length: config.trailLength, width: config.trailWidth });
      this.root.add(batch.trails.mesh);
    }
    this.batches.push(batch);
    this.refreshEntityLists();
    return [...batch.entities];
  }

  placeSpawn(out, config, i) {
    const { position, spread } = config;
    if (typeof position === 'function') readVec(out, position(i, config.count), 0, 0, 200);
    else if (position) {
      readVec(out, position, 0, 0, 200);
      const s = spread ?? 2;
      out.x += (Math.random() * 2 - 1) * s;
      out.y += (Math.random() * 2 - 1) * s * 0.5;
      out.z += (Math.random() * 2 - 1) * s;
    } else {
      const r = Math.sqrt(Math.random()) * (spread ?? 7);
      const a = Math.random() * Math.PI * 2;
      out.set(Math.cos(a) * r, 3 + Math.random() * 6, Math.sin(a) * r);
    }
  }

  /** Repeated spawning ("rain") recycles the oldest drops of its own group. */
  makeRoom({ groupId, count }) {
    while (this.entityList.length + count > MAX_ENTITIES) {
      const oldest = this.batches.find((b) => b.groupId === groupId);
      if (!oldest) return;
      this.disposeBatch(oldest);
      this.refreshEntityLists();
    }
  }

  getEntities(groupId) {
    if (groupId === undefined) return this.entityList;
    const key = String(groupId);
    if (!this.groupCache.has(key)) this.groupCache.set(key, Object.freeze(this.entityList.filter((e) => e.groupId === key)));
    return this.groupCache.get(key);
  }

  refreshEntityLists() {
    this.entityList = Object.freeze(this.batches.flatMap((b) => b.entities));
    this.groupCache.clear();
  }

  disposeBatch(batch) {
    const at = this.batches.indexOf(batch);
    if (at < 0) return;
    this.batches.splice(at, 1);
    for (const entity of batch.entities) {
      const raw = entity.body._raw();
      entity.body._replace(null);
      entity._.alive = false;
      entity.mesh.removeFromParent();
      if (raw) this.physics.removeRigidBody(raw); // also frees attached colliders
    }
    batch.trails?.dispose();
    batch.geometry.dispose();
    batch.materials.forEach((m) => m.dispose());
  }

  clearEntities(groupId) {
    const key = groupId === undefined || groupId === null ? null : String(groupId);
    for (const batch of [...this.batches]) if (key === null || batch.groupId === key) this.disposeBatch(batch);
    this.refreshEntityLists();
  }

  /** The handful of fireflies that live here before any law is written. */
  seedNativeLife() {
    if (this.batches.some((b) => b.groupId === 'natives')) return;
    const previous = this.context;
    this.context = null;
    this.spawnEntities({
      groupId: 'natives', count: 9, shape: 'firefly', size: 0.3, isKinematic: true, hasTrail: true,
      color: ['#ffd9a0', '#9ff5ec', '#ffc27a'], emissive: ['#ff9f3d', '#25d3c6', '#ffb050'], emissiveIntensity: 2.2,
      trailLength: 64, trailWidth: 0.05,
      behavior: (e, dt, state) => {
        const t = state.time * (0.32 + (e.index % 4) * 0.05) * (e.index % 2 ? 1 : -1) + e.index * 2.2;
        const r = 4.2 + (e.index % 5) * 0.95;
        _v3.set(Math.cos(t) * r, 3.4 + (e.index % 4) * 0.8 + Math.sin(t * 2.3 + e.index) * 0.75, Math.sin(t) * r - 0.8);
        _v3.sub(e.position).multiplyScalar(2.4).sub(e.velocity).multiplyScalar(2.2);
        e.applyForce(_v3.x, _v3.y, _v3.z);
        const dx = e.position.x - state.cursorPos.x;
        const dz = e.position.z - state.cursorPos.z;
        const near = Math.hypot(dx, dz);
        if (state.isCursorOnIsland && near < 2.4) e.applyForce((dx / (near + 0.1)) * 16, 6, (dz / (near + 0.1)) * 16);
      },
    });
    this.context = previous;
  }

  /* ------------------------------ rules ------------------------------ */

  addRule(ruleId, name, updateFn) {
    // Forgive the common two-argument form addRule(id, fn).
    if (typeof name === 'function' && updateFn === undefined) { updateFn = name; name = ruleId; }
    if (typeof updateFn !== 'function') throw new TypeError('addRule needs an update function as its last argument');
    this.rules.set(String(ruleId), { id: String(ruleId), name: String(name ?? ruleId), updateFn, lawId: this.context, slowFrames: 0 });
  }

  removeRule(ruleId) {
    this.rules.delete(String(ruleId));
  }

  /* --------------------------- laws (mutations) ---------------------- */

  /**
   * Runs one generated script as a revocable law.
   * @returns {{ ok: boolean, law: object, error?: Error }}
   */
  enact({ title, summary = '', code, source = 'ai', prompt = '' }, { replaceId = null } = {}) {
    // Re-running a law (edited, or the same preset again) replaces the old copy.
    const existing = this.laws.find((l) => l.id === replaceId) ?? this.laws.find((l) => l.title === title);
    let slot = this.laws.length;
    if (existing) {
      slot = this.laws.indexOf(existing);
      this.dropLaw(existing);
    }
    const law = {
      id: this.nextLawId++, title: String(title).slice(0, 60), summary, code, source, prompt,
      env: new Map(), status: 'active', faults: [],
    };
    // An edited law keeps its place in the stack; a repeated one moves to the top.
    this.laws.splice(replaceId === null ? this.laws.length : slot, 0, law);

    let error = null;
    this.context = law.id;
    try {
      const run = compileScript(code);
      this.refreshState();
      loopGuard.begin();
      run(this.world, THREE);
    } catch (e) {
      error = e instanceof Error ? e : new Error(String(e));
    } finally {
      this.context = null;
    }
    if (error) {
      // Roll back anything the script managed to do before it failed.
      this.stripLaw(law);
      law.status = 'failed';
      law.faults.push(error.message);
      console.warn(`[world] law "${law.title}" failed`, error);
    }
    this.resolveEnv();
    this.emit({ type: 'laws' });
    return error ? { ok: false, law, error } : { ok: true, law };
  }

  /** Removes everything a law owns but leaves its record in place. */
  stripLaw(law) {
    law.env.clear();
    for (const [id, rule] of this.rules) if (rule.lawId === law.id) this.rules.delete(id);
    for (const batch of [...this.batches]) if (batch.lawId === law.id) this.disposeBatch(batch);
    this.refreshEntityLists();
  }

  dropLaw(law) {
    this.stripLaw(law);
    const i = this.laws.indexOf(law);
    if (i >= 0) this.laws.splice(i, 1);
  }

  revoke(lawId) {
    const law = this.laws.find((l) => l.id === lawId);
    if (!law) return;
    this.dropLaw(law);
    this.seedNativeLife();
    this.resolveEnv();
    this.emit({ type: 'laws' });
  }

  /** Pristine terrarium. When a script calls this, its own law survives. */
  reset() {
    for (const law of [...this.laws]) {
      if (law.id === this.context) this.stripLaw(law);
      else this.dropLaw(law);
    }
    this.rules.clear();
    this.manual.clear();
    this.clearEntities();
    this.seedNativeLife();
    this.resolveEnv();
    this.emit({ type: 'laws' });
  }

  /* -------------------------- circuit breaker ------------------------ */

  /**
   * Calls untrusted code. On an exception, or when it is persistently slow, `trip`
   * runs once and the caller's rule is quarantined; the render loop carries on.
   */
  guarded(owner, fn, trip) {
    const start = performance.now();
    this.context = owner.lawId;
    try {
      fn();
    } catch (e) {
      trip(e instanceof Error ? e : new Error(String(e)));
      return;
    } finally {
      this.context = null;
    }
    const ms = performance.now() - start;
    owner.slowFrames = ms > SLOW_FRAME_MS ? owner.slowFrames + 1 : Math.max(0, owner.slowFrames - 1);
    if (owner.slowFrames > SLOW_FRAME_LIMIT) trip(new Error(`Too slow: ${ms.toFixed(0)} ms per frame`));
  }

  quarantine(lawId, label, error) {
    const law = this.laws.find((l) => l.id === lawId);
    if (law) {
      law.status = 'quarantined';
      law.faults.push(`${label}: ${error.message}`);
    }
    console.warn(`[world] quarantined ${label}`, error);
    this.emit({ type: 'fault', law, label, error });
    this.emit({ type: 'laws' });
  }

  runScripts(dt) {
    const start = performance.now();
    for (const rule of [...this.rules.values()]) {
      if (this.rules.get(rule.id) !== rule) continue; // removed earlier this frame
      this.guarded(rule, () => {
        this.refreshState();
        loopGuard.begin();
        rule.updateFn(dt, this.state);
      }, (error) => {
        if (this.rules.get(rule.id) === rule) this.rules.delete(rule.id);
        this.quarantine(rule.lawId, `rule "${rule.name}"`, error);
      });
    }
    for (const batch of [...this.batches]) {
      if (!batch.behavior || !this.batches.includes(batch)) continue;
      this.guarded(batch, () => {
        loopGuard.begin(); // one budget for the whole batch
        for (const entity of batch.entities) {
          if (!entity._.alive) break;
          this.refreshState();
          batch.behavior(entity, dt, this.state);
        }
      }, (error) => {
        batch.behavior = null;
        this.quarantine(batch.lawId, `behavior of "${batch.groupId}"`, error);
      });
    }
    this.stats.scriptMs = performance.now() - start;
  }

  /* ----------------------------- per frame --------------------------- */

  /** Turns whatever a script did to an entity into safe physics input. */
  integrate(entity, dt) {
    const h = entity._;
    const c = h.config;
    if (!finite3(entity.position)) entity.position.copy(finite3(h.lastPos) ? h.lastPos : _v1.set(0, 6, 0));
    if (!finite3(entity.velocity)) entity.velocity.set(0, 0, 0);
    if (!finite3(h.force)) h.force.set(0, 0, 0);
    if (!finite3(h.impulse)) h.impulse.set(0, 0, 0);
    const moved = h.teleported || entity.position.distanceToSquared(h.lastPos) > 1e-10;
    const raw = entity.body._raw();
    if (!raw) return;

    _v1.copy(h.impulse).addScaledVector(h.force, dt);
    h.force.set(0, 0, 0);
    h.impulse.set(0, 0, 0);

    if (c.isKinematic) {
      const v = entity.velocity.addScaledVector(_v1, 1 / c.mass);
      v.multiplyScalar(Math.exp(-c.linearDamping * dt)).clampLength(0, MAX_SPEED * 0.6);
      const p = entity.position.addScaledVector(v, dt);
      this.containKinematic(p, v, c.size);
      raw.setNextKinematicTranslation(p);
      if (h.teleported) raw.setTranslation(p, true);
    } else {
      if (moved) raw.setTranslation(entity.position, true);
      if (entity.velocity.distanceToSquared(h.lastVel) > 1e-10) raw.setLinvel(entity.velocity.clampLength(0, MAX_SPEED), true);
      if (_v1.lengthSq() > 0) raw.applyImpulse(_v1.clampLength(0, MAX_SPEED * c.mass), true);
      this.applyBuoyancy(entity, raw, dt);
    }
  }

  /** Kinematic creatures ignore colliders, so keep them above ground and on stage. */
  containKinematic(p, v, size) {
    if (Math.abs(p.x) < ISLAND_HALF && Math.abs(p.z) < ISLAND_HALF) {
      const floor = Math.max(heightAt(p.x, p.z), poolDistance(p.x, p.z) < 0 ? WATER_LEVEL : -99) + size * 0.8;
      if (p.y < floor && p.y > floor - 3) { p.y = floor; v.y = Math.abs(v.y) * 0.4; }
    }
    if (!this.wallsEnabled) return;
    const limit = ISLAND_HALF + 2.5;
    for (const axis of ['x', 'z']) {
      if (Math.abs(p[axis]) > limit) { p[axis] = Math.sign(p[axis]) * limit; v[axis] *= -0.5; }
    }
    if (p.y > 16) { p.y = 16; v.y = -Math.abs(v.y) * 0.5; }
  }

  applyBuoyancy(entity, raw, dt) {
    const { x, y, z } = entity.position;
    const h = entity._;
    const c = h.config;
    const half = c.size * c.stretch[1];
    const depth = WATER_LEVEL + half - y;
    const inside = depth > 0 && y > -4 && poolDistance(x, z) < 0.15;
    if (!inside) { if (depth < -0.15) h.wet = false; return; }
    const v = raw.linvel();
    if (!h.wet) {
      h.wet = true;
      const speed = Math.hypot(v.x, v.y, v.z);
      if (speed > 1.2) this.terrarium.liquid.ripple(x, z, Math.min(0.25 + speed * 0.07 + c.size * 0.5, 1.7));
    }
    const submerged = clamp(depth / (2 * half), 0, 1);
    const g = this.current.gravity;
    const lift = -1.75 * c.buoyancy * submerged * dt * c.mass;
    raw.applyImpulse({ x: g.x * lift, y: g.y * lift, z: g.z * lift }, true);
    const drag = Math.exp(-dt * submerged * (1.1 + 3.5 * this.current['liquid.viscosity']));
    const w = raw.linvel();
    raw.setLinvel({ x: w.x * drag, y: w.y * drag, z: w.z * drag }, true);
  }

  /** Copies solver results back to the scene and remembers them for diffing. */
  sync(entity, batch, dt) {
    const h = entity._;
    const raw = entity.body._raw();
    if (!raw) return;
    if (!h.config.isKinematic) {
      const t = raw.translation();
      const r = raw.rotation();
      const v = raw.linvel();
      if (!finite3(t) || !finite3(v)) {
        raw.setTranslation({ x: 0, y: 6, z: 0 }, true);
        raw.setLinvel({ x: 0, y: 0, z: 0 }, true);
        return;
      }
      entity.position.set(t.x, t.y, t.z);
      entity.mesh.quaternion.set(r.x, r.y, r.z, r.w);
      entity.velocity.set(v.x, v.y, v.z);
      if (entity.position.length() > ESCAPE_RADIUS) this.recycle(entity, raw);
    } else if (h.config.orient && entity.velocity.lengthSq() > 0.02) {
      _q.setFromUnitVectors(_forward, _v2.copy(entity.velocity).normalize());
      entity.mesh.quaternion.slerp(_q, 1 - Math.exp(-dt * 9));
    }
    if (h.teleported) { batch.trails?.reset(entity); h.teleported = false; }
    h.lastPos.copy(entity.position);
    h.lastVel.copy(entity.velocity);
  }

  /** Anything that drifts off into the void re-enters from the opposite side. */
  recycle(entity, raw) {
    const falling = this.current.gravity.y <= 0;
    entity.position.set((Math.random() * 2 - 1) * 5, falling ? 9 + Math.random() * 4 : 1.5, (Math.random() * 2 - 1) * 5);
    entity.velocity.set(0, 0, 0);
    raw.setTranslation(entity.position, true);
    raw.setLinvel({ x: 0, y: 0, z: 0 }, true);
    raw.setAngvel({ x: 0, y: 0, z: 0 }, true);
    entity._.teleported = true;
  }

  /** Advances the simulation. Returns the simulated time step. */
  update(realDt) {
    this.lerpEnvironment(realDt);
    this.applyEnvironment();
    const dt = realDt * this.current.timeScale;
    this.time += dt;
    this.runScripts(dt);

    const start = performance.now();
    for (const batch of this.batches) for (const entity of batch.entities) this.integrate(entity, dt);
    this.stepPhysics(dt);
    for (const batch of this.batches) {
      for (const entity of batch.entities) this.sync(entity, batch, dt);
      batch.trails?.update(dt);
      for (const m of batch.materials) if (m.userData.uniforms) m.userData.uniforms.uWingTime.value = this.time;
    }
    this.stats.physicsMs = performance.now() - start;
    return dt;
  }

  /** Click or drag on the island: ripples in the pool and a nudge to loose bodies. */
  poke(point, strength = 1) {
    if (poolDistance(point.x, point.z) < 0.2) this.terrarium.liquid.ripple(point.x, point.z, strength);
    for (const entity of this.entityList) {
      if (entity.isKinematic) continue;
      const away = _v2.copy(entity.position).sub(point);
      const d = away.length();
      if (d < 2.6) {
        away.normalize().multiplyScalar(entity.mass * (2.6 - d) * 1.6 * strength);
        entity.applyImpulse(away.x, Math.abs(away.y) + entity.mass * 1.5 * strength, away.z);
      }
    }
  }

  /** Compact description of the live world, given to the AI as context. */
  describe() {
    const g = this.target.gravity;
    const groups = {};
    for (const e of this.entityList) groups[e.groupId] = (groups[e.groupId] ?? 0) + 1;
    return {
      gravity: [g.x, g.y, g.z].map((v) => +v.toFixed(2)),
      timeScale: this.target.timeScale,
      liquidMetalness: this.target['liquid.metalness'],
      entityGroups: groups,
      activeRules: [...this.rules.keys()],
      activeLaws: this.laws.filter((l) => l.status !== 'failed').map((l) => l.title),
    };
  }
}
