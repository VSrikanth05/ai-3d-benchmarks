/**
 * God Presets and the offline interpreter. Everything here is plain source text
 * that runs through the same `world` sandbox as live AI output, so each script can
 * be opened, edited and re-run from the Code Inspector.
 */

export const PRESETS = [
  {
    id: 'mercury',
    title: 'Liquid Mercury & Low-G Fireflies',
    summary: 'Gravity fades, the pool turns to chrome, and 35 fireflies scatter from your cursor.',
    accent: '#9fe8e2',
    keywords: ['mercury', 'chrome', 'quicksilver', 'firefl', 'low-g'],
    code: `world.setGravity(0, -1.8, 0);
world.setLiquid({
  colorDeep: '#20262b', colorShallow: '#dfe6ea', metalness: 1,
  waveSpeed: 0.65, waveHeight: 0.2, viscosity: 0.75,
  emissiveColor: '#9fd8ff', emissiveStrength: 0
});
world.setAtmosphere({
  background: '#123c4c', fogColor: '#0c2733', fogDensity: 0.005,
  sunColor: '#e2f1ff', sunIntensity: 2.7,
  ambientColor: '#93bccb', ambientIntensity: 0.75, bloomStrength: 0.62
});

world.spawnEntities({
  groupId: 'fireflies', count: 35, shape: 'firefly', size: 0.27,
  color: ['#b8fff6', '#ffdca0'], emissive: ['#22e0d0', '#ffa436'], emissiveIntensity: 2.6,
  isKinematic: true, linearDamping: 0.9, hasTrail: true, trailLength: 38, trailWidth: 0.05,
  behavior: (e, dt, state) => {
    // Each firefly keeps its own lazy, looping flight path.
    const s = e.index * 1.618;
    const t = state.time * (0.22 + (e.index % 5) * 0.035) * (e.index % 2 ? 1 : -1);
    const r = 3 + (e.index % 7) * 0.95;
    const hx = Math.cos(t + s) * r;
    const hy = 2.6 + (e.index % 6) * 0.75 + Math.sin(state.time * 0.7 + s) * 0.8;
    const hz = Math.sin(t + s) * r;
    e.applyForce((hx - e.position.x) * 3.2, (hy - e.position.y) * 3.2, (hz - e.position.z) * 3.2);

    // Panic when the cursor comes close; holding the mouse widens the scare.
    const dx = e.position.x - state.cursorPos.x;
    const dz = e.position.z - state.cursorPos.z;
    const d = Math.hypot(dx, dz) + 0.001;
    const scare = state.isMouseDown ? 6 : 3.6;
    if (d < scare) {
      const push = Math.pow(1 - d / scare, 1.5) * 95;
      e.applyForce(dx / d * push, push * 0.35, dz / d * push);
    }
  }
});`,
  },
  {
    id: 'magma',
    title: 'Volcanic Magma & Obsidian Rain',
    summary: 'The pool ignites into churning lava while obsidian shards rain down and blast off the basin.',
    accent: '#ff8a4c',
    keywords: ['magma', 'volcan', 'obsidian', 'erupt', 'inferno', 'hell\\b'],
    code: `world.setGravity(0, -12, 0);
world.setLiquid({
  colorDeep: '#1a0402', colorShallow: '#7a1a06', metalness: 0.05,
  waveSpeed: 1.5, waveHeight: 0.62, viscosity: 0.8,
  emissiveColor: '#ff5a0c', emissiveStrength: 2.3
});
world.setAtmosphere({
  background: '#3d170d', fogColor: '#240c07', fogDensity: 0.008,
  sunColor: '#ff9a5a', sunIntensity: 2.3,
  ambientColor: '#ff6a3c', ambientIntensity: 0.6, bloomStrength: 0.72
});

world.spawnEntities({
  groupId: 'obsidian', count: 42, shape: 'crystal', size: 0.34,
  color: '#1b1216', emissive: '#ff4a12', emissiveIntensity: 0.035,
  metalness: 0.75, roughness: 0.16, mass: 1.4, restitution: 0.85, buoyancy: 0.6,
  spread: 7.5,
  behavior: (e, dt, state) => {
    const d = e.userData;
    d.heat = Math.max(0, (d.heat || 0) - dt * 0.8);
    d.wait = (d.wait || 0) - dt;

    // Touching the lava launches the shard back into the sky.
    const inPool = Math.hypot(e.position.x, e.position.z) < 5.2;
    if (inPool && e.position.y < state.waterLevel + 0.25 && d.wait <= 0) {
      const out = Math.random() * Math.PI * 2;
      e.velocity.set(Math.cos(out) * 3.5, 11 + Math.random() * 6, Math.sin(out) * 3.5);
      world.ripple(e.position.x, e.position.z, 1.6);
      d.heat = 1;
      d.wait = 0.5;
    }
    // Shards that settle on the banks are drawn back towards the crater.
    if (!inPool && e.velocity.length() < 0.6 && d.wait <= 0) {
      e.applyImpulse(-e.position.x * 0.75, 8 + Math.random() * 4, -e.position.z * 0.75);
      d.wait = 1.2 + Math.random();
    }
    e.mesh.scale.setScalar(1 + d.heat * 0.25);
  }
});

world.spawnEntities({
  groupId: 'embers', count: 46, shape: 'octahedron', size: 0.055,
  color: '#ffb060', emissive: ['#ff6a1a', '#ffae3a'], emissiveIntensity: 5,
  isKinematic: true, linearDamping: 0.4, spread: 5.5,
  behavior: (e, dt, state) => {
    const s = e.index * 2.4;
    e.applyForce(Math.sin(state.time * 1.3 + s) * 1.6, 1.1 + (e.index % 5) * 0.25, Math.cos(state.time * 1.1 + s) * 1.6);
    if (e.position.y > 9 + (e.index % 4)) {
      const a = Math.random() * Math.PI * 2, r = Math.random() * 4.6;
      e.velocity.set(0, 0, 0);
      e.setPosition(Math.cos(a) * r, state.waterLevel + 0.3, Math.sin(a) * r);
    }
  }
});

world.addRule('magma-boil', 'Boiling surface', (dt, state) => {
  if (Math.random() < dt * 2.2) {
    const a = Math.random() * Math.PI * 2, r = Math.random() * 4.4;
    world.ripple(Math.cos(a) * r, Math.sin(a) * r, 0.6 + Math.random() * 0.6);
  }
});`,
  },
  {
    id: 'vortex',
    title: 'Quantum Vortex',
    summary: 'Gravity switches off and 50 iridescent shards swirl into a 3D vortex around your cursor.',
    accent: '#c3a2ff',
    keywords: ['vortex', 'quantum', 'swirl', 'tornado', 'whirl', 'black hole', 'galaxy', 'spiral'],
    code: `world.setGravity(0, 0, 0);
world.setLiquid({
  colorDeep: '#120a34', colorShallow: '#6a58d8', metalness: 0.55,
  waveSpeed: 1.8, waveHeight: 0.42, viscosity: 0.2,
  emissiveColor: '#6a3cff', emissiveStrength: 0.38
});
world.setAtmosphere({
  background: '#241a56', fogColor: '#150f33', fogDensity: 0.005,
  sunColor: '#d8ccff', sunIntensity: 2.1,
  ambientColor: '#8f86d8', ambientIntensity: 0.7, bloomStrength: 0.72
});

world.spawnEntities({
  groupId: 'shards', count: 50, shape: 'crystal', size: 0.25,
  color: ['#8fd8ff', '#c39bff', '#ff9fe6'], emissive: ['#1f7dff', '#7a35ff', '#e02fb0'],
  emissiveIntensity: 0.55, metalness: 0.35, roughness: 0.08, iridescence: 1,
  mass: 1, linearDamping: 0.5, restitution: 0.6, buoyancy: 0,
  hasTrail: true, trailLength: 20, trailWidth: 0.045,
  behavior: (e, dt, state) => {
    const c = state.cursorPos;
    const k = e.index / 50;
    // A funnel: narrow at the base, wide and slower near the top.
    const height = 0.8 + k * 6.5;
    const radius = (0.9 + k * 3.8) * (state.isMouseDown ? 0.45 : 1);
    const spin = (state.isMouseDown ? 6.5 : 4.4) - k * 2;

    const dx = e.position.x - c.x, dz = e.position.z - c.z;
    const r = Math.hypot(dx, dz) + 0.001;
    const nx = dx / r, nz = dz / r;
    // Desired velocity: tangent to the orbit, corrected towards radius and height.
    const vx = -nz * spin * Math.min(r, radius * 1.5) * 0.62 - nx * (r - radius) * 3.2;
    const vz = nx * spin * Math.min(r, radius * 1.5) * 0.62 - nz * (r - radius) * 3.2;
    const vy = (c.y + height + Math.sin(state.time * 1.4 + e.index) * 0.4 - e.position.y) * 2.6;
    e.applyForce((vx - e.velocity.x) * 7, (vy - e.velocity.y) * 7, (vz - e.velocity.z) * 7);
  }
});

world.addRule('vortex-wake', 'Vortex wake', (dt, state) => {
  if (Math.random() < dt * 2.5) world.ripple(state.cursorPos.x, state.cursorPos.z, 0.5);
});`,
  },
  {
    id: 'boids',
    title: 'Bioluminescent Boids',
    summary: 'Midnight falls and 45 glowing creatures flock together, drifting to your cursor while you press.',
    accent: '#5ff0c8',
    keywords: ['boid', 'flock', 'school of', 'swarm', 'biolum', 'murmuration'],
    code: `world.setGravity(0, -4, 0);
world.setLiquid({
  colorDeep: '#01101f', colorShallow: '#0b6f8c', metalness: 0.2,
  waveSpeed: 0.9, waveHeight: 0.22, viscosity: 0.25,
  emissiveColor: '#00e5c8', emissiveStrength: 0.3
});
world.setAtmosphere({
  background: '#08214a', fogColor: '#04102a', fogDensity: 0.007,
  sunColor: '#6fa4ff', sunIntensity: 1.1,
  ambientColor: '#3f6fb8', ambientIntensity: 0.5, bloomStrength: 0.85
});

const VIEW = 2.8, SPACE = 1.0, CRUISE = 4.2;

world.spawnEntities({
  groupId: 'boids', count: 45, shape: 'firefly', size: 0.3,
  color: ['#8dffe2', '#8fc7ff', '#e6a6ff'], emissive: ['#00ffb7', '#1f8bff', '#c43cff'],
  emissiveIntensity: 2.4, isKinematic: true, linearDamping: 0.15,
  hasTrail: true, trailLength: 26, trailWidth: 0.055,
  behavior: (e, dt, state) => {
    let n = 0, cx = 0, cy = 0, cz = 0, ax = 0, ay = 0, az = 0, sx = 0, sy = 0, sz = 0;
    for (const o of world.getEntities('boids')) {
      if (o === e) continue;
      const dx = o.position.x - e.position.x;
      const dy = o.position.y - e.position.y;
      const dz = o.position.z - e.position.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > VIEW * VIEW) continue;
      n++;
      cx += dx; cy += dy; cz += dz;                                  // cohesion
      ax += o.velocity.x; ay += o.velocity.y; az += o.velocity.z;    // alignment
      if (d2 < SPACE * SPACE) {                                      // separation
        const f = 1 / (d2 + 0.08);
        sx -= dx * f; sy -= dy * f; sz -= dz * f;
      }
    }
    if (n) {
      e.applyForce(
        cx / n * 1.5 + (ax / n - e.velocity.x) * 1.9 + sx * 3.4,
        cy / n * 1.5 + (ay / n - e.velocity.y) * 1.9 + sy * 3.4,
        cz / n * 1.5 + (az / n - e.velocity.z) * 1.9 + sz * 3.4);
    }
    // Wander, and curve back before leaving the island.
    const s = e.index * 0.9;
    e.applyForce(Math.sin(state.time * 0.8 + s) * 2, Math.sin(state.time * 1.1 + s * 2) * 1.2, Math.cos(state.time * 0.7 + s) * 2);
    const r = Math.hypot(e.position.x, e.position.z);
    if (r > 7.5) e.applyForce(-e.position.x * (r - 7.5) * 1.5, 0, -e.position.z * (r - 7.5) * 1.5);
    e.applyForce(0, (3.6 - e.position.y) * 1.3, 0);

    if (state.isMouseDown) {
      e.applyForce(
        (state.cursorPos.x - e.position.x) * 2.4,
        (state.cursorPos.y + 1.6 - e.position.y) * 2.4,
        (state.cursorPos.z - e.position.z) * 2.4);
    }
    // Hold a natural cruising speed.
    const v = e.velocity.length() + 0.001;
    const thrust = (CRUISE - v) * 1.6 / v;
    e.applyForce(e.velocity.x * thrust, e.velocity.y * thrust, e.velocity.z * thrust);
  }
});`,
  },
  {
    id: 'levitate',
    title: 'Time Freeze & Levitation',
    summary: 'Time crawls, gravity tips upward, and glowing monoliths rise in pulses of light.',
    accent: '#ffd38a',
    keywords: ['time freeze', 'freeze time', 'stop time', 'levitat', 'monolith', 'suspend'],
    code: `world.setTimeScale(0.32);
world.setGravity(0, 0.55, 0);
world.setLiquid({
  colorDeep: '#0c1c2c', colorShallow: '#a9d6e8', metalness: 0.5,
  waveSpeed: 0.35, waveHeight: 0.5, viscosity: 0.75,
  emissiveColor: '#ffd08a', emissiveStrength: 0.1
});
world.setAtmosphere({
  background: '#2a3f58', fogColor: '#182536', fogDensity: 0.006,
  sunColor: '#ffe6bf', sunIntensity: 2.6,
  ambientColor: '#a9bcd8', ambientIntensity: 0.75, bloomStrength: 0.65
});

world.spawnEntities({
  groupId: 'monoliths', count: 16, shape: 'box', size: 0.62, stretch: [1, 3.1, 0.5],
  color: ['#1a1e26', '#171c24'], emissive: ['#ff9a35', '#2fd8cc'], emissiveIntensity: 0.16,
  metalness: 0.7, roughness: 0.25, mass: 4, linearDamping: 0.7, buoyancy: 0,
  position: (i, n) => {
    const a = i / n * Math.PI * 2;
    const r = 3.4 + (i % 3) * 2.1;
    return [Math.cos(a) * r, 1.4 + (i % 4) * 0.7, Math.sin(a) * r];
  },
  spread: 0,
  behavior: (e, dt, state) => {
    // Rise to a personal ceiling, then hang there and slowly bob.
    const ceiling = 3.4 + (e.index % 5) * 1.15 + Math.sin(state.time * 0.8 + e.index) * 0.45;
    e.applyForce(0, (ceiling - e.position.y) * 3 * e.mass, 0);
    const a = e.index / 16 * Math.PI * 2 + state.time * 0.12;
    const r = 3.4 + (e.index % 3) * 2.1;
    e.applyForce((Math.cos(a) * r - e.position.x) * 2 * e.mass, 0, (Math.sin(a) * r - e.position.z) * 2 * e.mass);
    // Turn gently about the vertical, damping any tumble from collisions.
    const w = e.body.angvel();
    e.body.setAngvel({ x: w.x * 0.95, y: 0.5, z: w.z * 0.95 });
    if (e.index < 2) e.mesh.material.emissiveIntensity = 0.22 + Math.sin(state.time * 2.4 + e.index * 3) * 0.14;
  }
});

world.addRule('bloom-pulse', 'Pulsing bloom', (dt, state) => {
  world.setAtmosphere({ bloomStrength: 0.75 + Math.sin(state.time * 1.9) * 0.3 });
});`,
  },
];

/* ================================================================== */
/* Offline interpreter                                                 */
/* ================================================================== */

const COLORS = {
  red: '#ff3b3b', crimson: '#dc143c', orange: '#ff8a2a', amber: '#ffb03a', gold: '#ffc64a', golden: '#ffc64a',
  yellow: '#ffe14a', green: '#3dff86', lime: '#a8ff3d', emerald: '#1fd17a', teal: '#23e0cf', cyan: '#2be6ff',
  blue: '#3b82ff', indigo: '#5a4bff', violet: '#9a5bff', purple: '#a34bff', magenta: '#ff3bd4', pink: '#ff7ac6',
  white: '#f4fbff', silver: '#cfd8de', black: '#0b0d12',
};

const has = (text, pattern) => new RegExp(`\\b(?:${pattern})`, 'i').test(text);

function findColor(text) {
  const name = Object.keys(COLORS).find((c) => new RegExp(`\\b${c}\\b`, 'i').test(text));
  return name ? COLORS[name] : null;
}

/** Behaviour bodies shared by the interpreter and Random Chaos. */
const BEHAVIORS = {
  flee: `    const s = e.index * 1.7;
    e.applyForce((Math.cos(state.time * 0.3 + s) * 6 - e.position.x) * 2.5, (3 + (e.index % 5) - e.position.y) * 2.5, (Math.sin(state.time * 0.3 + s) * 6 - e.position.z) * 2.5);
    const dx = e.position.x - state.cursorPos.x, dz = e.position.z - state.cursorPos.z;
    const d = Math.hypot(dx, dz) + 0.001;
    if (d < 4) e.applyForce(dx / d * (4 - d) * 24, 5, dz / d * (4 - d) * 24);`,
  follow: `    const s = e.index * 2.4;
    e.applyForce(
      (state.cursorPos.x + Math.cos(state.time + s) * 1.8 - e.position.x) * 4 - e.velocity.x * 1.5,
      (state.cursorPos.y + 1.6 + Math.sin(state.time * 1.3 + s) - e.position.y) * 4 - e.velocity.y * 1.5,
      (state.cursorPos.z + Math.sin(state.time + s) * 1.8 - e.position.z) * 4 - e.velocity.z * 1.5);`,
  orbit: `    const a = state.time * (0.5 + (e.index % 4) * 0.12) + e.index * 0.7;
    const r = 3 + (e.index % 6) * 0.9;
    e.applyForce(
      (Math.cos(a) * r - e.position.x) * 6 - e.velocity.x * 2,
      (2.5 + (e.index % 5) * 0.8 - e.position.y) * 6 - e.velocity.y * 2,
      (Math.sin(a) * r - e.position.z) * 6 - e.velocity.z * 2);`,
  wander: `    const s = e.index * 1.3;
    e.applyForce(
      Math.sin(state.time * 0.9 + s) * 5 - e.position.x * 0.35,
      (3.4 + Math.sin(state.time * 0.6 + s) * 1.8 - e.position.y) * 2.4,
      Math.cos(state.time * 0.8 + s * 1.7) * 5 - e.position.z * 0.35);`,
};

const RAINBOW = ['#ff4b4b', '#ff9d3b', '#ffe14a', '#4dff88', '#38d6ff', '#7a6bff', '#ff5ad0'];

/** Things that fall: once a piece has landed (or left), it goes back up to fall again. */
const fallBehavior = (speed) => `    const d = e.userData;
    d.rest = e.velocity.length() < 0.7 ? (d.rest || 0) + dt : 0;
    if (d.rest > 0.5 || Math.abs(e.position.y) > 17) {
      if (Math.hypot(e.position.x, e.position.z) < 4.5) world.ripple(e.position.x, e.position.z, ${speed > 4 ? 0.7 : 0.15});
      const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * 7.5;
      e.setPosition(Math.cos(a) * r, 10 + Math.random() * 5, Math.sin(a) * r);
      e.velocity.set((Math.random() - 0.5) * ${speed / 4}, -${speed}, (Math.random() - 0.5) * ${speed / 4});
      d.rest = 0;
    }`;

const spawnCode = ({ groupId, count, shape, size, colors, flying, behavior, falls, bouncy }) => {
  const tint = colors.length > 1 ? `[${colors.map((c) => `'${c}'`).join(', ')}]` : `'${colors[0]}'`;
  const options = [
    `groupId: '${groupId}', count: ${count}, shape: '${shape}', size: ${size}`,
    `color: ${tint}, emissive: ${tint}, emissiveIntensity: ${falls?.glow ?? (flying ? (size > 0.5 ? 0.7 : 1.8) : 0.5)}`,
  ];
  if (falls) options.push(`position: (i) => [Math.random() * 14 - 7, 5 + (i % 12), Math.random() * 14 - 7], spread: 0,\n  mass: 0.5, linearDamping: ${falls.damping}, restitution: 0.2, hasTrail: ${falls.trail}`);
  else if (flying) options.push('isKinematic: true, linearDamping: 0.8, hasTrail: true');
  else options.push(`mass: 1, restitution: ${bouncy ? 1 : 0.75}, roughness: 0.2, metalness: 0.3`);
  const body = falls ? fallBehavior(falls.speed) : behavior ? BEHAVIORS[behavior] : null;
  if (body) options.push(`behavior: (e, dt, state) => {\n${body}\n  }`);
  return `world.spawnEntities({\n  ${options.join(',\n  ')}\n});`;
};

const NUMBER_WORDS = {
  one: 1, single: 1, two: 2, couple: 2, three: 3, four: 4, five: 5, few: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  dozen: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100,
};
const LIQUID_WORDS = 'water|liquid|pool|lake|ocean|sea\\b|pond';
const CREATURE_WORDS = 'creature|firefl|orb(?!it)|spirit|bug|insect|beings?\\b|jelly|butterfl|moth|bee|bird|fish|ghost|wisp|dragonfl';
const THING_WORDS = 'crystal|gem|shard|sphere|ball|bubble|marble|cube|box|block|torus|rings?\\b|donut|rock|stone|meteor|comet|asteroid|rain(?!bow)|snow|hail';
const ANY_THING = `${CREATURE_WORDS}|${THING_WORDS}`;
const FLEE = 'flee|avoid|escap|scare|afraid|dodg|run(?:s|ning)? (?:away|from)|fl(?:y|ies|ying) away';
const FOLLOW = 'follow|chas|attract|magnet|come to|toward';
const ORBIT = 'orbit|circl|around|revolv';

/** The colours that belong to a noun: "emerald rings circling the blue pool" has one of each. */
function colorNear(clause, nouns) {
  const names = Object.keys(COLORS).join('|');
  const before = clause.match(new RegExp(`\\b(${names})\\s+(?:\\w+\\s+)?(?:${nouns})`, 'i'));
  return before ? COLORS[before[1].toLowerCase()] : null;
}

/** Reads one clause that names something to spawn. */
function readSpawn(clause, whole, index) {
  const raining = has(clause, 'rain(?!bow)');
  const snowing = has(clause, 'snow');
  const meteors = has(clause, 'meteor|comet|asteroid');
  const creature = has(clause, CREATURE_WORDS);
  const scope = whole ?? clause; // "...that follow me" may sit in a later clause
  const behavior = has(scope, FLEE) ? 'flee' : has(scope, FOLLOW) ? 'follow' : has(scope, ORBIT) ? 'orbit' : null;
  const shape = has(clause, 'crystal|gem|shard') ? 'crystal' : has(clause, 'cube|box|block') ? 'box'
    : has(clause, 'torus|rings?\\b|donut') ? 'torus' : has(clause, 'rock|stone|meteor|comet|asteroid|hail') ? 'icosahedron'
      : creature && !has(clause, 'orb(?!it)|spirit|wisp|ghost|jelly') ? 'firefly' : 'sphere';

  const falls = behavior || creature ? null
    : snowing ? { speed: 1.5, damping: 1.6, trail: false, glow: 0.7 }
      : meteors ? { speed: 11, damping: 0, trail: true, glow: 1.1 }
        : raining || has(clause, 'hail') ? { speed: 8, damping: 0, trail: raining && shape === 'sphere', glow: 0.8 } : null;
  const flying = !falls && (creature || Boolean(behavior) || has(clause, 'fly'));

  const digits = clause.match(/\b(\d{1,3})\b/);
  const oneOnly = !falls && new RegExp(`\\b(?:a|an)\\s+(?:\\w+\\s+){0,3}?(?:${ANY_THING})\\w*`).exec(clause);
  const single = oneOnly && !/s$/.test(oneOnly[0]) && !has(clause, 'swarm|flock|school|bunch|lot|cloud|ring of|group|pack');
  const usual = meteors ? 32 : falls ? 60 : has(clause, 'swarm|flock|school|cloud|lots|many') ? 50 : 30;
  const count = Math.min(Math.max(digits ? Number(digits[1]) : single ? 1 : usual, 1), 120);

  const size = has(clause, 'huge|giant|massive|enormous') ? 0.95 : has(clause, 'big|large') ? 0.65 : has(clause, 'tiny|small|little') || snowing || (raining && shape === 'sphere') ? 0.1 : 0.28;
  const fallback = snowing ? '#eef8ff' : meteors ? '#ff8a3a' : raining ? '#7cc8ff' : flying ? '#5ff0dc' : '#9fb8ff';
  const ownLiquidColor = colorNear(clause, LIQUID_WORDS);
  const colors = has(clause, 'rainbow|colou?rful|multicolou?r') ? RAINBOW
    : [colorNear(clause, ANY_THING) ?? (ownLiquidColor ? null : findColor(clause)) ?? fallback];

  const noun = snowing ? 'snowflake' : meteors ? 'meteor' : raining && shape === 'sphere' ? 'raindrop'
    : { firefly: 'creature', box: 'cube', torus: 'ring', icosahedron: 'rock', crystal: 'crystal', sphere: 'orb' }[shape];
  const motion = falls ? 'fall' : behavior ?? (flying ? 'wander' : null);
  return {
    code: spawnCode({ groupId: `offline-${noun}-${index}`, count, shape, size, colors, flying, falls, behavior: behavior ?? (flying ? 'wander' : null), bouncy: has(scope, 'bounc') }),
    said: `${count} ${noun}${count === 1 ? '' : 's'}${motion ? ` that ${motion}${count === 1 ? 's' : ''}` : ''}`,
  };
}

/**
 * Without an API key, prompts are matched against the presets, then parsed for
 * the physics, liquid, light and creature words they contain.
 * Returns null when nothing is recognised, so the UI can say so plainly.
 */
export function interpretOffline(prompt) {
  const text = prompt.toLowerCase()
    .replace(/\b(two|three|four|five|six|seven|eight|nine) hundred\b/g, (_, n) => String(NUMBER_WORDS[n] * 100))
    .replace(/\b(?:an? )?(one|single|two|couple|three|four|five|few|six|seven|eight|nine|ten|dozen|fifteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred)\b(?: of)?/g, (_, n) => String(NUMBER_WORDS[n]));

  // "Stop the fireflies" must never spawn more of them.
  const removal = /^(?:please )?(stop|remove|delete|clear|kill|destroy|get rid of|no more)\b/.exec(text);
  if (removal && !has(text, 'time|gravity')) {
    const named = has(text, `${ANY_THING}|everything|every|all\\b|them`);
    if (!named && removal[1] !== 'clear') return null; // "clear blue water" is a description
    if (named) return {
      title: 'Cleared the island', summary: 'Offline interpretation: every creature and object is gone. Reset brings the native fireflies back.',
      code: 'world.clearEntities();', source: 'offline', matched: true,
    };
  }

  let best = null;
  let bestScore = 0;
  for (const preset of PRESETS) {
    const score = preset.keywords.filter((k) => has(text, k)).length + (text.includes(preset.title.toLowerCase()) ? 10 : 0);
    if (score > bestScore) { best = preset; bestScore = score; }
  }
  const creatures = has(text, CREATURE_WORDS);
  // The mercury preset needs both halves of its idea: the metal and the creatures (or low-g).
  // "mercury" alone is about the liquid, and "pink fireflies that follow me" is its own request.
  const metal = has(text, 'mercury|chrome|quicksilver');
  const partialMercury = best?.id === 'mercury' && !(metal && (creatures || text.includes('low-g')));
  // A flock with its own colour, number or behaviour is a specific request too.
  const specificFlock = best?.id === 'boids' && creatures && (findColor(text) || /\d/.test(text) || has(text, `rainbow|${FLEE}|${FOLLOW}|${ORBIT}`));
  if (best && (bestScore >= 10 || !(partialMercury || specificFlock))) return { ...best, source: 'preset', matched: true };

  const code = [];
  const said = [];
  const clauses = text.split(/\s*(?:[,;.]|\band\b|\bplus\b|\bthen\b|\bwhile\b)\s*/).filter(Boolean);
  const spawning = clauses.filter((c) => has(c, ANY_THING));

  if (has(text, '(?:normal|regular|earth|restore)\\w*(?: the)? gravity|gravity back')) { code.push('world.setGravity(0, -9.81, 0);'); said.push('normal gravity'); }
  else if (has(text, 'zero.?g|0.?g\\b|no gravity|weightless|(?:remove|turn off)(?: the| all)? gravity')) { code.push('world.setGravity(0, 0, 0);'); said.push('zero gravity'); }
  else if (has(text, 'invert|reverse|upside|anti.?gravity|fall(?:s|ing)? up|negative gravity')) { code.push('world.setGravity(0, 4, 0);'); said.push('inverted gravity'); }
  else if (has(text, 'low.?(?:g\\b|gravity)|moon|less gravity|float')) { code.push('world.setGravity(0, -1.6, 0);'); said.push('low gravity'); }
  else if (has(text, 'heavy|strong gravity|high gravity|more gravity|crush|jupiter')) { code.push('world.setGravity(0, -26, 0);'); said.push('crushing gravity'); }

  if (has(text, '(?:normal|regular) (?:speed|time)')) { code.push('world.setTimeScale(1);'); said.push('normal time'); }
  else if (has(text, 'slow|freeze|bullet.?time')) { code.push('world.setTimeScale(0.3);'); said.push('slow time'); }
  else if (has(text, 'hyper|fast|speed (?:\\w+ ){0,2}up|accelerat')) { code.push('world.setTimeScale(2.2);'); said.push('fast time'); }

  const liquid = [];
  const liquidClause = clauses.find((c) => has(c, LIQUID_WORDS));
  const liquidColor = liquidClause && (colorNear(liquidClause, LIQUID_WORDS) ?? (has(liquidClause, ANY_THING) ? null : findColor(liquidClause)));
  let rainbowPool = false;
  if (has(text, 'mercury|chrome|metal|quicksilver')) { liquid.push("colorDeep: '#20262b', colorShallow: '#dfe6ea', metalness: 1, viscosity: 0.7, emissiveStrength: 0"); said.push('mercury pool'); }
  else if (has(text, 'lava|molten|fire\\b')) { liquid.push("colorDeep: '#1a0402', colorShallow: '#7a1a06', metalness: 0.05, emissiveColor: '#ff4208', emissiveStrength: 2.2, viscosity: 0.8"); said.push('molten pool'); }
  else if (has(text, 'acid|toxic|slime|radioactive')) { liquid.push("colorDeep: '#052008', colorShallow: '#3fae2a', metalness: 0.1, emissiveColor: '#7dff2a', emissiveStrength: 0.9, viscosity: 0.85"); said.push('toxic pool'); }
  else if (has(text, 'ice\\b|icy|frozen|frost')) { liquid.push("colorDeep: '#1d4a66', colorShallow: '#d7f3ff', metalness: 0.35, waveSpeed: 0.05, waveHeight: 0.05, viscosity: 1, emissiveStrength: 0.05"); said.push('frozen pool'); }
  else if (liquidClause && has(liquidClause, `rainbow (?:\\w+ )?(?:${LIQUID_WORDS})|(?:${LIQUID_WORDS})[^,]*rainbow`)) { rainbowPool = true; said.push('rainbow pool'); }
  else if (liquidColor) { liquid.push(`colorDeep: new THREE.Color('${liquidColor}').multiplyScalar(0.12), colorShallow: '${liquidColor}', metalness: 0.2, emissiveColor: '${liquidColor}', emissiveStrength: 0.35`); said.push('tinted pool'); }
  if (has(text, 'storm|wild|rough|tsunami|churn|(?:big|huge|giant|massive|high) waves?|waves? (?:\\w+ )?(?:big|huge|giant|massive|high)')) { liquid.push('waveHeight: 1, waveSpeed: 2.4'); said.push('storm waves'); }
  else if (has(text, 'calm|still\\b|mirror')) { liquid.push('waveHeight: 0.04, waveSpeed: 0.2'); said.push('calm surface'); }
  if (liquid.length) code.push(`world.setLiquid({ ${liquid.join(', ')} });`);
  if (rainbowPool) {
    code.push(`world.addRule('rainbow-pool', 'Rainbow pool', (dt, state) => {
  const hue = (state.time * 0.08) % 1;
  const tint = new THREE.Color().setHSL(hue, 0.85, 0.55);
  world.setLiquid({ colorShallow: tint, colorDeep: tint.clone().multiplyScalar(0.12), emissiveColor: tint, emissiveStrength: 0.4, metalness: 0.2 });
});`);
  }

  const skyClause = clauses.find((c) => has(c, 'sky|light\\b|atmosphere|fog|background'));
  const skyColor = skyClause && findColor(skyClause);
  if (has(text, 'night|dark|midnight')) { code.push("world.setAtmosphere({ background: '#071a3a', fogColor: '#040d20', sunColor: '#6f9cff', sunIntensity: 0.9, ambientIntensity: 0.4, bloomStrength: 0.85 });"); said.push('night'); }
  else if (has(text, 'sunset|dusk|dawn|sunrise')) { code.push("world.setAtmosphere({ background: '#5a2a3c', fogColor: '#2e1622', sunColor: '#ffb070', sunIntensity: 3, ambientColor: '#d88a9a', ambientIntensity: 0.7 });"); said.push(has(text, 'dawn|sunrise') ? 'dawn' : 'sunset'); }
  else if (has(text, 'day\\b|daylight|bright|sunny')) { code.push("world.setAtmosphere({ background: '#3f7f99', fogColor: '#2c5f74', sunColor: '#fff3d6', sunIntensity: 4, ambientIntensity: 1.4, bloomStrength: 0.35 });"); said.push('daylight'); }
  else if (skyColor) { code.push(`world.setAtmosphere({ background: new THREE.Color('${skyColor}').multiplyScalar(0.28), fogColor: new THREE.Color('${skyColor}').multiplyScalar(0.14), sunColor: new THREE.Color('${skyColor}').lerp(new THREE.Color('#ffffff'), 0.5) });`); said.push('tinted sky'); }
  if (has(text, 'glow more|more bloom|neon|glowing world')) { code.push('world.setAtmosphere({ bloomStrength: 1.1 });'); said.push('neon bloom'); }

  // "Red cubes and blue orbs" is two spawns, each with its own colour and number.
  spawning.slice(0, 3).forEach((clause, i) => {
    const spawn = readSpawn(clause, spawning.length === 1 ? text : null, i + 1);
    code.push(spawn.code);
    said.push(spawn.said);
  });

  if (!code.length) return null;
  const title = said.slice(0, 2).join(' + ').replace(/^\w/, (c) => c.toUpperCase());
  return { title, summary: `Offline interpretation: ${said.join(', ')}.`, code: code.join('\n\n'), source: 'offline', matched: true };
}

/* ================================================================== */
/* Random Chaos                                                        */
/* ================================================================== */

const pick = (list) => list[Math.floor(Math.random() * list.length)];
const between = (a, b, digits = 2) => (a + Math.random() * (b - a)).toFixed(digits);

/** Rolls a new universe by recombining physics, palette, shapes and behaviours. */
export function randomChaos() {
  const hue = Math.random();
  const second = (hue + pick([0.33, 0.45, 0.5, 0.62])) % 1;
  const hsl = (h, s, l) => `new THREE.Color().setHSL(${h.toFixed(3)}, ${s}, ${l})`;
  const gravity = pick([[0, '0'], [1, between(-3, -1)], [1, between(-22, -14)], [2, between(1, 4)]]);
  const behavior = pick(['flee', 'follow', 'orbit', 'wander']);
  const flying = pick(['firefly', 'octahedron', 'sphere', 'torus', 'crystal']);
  const solid = pick(['crystal', 'box', 'icosahedron', 'torus', 'octahedron']);
  const names = [['Null', 'Hollow', 'Feral', 'Velvet', 'Static', 'Molten', 'Lucid', 'Fractal'], ['Tide', 'Bloom', 'Orchard', 'Signal', 'Choir', 'Engine', 'Mirage', 'Eclipse']];
  const code = `// Rolled by Random Chaos
world.setGravity(0, ${gravity[1]}, 0);
world.setTimeScale(${between(0.6, 1.5)});
world.setLiquid({
  colorDeep: ${hsl(hue, 0.7, 0.05)}, colorShallow: ${hsl(hue, 0.65, 0.5)},
  metalness: ${between(0, 1)}, waveSpeed: ${between(0.4, 2.8)}, waveHeight: ${between(0.1, 0.8)}, viscosity: ${between(0.1, 0.9)},
  emissiveColor: ${hsl(second, 1, 0.5)}, emissiveStrength: ${between(0, 1.4)}
});
world.setAtmosphere({
  background: ${hsl(hue, 0.6, 0.15)}, fogColor: ${hsl(hue, 0.55, 0.08)},
  sunColor: ${hsl(second, 0.6, 0.82)}, sunIntensity: ${between(1.4, 3)},
  ambientColor: ${hsl(hue, 0.4, 0.6)}, ambientIntensity: ${between(0.45, 0.9)}, bloomStrength: ${between(0.5, 0.95)}
});

world.spawnEntities({
  groupId: 'chaos-flyers', count: ${Math.round(18 + Math.random() * 26)}, shape: '${flying}', size: ${between(0.14, 0.3)},
  color: ${hsl(second, 0.9, 0.7)}, emissive: ${hsl(second, 1, 0.5)}, emissiveIntensity: 1.8,
  isKinematic: true, linearDamping: 0.8, hasTrail: true, trailLength: ${Math.round(16 + Math.random() * 34)},
  behavior: (e, dt, state) => {
${BEHAVIORS[behavior]}
  }
});

world.spawnEntities({
  groupId: 'chaos-solids', count: ${Math.round(12 + Math.random() * 22)}, shape: '${solid}', size: ${between(0.2, 0.5)},
  color: ${hsl(hue, 0.5, 0.45)}, emissive: ${hsl((hue + 0.08) % 1, 1, 0.45)}, emissiveIntensity: ${between(0.2, 0.9)},
  metalness: ${between(0, 0.9)}, roughness: ${between(0.05, 0.5)}, iridescence: ${pick(['0', '1'])},
  restitution: ${between(0.4, 1)}, buoyancy: ${between(0.6, 1.8)}
});`;
  return {
    title: `${pick(names[0])} ${pick(names[1])}`,
    summary: `A rolled universe: ${flying} swarm that ${behavior === 'wander' ? 'wanders' : `${behavior}s`.replace('flees', 'flees you').replace('follows', 'follows you')}, over ${gravity[0] === 0 ? 'zero' : gravity[0] === 2 ? 'inverted' : 'altered'} gravity.`,
    code,
    source: 'chaos',
  };
}

/** Prompts used by Random Chaos when a live model is connected. */
export const CHAOS_PROMPTS = [
  'Turn the pool into liquid starlight and hatch a flock of glass moths that spiral toward my cursor',
  'Make a thunderstorm of floating ice crystals that shatter upward whenever I hold the mouse',
  'Invent a tiny solar system orbiting above the pool, with tides that follow the largest planet',
  'Grow a bioluminescent jellyfish bloom that pulses in sync and sinks when I come close',
  'Reverse gravity every six seconds and let heavy golden rings chime off the ground',
  'Turn the world into a radioactive swamp with slime orbs that merge into chains behind my cursor',
];
