import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'vite';

async function waitFor(predicate: () => boolean) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error('Timed out waiting for condition');
}

test('native interface zoom applies the latest requested value serially through the webview API', async () => {
  const calls: { command: string; args: Record<string, unknown> }[] = [];
  const resolvers: (() => void)[] = [];
  const window = Object.assign(new EventTarget(), {
    location: { protocol: 'http:', hostname: 'localhost', host: 'localhost' },
    matchMedia: () => ({ matches: false }),
  });
  for (const [key, value] of Object.entries({ window })) {
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }

  const root = fileURLToPath(new URL('..', import.meta.url));
  const server = await createServer({
    root,
    configFile: false,
    cacheDir: join(tmpdir(), `mxu-webview-zoom-tests-${process.pid}`),
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false },
    resolve: { alias: { '@': join(root, 'src') } },
  });

  try {
    await server.ssrLoadModule('/src/utils/logger.ts');
    Object.assign(window, {
      __TAURI__: {},
      __TAURI_INTERNALS__: {
        metadata: {
          currentWindow: { label: 'main' },
          currentWebview: { label: 'main' },
        },
        invoke: (command: string, args: Record<string, unknown>) => {
          calls.push({ command, args });
          return new Promise((resolve) => {
            resolvers.push(() => resolve(null));
          });
        },
      },
    });

    const service: typeof import('../src/services/webviewZoom.ts') = await server.ssrLoadModule(
      '/src/services/webviewZoom.ts',
    );

    const first = service.applyInterfaceZoom(125);
    await waitFor(() => calls.length === 1);
    assert.deepEqual(calls[0], {
      command: 'plugin:webview|set_webview_zoom',
      args: { label: 'main', value: 1.25 },
    });
    resolvers.shift()?.();
    await first;

    const second = service.applyInterfaceZoom(75);
    await waitFor(() => calls.length === 2);
    const third = service.applyInterfaceZoom(80);
    resolvers.shift()?.();
    await waitFor(() => calls.length === 3);
    assert.equal(calls[2].args.value, 0.8);
    resolvers.shift()?.();
    await Promise.all([second, third]);
  } finally {
    await server.close();
  }
});
