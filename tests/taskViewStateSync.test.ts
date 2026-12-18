import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';
import type { MxuConfig, SavedTask } from '../src/types/config';

const originalWindow = globalThis.window;
const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
let server: ViteDevServer;
let store: typeof import('../src/stores/appStore.ts');

before(async () => {
  const items = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => items.set(key, value),
      removeItem: (key: string) => items.delete(key),
    },
  });
  globalThis.window = { location: new URL('http://fixture.invalid/') } as typeof window;
  server = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
    server: { middlewareMode: true, ws: false, watch: null },
    appType: 'custom',
  });
  store = await server.ssrLoadModule('/src/stores/appStore.ts');
});

after(async () => {
  await server?.close();
  globalThis.window = originalWindow;
  if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
  else Reflect.deleteProperty(globalThis, 'localStorage');
});

const INSTANCE = 'view-sync-instance';
const TASK = 'view-sync-task';

function config(task: Partial<SavedTask>): MxuConfig {
  return {
    version: '1.0',
    instances: [
      {
        id: INSTANCE,
        name: 'Fixture',
        tasks: [
          {
            id: TASK,
            taskName: '__MXU_SLEEP__',
            enabled: true,
            optionValues: {},
            ...task,
          },
        ],
      },
    ],
    settings: {},
  } as unknown as MxuConfig;
}

function localTask() {
  return store.useAppStore.getState().instances[0].selectedTasks[0];
}

function persistedTask() {
  const generated = store.captureConfigForDraft();
  assert.ok(generated, 'configuration should be generated');
  return generated.instances[0].tasks[0];
}

beforeEach(() => {
  store.useAppStore.setState({
    projectInterface: { name: 'Fixture', task: [], controller: [], resource: [] },
    instances: [],
  } as never);
  // 冷启动：本端尚无内存状态，视图取自配置。
  store.useAppStore
    .getState()
    .importConfig(config({ expanded: true, collapsedOptions: { first: false } }));
});

test('a remote change keeps the local view but writes back the remote view state', () => {
  store.useAppStore
    .getState()
    .importConfig(config({ enabled: false, expanded: false, collapsedOptions: { first: true } }));

  // #414：别的客户端不能收起本端正在看的面板。
  assert.equal(localTask().expanded, true);
  assert.deepEqual(localTask().collapsedOptions, { first: false });

  // 但同步后补写的配置必须与快照一致，否则两端会无限互相覆盖。
  const persisted = persistedTask();
  assert.equal(persisted.enabled, false);
  assert.equal(persisted.expanded, false);
  assert.deepEqual(persisted.collapsedOptions, { first: true });
});

test('a view state missing from the snapshot is not invented on write-back', () => {
  store.useAppStore.getState().importConfig(config({}));

  assert.equal(localTask().expanded, true);
  const persisted = persistedTask();
  assert.equal(persisted.expanded, undefined);
  assert.equal(persisted.collapsedOptions, undefined);
});

test('views changed on this client after an import are persisted', () => {
  const state = store.useAppStore.getState();
  state.importConfig(config({ expanded: false, collapsedOptions: { first: true } }));

  // 展开 → 收起：最终值与导入时沿用的本地值相同，但仍是本端的明确操作。
  state.toggleTaskExpanded(INSTANCE, TASK);
  state.toggleTaskExpanded(INSTANCE, TASK);
  state.toggleOptionCollapsed(INSTANCE, TASK, 'second');

  const persisted = persistedTask();
  assert.equal(persisted.expanded, true);
  assert.deepEqual(persisted.collapsedOptions, { first: false, second: true });
});

test('collapsing every task is persisted for the whole instance', () => {
  const state = store.useAppStore.getState();
  state.importConfig(config({ expanded: true }));
  state.collapseAllTasks(INSTANCE, false);

  assert.equal(persistedTask().expanded, false);
});

test('a later import discards view edits that were already written back', () => {
  const state = store.useAppStore.getState();
  state.toggleTaskExpanded(INSTANCE, TASK);
  assert.equal(persistedTask().expanded, false);

  // 新快照到来后，本端旧的改动已体现在快照里或被对方覆盖，不再优先于快照。
  state.importConfig(config({ expanded: true }));
  assert.equal(localTask().expanded, false);
  assert.equal(persistedTask().expanded, true);
});
