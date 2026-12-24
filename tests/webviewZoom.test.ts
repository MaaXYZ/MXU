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

interface PendingCall {
  resolve: () => void;
  reject: (error: Error) => void;
}

async function harness(name: string) {
  const calls: { command: string; args: Record<string, unknown> }[] = [];
  const pending: PendingCall[] = [];
  const window = Object.assign(new EventTarget(), {
    location: { protocol: 'http:', hostname: 'localhost', host: 'localhost' },
    matchMedia: () => ({ matches: false }),
  });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: window });

  const root = fileURLToPath(new URL('..', import.meta.url));
  const server = await createServer({
    root,
    configFile: false,
    cacheDir: join(tmpdir(), `mxu-webview-zoom-tests-${process.pid}-${name}`),
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false, watch: null },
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
          return new Promise((resolve, reject) => {
            pending.push({
              resolve: () => resolve(null),
              reject,
            });
          });
        },
      },
    });

    const service: typeof import('../src/services/webviewZoom.ts') = await server.ssrLoadModule(
      '/src/services/webviewZoom.ts',
    );

    return {
      calls,
      service,
      resolveNext() {
        const next = pending.shift();
        assert.ok(next, 'expected a pending native zoom call');
        next.resolve();
      },
      rejectNext(error: Error) {
        const next = pending.shift();
        assert.ok(next, 'expected a pending native zoom call');
        next.reject(error);
      },
      async close() {
        await server.close();
      },
    };
  } catch (error) {
    await server.close();
    throw error;
  }
}

test('native interface zoom applies the latest requested value serially through the webview API', async () => {
  const h = await harness('serial');
  try {
    const first = h.service.applyInterfaceZoom(125);
    await waitFor(() => h.calls.length === 1);
    assert.deepEqual(h.calls[0], {
      command: 'plugin:webview|set_webview_zoom',
      args: { label: 'main', value: 1.25 },
    });
    h.resolveNext();
    assert.equal(await first, true);

    const second = h.service.applyInterfaceZoom(75);
    await waitFor(() => h.calls.length === 2);
    assert.equal(h.calls[1].args.value, 0.75);
    const third = h.service.applyInterfaceZoom(80);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(h.calls.length, 2);
    h.resolveNext();
    await waitFor(() => h.calls.length === 3);
    assert.equal(h.calls[2].args.value, 0.8);
    h.resolveNext();
    assert.deepEqual(await Promise.all([second, third]), [true, true]);
  } finally {
    await h.close();
  }
});

test('reapplying the settled zoom value does not stall later changes', async () => {
  const h = await harness('noop');
  try {
    const initial = h.service.applyInterfaceZoom(100);
    await waitFor(() => h.calls.length === 1);
    h.resolveNext();
    assert.equal(await initial, true);

    assert.equal(await h.service.applyInterfaceZoom(100), true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(h.calls.length, 1);

    const next = h.service.applyInterfaceZoom(125);
    await waitFor(() => h.calls.length === 2);
    assert.equal(h.calls[1].args.value, 1.25);
    h.resolveNext();
    assert.equal(await next, true);

    const reset = h.service.applyInterfaceZoom(100);
    await waitFor(() => h.calls.length === 3);
    assert.equal(h.calls[2].args.value, 1);
    h.resolveNext();
    assert.equal(await reset, true);
  } finally {
    await h.close();
  }
});

test('native zoom failure resolves false and retries the latest desired value', async () => {
  const h = await harness('failure');
  try {
    const first = h.service.applyInterfaceZoom(125);
    await waitFor(() => h.calls.length === 1);
    h.rejectNext(new Error('zoom denied'));
    assert.equal(await first, false);
    assert.equal(h.calls.length, 1);

    const retry = h.service.applyInterfaceZoom(125);
    await waitFor(() => h.calls.length === 2);
    const changed = h.service.applyInterfaceZoom(80);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(h.calls.length, 2);
    assert.equal(h.calls[1].args.value, 1.25);
    h.rejectNext(new Error('zoom denied again'));
    await waitFor(() => h.calls.length === 3);
    assert.equal(h.calls[2].args.value, 0.8);
    h.resolveNext();
    assert.deepEqual(await Promise.all([retry, changed]), [true, true]);
  } finally {
    await h.close();
  }
});

test('a failed native call from a superseded request is retried when the target returns to the same value', async () => {
  const h = await harness('generation');
  try {
    const first = h.service.applyInterfaceZoom(125);
    await waitFor(() => h.calls.length === 1);
    const away = h.service.applyInterfaceZoom(80);
    const back = h.service.applyInterfaceZoom(125);

    h.rejectNext(new Error('zoom denied'));
    await waitFor(() => h.calls.length === 2);
    assert.equal(h.calls[1].args.value, 1.25);
    h.resolveNext();

    assert.deepEqual(await Promise.all([first, away, back]), [true, true, true]);
    assert.equal(h.service.getAppliedInterfaceZoom(), 125);
  } finally {
    await h.close();
  }
});
