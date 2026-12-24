import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'vite';
import type { AppSettings, MxuConfig } from '../src/types/config.ts';

const project = {
  interface_version: 2 as const,
  name: 'interface-zoom-test',
  controller: [],
  resource: [],
  task: [{ name: 'Run', entry: 'Entry' }],
};

const config = (settings: Partial<AppSettings> = {}): MxuConfig => ({
  version: '1.0',
  instances: [{ id: 'one', name: 'One', tasks: [] }],
  settings: {
    theme: 'light',
    accentColor: 'deepsea',
    language: 'en-US',
    ...settings,
  },
});

async function waitFor(predicate: () => boolean) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error('Timed out waiting for condition');
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

async function harness(desktop: boolean, options: { native?: boolean; name?: string } = {}) {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  };
  const nativeCalls: { command: string; args: Record<string, unknown> }[] = [];
  let failOnValue: number | null = null;
  const window = Object.assign(new EventTarget(), {
    location: { protocol: 'http:', hostname: 'localhost', host: 'localhost' },
    localStorage: storage,
    matchMedia: () => ({ matches: false }),
  });
  const document = {
    documentElement: {
      classList: { toggle() {} },
      style: { setProperty() {} },
    },
  };
  for (const [key, value] of Object.entries({ window, document, localStorage: storage })) {
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }

  const root = fileURLToPath(new URL('..', import.meta.url));
  const server = await createServer({
    root,
    configFile: false,
    cacheDir: join(
      tmpdir(),
      `mxu-interface-zoom-tests-${process.pid}-${options.name ?? (desktop ? 'desktop' : 'web')}`,
    ),
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false, watch: null },
    resolve: { alias: { '@': join(root, 'src') } },
  });
  await server.ssrLoadModule('/src/utils/logger.ts');
  if (desktop) {
    Object.assign(window, {
      __TAURI__: {},
      ...(options.native
        ? {
            __TAURI_INTERNALS__: {
              metadata: {
                currentWindow: { label: 'main' },
                currentWebview: { label: 'main' },
              },
              invoke: (command: string, args: Record<string, unknown>) => {
                nativeCalls.push({ command, args });
                if (failOnValue !== null && args.value === failOnValue / 100) {
                  return Promise.reject(new Error('zoom denied'));
                }
                return Promise.resolve(null);
              },
            },
          }
        : {}),
    });
  }
  const store: typeof import('../src/stores/appStore.ts') =
    await server.ssrLoadModule('/src/stores/appStore.ts');
  const formControls: typeof import('../src/components/FormControls.tsx') =
    await server.ssrLoadModule('/src/components/FormControls.tsx');
  store.useAppStore.setState({ projectInterface: project, dataPath: '.' });
  return {
    data,
    store,
    formControls,
    nativeCalls,
    setFailOnValue(value: number | null) {
      failOnValue = value;
    },
    async close() {
      store.useAppStore.getState().setConfigPersistenceReady(false);
      store.flushSaveConfig();
      await server.close();
    },
  };
}

test('desktop interface zoom survives config round trips with legacy and invalid values normalized', async () => {
  const h = await harness(true, { name: 'roundtrip' });
  try {
    const state = () => h.store.useAppStore.getState();

    state().importConfig(config({ interfaceZoom: 125 }));
    assert.equal(state().interfaceZoom, 125);
    state().setConfigPersistenceReady(true);

    let saved = h.store.flushConfig();
    assert.ok(saved);
    assert.equal(saved.settings.interfaceZoom, 125);

    state().setInterfaceZoom(80);
    assert.equal(state().interfaceZoom, 80);
    saved = h.store.flushConfig();
    assert.equal(saved?.settings.interfaceZoom, 80);

    state().importConfig(config());
    assert.equal(state().interfaceZoom, 100);

    const invalid = config();
    Object.assign(invalid.settings, { interfaceZoom: '125' });
    state().importConfig(invalid);
    assert.equal(state().interfaceZoom, 100);

    state().importConfig(config({ interfaceZoom: 999 }));
    assert.equal(state().interfaceZoom, 150);

    state().importConfig(config({ interfaceZoom: 85 }));
    assert.equal(state().interfaceZoom, 80);
  } finally {
    await h.close();
  }
});

test('WebUI preserves the desktop interface zoom value when other local preferences are changed', async () => {
  const h = await harness(false, { name: 'web' });
  try {
    const state = () => h.store.useAppStore.getState();
    const backend = config({ interfaceZoom: 75 });
    state().importConfig(backend);
    assert.equal(state().interfaceZoom, 75);

    state().setTheme('dark');
    const saved = h.store.captureConfigForDraft();
    assert.ok(saved);
    assert.equal(saved.settings.interfaceZoom, 75);
    assert.equal(saved.settings.theme, 'light');
  } finally {
    await h.close();
  }
});

test('settings task hotkey validation rejects shortcuts reserved for interface zoom', async () => {
  const h = await harness(true, { name: 'hotkeys' });
  try {
    for (const combo of ['Ctrl+=', 'Ctrl++', 'Ctrl+Shift++', 'Ctrl+-', 'Ctrl+0']) {
      assert.equal(h.formControls.isAllowedSettingsHotkey(combo), false, combo);
    }
    assert.equal(h.formControls.isAllowedSettingsHotkey('F10'), true);
    assert.equal(h.formControls.isAllowedSettingsHotkey('Ctrl+F10'), true);
    assert.equal(h.formControls.isAllowedSettingsHotkey('Ctrl+Insert'), true);
  } finally {
    await h.close();
  }
});

test('desktop interface zoom applies through the native command and rolls back on failure', async () => {
  const h = await harness(true, { name: 'native', native: true });
  try {
    const state = () => h.store.useAppStore.getState();

    state().importConfig(config({ interfaceZoom: 110 }));
    await waitFor(() => h.nativeCalls.length === 1);
    assert.deepEqual(h.nativeCalls[0], {
      command: 'plugin:webview|set_webview_zoom',
      args: { label: 'main', value: 1.1 },
    });
    await tick();
    assert.equal(state().interfaceZoom, 110);

    h.setFailOnValue(125);
    state().setInterfaceZoom(125);
    assert.equal(state().interfaceZoom, 125);
    await waitFor(() => h.nativeCalls.length === 2);
    assert.equal(h.nativeCalls[1].args.value, 1.25);
    await waitFor(() => state().interfaceZoom === 110);
    assert.equal(h.store.captureConfigForDraft()?.settings.interfaceZoom, 110);
  } finally {
    await h.close();
  }
});

test('imported interface zoom rolls back to the last applied value when the native command fails', async () => {
  const h = await harness(true, { name: 'native-import', native: true });
  try {
    const state = () => h.store.useAppStore.getState();

    state().importConfig(config({ interfaceZoom: 110 }));
    await waitFor(() => h.nativeCalls.length === 1);
    await tick();
    assert.equal(state().interfaceZoom, 110);

    h.setFailOnValue(125);
    state().importConfig(config({ interfaceZoom: 125 }));
    assert.equal(state().interfaceZoom, 125);
    await waitFor(() => h.nativeCalls.length === 2);
    assert.equal(h.nativeCalls[1].args.value, 1.25);
    await waitFor(() => state().interfaceZoom === 110);
    assert.equal(h.store.captureConfigForDraft()?.settings.interfaceZoom, 110);
  } finally {
    await h.close();
  }
});
