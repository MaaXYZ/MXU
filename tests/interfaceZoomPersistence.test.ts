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

async function harness(desktop: boolean) {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  };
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
      `mxu-interface-zoom-tests-${process.pid}-${desktop ? 'desktop' : 'web'}`,
    ),
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false },
    resolve: { alias: { '@': join(root, 'src') } },
  });
  await server.ssrLoadModule('/src/utils/logger.ts');
  if (desktop) Object.assign(window, { __TAURI__: {} });
  const store: typeof import('../src/stores/appStore.ts') =
    await server.ssrLoadModule('/src/stores/appStore.ts');
  const formControls: typeof import('../src/components/FormControls.tsx') =
    await server.ssrLoadModule('/src/components/FormControls.tsx');
  store.useAppStore.setState({ projectInterface: project, dataPath: '.' });
  return {
    data,
    store,
    formControls,
    async close() {
      store.useAppStore.getState().setConfigPersistenceReady(false);
      store.flushSaveConfig();
      await server.close();
    },
  };
}

test('desktop interface zoom survives config round trips with legacy and invalid values normalized', async () => {
  const h = await harness(true);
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
  const h = await harness(false);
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
  const h = await harness(true);
  try {
    for (const combo of ['Ctrl+=', 'Ctrl++', 'Ctrl+Shift++', 'Ctrl+-', 'Ctrl+0']) {
      assert.equal(h.formControls.isAllowedSettingsHotkey(combo), false, combo);
    }
    assert.equal(h.formControls.isAllowedSettingsHotkey('F10'), true);
    assert.equal(h.formControls.isAllowedSettingsHotkey('Ctrl+F10'), true);
  } finally {
    await h.close();
  }
});
