import '@fontsource-variable/jetbrains-mono';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { Terrarium } from './world/Terrarium.js';
import { WorldEngine } from './world/WorldAPI.js';
import { Mutator } from './ai/Mutator.js';
import { PRESETS, randomChaos } from './ai/presets.js';
import { HUD } from './ui/HUD.js';

const stage = document.getElementById('stage');
const boot = document.getElementById('boot');
if (window.self !== window.top) document.documentElement.classList.add('is-embedded');

async function start() {
  /* ----------------------------- renderer ---------------------------- */
  const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false; // refreshed every other frame in the loop

  // Laptops with integrated graphics start at a gentler resolution.
  const gl = renderer.getContext();
  const gpuName = String(gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER));
  const isIntegrated = /intel|iris|uhd|adreno|mali|radeon\(tm\) graphics|swiftshader|basic render/i.test(gpuName);
  stage.append(renderer.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2('#0d2836', 0.0055);
  const camera = new THREE.PerspectiveCamera(30, 1, 1, 220);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.06;
  controls.enablePan = false;
  controls.minPolarAngle = 0.25;
  controls.maxPolarAngle = Math.PI * 0.54;
  controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
  controls.target.set(0, -2.5, 0);

  const terrarium = new Terrarium(scene, { lowPower: isIntegrated });
  terrarium.createEnvironment(renderer);

  /* -------------------------- post-processing ------------------------ */
  const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: isIntegrated ? 2 : 4 }));
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.5, 0.62, 0.82);
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  /* ------------------------------ world ------------------------------ */
  let hud = null;
  const engine = await WorldEngine.create({
    scene,
    terrarium,
    onEvent: (event) => {
      if (event.type === 'env') bloom.strength = event.bloomStrength;
      else if (event.type === 'laws') hud?.refreshLaws();
      else if (event.type === 'notice') hud?.toast(event.title, event.message, 'error');
      else if (event.type === 'fault') {
        const { law, label, error } = event;
        hud?.toast(`Quarantined ${label}`, error.message, 'error', law ? () => hud.openInspector(law) : null);
      }
    },
  });
  const mutator = new Mutator();

  /* ------------------------- mutation workflow ----------------------- */
  let request = null;

  const enact = (mutation, options) => {
    const result = engine.enact(mutation, options);
    if (result.ok) {
      hud.markNew(result.law.id);
      hud.refreshLaws();
      hud.toast(mutation.title, mutation.summary);
    }
    return result;
  };
  const reportFailure = ({ law, error }) =>
    hud.toast(`"${law.title}" failed and was rolled back`, `${error.message}. Click to open the code.`, 'error', () => hud.openInspector(law));

  /** Runs an async mutation source, with one self-repair attempt for live code. */
  async function conjure(source) {
    if (request) return false;
    request = new AbortController();
    const { signal } = request;
    if (mutator.isLive) hud.setBusy(true);
    try {
      const mutation = await source(signal);
      let result = enact(mutation);
      if (!result.ok && mutation.source === 'ai') {
        hud.setBusy(true, 'REPAIRING');
        const fixed = await mutator.repair(mutation, result.error, { worldInfo: engine.describe(), signal });
        result = enact(fixed, { replaceId: result.law.id });
      }
      if (!result.ok) reportFailure(result);
      return result.ok;
    } catch (error) {
      if (signal.aborted) hud.toast('Cancelled', 'The world stays as it was.');
      else hud.toast('No mutation', error.message, 'error');
      return false;
    } finally {
      request = null;
      hud.setBusy(false);
    }
  }

  hud = new HUD({
    root: document.getElementById('hud'),
    engine,
    mutator,
    actions: {
      submit: async (text) => {
        if (await conjure((signal) => mutator.mutate(text, { worldInfo: engine.describe(), signal }))) hud.clearInput();
      },
      cancel: () => request?.abort(),
      chaos: () => {
        if (!mutator.isLive) engine.reset(); // offline rolls are complete worlds, so start clean
        return conjure((signal) => mutator.chaos({ worldInfo: engine.describe(), signal }));
      },
      preset: (preset) => {
        const result = enact({ ...preset, source: 'preset' });
        if (!result.ok) reportFailure(result);
      },
      reset: () => { engine.reset(); hud.toast('World reset', 'Every law revoked. The terrarium is pristine again.'); },
      revoke: (id) => engine.revoke(id),
      rerun: (law, code) => enact({ ...law, code }, { replaceId: law.id }),
    },
  });

  /* ------------------------------- input ----------------------------- */
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  let pointerSeen = false;
  let lastPoke = 0;
  const { cursor } = engine;

  const trackPointer = (event) => {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    pointerSeen = true;
  };
  const updateCursor = () => {
    if (!pointerSeen) return;
    raycaster.setFromCamera(pointer, camera);
    cursor.onIsland = terrarium.pick(raycaster.ray, cursor.position);
  };

  stage.addEventListener('pointermove', (event) => {
    trackPointer(event);
    if (cursor.isDown && cursor.onIsland && performance.now() - lastPoke > 110) {
      lastPoke = performance.now();
      engine.poke(cursor.position, 0.55);
    }
  });
  // Capture phase: decide "touch the world" or "orbit" before OrbitControls sees it.
  stage.addEventListener('pointerdown', (event) => {
    trackPointer(event);
    updateCursor();
    const touchesWorld = event.button === 0 && event.isPrimary && cursor.onIsland;
    controls.enabled = !touchesWorld;
    if (touchesWorld) {
      cursor.isDown = true;
      lastPoke = performance.now();
      engine.poke(cursor.position, 1.1);
      stage.setPointerCapture?.(event.pointerId);
    }
  }, true);
  const release = () => { cursor.isDown = false; controls.enabled = true; };
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);
  window.addEventListener('blur', release);
  stage.addEventListener('pointerleave', () => { if (!cursor.isDown) { cursor.onIsland = false; pointerSeen = false; } });
  stage.addEventListener('contextmenu', (event) => event.preventDefault());

  /* ----------------------- sizing and quality ------------------------ */
  const bestPixelRatio = Math.min(window.devicePixelRatio, isIntegrated ? 1.5 : 1.75);
  let pixelRatio = isIntegrated
    ? THREE.MathUtils.clamp(Math.sqrt(1.3e6 / Math.max(stage.clientWidth * stage.clientHeight, 1)), 1, Math.max(bestPixelRatio, 1))
    : bestPixelRatio;
  let baseDistance = 0;
  const viewDirection = new THREE.Vector3(1, 0.9, 1).normalize();

  function resize() {
    const width = Math.max(stage.clientWidth, 1);
    const height = Math.max(stage.clientHeight, 1);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(width, height);
    composer.setPixelRatio(pixelRatio);
    composer.setSize(width, height);
    // Bloom is blurry by nature, so a fraction of its usual resolution looks the same.
    const bloomScale = isIntegrated ? 0.4 : 0.6;
    bloom.setSize(Math.ceil(width * pixelRatio * bloomScale), Math.ceil(height * pixelRatio * bloomScale));
    terrarium.dustUniforms.uScale.value = height * pixelRatio;
    // Frame the island the same way at any aspect ratio.
    const distance = 59 * Math.max(1, 1.02 / camera.aspect);
    terrarium.fogScale = 59 / distance; // a farther camera must not mean thicker fog
    controls.minDistance = 20;
    controls.maxDistance = distance * 1.6;
    if (!baseDistance) camera.position.copy(viewDirection).multiplyScalar(distance).add(controls.target);
    else camera.position.sub(controls.target).multiplyScalar(distance / baseDistance).add(controls.target);
    baseDistance = distance;
  }
  new ResizeObserver(resize).observe(stage);
  resize();
  controls.update();

  /* ---------------------------- render loop -------------------------- */
  let last = performance.now();
  let frames = 0;
  let windowStart = last;
  let workMs = 0;
  let slowWindows = 0;
  let fastWindows = 0;
  let recoveriesLeft = 3;
  let loopErrors = 0;
  let frameIndex = 0;

  renderer.setAnimationLoop((now) => {
    const elapsed = Math.min((now - last) / 1000, 0.25);
    last = now;
    const realDt = Math.min(elapsed, 0.05);
    const begin = performance.now();
    try {
      controls.update();
      updateCursor();
      const simDt = engine.update(realDt);
      terrarium.update(simDt, realDt, camera, cursor);
    } catch (error) {
      // Engine-level safety net. Scripts are already isolated inside the engine.
      if (loopErrors++ < 3) {
        console.error('[loop]', error);
        hud.toast('Recovered from an engine error', error.message, 'error');
      }
    }
    renderer.shadowMap.needsUpdate = (frameIndex++ & 1) === 0;
    composer.render(realDt);
    workMs += performance.now() - begin;
    frames++;

    if (now - windowStart >= 500) {
      const fps = Math.round((frames * 1000) / (now - windowStart));
      hud.tick({ fps, frameMs: workMs / frames });
      // Trade resolution for smoothness on slower GPUs. Very low rates mean the
      // browser is throttling a covered window, which resolution cannot fix.
      slowWindows = fps < 45 && fps > 4 && !document.hidden ? slowWindows + 1 : 0;
      fastWindows = fps >= 57 ? fastWindows + 1 : 0;
      if (fastWindows >= 10 && pixelRatio < bestPixelRatio && recoveriesLeft > 0) {
        recoveriesLeft--;
        pixelRatio = Math.min(bestPixelRatio, pixelRatio + 0.25);
        fastWindows = 0;
        resize();
      }
      if (slowWindows >= 4 && pixelRatio > 0.75) {
        pixelRatio = Math.max(0.75, pixelRatio - 0.25);
        slowWindows = 0;
        resize();
      }
      frames = 0;
      workMs = 0;
      windowStart = now;
    }
  });

  if (import.meta.env.DEV) {
    window.__aetheria = { engine, terrarium, camera, controls, renderer, composer, bloom, hud, mutator, PRESETS, randomChaos, enact };
  }
  boot.classList.add('done');
  setTimeout(() => boot.remove(), 900);
}

start().catch((error) => {
  console.error(error);
  boot.classList.add('failed');
  document.getElementById('boot-text').textContent = /webgl/i.test(error.message)
    ? 'AETHERIA needs WebGL 2. Turn on hardware acceleration in your browser and reload.'
    : `The terrarium could not start: ${error.message}`;
});
