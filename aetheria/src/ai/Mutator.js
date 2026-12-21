/**
 * Mutator: turns a natural-language wish into { title, summary, code } using a
 * live model, or the offline interpreter when no API key is configured.
 */
import { CHAOS_PROMPTS, interpretOffline, randomChaos } from './presets.js';

const STORAGE_KEY = 'aetheria.ai.settings.v1';
const REQUEST_TIMEOUT_MS = 180_000;
const MAX_CODE_LENGTH = 40_000;

export const PROVIDERS = {
  anthropic: {
    label: 'Anthropic',
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-opus-5-6',
    models: ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-fable-5-2'],
    keyHint: 'sk-ant-...',
  },
  openai: {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-6.2-sol',
    models: ['gpt-6.2-sol', 'gpt-6.3-astra'],
    keyHint: 'sk-...',
  },
  custom: {
    label: 'Custom (OpenAI-compatible)',
    baseUrl: 'http://localhost:11434/v1',
    model: '',
    models: [],
    keyHint: 'Optional for local servers',
  },
};

/* ================================================================== */
/* System prompt                                                       */
/* ================================================================== */

export const SYSTEM_PROMPT = `You are the mutation engine of AETHERIA, a miniature 3D terrarium running live in a browser. The user speaks a wish; you answer with one small JavaScript program that rewrites the terrarium's physics, liquid, light and creatures while it runs. Aim for something visually striking that clearly does what was asked, with one inventive touch of your own.

# The stage
- Units are metres, Y is up. The island is a square spanning x and z from -10 to 10. Ground height is roughly 0 to 1.5.
- A liquid pool of radius about 5.5 sits at the centre (0, 0) with its surface at y = -0.42.
- The camera looks down from (+x, +y, +z). Flying things read best between y = 1.5 and y = 8.
- Soft walls keep bodies on the island. Nine native fireflies (groupId 'natives') already live there.

# Execution
Your code is the body of function (world, THREE). It runs once. Continuing effects belong in entity behaviors and rules, which run every frame.
Only world, THREE and standard JavaScript built-ins such as Math exist. There is no window, document, fetch, setTimeout, scene, camera or renderer. For delays, compare state.time inside a rule.
Setters blend smoothly to the new value, so set a value once and let it ease.

# world API
world.setGravity(x, y, z)            default (0, -9.81, 0); low about -1.8; positive y falls upward
world.setTimeScale(s)                0 to 4, default 1
world.setLiquid({ colorDeep, colorShallow, emissiveColor,   // CSS colour strings
  metalness,          // 0 water to 1 chrome mercury
  waveSpeed,          // 0 to 8, calm about 0.6
  waveHeight,         // 0 to 1.4, calm about 0.2
  viscosity,          // 0 to 1
  emissiveStrength }) // 0 to 5: 0.4 neon veins, 2.3 lava
world.setAtmosphere({ background, fogColor, fogDensity,     // density 0 to 0.05, default 0.0055
  sunColor, sunIntensity,          // default 2.4
  ambientColor, ambientIntensity,  // default 0.7
  bloomStrength })                 // 0 to 2.5, tasteful 0.5 to 0.9
  Keep background and fogColor dark (for example '#12384a'); the glow comes from the objects.
world.spawnEntities({
  groupId, count,                  // at most 320 entities exist at once; 20 to 60 per group is ideal
  shape,                           // 'sphere' 'icosahedron' 'octahedron' 'box' 'torus' 'crystal' 'firefly'
  size,                            // radius, typically 0.1 to 0.6
  stretch: [sx, sy, sz],           // optional proportions, e.g. [1, 3, 0.5] for a slab
  color, emissive,                 // one colour, or an array cycled across entities
  emissiveIntensity,               // 0.5 subtle, 2.5 bright
  metalness, roughness, iridescence, opacity,
  mass, restitution, linearDamping, buoyancy,   // buoyancy 1 floats in the pool, 0 sinks
  isKinematic,                     // true: ignores gravity and collisions, steered only by your forces. Use for anything that flies
  hasTrail, trailLength, trailWidth,            // glowing ribbon; length 10 to 60, width about 0.05
  position,                        // [x, y, z] or (i, count) => [x, y, z]; omitted: scattered above the island
  spread, velocity,
  behavior: (entity, dt, state) => {}           // every frame, for each entity
})                                 // returns the array of entities
entity: { position, velocity (THREE.Vector3), mesh, body, index, size, mass, userData ({}),
  applyForce(x, y, z)              // continuous, already scaled by dt; acceleration = force / mass
  applyImpulse(x, y, z)            // instant kick
  setPosition(x, y, z) }           // teleport
world.getEntities(groupId)         // cached array of a group; use it for flocking
world.clearEntities(groupId?)
world.addRule(ruleId, name, (dt, state) => {})
world.removeRule(ruleId)
world.ripple(x, z, strength)       // ring on the liquid, strength 0.3 to 2
world.getHeightAt(x, z)            // ground height
world.setWalls(enabled)
world.reset()                      // only if the user asks to restore everything
state (read-only): { time, cursorPos (THREE.Vector3 on the ground under the mouse), isMouseDown, isCursorOnIsland, gravity, entities, waterLevel }

# Steering recipes
Kinematic movers feel alive when forces pull toward a moving target:
  e.applyForce((tx - e.position.x) * 4 - e.velocity.x * 1.5, ...)
Vary each individual with e.index so a group never moves in lockstep. Flee and attract with the horizontal distance to state.cursorPos, because the cursor lies on the ground while flyers are above it. Flocking is cohesion + alignment + separation over world.getEntities(group), plus a pull back toward the centre beyond radius 8.

# Care
- Use const and let, and give every object you create in a behavior a reason to exist: prefer plain numbers to new THREE.Vector3() each frame.
- Never call spawnEntities unconditionally inside a per-frame function; gate it with a timer kept in a variable.
- Guard divisions by distance with a small epsilon.
- Laws stack. Other laws may be active (listed in the user message). Use fresh, descriptive groupIds and ruleIds, and change only what the wish implies.

# Output
Reply with a single JSON object and nothing else:
{ "title": "evocative name, 2 to 5 words", "summary": "one plain sentence on what changes", "code": "the JavaScript body as a JSON string" }

Example for "make tiny suns that orbit the pool":
{"title":"Orrery of Small Suns","summary":"Twenty golden suns circle the pool and flare when you press.","code":"world.setAtmosphere({ sunColor: '#ffd9a0', bloomStrength: 0.75 });\\nworld.spawnEntities({\\n  groupId: 'suns', count: 20, shape: 'sphere', size: 0.18,\\n  color: '#ffe0a0', emissive: '#ff9a2e', emissiveIntensity: 2.6,\\n  isKinematic: true, hasTrail: true, trailLength: 34,\\n  behavior: (e, dt, state) => {\\n    const a = state.time * (0.4 + (e.index % 4) * 0.1) + e.index * 0.9;\\n    const r = 3 + (e.index % 5);\\n    const k = state.isMouseDown ? 12 : 5;\\n    e.applyForce((Math.cos(a) * r - e.position.x) * k - e.velocity.x * 2, (2.5 + (e.index % 3) - e.position.y) * k - e.velocity.y * 2, (Math.sin(a) * r - e.position.z) * k - e.velocity.z * 2);\\n  }\\n});"}`;

const RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', description: 'Evocative name, 2 to 5 words' },
    summary: { type: 'string', description: 'One plain sentence on what changes' },
    code: { type: 'string', description: 'JavaScript body using world and THREE' },
  },
  required: ['title', 'summary', 'code'],
  additionalProperties: false,
};

/* ================================================================== */
/* Parsing                                                             */
/* ================================================================== */

/** Escapes raw newlines and tabs inside JSON strings, a common model slip. */
function repairJsonStrings(text) {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString && ch === '\\') { out += ch + (text[++i] ?? ''); continue; }
    if (ch === '"') inString = !inString;
    if (inString && ch === '\n') out += '\\n';
    else if (inString && ch === '\r') continue;
    else if (inString && ch === '\t') out += '\\t';
    else out += ch;
  }
  return out;
}

/** Yields each balanced {...} block, ignoring braces inside strings. */
function* jsonCandidates(text) {
  for (let start = text.indexOf('{'); start >= 0; start = text.indexOf('{', start + 1)) {
    let depth = 0;
    let inString = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (ch === '\\') i++;
        else if (ch === '"') inString = false;
      } else if (ch === '"') inString = true;
      else if (ch === '{') depth++;
      else if (ch === '}' && --depth === 0) { yield text.slice(start, i + 1); break; }
    }
  }
}

/** Finds the mutation in a reply: bare JSON, fenced JSON, or JSON amid prose. */
export function extractMutation(raw) {
  const text = String(raw ?? '').replace(/^\uFEFF/, '').trim();
  if (!text) throw new Error('The model returned an empty reply.');
  const unfenced = text.replace(/^```[a-z]*\s*\n?/i, '').replace(/\n?```\s*$/, '').trim();
  const attempts = [text, unfenced, ...jsonCandidates(unfenced)];
  for (const candidate of attempts) {
    for (const version of [candidate, repairJsonStrings(candidate)]) {
      let data;
      try { data = JSON.parse(version); } catch { continue; }
      if (data && typeof data === 'object' && typeof data.code === 'string') return validateMutation(data);
    }
  }
  throw new Error('The model did not return the expected JSON.');
}

function validateMutation(data) {
  const code = data.code.trim().replace(/^```[a-z]*\s*\n/i, '').replace(/\n```$/, '');
  if (!code) throw new Error('The model returned no code.');
  if (code.length > MAX_CODE_LENGTH) throw new Error('The generated script is too long to run safely.');
  return {
    title: String(data.title || 'Untitled Law').trim().slice(0, 60),
    summary: String(data.summary || '').trim().slice(0, 240),
    code,
  };
}

/* ================================================================== */
/* Provider requests                                                   */
/* ================================================================== */

const trimSlash = (url) => url.trim().replace(/\/+$/, '');

/** Builds { url, headers, body } once; the proxy and direct modes both use it. */
function buildRequest(settings, userText) {
  const { provider, apiKey, model } = settings;
  const base = trimSlash(settings.baseUrl || PROVIDERS[provider].baseUrl);

  if (provider === 'anthropic') {
    const headers = { 'x-api-key': apiKey, 'anthropic-version': '2026-10-21' };
    const body = {
      model,
      max_tokens: 16000,
      system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: userText }],
    };
    // Schema-enforced JSON and effort are sent only to models known to take them;
    // for any other id the prompt and the tolerant parser do the job.
    if (PROVIDERS.anthropic.models.includes(model)) {
      body.output_config = { effort: 'medium', format: { type: 'json_schema', schema: RESPONSE_SCHEMA } };
      if (!model.includes('haiku')) {
        // If a safety classifier declines, retry server-side on Anthropic's fallback model.
        headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';
        body.fallbacks = 'default';
      }
    }
    return { url: `${base.replace(/\/v1$/, '')}/v1/messages`, headers, body };
  }

  const body = {
    model,
    messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: userText }],
  };
  if (provider === 'openai') body.response_format = { type: 'json_object' };
  return {
    url: `${base}/chat/completions`,
    headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
    body,
  };
}

function readReply(provider, data) {
  if (provider === 'anthropic') {
    if (data.stop_reason === 'refusal') throw new Error('The model declined this request. Try wording it differently.');
    if (data.stop_reason === 'max_tokens') throw new Error('The reply was cut off. Try a simpler wish.');
    if (data.stop_reason === 'schema_enforcement_failed') throw new Error('The model could not produce valid JSON. Try again.');
    return (data.content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  }
  const choice = data.choices?.[0];
  if (choice?.message?.refusal) throw new Error('The model declined this request. Try wording it differently.');
  if (choice?.finish_reason === 'length') throw new Error('The reply was cut off. Try a simpler wish.');
  const content = choice?.message?.content;
  return Array.isArray(content) ? content.map((p) => p.text ?? '').join('') : content;
}

function explainHttpError(status, data) {
  const detail = data?.error?.message ?? (typeof data?.error === 'string' ? data.error : data?.message) ?? '';
  const lead = {
    401: 'The API key was rejected.', 403: 'This key is not allowed to use that model.',
    404: 'Model or URL not found.', 429: 'Rate limit reached. Wait a moment and try again.', 529: 'The provider is overloaded. Try again shortly.',
  }[status] ?? `The provider returned an error (${status}).`;
  return new Error(detail ? `${lead} ${detail.slice(0, 220)}` : lead);
}

/* ================================================================== */

/** The single-file build is served as a static page, so there is no proxy to call. */
export const HAS_PROXY = import.meta.env.MODE !== 'standalone';

export class Mutator {
  constructor() {
    this.settings = this.load();
  }

  load() {
    const defaults = { provider: 'anthropic', apiKey: '', model: PROVIDERS.anthropic.model, baseUrl: '', transport: HAS_PROXY ? 'proxy' : 'direct' };
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
      const merged = { ...defaults, ...saved };
      if (!HAS_PROXY) merged.transport = 'direct';
      return PROVIDERS[merged.provider] ? merged : defaults;
    } catch {
      return defaults;
    }
  }

  save(next) {
    this.settings = { ...this.settings, ...next };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.settings));
    } catch {
      // Private browsing: settings simply last for this visit.
    }
  }

  forgetKey() {
    this.save({ apiKey: '' });
  }

  /** Custom endpoints (local models) may legitimately have no key. */
  get isLive() {
    const { provider, apiKey, baseUrl, model } = this.settings;
    return provider === 'custom' ? Boolean(baseUrl && model) : Boolean(apiKey && model);
  }

  /** @returns {Promise<{title, summary, code, source, prompt}>} */
  async mutate(prompt, { worldInfo, signal } = {}) {
    if (!this.isLive) {
      const local = interpretOffline(prompt);
      if (!local) {
        throw new Error('Offline mode did not recognise that. Try words like gravity, lava, mercury, vortex, flock or crystals, or add an API key in Settings.');
      }
      return { ...local, prompt };
    }
    const context = `Current world: ${JSON.stringify(worldInfo ?? {})}\n\nWish: ${prompt}`;
    return { ...(await this.ask(context, signal)), source: 'ai', prompt };
  }

  /** One automatic second chance: shows the model its own code and the error. */
  async repair(failed, error, { worldInfo, signal } = {}) {
    const context = `Current world: ${JSON.stringify(worldInfo ?? {})}\n\nWish: ${failed.prompt}\n\nYour previous program failed.\nError: ${error.message}\nProgram:\n${failed.code}\n\nReturn a corrected program in the same JSON format.`;
    return { ...(await this.ask(context, signal)), source: 'ai', prompt: failed.prompt };
  }

  async chaos({ worldInfo, signal } = {}) {
    if (!this.isLive) return randomChaos();
    const prompt = CHAOS_PROMPTS[Math.floor(Math.random() * CHAOS_PROMPTS.length)];
    return this.mutate(prompt, { worldInfo, signal });
  }

  async ask(userText, signal) {
    const { provider, transport } = this.settings;
    const request = buildRequest(this.settings, userText);
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let response;
    try {
      if (transport === 'direct') {
        const headers = { 'content-type': 'application/json', ...request.headers };
        if (provider === 'anthropic') headers['anthropic-dangerous-direct-browser-access'] = 'true';
        response = await fetch(request.url, { method: 'POST', headers, body: JSON.stringify(request.body), signal: combined });
      } else {
        response = await fetch('/api/mutate', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(request),
          signal: combined,
        });
      }
    } catch (error) {
      if (signal?.aborted) throw error;
      if (timeout.aborted) throw new Error('The model took longer than three minutes. Try again or pick a faster model.');
      throw new Error(transport === 'direct'
        ? `Could not reach the provider from the browser. ${HAS_PROXY ? 'Switch the connection to "Local proxy" in Settings.' : 'It may not allow browser calls. Run the project locally to use its proxy.'}`
        : 'Could not reach the local proxy. Is the Vite server still running?');
    }
    const data = await response.json().catch(() => null);
    if (!response.ok) throw explainHttpError(response.status, data);
    if (!data) throw new Error('The provider sent a reply that is not JSON. Check the base URL.');
    return extractMutation(readReply(provider, data));
  }
}
