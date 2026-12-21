import GUI from 'lil-gui';
import { PRESETS } from '../ai/presets.js';
import { HAS_PROXY, PROVIDERS } from '../ai/Mutator.js';

/* ------------------------------------------------------------------ */
/* Small DOM helpers                                                   */
/* ------------------------------------------------------------------ */

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'html') node.innerHTML = value; // only ever used with static icon markup
    else if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key in node && !key.startsWith('aria')) node[key] = value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

const svg = (body) => `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const ICONS = {
  gravity: svg('<path d="M8 1.5v13M1.5 8h13"/><circle cx="8" cy="8" r="2.6"/>'),
  biome: svg('<path d="M8 1.2l3.4 5L8 14.8 4.6 6.2zM4.6 6.2h6.8M4 14.5L2.2 10.5M12 14.5l1.8-4"/>'),
  entities: svg('<circle cx="8" cy="4" r="1.7"/><circle cx="3.8" cy="11" r="1.7"/><circle cx="12.2" cy="11" r="1.7"/><path d="M7.1 5.6L4.7 9.4M8.9 5.6l2.4 3.8M5.6 11h4.8"/>'),
  presets: svg('<rect x="2" y="2" width="5" height="5" rx="1"/><rect x="9" y="2" width="5" height="5" rx="1"/><rect x="2" y="9" width="5" height="5" rx="1"/><path d="M11.5 9v5M9 11.5h5"/>'),
  settings: svg('<circle cx="8" cy="8" r="2.1"/><path d="M8 1.6v2M8 12.4v2M1.6 8h2M12.4 8h2M3.5 3.5l1.4 1.4M11.1 11.1l1.4 1.4M12.5 3.5l-1.4 1.4M4.9 11.1l-1.4 1.4"/>'),
  reset: svg('<path d="M2.6 8a5.4 5.4 0 1 0 1.7-3.9M2.4 2v3h3"/>'),
  chaos: svg('<path d="M1.8 4.5h2.4c3.8 0 3.8 7 7.6 7h2.2M1.8 11.5h2.4c1.4 0 2.3-1 3-2.2M9 6.4c.7-1.1 1.500-1.900 2.800-1.900h2.200M12.300 2.700l1.900 1.800-1.900 1.800M12.300 9.700l1.900 1.800-1.900 1.800"/>'),
  close: svg('<path d="M4 4l8 8M12 4l-8 8"/>'),
};

const escapeHtml = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

/** Minimal JavaScript highlighter for the inspector overlay. */
function highlight(code) {
  const token = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|('(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`)|\b(const|let|var|function|return|if|else|for|of|in|while|do|break|continue|new|true|false|null|undefined|typeof|try|catch|throw)\b|\b(world|THREE|Math|state)\b|\b(\d+(?:\.\d+)?)\b/g;
  let out = '';
  let last = 0;
  for (const m of code.matchAll(token)) {
    const kind = m[1] ? 'c' : m[2] ? 's' : m[3] ? 'k' : m[4] ? 'g' : 'n';
    out += `${escapeHtml(code.slice(last, m.index))}<i class="t-${kind}">${escapeHtml(m[0])}</i>`;
    last = m.index + m[0].length;
  }
  return `${out}${escapeHtml(code.slice(last))}\n`;
}

/* ------------------------------------------------------------------ */

export class HUD {
  /**
   * @param {object} deps
   * @param {HTMLElement} deps.root
   * @param {import('../world/WorldAPI.js').WorldEngine} deps.engine
   * @param {import('../ai/Mutator.js').Mutator} deps.mutator
   * @param {object} deps.actions { submit, cancel, chaos, preset, reset, rerun }
   */
  constructor({ root, engine, mutator, actions }) {
    this.root = root;
    this.engine = engine;
    this.mutator = mutator;
    this.actions = actions;
    this.busy = false;
    this.history = [];
    this.historyAt = 0;

    this.buildHeader();
    this.buildStatus();
    this.buildCommandBar();
    this.buildPanel();
    this.buildInspector();
    this.buildSettings();
    this.toasts = el('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
    root.append(this.toasts);

    window.addEventListener('keydown', (e) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '');
      if (e.key === '/' && !typing && !document.querySelector('dialog[open]')) { e.preventDefault(); this.input.focus(); }
      if (e.key === 'Escape') this.togglePresets(false);
    });
    document.addEventListener('pointerdown', (e) => {
      if (this.presetMenu.classList.contains('open') && !e.target.closest('.preset-menu, [data-presets]')) this.togglePresets(false);
    });

    this.refreshLaws();
    this.refreshMode();
  }

  /* ------------------------------ header ----------------------------- */

  buildHeader() {
    const icon = (name, label, onClick, extra = {}) =>
      el('button', { class: 'icon-btn', type: 'button', title: label, 'aria-label': label, html: ICONS[name], onClick, ...extra });
    this.root.append(el('header', { class: 'topbar' },
      el('h1', {}, el('b', {}, 'AETHERIA'), ' // GOD-BOX TERRARIUM'),
      el('nav', { class: 'topbar-actions', 'aria-label': 'World controls' },
        icon('presets', 'Presets', () => this.togglePresets(), { 'data-presets': true }),
        icon('settings', 'AI settings', () => this.openSettings()),
        icon('reset', 'Reset world', () => this.actions.reset()))));
  }

  /* ------------------------- status and laws ------------------------- */

  buildStatus() {
    const chip = (icon, label) => {
      const value = el('b');
      const node = el('div', { class: 'chip' }, el('span', { class: 'chip-icon', html: ICONS[icon] }), `${label}: `, value);
      return [node, value];
    };
    const [gravity, gravityValue] = chip('gravity', 'GRAVITY');
    const [biome, biomeValue] = chip('biome', 'BIOME');
    const [entities, entitiesValue] = chip('entities', 'ENTITIES');
    this.chips = { gravityValue, biomeValue, entitiesValue };
    this.lawList = el('ul', { class: 'laws', 'aria-label': 'Active laws' });
    this.root.append(el('section', { class: 'left-stack' }, el('div', { class: 'chips' }, gravity, biome, entities), this.lawList));
  }

  refreshLaws() {
    const { laws } = this.engine;
    this.lawList.replaceChildren(...[...laws].reverse().map((law) => {
      const state = { active: '', failed: ' is-failed', quarantined: ' is-quarantined' }[law.status];
      const note = { active: '', failed: ', failed', quarantined: ', partly disabled' }[law.status];
      return el('li', { class: `law${state}${law.id === this.newestLaw ? ' is-new' : ''}` },
        el('button', { class: 'law-open', type: 'button', title: law.summary || law.title, 'aria-label': `Inspect ${law.title}${note}`, onClick: () => this.openInspector(law) },
          el('span', { class: 'law-dot' }), el('span', { class: 'law-title' }, law.title)),
        el('button', { class: 'law-x', type: 'button', title: 'Revoke this law', 'aria-label': `Revoke ${law.title}`, html: ICONS.close, onClick: () => this.actions.revoke(law.id) }));
    }));
    this.newestLaw = null;
    const top = [...laws].reverse().find((l) => l.status !== 'failed');
    this.chips.biomeValue.textContent = top ? top.title.split(/[&+]/)[0].trim().toUpperCase() : 'CRYPTIC';
  }

  markNew(lawId) {
    this.newestLaw = lawId;
  }

  /* --------------------------- command bar --------------------------- */

  buildCommandBar() {
    this.input = el('input', {
      type: 'text', id: 'command', autocomplete: 'off', spellcheck: false, maxLength: 600,
      placeholder: "Command the terrarium... e.g. 'turn water to mercury and spawn glowing creatures that flee my cursor'",
      'aria-label': 'Command the terrarium',
      onKeydown: (e) => {
        if (e.key === 'ArrowUp' && this.history.length) {
          e.preventDefault();
          this.historyAt = Math.max(0, this.historyAt - 1);
          this.input.value = this.history[this.historyAt];
        } else if (e.key === 'ArrowDown' && this.historyAt < this.history.length) {
          e.preventDefault();
          this.historyAt++;
          this.input.value = this.history[this.historyAt] ?? '';
        } else if (e.key === 'Escape') {
          if (this.busy) this.actions.cancel();
          else this.input.blur();
        }
      },
    });
    this.runButton = el('button', { class: 'run', type: 'submit' }, '[ENTER] RUN');
    this.chaosButton = el('button', { class: 'pill-btn', type: 'button', onClick: () => this.actions.chaos() },
      el('span', { html: ICONS.chaos }), 'RANDOM CHAOS');
    const presetsButton = el('button', { class: 'pill-btn', type: 'button', 'data-presets': true, 'aria-haspopup': 'menu', onClick: () => this.togglePresets() },
      el('span', { html: ICONS.presets }), 'PRESETS');
    this.modeButton = el('button', { class: 'mode', type: 'button', onClick: () => this.openSettings() });
    this.readout = el('span', { class: 'readout' }, 'FPS: --');
    this.form = el('form', {
      class: 'command', autocomplete: 'off',
      onSubmit: (e) => {
        e.preventDefault();
        if (this.busy) { this.actions.cancel(); return; }
        const text = this.input.value.trim();
        if (!text) { this.input.focus(); return; }
        if (this.history.at(-1) !== text) this.history.push(text);
        this.historyAt = this.history.length;
        this.actions.submit(text);
      },
    },
    el('div', { class: 'command-field' }, el('span', { class: 'caret', 'aria-hidden': 'true' }, '>'), this.input, this.runButton),
    el('div', { class: 'command-foot' }, presetsButton, this.chaosButton, this.modeButton, this.readout));

    this.presetMenu = el('div', { class: 'preset-menu', role: 'menu', 'aria-label': 'God Presets', inert: true },
      ...PRESETS.map((p) => {
        const item = el('button', { type: 'button', role: 'menuitem', onClick: () => { this.togglePresets(false); this.actions.preset(p); } },
          el('span', { class: 'preset-dot' }), el('span', {}, el('b', {}, p.title), el('small', {}, p.summary)));
        item.style.setProperty('--accent', p.accent);
        return item;
      }));
    this.root.append(el('div', { class: 'dock' }, this.presetMenu, this.form));
  }

  togglePresets(open = !this.presetMenu.classList.contains('open')) {
    if (open === this.presetMenu.classList.contains('open')) return;
    this.presetMenu.classList.toggle('open', open);
    this.presetMenu.inert = !open;
    if (open) this.presetMenu.querySelector('button').focus({ preventScroll: true });
  }

  setBusy(busy, label = 'THINKING') {
    this.busy = busy;
    this.form.classList.toggle('is-busy', busy);
    this.form.setAttribute('aria-busy', String(busy));
    this.chaosButton.disabled = busy;
    this.runButton.textContent = busy ? '[ESC] CANCEL' : '[ENTER] RUN';
    this.busyLabel = busy ? label : null;
    this.refreshMode();
  }

  refreshMode() {
    const { isLive, settings } = this.mutator;
    this.modeButton.classList.toggle('is-live', isLive);
    this.modeButton.textContent = this.busyLabel ?? (isLive ? settings.model.toUpperCase() : 'OFFLINE MODE');
    this.modeButton.title = isLive ? 'Live AI connected. Click to change.' : 'Presets and keywords work now. Click to connect a live model.';
  }

  clearInput() {
    this.input.value = '';
  }

  /* --------------------------- control panel ------------------------- */

  buildPanel() {
    const host = el('div', { class: 'panel-host' });
    this.root.append(host);
    this.gui = new GUI({ container: host, title: 'SIMULATION PARAMETERS', width: 224 });
    this.params = {};
    this.controls = [];
    const bind = (key, label, min, max, step, tone, get, set) => {
      this.params[key] = get();
      const control = this.gui.add(this.params, key, min, max, step).name(label).onChange(set);
      control.domElement.classList.add(`tone-${tone}`);
      this.controls.push({ key, control, get });
    };
    const { target } = this.engine;
    const direct = (key) => [() => target[key], (v) => this.engine.setManual(key, v)];
    bind('gravityY', 'GRAVITY Y', -30, 10, 0.1, 'teal', () => target.gravity.y,
      (v) => this.engine.setManual('gravity', [target.gravity.x, v, target.gravity.z]));
    bind('timeScale', 'TIME SCALE', 0, 3, 0.01, 'amber', ...direct('timeScale'));
    bind('bloom', 'BLOOM STRENGTH', 0, 2, 0.01, 'amber', ...direct('atmosphere.bloomStrength'));
    bind('waveSpeed', 'WAVE SPEED', 0, 5, 0.01, 'teal', ...direct('liquid.waveSpeed'));
    bind('metalness', 'LIQUID METALNESS', 0, 1, 0.01, 'steel', ...direct('liquid.metalness'));
    if (window.innerWidth < 760) this.gui.close();
  }

  syncPanel() {
    if (document.body.classList.contains('lil-dragging') || document.documentElement.classList.contains('lil-dragging')) return;
    for (const { key, control, get } of this.controls) {
      if (control.domElement.contains(document.activeElement)) continue;
      const value = get();
      if (Math.abs(this.params[key] - value) > 0.0051) {
        this.params[key] = Math.round(value * 100) / 100;
        control.updateDisplay();
      }
    }
  }

  /** Called a few times per second with measured, not decorative, numbers. */
  tick({ fps, frameMs }) {
    const { engine } = this;
    this.chips.gravityValue.textContent = `${(engine.current.gravity.length() / 9.81 * (engine.current.gravity.y > 0.01 ? -1 : 1)).toFixed(2)}g`;
    this.chips.entitiesValue.textContent = String(engine.entityList.length);
    this.readout.textContent = `FPS: ${fps}  |  FRAME: ${frameMs.toFixed(1)}ms  |  WEBGL 2.0`;
    this.syncPanel();
  }

  /* -------------------------- code inspector ------------------------- */

  buildInspector() {
    this.code = el('textarea', {
      spellcheck: false, autocapitalize: 'off', wrap: 'off', 'aria-label': 'Law source code',
      onInput: () => this.paintCode(),
      onScroll: () => { this.codePaint.scrollTop = this.code.scrollTop; this.codePaint.scrollLeft = this.code.scrollLeft; },
      onKeydown: (e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); this.rerun(); }
        if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); this.code.setRangeText('  ', this.code.selectionStart, this.code.selectionEnd, 'end'); this.paintCode(); }
      },
    });
    this.codePaint = el('pre', { 'aria-hidden': 'true' });
    this.inspectorTitle = el('h2');
    this.inspectorSummary = el('p', { class: 'modal-lead' });
    this.inspectorFault = el('p', { class: 'fault' });
    this.inspector = this.dialog('inspector', this.inspectorTitle,
      this.inspectorSummary, this.inspectorFault,
      el('div', { class: 'editor' }, this.codePaint, this.code),
      el('div', { class: 'modal-actions' },
        el('button', { class: 'ghost', type: 'button', onClick: () => { this.actions.revoke(this.inspected.id); this.inspector.close(); } }, 'REVOKE LAW'),
        el('span', { class: 'spacer' }),
        el('button', { class: 'run', type: 'button', onClick: () => this.rerun() }, '[CTRL+ENTER] RE-RUN')));
  }

  paintCode() {
    this.codePaint.innerHTML = highlight(this.code.value); // highlight() escapes the source
  }

  openInspector(law) {
    this.inspected = law;
    this.inspectorTitle.textContent = law.title;
    this.inspectorSummary.textContent = law.prompt ? `"${law.prompt}"  ${law.summary}` : law.summary;
    this.inspectorFault.textContent = law.faults.at(-1) ?? '';
    this.inspectorFault.hidden = !law.faults.length;
    this.code.value = law.code;
    this.paintCode();
    if (!this.inspector.open) this.inspector.showModal();
    this.code.scrollTop = 0;
    this.code.setSelectionRange(0, 0);
    this.code.focus({ preventScroll: true });
  }

  rerun() {
    const result = this.actions.rerun(this.inspected, this.code.value);
    if (result.ok) this.inspector.close();
    else this.openInspector(result.law);
  }

  /* ----------------------------- settings ---------------------------- */

  buildSettings() {
    const field = (label, control, hint) => el('label', { class: 'field' }, el('span', {}, label), control, hint ? el('small', {}, hint) : null);
    this.fProvider = el('select', { onChange: () => this.adaptProvider(true) },
      ...Object.entries(PROVIDERS).map(([id, p]) => el('option', { value: id }, p.label)));
    this.fKey = el('input', { type: 'password', autocomplete: 'off', spellcheck: false });
    this.fModelList = el('datalist', { id: 'model-options' });
    this.fModel = el('input', { type: 'text', spellcheck: false });
    this.fModel.setAttribute('list', 'model-options');
    this.fUrl = el('input', { type: 'url', spellcheck: false });
    this.fTransport = el('select', {},
      HAS_PROXY && el('option', { value: 'proxy' }, 'Local proxy (recommended)'), el('option', { value: 'direct' }, 'Direct from browser'));
    this.settingsDialog = this.dialog('settings', el('h2', {}, 'AI Settings'),
      el('p', { class: 'modal-lead' }, 'Connect a model to turn any sentence into a law. Presets and keywords keep working without one.'),
      el('form', {
        class: 'settings-form', autocomplete: 'off',
        onSubmit: (e) => { e.preventDefault(); this.saveSettings(); },
      },
      field('Provider', this.fProvider),
      field('API key', this.fKey, 'Kept unencrypted in this browser and sent only to the provider. Use a key with a spending limit.'),
      field('Model', this.fModel), this.fModelList,
      field('Base URL', this.fUrl),
      HAS_PROXY && field('Connection', this.fTransport),
      el('div', { class: 'modal-actions' },
        el('button', { class: 'ghost', type: 'button', onClick: () => { this.mutator.forgetKey(); this.fKey.value = ''; this.refreshMode(); this.toast('Key removed', 'The API key was deleted from this browser.'); } }, 'FORGET KEY'),
        el('span', { class: 'spacer' }),
        el('button', { class: 'run', type: 'submit' }, 'SAVE'))));
  }

  adaptProvider(changed) {
    const p = PROVIDERS[this.fProvider.value];
    this.fKey.placeholder = p.keyHint;
    this.fUrl.placeholder = p.baseUrl;
    this.fModel.placeholder = p.model || 'Model name';
    this.fModelList.replaceChildren(...p.models.map((m) => el('option', { value: m })));
    if (changed) {
      const same = this.fProvider.value === this.mutator.settings.provider;
      this.fModel.value = same ? this.mutator.settings.model : p.model;
      this.fUrl.value = same ? this.mutator.settings.baseUrl : this.fProvider.value === 'custom' ? p.baseUrl : '';
      this.fKey.value = same ? this.mutator.settings.apiKey : ''; // never carry a key to another provider
    }
  }

  openSettings() {
    const s = this.mutator.settings;
    this.fProvider.value = s.provider;
    this.fKey.value = s.apiKey;
    this.fModel.value = s.model;
    this.fUrl.value = s.baseUrl;
    this.fTransport.value = s.transport;
    this.adaptProvider(false);
    this.settingsDialog.showModal();
  }

  saveSettings() {
    const provider = this.fProvider.value;
    this.mutator.save({
      provider,
      apiKey: this.fKey.value.trim(),
      model: this.fModel.value.trim() || PROVIDERS[provider].model,
      baseUrl: this.fUrl.value.trim(),
      transport: this.fTransport.value,
    });
    this.settingsDialog.close();
    this.refreshMode();
    const live = this.mutator.isLive;
    this.toast(live ? 'Live AI ready' : 'Offline mode', live ? `Commands now go to ${this.mutator.settings.model}.` : 'Add a key and model to use live AI.');
  }

  /* ------------------------------ shared ----------------------------- */

  dialog(name, heading, ...body) {
    const node = el('dialog', { class: `modal modal-${name}` },
      el('div', { class: 'modal-head' }, heading,
        el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', html: ICONS.close, onClick: () => node.close() })),
      el('div', { class: 'modal-body' }, ...body));
    heading.id = `${name}-title`;
    node.setAttribute('aria-labelledby', heading.id);
    node.addEventListener('pointerdown', (e) => { if (e.target === node) node.close(); });
    this.root.append(node);
    return node;
  }

  /** @param {'info'|'error'} tone */
  toast(title, message = '', tone = 'info', onClick = null) {
    const node = el(onClick ? 'button' : 'div', { class: `toast toast-${tone}`, type: onClick ? 'button' : undefined }, el('b', {}, title), message ? el('span', {}, message) : null);
    const remove = () => { node.classList.add('leaving'); setTimeout(() => node.remove(), 260); };
    if (onClick) node.addEventListener('click', () => { onClick(); remove(); });
    this.toasts.append(node);
    while (this.toasts.children.length > 3) this.toasts.firstChild.remove();
    setTimeout(remove, tone === 'error' ? 8000 : 4600);
  }
}
