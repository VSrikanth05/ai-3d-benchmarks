import * as THREE from 'three';
import { SimplexNoise } from 'three/addons/math/SimplexNoise.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { LiquidSurface, poolDistance } from './LiquidShader.js';

export const ISLAND_HALF = 10;
export const WATER_LEVEL = -0.42;

/* ------------------------------------------------------------------ */
/* Deterministic randomness, so the island looks the same every launch */
/* ------------------------------------------------------------------ */

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const terrainNoise = new SimplexNoise({ random: mulberry32(7) });
const { clamp, lerp, smoothstep } = THREE.MathUtils;

function hash2(a, b) {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

function fbm(x, z, octaves = 3) {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < octaves; i++) {
    sum += amp * terrainNoise.noise(x * freq, z * freq);
    amp *= 0.5;
    freq *= 2.1;
  }
  return sum;
}

const mound = (x, z, cx, cz, radius) =>
  Math.exp(-((x - cx) ** 2 + (z - cz) ** 2) / (2 * radius * radius));

/** Single source of truth for the ground: rendering, physics and picking use it. */
export function heightAt(x, z) {
  const d = poolDistance(x, z);
  let ground = 0.34 + fbm(x * 0.17, z * 0.17) * 0.6 + fbm(x * 0.7 + 9, z * 0.7, 2) * 0.16;
  ground += 1.35 * mound(x, z, -8.2, -8.2, 3.2);
  ground += 0.55 * mound(x, z, -8.4, 7.4, 2.6);
  ground += 0.5 * mound(x, z, 8.2, -7.6, 2.6);
  ground += 0.25 * mound(x, z, 7.6, 7.6, 2.4);
  // Broken stone lip around the basin.
  const lip = Math.exp(-((d - 0.75) ** 2) / 0.16);
  ground += lip * (0.12 + 0.3 * Math.abs(fbm(x * 0.9 + 3, z * 0.9 - 5, 2)));
  const bank = smoothstep(d, -0.95, 0.42);
  let h = lerp(-1.95 + fbm(x * 0.5, z * 0.5, 2) * 0.18, ground, bank);
  // The turf sags slightly over the cut edge.
  h -= 0.28 * smoothstep(Math.max(Math.abs(x), Math.abs(z)), 9.1, 10);
  return h;
}

/* ------------------------------------------------------------------ */
/* Shared geometry builders (also used by WorldAPI for spawned shapes) */
/* ------------------------------------------------------------------ */

/**
 * Hexagonal crystal with a tapered base and an off-centre tip. Each face carries
 * an `aEdge` attribute whose components reach 0 at real edges only, so the
 * material can draw bright facet edges without a second draw call.
 */
export function createCrystalGeometry(radius = 0.5, height = 2, { sides = 6, lean = 0.12, centered = false } = {}) {
  const pos = [];
  const edge = [];
  const y0 = centered ? -height / 2 : 0;
  const shoulder = y0 + height * 0.7;
  const tip = new THREE.Vector3(radius * lean, y0 + height, radius * lean * 0.6);
  const ring = (r, y) =>
    Array.from({ length: sides }, (_, i) => {
      const a = (i / sides) * Math.PI * 2;
      const wobble = 1 + 0.12 * Math.sin(i * 2.4 + 1);
      return new THREE.Vector3(Math.cos(a) * r * wobble, y + (y === shoulder ? Math.sin(i * 1.9) * height * 0.03 : 0), Math.sin(a) * r * wobble);
    });
  const base = ring(radius * 0.72, y0);
  const top = ring(radius, shoulder);
  const bottomTip = new THREE.Vector3(0, centered ? y0 - height * 0.14 : y0, 0);
  const tri = (a, b, c, ea, eb, ec) => {
    for (const p of [a, b, c]) pos.push(p.x, p.y, p.z);
    edge.push(...ea, ...eb, ...ec);
  };
  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides;
    // Quad split along top[i]..base[j]; that diagonal is flagged as "not an edge".
    tri(base[i], top[i], base[j], [0, 1, 0], [1, 1, 0], [0, 1, 1]);
    tri(top[i], top[j], base[j], [1, 0, 1], [0, 0, 1], [0, 1, 1]);
    tri(top[i], tip, top[j], [1, 0, 0], [0, 1, 0], [0, 0, 1]);
    tri(base[j], bottomTip, base[i], [1, 0, 0], [0, 1, 0], [0, 0, 1]);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geometry.setAttribute('aEdge', new THREE.Float32BufferAttribute(edge, 3));
  geometry.computeVertexNormals();
  return geometry;
}

/** Slender glowing insect facing +Z. `aWing` drives flutter and wing opacity. */
export function createFireflyGeometry(size = 0.2) {
  const body = new THREE.SphereGeometry(size * 0.42, 10, 8).toNonIndexed();
  body.scale(0.62, 0.62, 1.7);
  const head = new THREE.SphereGeometry(size * 0.24, 8, 6).toNonIndexed();
  head.translate(0, size * 0.05, size * 0.8);
  const solids = [body, head];
  for (const g of solids) {
    g.deleteAttribute('uv');
    g.setAttribute('aWing', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count), 1));
  }
  const pos = [];
  const wing = [];
  const addWing = (side, sweep, length) => {
    const root = [0, size * 0.18, size * 0.1];
    const steps = 6;
    const outline = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const width = Math.sin(Math.PI * Math.pow(t, 0.75)) * length * 0.17;
      outline.push([t, width]);
    }
    const point = (t, w) => [
      side * (root[0] + t * length * Math.cos(sweep) + w * Math.sin(sweep)),
      root[1] + t * length * 0.42,
      root[2] - t * length * Math.sin(sweep) + w * Math.cos(sweep),
    ];
    for (let i = 0; i < steps; i++) {
      const [t0, w0] = outline[i];
      const [t1, w1] = outline[i + 1];
      const quad = [point(t0, w0), point(t1, w1), point(t0, -w0), point(t0, -w0), point(t1, w1), point(t1, -w1)];
      const flags = [t0, t1, t0, t0, t1, t1];
      quad.forEach((p, k) => {
        pos.push(...p);
        wing.push(side * Math.max(flags[k], 0.05));
      });
    }
  };
  for (const side of [-1, 1]) {
    addWing(side, 0.25, size * 2.4);
    addWing(side, 0.85, size * 1.9);
  }
  const wings = new THREE.BufferGeometry();
  wings.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  wings.setAttribute('aWing', new THREE.Float32BufferAttribute(wing, 1));
  wings.computeVertexNormals();
  const merged = mergeGeometries([...solids, wings]);
  [...solids, wings].forEach((g) => g.dispose());
  return merged;
}

/** Adds a coloured fresnel rim (and crystal facet edges) to a standard material. */
export function addGlowRim(material, { strength = 1, edges = false, wings = false, box = false } = {}) {
  const uniforms = { uRim: { value: strength }, uWingTime: { value: 0 } };
  material.userData.uniforms = uniforms;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    let vHead = '';
    let vBody = '';
    let fHead = 'uniform float uRim;\n';
    let fBody = `
      float gRim = pow(1.0 - clamp(abs(dot(normal, normalize(vViewPosition))), 0.0, 1.0), 2.4);
      totalEmissiveRadiance += (emissive * 0.9 + diffuseColor.rgb * 0.35) * gRim * uRim;`;
    if (edges) {
      vHead += 'attribute vec3 aEdge;\nvarying vec3 vEdge;\nvarying float vCrystalY;\n';
      vBody += 'vEdge = aEdge;\nvCrystalY = uv_crystal_height;\n'.replace('uv_crystal_height', 'position.y');
      fHead += 'varying vec3 vEdge;\nvarying float vCrystalY;\n';
      fBody += `
        vec3 eW = fwidth(vEdge) * 1.4;
        vec3 eS = smoothstep(vec3(0.0), eW, vEdge);
        float edgeLine = 1.0 - min(eS.x, min(eS.y, eS.z));
        float soft = 1.0 - smoothstep(0.0, 0.22, min(vEdge.x, min(vEdge.y, vEdge.z)));
        totalEmissiveRadiance += diffuseColor.rgb * (edgeLine * 0.55 + soft * 0.16) * uRim;
        totalEmissiveRadiance += emissive * (edgeLine * 3.0 + soft * 1.0) * uRim;`;
    }
    if (box) {
      // Faces glow along their borders, so dark slabs read as lit monoliths.
      vHead += 'varying vec2 vFace;\n';
      vBody += 'vFace = uv;\n';
      fHead += 'varying vec2 vFace;\n';
      fBody += `
        totalEmissiveRadiance *= 0.35;
        vec2 bD = min(vFace, 1.0 - vFace);
        vec2 bW = fwidth(vFace);
        float bLine = 1.0 - min(smoothstep(0.0, bW.x * 1.8, bD.x), smoothstep(0.0, bW.y * 1.8, bD.y));
        float bSoft = 1.0 - smoothstep(0.0, 0.16, min(bD.x, bD.y));
        totalEmissiveRadiance += emissive * (bLine * 5.0 + bSoft * bSoft * 2.2) * uRim;`;
    }
    if (wings) {
      vHead += 'attribute float aWing;\nvarying float vWing;\nuniform float uWingTime;\n';
      vBody += `
        vWing = abs(aWing);
        transformed.y += sin(uWingTime * 46.0 + modelMatrix[3][0] * 7.0) * vWing * vWing * 0.34 * length(position);`;
      fHead += 'varying float vWing;\n';
      fBody += `
        if (vWing > 0.01) { diffuseColor.a *= 0.34; totalEmissiveRadiance *= 0.30; }`;
    }
    shader.vertexShader = vHead + shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>\n${vBody}`);
    shader.fragmentShader =
      fHead + shader.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${fBody}`);
  };
  material.customProgramCacheKey = () => `rim-${edges}-${wings}-${box}`;
  return material;
}

/* ------------------------------------------------------------------ */
/* Procedural surface detail for rock and soil                         */
/* ------------------------------------------------------------------ */

function addSurfaceDetail(material, { scale = 1.6, bump = 0.5, contrast = 0.4, glow = false } = {}) {
  const uniforms = { uGlowPulse: { value: 1 } };
  material.userData.uniforms = uniforms;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        varying vec3 vDetailPos;
        ${glow ? 'attribute vec3 aGlow;\nvarying vec3 vGlow;' : ''}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vDetailPos = position;
        ${glow ? 'vGlow = aGlow;' : ''}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vDetailPos;
        uniform float uGlowPulse;
        ${glow ? 'varying vec3 vGlow;' : ''}
        float dHash(vec3 p) {
          p = fract(p * 0.3183099 + vec3(0.71, 0.113, 0.419));
          p *= 17.0;
          return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
        }
        float dNoise(vec3 x) {
          vec3 i = floor(x);
          vec3 f = fract(x);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(mix(dHash(i), dHash(i + vec3(1,0,0)), f.x), mix(dHash(i + vec3(0,1,0)), dHash(i + vec3(1,1,0)), f.x), f.y),
            mix(mix(dHash(i + vec3(0,0,1)), dHash(i + vec3(1,0,1)), f.x), mix(dHash(i + vec3(0,1,1)), dHash(i + vec3(1,1,1)), f.x), f.y),
            f.z);
        }
        float dFbm(vec3 p) {
          return dNoise(p) * 0.55 + dNoise(p * 2.7 + 3.1) * 0.3 + dNoise(p * 6.9 + 1.7) * 0.15;
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        float dValue = dFbm(vDetailPos * ${scale.toFixed(2)});
        diffuseColor.rgb *= mix(1.0 - ${contrast.toFixed(2)}, 1.0 + ${contrast.toFixed(2)}, smoothstep(0.25, 0.75, dValue));`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        {
          // Perturb the normal from screen-space derivatives of the noise height.
          vec3 dpx = dFdx(-vViewPosition);
          vec3 dpy = dFdy(-vViewPosition);
          float hx = dFdx(dValue) * ${bump.toFixed(2)};
          float hy = dFdy(dValue) * ${bump.toFixed(2)};
          vec3 r1 = cross(dpy, normal);
          vec3 r2 = cross(normal, dpx);
          float det = dot(dpx, r1);
          normal = normalize(abs(det) * normal - sign(det) * (hx * r1 + hy * r2));
        }`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        ${glow ? 'float seamLight = max(vGlow.r, max(vGlow.g, vGlow.b)); totalEmissiveRadiance += vGlow * uGlowPulse * smoothstep(0.16, 0.6, seamLight) * smoothstep(0.35, 0.7, dValue) * 2.2;' : ''}`);
  };
  material.customProgramCacheKey = () => `detail-${scale}-${bump}-${contrast}-${glow}`;
  return material;
}

/* ------------------------------------------------------------------ */

const PALETTE = {
  teal: { color: '#3fd9cf', emissive: '#12a79f' },
  amber: { color: '#ffb45c', emissive: '#e8761a' },
  violet: { color: '#b08bff', emissive: '#6d3fe0' },
};

/** Crystal clusters, positioned to match the reference composition. */
const CLUSTERS = [
  { hue: 'teal', x: -7.0, z: -7.0, h: 4.3, n: 9 },
  { hue: 'amber', x: -7.7, z: -4.5, h: 2.7, n: 6 },
  { hue: 'violet', x: -4.7, z: -7.6, h: 1.35, n: 5 },
  { hue: 'violet', x: -6.0, z: -5.1, h: 0.85, n: 4 },
  { hue: 'teal', x: -3.4, z: -6.9, h: 0.9, n: 4 },
  { hue: 'teal', x: -7.4, z: 6.7, h: 3.7, n: 8 },
  { hue: 'amber', x: -5.2, z: 7.6, h: 2.0, n: 5 },
  { hue: 'teal', x: -3.0, z: 8.6, h: 0.7, n: 5 },
  { hue: 'violet', x: 7.4, z: -6.9, h: 3.7, n: 8 },
  { hue: 'teal', x: 7.5, z: -4.4, h: 1.65, n: 5 },
  { hue: 'amber', x: 4.0, z: -7.2, h: 1.0, n: 4 },
  { hue: 'teal', x: 8.2, z: -1.8, h: 1.1, n: 5 },
  { hue: 'amber', x: 5.4, z: 6.0, h: 2.3, n: 6 },
  { hue: 'violet', x: 7.3, z: 5.6, h: 1.6, n: 6 },
  { hue: 'teal', x: 7.5, z: 7.9, h: 0.75, n: 5 },
];

const nearCluster = (x, z, pad = 0) =>
  CLUSTERS.some((c) => Math.hypot(c.x - x, c.z - z) < 0.35 + c.h * 0.2 + pad);

export class Terrarium {
  /** @param {{ lowPower?: boolean }} [options] lowPower keeps fewer dynamic lights. */
  constructor(scene, { lowPower = false } = {}) {
    this.scene = scene;
    this.lowPower = lowPower;
    this.fogScale = 1;
    this.rng = mulberry32(20260);
    this.group = new THREE.Group();
    this.group.name = 'terrarium';
    scene.add(this.group);
    this.windUniform = { value: 0 };
    this.time = 0;

    this.buildBackdrop();
    this.buildLights();
    this.buildTerrain();
    this.buildStrata();
    this.buildVegetation();
    this.buildCrystals();
    this.buildDust();
    this.buildReticle();

    this.liquid = new LiquidSurface({ level: WATER_LEVEL });
    this.group.add(this.liquid.mesh);
  }

  /* ---------------------------- atmosphere --------------------------- */

  buildBackdrop() {
    this.backdropUniforms = {
      uInner: { value: new THREE.Color() },
      uTime: { value: 0 },
      uAspect: { value: 1 },
    };
    const material = new THREE.ShaderMaterial({
      uniforms: this.backdropUniforms,
      depthWrite: false,
      depthTest: false,
      vertexShader: /* glsl */ `
        varying vec2 vNdc;
        void main() { vNdc = position.xy; gl_Position = vec4(position.xy, 1.0, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uInner;
        uniform float uTime;
        uniform float uAspect;
        varying vec2 vNdc;
        float h(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
        float n(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y);
        }
        void main() {
          vec2 p = vec2(vNdc.x * min(uAspect, 1.9) / 1.78, vNdc.y);
          float d = length(p * vec2(0.92, 1.0) - vec2(0.0, 0.02));
          float glow = exp(-d * d * 1.7);
          float mist = n(p * 2.2 + vec2(uTime * 0.012, 0.0)) * 0.6 + n(p * 5.0 - uTime * 0.01) * 0.4;
          vec3 c = uInner * (0.20 + 1.15 * glow + 0.30 * (mist - 0.5) * glow);
          c += (h(gl_FragCoord.xy) - 0.5) * 0.0035; // dither away banding
          gl_FragColor = vec4(max(c, 0.0), 1.0);
        }`,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
    quad.frustumCulled = false;
    quad.renderOrder = -1000;
    this.scene.add(quad);

    // Faint isometric guide lines radiating behind the island.
    const pos = [];
    const col = [];
    const reach = 62;
    const directions = [0, 0.25, 0.5, 0.75].map((t) => t * Math.PI);
    for (const a of directions) {
      const steps = 24;
      for (let i = 0; i < steps; i++) {
        for (const k of [i, i + 1]) {
          const s = (k / steps) * 2 - 1;
          pos.push(Math.cos(a) * s * reach, 0, Math.sin(a) * s * reach);
          const fade = Math.pow(1 - Math.abs(s), 0.9);
          col.push(fade, fade, fade);
        }
      }
    }
    const lines = new THREE.BufferGeometry();
    lines.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    lines.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    this.guideMaterial = new THREE.LineBasicMaterial({
      vertexColors: true, color: '#4f8791', transparent: true, opacity: 0.3,
      blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
    });
    const guide = new THREE.LineSegments(lines, this.guideMaterial);
    guide.position.y = -3;
    guide.renderOrder = -900;
    this.scene.add(guide);
  }

  buildLights() {
    this.ambient = new THREE.HemisphereLight('#8fb4c8', '#1a1512', 0.6);
    this.scene.add(this.ambient);

    this.sun = new THREE.DirectionalLight('#cfe4ff', 2.4);
    this.sun.position.set(-9, 22, 6);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    Object.assign(this.sun.shadow.camera, { left: -16, right: 16, top: 16, bottom: -16, near: 2, far: 50 });
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.05;
    this.sun.shadow.radius = 4;
    this.scene.add(this.sun);

    this.fill = new THREE.DirectionalLight('#6f93b5', 0.75);
    this.fill.position.set(16, 5, 14);
    this.scene.add(this.fill);

    this.rimCool = new THREE.DirectionalLight('#38c9d6', 1.5);
    this.rimCool.position.set(-14, 7, -16);
    this.scene.add(this.rimCool);

    this.rimWarm = new THREE.DirectionalLight('#9a7bff', 0.7);
    this.rimWarm.position.set(18, 6, -12);
    this.scene.add(this.rimWarm);

    // Local pools of colour spilling out of the main clusters.
    const local = [
      ['#2fe0d2', -5.2, 3.0, -5.0, 13],
      ['#ff9a3d', -6.3, 2.2, -3.0, 8],
      ['#2fe0d2', -5.6, 2.6, 5.4, 11],
      ['#8f5bff', 5.8, 2.8, -5.2, 16],
      ['#ff9a3d', 6.0, 1.8, 7.0, 8],
    ].filter((_, i) => !this.lowPower || i !== 1);
    this.localLights = local.map(([color, x, y, z, intensity]) => {
      const light = new THREE.PointLight(color, intensity, 9, 1.9);
      light.position.set(x, y, z);
      light.userData.base = intensity;
      this.scene.add(light);
      return light;
    });
  }

  /** Small procedural studio used only for image-based reflections. */
  createEnvironment(renderer) {
    const env = new THREE.Scene();
    env.background = new THREE.Color('#0a1420');
    const panel = (color, intensity, w, h, x, y, z) => {
      const mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(w, h),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(intensity), side: THREE.DoubleSide }),
      );
      mesh.position.set(x, y, z);
      mesh.lookAt(0, 0, 0);
      env.add(mesh);
    };
    panel('#dbeaff', 5, 5, 2.5, 0, 8, 1);
    panel('#4be6da', 3, 3, 5, -8, 2, -5);
    panel('#ffb066', 2.6, 2.5, 4, 5, 1, 8);
    panel('#9c74ff', 2.6, 3, 4, 8, 2, -5);
    panel('#8fb0cc', 1.2, 10, 0.7, 0, 2, -9);
    const pmrem = new THREE.PMREMGenerator(renderer);
    this.scene.environment = pmrem.fromScene(env, 0.03).texture;
    this.scene.environmentIntensity = 0.42;
    env.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
    pmrem.dispose();
  }

  /** Applies interpolated atmosphere values coming from WorldAPI. */
  applyAtmosphere(a) {
    this.backdropUniforms.uInner.value.copy(a.background);
    this.scene.fog.color.copy(a.fogColor);
    this.scene.fog.density = a.fogDensity * this.fogScale;
    this.sun.color.copy(a.sunColor);
    this.sun.intensity = a.sunIntensity;
    this.ambient.color.copy(a.ambientColor);
    this.ambient.intensity = a.ambientIntensity;
    // Fill follows the key so a crimson world has no stray blue side light.
    this.fill.color.copy(a.sunColor).lerp(a.ambientColor, 0.6);
    this.fill.intensity = 0.45 + a.sunIntensity * 0.32;
    this.rimCool.color.copy(a.background).multiplyScalar(1 / Math.max(a.background.r, a.background.g, a.background.b, 0.001)).lerp(a.sunColor, 0.25);
    this.guideMaterial.color.copy(this.rimCool.color).multiplyScalar(0.4);
  }

  /* ------------------------------ island ----------------------------- */

  buildTerrain() {
    const size = ISLAND_HALF * 2;
    const seg = 210;
    const geometry = new THREE.PlaneGeometry(size, size, seg, seg);
    geometry.rotateX(-Math.PI / 2);
    const pos = geometry.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    const mossDark = new THREE.Color('#1c3222');
    const mossMid = new THREE.Color('#33502e');
    const mossLit = new THREE.Color('#53703a');
    const dirt = new THREE.Color('#4a3a2f');
    const rock = new THREE.Color('#45454a');
    const wet = new THREE.Color('#17191c');
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      pos.setY(i, heightAt(x, z));
      const d = poolDistance(x, z);
      const patch = fbm(x * 0.42 + 20, z * 0.42) + 0.5;
      const speck = fbm(x * 1.7, z * 1.7, 2) + 0.5;
      c.copy(mossDark).lerp(mossMid, clamp(patch * 1.2, 0, 1)).lerp(mossLit, clamp((speck - 0.55) * 1.3, 0, 0.6));
      const bare = 1 - smoothstep(d + (patch - 0.5) * 1.6, 0.75, 2.5);
      c.lerp(dirt, bare * 0.92);
      const stone = 1 - smoothstep(d + (speck - 0.5) * 0.9, 0.25, 1.15);
      c.lerp(rock, stone * 0.85);
      c.lerp(wet, 1 - smoothstep(d, -0.35, 0.3));
      c.toArray(colors, i * 3);
    }
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometry.computeVertexNormals();
    const material = addSurfaceDetail(
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 }),
      { scale: 2.1, bump: 0.34, contrast: 0.42 },
    );
    this.terrain = new THREE.Mesh(geometry, material);
    this.terrain.receiveShadow = true;
    this.terrain.castShadow = true;
    this.group.add(this.terrain);
  }

  /** Cut-away sides: stacked strata of broken blocks with light in the seams. */
  buildStrata() {
    const H = ISLAND_HALF;
    const perSide = 150;
    const columns = perSide * 4;
    const sideRows = 72;
    const underRows = 10;
    const layers = [
      { depth: 0.0, color: '#24331f', width: 9, out: 0.1 },
      { depth: 0.42, color: '#3a2d25', width: 5.2, out: 0.0 },
      { depth: 0.95, color: '#4d4643', width: 3.6, out: 0.24 },
      { depth: 1.7, color: '#353134', width: 4.4, out: 0.06 },
      { depth: 2.25, color: '#4a4648', width: 3.1, out: 0.3 },
      { depth: 3.2, color: '#2d2c31', width: 2.7, out: 0.12 },
      { depth: 4.05, color: '#3a393f', width: 2.3, out: 0.2 },
    ].map((l) => ({ ...l, color: new THREE.Color(l.color) }));

    // Walk the square perimeter clockwise from the (-H, +H) corner.
    const perimeter = (i) => {
      const side = Math.floor(i / perSide) % 4;
      const t = ((i % perSide) / perSide) * 2 - 1;
      const [dx, dz, nx, nz] = [[1, 0, 0, 1], [0, -1, 1, 0], [-1, 0, 0, -1], [0, 1, -1, 0]][side];
      return { x: nx * H + dx * t * H, z: nz * H + dz * t * H, nx, nz, corner: smoothstep(1 - Math.abs(t), 0, 0.07), t, side };
    };

    const pos = [];
    const col = [];
    const glow = [];
    const c = new THREE.Color();
    const moss = new THREE.Color('#2c4426');
    const teal = new THREE.Color('#2fd8c8');
    const amber = new THREE.Color('#ff9a45');

    for (let r = 0; r <= sideRows + underRows; r++) {
      for (let i = 0; i < columns; i++) {
        const p = perimeter(i);
        const s = p.side * H * 2 + (p.t + 1) * H;
        const topY = heightAt(p.x, p.z);
        // Hanging blocks give the bottom silhouette its broken outline.
        const column = Math.floor(s / 2.3 + 0.35 * terrainNoise.noise(s * 0.2, 4));
        const bottom = 4.45 + hash2(column, p.side) * 1.15 * p.corner + 0.16 * terrainNoise.noise(s * 0.9, 9) + (1 - p.corner) * 0.5;

        if (r <= sideRows) {
          const depth = (r / sideRows) * bottom;
          const warp = 0.17 * terrainNoise.noise(s * 0.22, depth * 0.5) + 0.05 * terrainNoise.noise(s * 1.4, depth * 1.3);
          const w = depth + warp * smoothstep(depth, 0.1, 0.7);
          let k = 0;
          while (k < layers.length - 1 && w >= layers[k + 1].depth) k++;
          const layer = layers[k];
          const next = k < layers.length - 1 ? layers[k + 1].depth : 99;
          const jointCoord = s / layer.width + hash2(k, 3.7) * 7 + 0.09 * terrainNoise.noise(depth * 1.6, s * 0.4 + k);
          const block = Math.floor(jointCoord);
          const toJoint = Math.min(jointCoord - block, block + 1 - jointCoord) * layer.width;
          const toSeam = Math.min(k === 0 ? 9 : w - layer.depth, next - w);
          const isRock = smoothstep(depth, 0.6, 1.1);
          const joint = 1 - smoothstep(toJoint, 0.05, 0.19);
          const seam = 1 - smoothstep(toSeam, 0.02, 0.15);
          const groove = Math.max(joint, seam) * isRock;
          let out = layer.out + (hash2(block, k + 0.5) - 0.25) * 0.36 * isRock;
          out += 0.07 * terrainNoise.noise(s * 0.9, depth * 1.3) + 0.025 * terrainNoise.noise(s * 2.6, depth * 3.4);
          out -= groove * 0.34;
          out *= p.corner * smoothstep(depth, 0, 0.18);
          pos.push(p.x + p.nx * out, topY - depth, p.z + p.nz * out);

          const turf = 1 - smoothstep(depth + 0.32 * terrainNoise.noise(s * 1.3, 2) + 0.14 * terrainNoise.noise(s * 4.1, 7), 0.22, 0.62);
          c.copy(layer.color).multiplyScalar(0.72 + 0.6 * hash2(block, k));
          c.multiplyScalar(1 - groove * 0.75).lerp(moss, turf);
          col.push(c.r, c.g, c.b);

          // Bioluminescent sap bleeds through a few seams, never all of them.
          const vein = smoothstep(terrainNoise.noise(s * 0.16 + 11, depth * 0.34 + p.side), 0.38, 0.75);
          const warm = terrainNoise.noise(s * 0.09 + 40, p.side * 3 + depth * 0.2) > 0.12;
          c.copy(warm ? amber : teal).multiplyScalar(vein * Math.pow(groove, 3) * p.corner * 0.85);
          glow.push(c.r, c.g, c.b);
        } else {
          // Rugged underside closing toward the centre.
          const u = (r - sideRows) / underRows;
          const shrink = 1 - Math.pow(u, 0.8);
          const x = p.x * shrink;
          const z = p.z * shrink;
          const y = topY * (1 - u) - bottom * (1 - u) - u * 6.6 + 0.5 * terrainNoise.noise(x * 0.6, z * 0.6) * (1 - u * 0.4) * smoothstep(u, 0, 0.15);
          pos.push(x, y, z);
          c.set('#1d1c20');
          col.push(c.r, c.g, c.b);
          glow.push(0, 0, 0);
        }
      }
    }
    const index = [];
    for (let r = 0; r < sideRows + underRows; r++) {
      for (let i = 0; i < columns; i++) {
        const a = r * columns + i;
        const b = r * columns + ((i + 1) % columns);
        index.push(a, a + columns, b, b, a + columns, b + columns);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geometry.setAttribute('aGlow', new THREE.Float32BufferAttribute(glow, 3));
    geometry.setIndex(index);
    geometry.computeVertexNormals();
    this.strataMaterial = addSurfaceDetail(
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0.02, side: THREE.DoubleSide }),
      { scale: 1.7, bump: 0.22, contrast: 0.42, glow: true },
    );
    const mesh = new THREE.Mesh(geometry, this.strataMaterial);
    mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  /* ---------------------------- vegetation --------------------------- */

  addWind(material, amount) {
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uWind = this.windUniform;
      shader.vertexShader = 'uniform float uWind;\n' + shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
        float windPhase = instanceMatrix[3][0] * 0.7 + instanceMatrix[3][2] * 0.9;
        float windBend = position.y * position.y * ${amount.toFixed(3)};
        transformed.x += sin(uWind * 1.3 + windPhase) * windBend;
        transformed.z += cos(uWind * 1.05 + windPhase * 1.3) * windBend;`);
    };
    material.customProgramCacheKey = () => `wind-${amount}`;
    return material;
  }

  scatter(geometry, material, count, place, { castShadow = false } = {}) {
    const mesh = new THREE.InstancedMesh(geometry, material, count);
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    let placed = 0;
    for (let tries = 0; placed < count && tries < count * 14; tries++) {
      dummy.position.set(0, 0, 0);
      dummy.rotation.set(0, this.rng() * Math.PI * 2, 0);
      dummy.scale.setScalar(1);
      color.set('#ffffff');
      if (!place(dummy, color)) continue;
      dummy.updateMatrix();
      mesh.setMatrixAt(placed, dummy.matrix);
      mesh.setColorAt(placed, color);
      placed++;
    }
    mesh.count = placed;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    this.group.add(mesh);
    return mesh;
  }

  buildVegetation() {
    const rng = this.rng;
    const spot = (limit = 9.85) => [(rng() * 2 - 1) * limit, (rng() * 2 - 1) * limit];
    const lush = (x, z) => fbm(x * 0.33 + 50, z * 0.33) + 0.5 + 0.35 * smoothstep(Math.hypot(x, z), 6, 11);

    // Grass: five curved blades per tuft.
    const blades = [];
    const bladeColors = [];
    for (let b = 0; b < 6; b++) {
      const a = (b / 6) * Math.PI * 2 + b;
      const lean = 0.3 + (b % 3) * 0.16;
      const hgt = 0.62 + (b % 2) * 0.32;
      const w = 0.055;
      const [cx, cz] = [Math.cos(a), Math.sin(a)];
      const point = (t, side) => [
        cx * lean * t * t - cz * w * (1 - t) * side + cx * 0.05,
        hgt * t * (1 - 0.18 * t),
        cz * lean * t * t + cx * w * (1 - t) * side + cz * 0.05,
      ];
      const quad = (t0, t1) => {
        blades.push(...point(t0, -1), ...point(t0, 1), ...point(t1, 1), ...point(t0, -1), ...point(t1, 1), ...point(t1, -1));
        for (const t of [t0, t0, t1, t0, t1, t1]) bladeColors.push(...Array(3).fill(0.35 + 0.85 * t));
      };
      quad(0, 0.5);
      quad(0.5, 1);
    }
    const tuft = new THREE.BufferGeometry();
    tuft.setAttribute('position', new THREE.Float32BufferAttribute(blades, 3));
    tuft.setAttribute('color', new THREE.Float32BufferAttribute(bladeColors, 3));
    tuft.computeVertexNormals();
    // Upward normals make thin blades shade like a soft carpet.
    const tn = tuft.attributes.normal;
    for (let i = 0; i < tn.count; i++) {
      const v = new THREE.Vector3(tn.getX(i) * 0.35, 1, tn.getZ(i) * 0.35).normalize();
      tn.setXYZ(i, v.x, v.y, v.z);
    }
    const grassMaterial = this.addWind(
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide }), 0.1);
    const greens = ['#2c4a2a', '#3c5c33', '#4d6d3a', '#27463a', '#5b7440'].map((h) => new THREE.Color(h));
    this.scatter(tuft, grassMaterial, 6400, (o, c) => {
      const [x, z] = spot(9.95);
      const d = poolDistance(x, z);
      if (d < 1.0 || rng() > lush(x, z) * 1.15 || rng() > smoothstep(d, 0.8, 2.4)) return false;
      o.position.set(x, heightAt(x, z) - 0.03, z);
      o.scale.set(1, 0.55 + rng() * 0.75, 1).multiplyScalar(0.45 + rng() * 0.45);
      c.copy(greens[Math.floor(rng() * greens.length)]).multiplyScalar(0.75 + rng() * 0.5);
      return true;
    });

    // Moss cushions soften the ground and spill over the cut edge.
    const cushion = new THREE.IcosahedronGeometry(1, 1);
    const mossMaterial = addSurfaceDetail(new THREE.MeshStandardMaterial({ roughness: 1 }), { scale: 7, bump: 0.12, contrast: 0.45 });
    this.scatter(cushion, mossMaterial, 620, (o, c) => {
      let [x, z] = spot(9.9);
      if (rng() < 0.42) {
        const edge = 9.75 + rng() * 0.28;
        if (rng() < 0.5) x = Math.sign(x) * edge; else z = Math.sign(z) * edge;
      }
      if (poolDistance(x, z) < 1.3) return false;
      o.position.set(x, heightAt(x, z) - 0.05, z);
      const s = 0.14 + rng() * 0.3;
      o.scale.set(s * 1.25, s * 0.6, s * 1.25);
      c.copy(greens[Math.floor(rng() * 4)]).multiplyScalar(0.6 + rng() * 0.45);
      return true;
    });

    // Ferns: arching fronds with paired, tapering leaflets.
    const fern = [];
    const fernColors = [];
    for (let f = 0; f < 9; f++) {
      const a = (f / 9) * Math.PI * 2 + (f % 2) * 0.2;
      const len = 1.0 + (f % 3) * 0.18;
      const [cx, cz] = [Math.cos(a), Math.sin(a)];
      const spine = (t) => [cx * len * t, len * (0.95 * t - 0.72 * t * t), cz * len * t];
      const pairs = 15;
      for (let i = 1; i < pairs; i++) {
        const t = i / pairs;
        const [x, y, z] = spine(t);
        const [x2, y2, z2] = spine(Math.min(t + 0.05, 1));
        const leaf = 0.34 * len * Math.sin(Math.PI * Math.pow(t, 0.6)) * (1 - t * 0.25) + 0.02;
        for (const side of [-1, 1]) {
          const tip = [x + (-cz * side * 0.93 + cx * 0.36) * leaf, y - leaf * 0.16, z + (cx * side * 0.93 + cz * 0.36) * leaf];
          fern.push(x, y, z, x2, y2, z2, ...tip);
          const shade = 0.5 + 0.7 * t;
          fernColors.push(shade * 0.7, shade * 0.7, shade * 0.7, shade * 0.8, shade * 0.8, shade * 0.8, shade * 1.25, shade * 1.25, shade * 1.25);
        }
      }
    }
    const fernGeometry = new THREE.BufferGeometry();
    fernGeometry.setAttribute('position', new THREE.Float32BufferAttribute(fern, 3));
    fernGeometry.setAttribute('color', new THREE.Float32BufferAttribute(fernColors, 3));
    fernGeometry.computeVertexNormals();
    const fernMaterial = this.addWind(
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, side: THREE.DoubleSide }), 0.05);
    const fernHues = ['#3f6a4a', '#4a7752', '#35604f', '#5a7f4c'].map((h) => new THREE.Color(h));
    const corners = [[-7.4, -6.2], [-6.4, -8.2], [-8.4, 5.2], [-6.6, 8.4], [8.2, -8.0], [6.0, -8.3], [4.2, 7.4], [8.2, 4.6], [6.6, 8.2]];
    this.scatter(fernGeometry, fernMaterial, 88, (o, c) => {
      let x;
      let z;
      if (rng() < 0.78) {
        const [cx, cz] = corners[Math.floor(rng() * corners.length)];
        x = cx + (rng() + rng() - 1) * 2.6;
        z = cz + (rng() + rng() - 1) * 2.6;
      } else [x, z] = spot(9.3);
      if (Math.max(Math.abs(x), Math.abs(z)) > 9.6 || poolDistance(x, z) < 1.5 || nearCluster(x, z, -0.1)) return false;
      o.position.set(x, heightAt(x, z) - 0.04, z);
      o.scale.setScalar(0.65 + rng() * 0.85);
      o.rotation.x = (rng() - 0.5) * 0.25;
      c.copy(fernHues[Math.floor(rng() * fernHues.length)]).multiplyScalar(0.7 + rng() * 0.5);
      return true;
    }, { castShadow: true });

    // Boulders, denser around the basin lip.
    const boulder = new THREE.IcosahedronGeometry(1, 2);
    const bp = boulder.attributes.position;
    const v = new THREE.Vector3();
    for (let i = 0; i < bp.count; i++) {
      v.fromBufferAttribute(bp, i);
      const n = 1 + 0.24 * terrainNoise.noise3d(v.x * 1.3, v.y * 1.3, v.z * 1.3) + 0.07 * terrainNoise.noise3d(v.x * 4, v.y * 4, v.z * 4);
      v.multiplyScalar(n);
      v.y = Math.max(v.y, -0.55);
      bp.setXYZ(i, v.x, v.y, v.z);
    }
    boulder.computeVertexNormals();
    const rockMaterial = addSurfaceDetail(new THREE.MeshStandardMaterial({ roughness: 0.9 }), { scale: 3, bump: 0.35, contrast: 0.42 });
    this.scatter(boulder, rockMaterial, 120, (o, c) => {
      const [x, z] = spot(9.4);
      const d = poolDistance(x, z);
      const shore = d > 0.35 && d < 1.3;
      if (d < 0.35 || (!shore && rng() > 0.3) || nearCluster(x, z)) return false;
      const s = shore ? 0.12 + rng() * 0.32 : 0.12 + rng() * rng() * 0.75;
      o.position.set(x, heightAt(x, z) + s * 0.12, z);
      o.scale.set(s * (0.9 + rng() * 0.5), s * (0.6 + rng() * 0.4), s * (0.9 + rng() * 0.4));
      c.set('#5a585c').multiplyScalar(0.55 + rng() * 0.5);
      return true;
    }, { castShadow: true });
  }

  buildCrystals() {
    const geometry = createCrystalGeometry(0.5, 1);
    const byHue = { teal: [], amber: [], violet: [] };
    const dummy = new THREE.Object3D();
    const up = new THREE.Vector3(0, 1, 0);
    const dir = new THREE.Vector3();
    for (const cl of CLUSTERS) {
      for (let i = 0; i < cl.n; i++) {
        const main = i === 0;
        const a = (i / Math.max(cl.n - 1, 1)) * Math.PI * 2 + this.rng() * 0.7;
        const spread = main ? 0 : cl.h * (0.13 + this.rng() * 0.13);
        const x = cl.x + Math.cos(a) * spread;
        const z = cl.z + Math.sin(a) * spread;
        const h = main ? cl.h : cl.h * (0.34 + this.rng() * 0.36);
        const tilt = main ? 0.05 : 0.22 + this.rng() * 0.32;
        dir.set(Math.cos(a) * tilt, 1, Math.sin(a) * tilt).normalize();
        dummy.position.set(x, heightAt(clamp(x, -9.9, 9.9), clamp(z, -9.9, 9.9)) - 0.15, z);
        dummy.quaternion.setFromUnitVectors(up, dir);
        dummy.rotateY(this.rng() * Math.PI);
        const girth = main ? cl.h * 0.3 : h * (0.32 + this.rng() * 0.1);
        dummy.scale.set(girth, h, girth);
        dummy.updateMatrix();
        byHue[cl.hue].push(dummy.matrix.clone());
      }
    }
    this.crystalMaterials = Object.entries(byHue).map(([hue, matrices]) => {
      const material = new THREE.MeshStandardMaterial({
        color: PALETTE[hue].color, emissive: PALETTE[hue].emissive, emissiveIntensity: 0.2,
        roughness: 0.12, metalness: 0.05, transparent: true, opacity: 0.86, envMapIntensity: 1.6,
      });
      addGlowRim(material, { strength: 0.6, edges: true });
      const mesh = new THREE.InstancedMesh(geometry, material, matrices.length);
      matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
      mesh.castShadow = true;
      mesh.computeBoundingSphere();
      this.group.add(mesh);
      return material;
    });
  }

  /* ---------------------------- particles ---------------------------- */

  buildDust() {
    const count = 620;
    const pos = new Float32Array(count * 3);
    const seed = new Float32Array(count * 2);
    const col = new Float32Array(count * 3);
    const hues = ['#8fc4cc', '#5fe3d6', '#ffc27a', '#7ea6b8'].map((h) => new THREE.Color(h));
    for (let i = 0; i < count; i++) {
      const near = this.rng() < 0.45;
      const r = near ? 9 : 34;
      pos[i * 3] = (this.rng() * 2 - 1) * r;
      pos[i * 3 + 1] = near ? this.rng() * 8 : (this.rng() * 2 - 1) * 15;
      pos[i * 3 + 2] = (this.rng() * 2 - 1) * r;
      seed[i * 2] = this.rng() * 100;
      seed[i * 2 + 1] = 0.35 + this.rng() * this.rng() * 1.5;
      hues[Math.floor(this.rng() * hues.length)].toArray(col, i * 3);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geometry.setAttribute('aSeed', new THREE.BufferAttribute(seed, 2));
    geometry.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
    this.dustUniforms = { uTime: { value: 0 }, uScale: { value: 900 } };
    const material = new THREE.ShaderMaterial({
      uniforms: this.dustUniforms,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec2 aSeed; attribute vec3 aColor;
        uniform float uTime; uniform float uScale;
        varying vec3 vColor; varying float vAlpha;
        void main() {
          vec3 p = position;
          float s = aSeed.x;
          p.x += sin(uTime * 0.11 + s) * 1.6;
          p.y += sin(uTime * 0.17 + s * 1.7) * 1.1;
          p.z += cos(uTime * 0.13 + s * 0.6) * 1.6;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          vAlpha = 0.35 + 0.65 * pow(0.5 + 0.5 * sin(uTime * (0.5 + fract(s) * 0.9) + s * 3.0), 2.0);
          vColor = aColor;
          gl_PointSize = max(aSeed.y * uScale * 0.085 / -mv.z, 1.0);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vColor; varying float vAlpha;
        void main() {
          float d = length(gl_PointCoord - 0.5) * 2.0;
          float a = pow(max(1.0 - d, 0.0), 2.2);
          gl_FragColor = vec4(vColor * a * vAlpha * 0.75, 1.0);
        }`,
    });
    const dust = new THREE.Points(geometry, material);
    dust.frustumCulled = false;
    this.scene.add(dust);
  }

  buildReticle() {
    this.reticleUniforms = { uAlpha: { value: 0 }, uPress: { value: 0 }, uTime: { value: 0 } };
    const material = new THREE.ShaderMaterial({
      uniforms: this.reticleUniforms,
      transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: 'varying vec2 vP; void main() { vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: /* glsl */ `
        uniform float uAlpha; uniform float uPress; uniform float uTime;
        varying vec2 vP;
        float line(float d, float w) { float aa = fwidth(d); return 1.0 - smoothstep(w, w + aa * 1.3, abs(d)); }
        void main() {
          float r = length(vP);
          float a = atan(vP.y, vP.x);
          float k = 1.0 - 0.18 * uPress;
          float ring = line(r - 1.0 * k, 0.012) + line(r - 0.72 * k, 0.008) * 0.6;
          float dash = step(0.35, fract((a + uTime * 0.35) * 6.0 / 6.2831853));
          ring += line(r - 0.36 * k, 0.014) * dash;
          float ax = min(abs(vP.x), abs(vP.y));
          float reach = max(abs(vP.x), abs(vP.y));
          float cross = line(ax, 0.007) * step(0.52, reach) * (1.0 - smoothstep(1.05, 1.4, reach));
          float glow = exp(-r * r * 3.0) * (0.05 + 0.30 * uPress);
          vec3 c = mix(vec3(0.72, 0.92, 0.94), vec3(0.35, 1.0, 0.92), uPress);
          gl_FragColor = vec4(c * (ring * 0.6 + cross * 0.5 + glow) * uAlpha, 1.0);
        }`,
    });
    this.reticle = new THREE.Mesh(new THREE.PlaneGeometry(3, 3), material);
    this.reticle.renderOrder = 999;
    this.reticle.frustumCulled = false;
    this.scene.add(this.reticle);
  }

  /* ----------------------------- per frame --------------------------- */

  /**
   * Finds where a ray meets the ground or liquid by marching the height field,
   * which is far cheaper than intersecting ~88k terrain triangles per mouse move.
   * Returns true when the ray hits the island itself.
   */
  pick(ray, out) {
    const { origin: o, direction: d } = ray;
    if (d.y < -1e-4) {
      const surface = (x, z) => (poolDistance(x, z) < 0.1 ? Math.max(heightAt(x, z), WATER_LEVEL) : heightAt(x, z));
      let t = (5 - o.y) / d.y;
      const end = (-0.8 - o.y) / d.y;
      const step = (end - t) / 60;
      if (step > 0) {
        for (; t <= end; t += step) {
          const x = o.x + d.x * t;
          const z = o.z + d.z * t;
          if (Math.abs(x) > ISLAND_HALF || Math.abs(z) > ISLAND_HALF) continue;
          if (o.y + d.y * t > surface(x, z)) continue;
          let lo = t - step;
          let hi = t;
          for (let i = 0; i < 6; i++) {
            const mid = (lo + hi) / 2;
            const below = o.y + d.y * mid <= surface(clamp(o.x + d.x * mid, -10, 10), clamp(o.z + d.z * mid, -10, 10));
            if (below) hi = mid; else lo = mid;
          }
          out.copy(d).multiplyScalar(hi).add(o);
          return true;
        }
      }
      // Off the island: hover on a plane just above it.
      out.copy(d).multiplyScalar((1.2 - o.y) / d.y).add(o);
    } else {
      out.copy(d).multiplyScalar(40).add(o);
    }
    const r = Math.hypot(out.x, out.z);
    if (r > 15) { out.x *= 15 / r; out.z *= 15 / r; }
    out.y = clamp(out.y, 0, 8);
    return false;
  }

  update(simDt, realDt, camera, cursor) {
    this.time += realDt;
    this.windUniform.value += simDt;
    this.backdropUniforms.uTime.value = this.time;
    this.backdropUniforms.uAspect.value = camera.aspect;
    this.dustUniforms.uTime.value += simDt;
    this.liquid.update(simDt);

    const breathe = 1 + 0.09 * Math.sin(this.time * 0.9);
    this.crystalMaterials.forEach((m, i) => { m.emissiveIntensity = 0.2 * (1 + 0.14 * Math.sin(this.time * 0.8 + i * 2)); });
    this.localLights.forEach((l) => { l.intensity = l.userData.base * breathe; });
    this.strataMaterial.userData.uniforms.uGlowPulse.value = 0.85 + 0.3 * Math.sin(this.time * 0.7);

    const r = this.reticleUniforms;
    const ease = 1 - Math.exp(-realDt * 12);
    r.uTime.value = this.time;
    r.uAlpha.value += ((cursor.onIsland ? (cursor.isDown ? 1.15 : 0.7) : 0) - r.uAlpha.value) * ease;
    r.uPress.value += ((cursor.isDown ? 1 : 0) - r.uPress.value) * ease;
    this.reticle.visible = r.uAlpha.value > 0.01;
    this.reticle.position.copy(cursor.position);
    this.reticle.quaternion.copy(camera.quaternion);
  }
}
