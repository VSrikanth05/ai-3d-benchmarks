import * as THREE from 'three';

/**
 * Procedural liquid: Gerstner swell + domain-warped simplex detail + interactive
 * ripples, shaded with a fake studio environment so it can slide continuously
 * from clear water to chrome mercury to churning lava at runtime.
 *
 * The pool outline is defined once here, in JS and in GLSL, so the terrain
 * basin, the physics collider and the shader always agree on where the shore is.
 */

export const MAX_RIPPLES = 8;
export const POOL_BASE_RADIUS = 5.7;

/** Pool radius for a given polar angle. Keep in sync with `poolRadius` in GLSL. */
export function poolRadiusAt(angle) {
  return (
    POOL_BASE_RADIUS +
    0.55 * Math.sin(3 * angle + 0.6) +
    0.38 * Math.sin(5 * angle + 2.1) +
    0.3 * Math.sin(2 * angle - 1.0) +
    0.12 * Math.sin(11 * angle + 0.4)
  );
}

/** Approximate signed distance to the shoreline: negative inside the pool. */
export function poolDistance(x, z) {
  return Math.hypot(x, z) - poolRadiusAt(Math.atan2(z, x));
}

const COMMON_GLSL = /* glsl */ `
  #define MAX_RIPPLES ${MAX_RIPPLES}

  uniform float uPhase;
  uniform float uTime;
  uniform float uWaveSpeed;
  uniform float uWaveHeight;
  uniform float uViscosity;
  uniform vec3  uRippleOrigin[MAX_RIPPLES]; // xy = pool-space position, z = strength
  uniform float uRippleTime[MAX_RIPPLES];   // uTime at which the ripple started

  vec3 permute(vec3 x) { return mod(((x * 34.0) + 1.0) * x, 289.0); }

  float snoise(vec2 v) {
    const vec4 C = vec4(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);
    vec2 i = floor(v + dot(v, C.yy));
    vec2 x0 = v - i + dot(i, C.xx);
    vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
    vec4 x12 = x0.xyxy + C.xxzz;
    x12.xy -= i1;
    i = mod(i, 289.0);
    vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
    vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
    m = m * m; m = m * m;
    vec3 x = 2.0 * fract(p * C.www) - 1.0;
    vec3 h = abs(x) - 0.5;
    vec3 a0 = x - floor(x + 0.5);
    m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
    vec3 g;
    g.x = a0.x * x0.x + h.x * x0.y;
    g.yz = a0.yz * x12.xz + h.yz * x12.yw;
    return 130.0 * dot(m, g);
  }

  float poolRadius(float a) {
    return ${POOL_BASE_RADIUS.toFixed(3)}
      + 0.55 * sin(3.0 * a + 0.6)
      + 0.38 * sin(5.0 * a + 2.1)
      + 0.30 * sin(2.0 * a - 1.0)
      + 0.12 * sin(11.0 * a + 0.4);
  }

  // Trochoidal (Gerstner) wave. Accumulates horizontal drift and height.
  void gerstner(vec2 p, vec2 dir, float len, float steep, float amp, inout vec3 acc) {
    float k = 6.2831853 / len;
    float f = k * dot(normalize(dir), p) - sqrt(9.8 * k) * uPhase * 0.32;
    acc.xz += normalize(dir) * (steep * amp * cos(f));
    acc.y += amp * sin(f);
  }

  float ripples(vec2 p) {
    float sum = 0.0;
    float damping = mix(1.1, 2.6, uViscosity);
    float speed = mix(3.4, 1.5, uViscosity);
    for (int i = 0; i < MAX_RIPPLES; i++) {
      float age = uTime - uRippleTime[i];
      if (age < 0.0 || age > 5.0) continue;
      float d = distance(p, uRippleOrigin[i].xy);
      float front = age * speed;
      float ring = exp(-pow((d - front) * 1.25, 2.0));
      float decay = exp(-age * damping) / (1.0 + d * 0.22);
      sum += sin((d - front) * 6.5) * ring * decay * uRippleOrigin[i].z;
    }
    return sum;
  }

  // Fine surface detail, warped so chrome reflections curl into swirls.
  float detail(vec2 p) {
    float smoothing = mix(1.0, 0.35, uViscosity);
    float t = uPhase * 0.16;
    vec2 q = p * 0.30;
    vec2 warp = vec2(snoise(q + vec2(t, -t * 0.7)), snoise(q + vec2(4.7 - t * 0.6, 1.3 + t)));
    float n = snoise(q * 1.25 + warp * 0.55 + t * 0.4);
    n += 0.34 * smoothing * snoise(p * 0.95 + warp * 0.9 - t * 1.3);
    n += 0.10 * smoothing * smoothing * snoise(p * 2.6 + warp - t * 2.4);
    return n;
  }

  float surfaceHeight(vec2 p) {
    vec3 g = vec3(0.0);
    gerstner(p, vec2( 1.0,  0.35), 6.5, 0.5, 0.30, g);
    gerstner(p, vec2(-0.4,  1.0 ), 4.1, 0.5, 0.17, g);
    gerstner(p, vec2( 0.7, -0.8 ), 2.6, 0.4, 0.08, g);
    return (g.y + detail(p) * 0.42) * uWaveHeight + ripples(p) * 0.30;
  }
`;

const VERTEX = /* glsl */ `
  ${COMMON_GLSL}
  varying vec2 vPool;
  varying vec3 vWorld;

  void main() {
    vPool = position.xz;
    vec3 g = vec3(0.0);
    gerstner(position.xz, vec2( 1.0,  0.35), 6.5, 0.5, 0.30, g);
    gerstner(position.xz, vec2(-0.4,  1.0 ), 4.1, 0.5, 0.17, g);
    // Calm the swell at the shoreline so waves never poke through the bank.
    float shore = length(position.xz) - poolRadius(atan(position.z, position.x));
    float calm = 1.0 - smoothstep(-1.8, 0.4, shore);
    vec3 p = position;
    p.y += surfaceHeight(position.xz) * mix(0.35, 1.0, calm);
    p.xz += g.xz * uWaveHeight * 0.35 * calm;
    vec4 world = modelMatrix * vec4(p, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const FRAGMENT = /* glsl */ `
  ${COMMON_GLSL}
  uniform vec3  uColorDeep;
  uniform vec3  uColorShallow;
  uniform vec3  uEmissiveColor;
  uniform float uEmissiveStrength;
  uniform float uMetalness;
  uniform vec3  uSunColor;
  uniform float uSunIntensity;
  uniform vec3  uSkyColor;
  varying vec2 vPool;
  varying vec3 vWorld;

  float lobe(vec3 r, vec3 dir, float tight) {
    return pow(max(dot(r, normalize(dir)), 0.0), tight);
  }

  // A virtual studio: dark room, pale softboxes, and the three crystal clusters.
  vec3 studio(vec3 r) {
    vec3 c = mix(vec3(0.010, 0.017, 0.024), uSkyColor * 1.1 + vec3(0.045, 0.055, 0.066), smoothstep(-0.15, 0.95, r.y));
    float band = sin(r.y * 8.0 + r.x * 4.0 - r.z * 2.5);
    c += vec3(0.62, 0.68, 0.76) * smoothstep(0.05, 1.0, band) * 0.27;
    c += vec3(0.85, 0.92, 1.0) * lobe(r, vec3(-0.15, 0.95, -0.35), 30.0) * 0.55;
    c += vec3(0.05, 0.95, 0.88) * lobe(r, vec3(-0.80, 0.34, -0.52), 70.0) * 1.0;
    c += vec3(1.00, 0.50, 0.12) * lobe(r, vec3(-0.40, 0.42, -0.86), 80.0) * 1.0;
    c += vec3(0.55, 0.30, 1.00) * lobe(r, vec3(-0.10, 0.36, -0.92), 60.0) * 0.45;
    c += vec3(1.00, 0.56, 0.18) * lobe(r, vec3(-0.92, 0.55, -0.02), 80.0) * 0.6;
    return c;
  }

  void main() {
    float shore = length(vPool) - poolRadius(atan(vPool.y, vPool.x));
    if (shore > 1.1) discard;

    // Per-pixel normal by finite differences of the full height field.
    float e = 0.045;
    float h  = surfaceHeight(vPool);
    float hx = surfaceHeight(vPool + vec2(e, 0.0));
    float hz = surfaceHeight(vPool + vec2(0.0, e));
    vec3 N = normalize(vec3(-(hx - h) / e, 1.0, -(hz - h) / e));
    vec3 V = normalize(cameraPosition - vWorld);
    vec3 R = reflect(-V, N);

    float ndv = max(dot(N, V), 0.0);
    float fresnel = 0.03 + 0.97 * pow(1.0 - ndv, 5.0);
    float depth = 1.0 - smoothstep(-3.6, 0.1, shore);

    // Dielectric look: tinted body colour, soft subsurface lift on wave crests.
    vec3 body = mix(uColorShallow, uColorDeep, depth);
    body += uColorShallow * smoothstep(0.05, 0.55, h) * 0.35;
    vec3 env = studio(R);
    vec3 water = body * (0.45 + 0.35 * uSunIntensity * uSunColor) + env * clamp(fresnel * 2.2 + 0.10, 0.0, 1.0);

    // Conductor look: the reflection *is* the colour.
    vec3 tint = mix(vec3(1.0), uColorShallow / max(max(uColorShallow.r, max(uColorShallow.g, uColorShallow.b)), 0.001), 0.55);
    vec3 metal = env * mix(tint, vec3(1.0), fresnel) * 0.86 + tint * 0.018;
    vec3 color = mix(water, metal, clamp(uMetalness, 0.0, 1.0));

    // Fake sun glints.
    vec3 L = normalize(vec3(-0.35, 0.85, -0.5));
    float ndh = max(dot(N, normalize(L + V)), 0.0);
    color += uSunColor * uSunIntensity * (pow(ndh, 320.0) * 0.9 + pow(ndh, 40.0) * 0.04);

    // Emissive veins: ridged noise reads as caustics when faint, as lava when strong.
    float t = uPhase * 0.10;
    vec2 q = vPool * 0.42;
    vec2 w = vec2(snoise(q * 0.8 + t), snoise(q * 0.8 - t + 7.3));
    float ridge = 1.0 - abs(snoise(q + w * 0.55 + vec2(t, -t)));
    float fine  = 1.0 - abs(snoise(q * 2.3 - w * 0.6 - t * 1.4));
    float molten = smoothstep(0.0, 1.6, uEmissiveStrength);
    // Thick melts crust over: veins narrow and the plates between them go dark.
    float vein = pow(ridge, mix(5.0, 9.0, molten)) + mix(0.45, 0.22, molten) * pow(fine, 9.0);
    color *= mix(1.0, 0.22, molten);
    vec3 hot = mix(uEmissiveColor, vec3(1.0, 0.86, 0.55) * max(uEmissiveColor.r, max(uEmissiveColor.g, uEmissiveColor.b)), 0.22 * vein * molten);
    color += hot * uEmissiveStrength * (0.07 + mix(1.25, 0.62, molten) * vein + 0.10 * max(h, 0.0));

    // Ripple crests catch the light; the shoreline carries a thin wet highlight.
    color += mix(uColorShallow * 0.5 + 0.10, uEmissiveColor * 0.6, molten) * max(ripples(vPool), 0.0) * 0.9;
    float rim = 1.0 - smoothstep(0.02, 0.30, abs(shore + 0.02));
    color += (uColorShallow * 0.30 + env * 0.25 + uEmissiveColor * uEmissiveStrength * 0.25) * rim * 0.55;

    // Contact darkening where the bank overhangs the surface.
    color *= mix(0.62, 1.0, 1.0 - smoothstep(-0.7, 0.25, shore));

    gl_FragColor = vec4(clamp(color, 0.0, 12.0), 1.0);
  }
`;

export class LiquidSurface {
  constructor({ size = 14.5, segments = 180, level = -0.42 } = {}) {
    this.level = level;
    this.nextRipple = 0;

    this.uniforms = {
      uPhase: { value: 0 },
      uTime: { value: 0 },
      uColorDeep: { value: new THREE.Color() },
      uColorShallow: { value: new THREE.Color() },
      uEmissiveColor: { value: new THREE.Color() },
      uEmissiveStrength: { value: 0 },
      uMetalness: { value: 0.5 },
      uWaveSpeed: { value: 1 },
      uWaveHeight: { value: 0.3 },
      uViscosity: { value: 0.3 },
      uSunColor: { value: new THREE.Color(1, 1, 1) },
      uSunIntensity: { value: 1 },
      uSkyColor: { value: new THREE.Color(0.02, 0.04, 0.06) },
      uRippleOrigin: { value: Array.from({ length: MAX_RIPPLES }, () => new THREE.Vector3()) },
      uRippleTime: { value: new Array(MAX_RIPPLES).fill(-100) },
    };

    const geometry = new THREE.PlaneGeometry(size, size, segments, segments);
    geometry.rotateX(-Math.PI / 2);
    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
    });
    this.mesh = new THREE.Mesh(geometry, this.material);
    this.mesh.position.y = level;
    this.mesh.name = 'liquid';
  }

  /** Copies interpolated liquid settings (from WorldAPI) into the uniforms. */
  apply(liquid, atmosphere) {
    const u = this.uniforms;
    u.uColorDeep.value.copy(liquid.colorDeep);
    u.uColorShallow.value.copy(liquid.colorShallow);
    u.uEmissiveColor.value.copy(liquid.emissiveColor);
    u.uEmissiveStrength.value = liquid.emissiveStrength;
    u.uMetalness.value = liquid.metalness;
    u.uWaveSpeed.value = liquid.waveSpeed;
    u.uWaveHeight.value = liquid.waveHeight;
    u.uViscosity.value = liquid.viscosity;
    u.uSunColor.value.copy(atmosphere.sunColor);
    u.uSunIntensity.value = Math.min(atmosphere.sunIntensity / 2.4, 2);
    u.uSkyColor.value.copy(atmosphere.background);
  }

  /** Starts an expanding ring at world position (x, z). */
  ripple(x, z, strength = 1) {
    const i = this.nextRipple;
    this.nextRipple = (i + 1) % MAX_RIPPLES;
    this.uniforms.uRippleOrigin.value[i].set(x, z, THREE.MathUtils.clamp(strength, 0, 2.5));
    this.uniforms.uRippleTime.value[i] = this.uniforms.uTime.value;
  }

  update(dt) {
    const u = this.uniforms;
    u.uTime.value += dt;
    // Phase is integrated on the CPU so changing the speed never makes waves jump.
    u.uPhase.value += dt * u.uWaveSpeed.value * THREE.MathUtils.lerp(1, 0.35, u.uViscosity.value);
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}
