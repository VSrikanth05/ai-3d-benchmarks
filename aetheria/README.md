# AETHERIA: The Self-Mutating God-Box Terrarium

A floating mossy island with a custom GLSL liquid pool, glowing crystals and real rigid-body physics. Type a sentence and the world rewrites its own laws: gravity, time, liquid, light and creatures.

**Play it:** https://vsrikanth05.github.io/ai-3d-benchmarks/aetheria.html

[![Watch the demo: 12 typed prompts in 1 minute 37 seconds](https://vsrikanth05.github.io/ai-3d-benchmarks/media/aetheria-demo.jpg)](https://vsrikanth05.github.io/ai-3d-benchmarks/media/aetheria-demo.mp4)

[Watch the demo](https://vsrikanth05.github.io/ai-3d-benchmarks/media/aetheria-demo.mp4) (1:37, no sound): 12 typed prompts in offline mode. It was rendered frame by frame, so it is smoother than live play.

## Things to type

- `turn the water into calm liquid mercury at sunset`
- `midnight, spawn 40 pink fireflies that follow my cursor`
- `invert gravity and drop 30 gold rings`
- `rainbow pool and three giant golden orbs orbiting the island`
- `volcano with obsidian rain`

Press on the island to interact, drag outside it to orbit, scroll to zoom, press `/` to jump to the command bar. Click a law to read and edit its code, or `×` to revoke it.

## Offline and live AI

Without an API key, prompts are matched by keywords in [`src/ai/presets.js`](./src/ai/presets.js). With a key (gear icon), a model writes new code for each prompt. Anthropic, OpenAI and compatible custom endpoints are supported. This path has been tested against a mock server, not yet with a real key.

- The key is stored **unencrypted** in your browser's local storage. Use one with a spending limit.
- Written code runs inside the page. The guards (time budget, quarantine, rollback) catch mistakes. They are not a security boundary, so only run code you trust.

## Run it locally

```bash
npm install
npm run dev
```

The dev server includes a small proxy at `/api/mutate`, so model calls avoid browser CORS limits. The hosted page has no proxy and calls the provider directly.

On laptops with integrated graphics it lowers its render resolution to stay smooth, and typically runs at 30 to 60 FPS.

`npm run build:standalone` packs everything into one file, `dist-standalone/aetheria.html`. Copy it to the repository root to update the hosted page.

## Built with

[Three.js](https://threejs.org/), [Rapier](https://rapier.rs/) physics (WASM), [lil-gui](https://lil-gui.georgealways.com/), [JetBrains Mono](https://www.jetbrains.com/lp/mono/) and [Vite](https://vite.dev/).

| Path | What it does |
|---|---|
| `src/world/Terrarium.js` | Island, crystals, lights and dust |
| `src/world/LiquidShader.js` | The liquid pool shader |
| `src/world/WorldAPI.js` | Physics, the `world` API that laws use, and crash protection |
| `src/ai/Mutator.js` | Model providers, prompt and reply parsing |
| `src/ai/presets.js` | Presets, offline prompt reader and Random Chaos |
| `src/ui/HUD.js` | Command bar, laws, code inspector and settings |
