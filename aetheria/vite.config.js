import { defineConfig } from 'vite';

const MAX_BODY_BYTES = 1_000_000;
const FORWARDED_HEADERS = ['authorization', 'x-api-key', 'anthropic-version', 'anthropic-beta'];

function sendJson(res, status, data) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(data));
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error('Request body too large'), { status: 413 });
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/** Only this app may use the proxy, not another site open in the same browser. */
function isSameOrigin(req) {
  const { origin, host } = req.headers;
  if (!origin) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/**
 * POST /api/mutate  { url, headers, body }
 * Relays one model request so the browser never meets CORS. Nothing is stored or
 * logged; the key passes through from the browser to the chosen provider.
 */
async function handleMutate(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Use POST' });
  if (!isSameOrigin(req)) return sendJson(res, 403, { error: 'Cross-origin use of the proxy is blocked' });
  if (!req.headers['content-type']?.startsWith('application/json')) return sendJson(res, 415, { error: 'Expected JSON' });

  const abort = new AbortController();
  res.on('close', () => { if (!res.writableEnded) abort.abort(); });
  try {
    const { url, headers = {}, body } = await readBody(req);
    const target = new URL(url);
    const isModelRoute = /\/(messages|chat\/completions)$/.test(target.pathname);
    if (!/^https?:$/.test(target.protocol) || !isModelRoute) return sendJson(res, 400, { error: 'Unsupported target URL' });

    const outgoing = { 'content-type': 'application/json' };
    for (const name of FORWARDED_HEADERS) if (typeof headers[name] === 'string') outgoing[name] = headers[name];

    const upstream = await fetch(target, {
      method: 'POST', headers: outgoing, body: JSON.stringify(body), signal: abort.signal, redirect: 'error',
    });
    const text = await upstream.text();
    res.statusCode = upstream.status;
    res.setHeader('content-type', upstream.headers.get('content-type') ?? 'application/json');
    res.end(text);
  } catch (error) {
    if (abort.signal.aborted || res.headersSent) return;
    const reason = error.cause?.code ?? error.message;
    sendJson(res, error.status ?? (error instanceof SyntaxError ? 400 : 502), { error: `Proxy could not complete the request: ${reason}` });
  }
}

const mutateProxy = () => {
  const attach = (server) => { server.middlewares.use('/api/mutate', handleMutate); };
  return { name: 'aetheria-mutate-proxy', configureServer: attach, configurePreviewServer: attach };
};

/** `npm run build:standalone`: one self-contained aetheria.html, for static hosts such as GitHub Pages. */
const singleFile = () => ({
  name: 'aetheria-single-file',
  enforce: 'post',
  generateBundle(_, bundle) {
    const page = bundle['index.html'];
    let html = page.source;
    for (const [name, item] of Object.entries(bundle)) {
      if (item === page) continue;
      if (item.type === 'chunk') {
        const code = item.code.replace(/<\/(script)/gi, '<\\/$1');
        html = html.replace(new RegExp(`\\s*<script[^>]*${item.fileName}[^>]*></script>`), '');
        html = html.replace('</body>', () => `<script type="module">${code}</script>\n  </body>`);
      } else if (name.endsWith('.css')) {
        html = html.replace(new RegExp(`<link[^>]*${item.fileName}[^>]*>`), () => `<style>${item.source}</style>`);
      } else continue;
      delete bundle[name];
    }
    page.source = html;
    page.fileName = 'aetheria.html';
  },
});

export default defineConfig(({ mode }) => {
  const standalone = mode === 'standalone';
  return {
    plugins: [mutateProxy(), standalone && singleFile()],
    build: {
      target: 'es2022',
      chunkSizeWarningLimit: 6000,
      ...(standalone && { outDir: 'dist-standalone', assetsInlineLimit: 1e8, cssCodeSplit: false, modulePreload: false }),
    },
  };
});
