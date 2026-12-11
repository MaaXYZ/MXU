import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type ViteDevServer } from 'vite';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

let server: ViteDevServer;
let pipeline: typeof import('../src/utils/pipelineOverride.ts');
let pretasks: typeof import('../src/types/pretasks.ts');
let helpers: typeof import('../src/stores/helpers.ts');
let store: typeof import('../src/stores/appStore.ts');
let focus: typeof import('../src/stores/focusStore.ts');
let secrets: typeof import('../src/utils/logSecrets.ts');
let maa: typeof import('../src/services/maaService.ts');
let controllers: typeof import('../src/utils/controller.ts');
let i18n: (typeof import('../src/i18n/index.ts'))['default'];

before(async () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => null, setItem() {}, removeItem() {} },
  });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { location: { protocol: 'http:', hostname: 'localhost', host: 'localhost' } },
  });
  server = await createServer({
    root,
    configFile: false,
    cacheDir: join(tmpdir(), `mxu-pi-tests-${process.pid}`),
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false },
    resolve: { alias: { '@': join(root, 'src') } },
  });
  pipeline = await server.ssrLoadModule('/src/utils/pipelineOverride.ts');
  pretasks = await server.ssrLoadModule('/src/types/pretasks.ts');
  helpers = await server.ssrLoadModule('/src/stores/helpers.ts');
  store = await server.ssrLoadModule('/src/stores/appStore.ts');
  focus = await server.ssrLoadModule('/src/stores/focusStore.ts');
  secrets = await server.ssrLoadModule('/src/utils/logSecrets.ts');
  maa = await server.ssrLoadModule('/src/services/maaService.ts');
  controllers = await server.ssrLoadModule('/src/utils/controller.ts');
  i18n = (await server.ssrLoadModule('/src/i18n/index.ts')).default;
});
after(async () => {
  await server?.close();
});

test('controller version errors retain the required prerelease version', () => {
  for (const version of ['v6.1.0-beta.1', 'v6.1.0-beta.2']) {
    const localized = maa.localizeControllerError(`CONTROLLER_MAAFW_VERSION_REQUIRED: ${version}`);
    assert.ok(localized instanceof Error);
    assert.equal(localized.message, i18n.t('controller.frameworkVersionRequired', { version }));
  }
});

test('instance config preserves local transports without changing the PI controller', (t) => {
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { documentElement: { classList: { toggle() {} }, style: { setProperty() {} } } },
  });
  t.after(() => Reflect.deleteProperty(globalThis, 'document'));
  const app = store.useAppStore;
  app.getState().setProjectInterface({
    ...project(),
    controller: [
      { name: 'Phone', type: 'Adb' },
      { name: 'Desktop', type: 'Win32' },
    ],
  });
  const phoneId = app.getState().createInstance();
  const desktopId = app.getState().createInstance();
  app.getState().setSelectedController(phoneId, 'Phone');
  app.getState().setSelectedController(desktopId, 'Desktop');
  app.getState().setInstanceSavedDevice(phoneId, {
    adbDeviceName: 'Emulator',
    localConnection: { type: 'HarmonyOS', serial: 'target' },
  });
  app.getState().setInstanceSavedDevice(desktopId, {
    localConnection: { type: 'Win32ChildSession' },
  });

  const snapshot = JSON.parse(JSON.stringify(store.captureConfigForDraft()));
  const saved = [
    [
      'Phone',
      { adbDeviceName: 'Emulator', localConnection: { type: 'HarmonyOS', serial: 'target' } },
    ],
    ['Desktop', { localConnection: { type: 'Win32ChildSession' } }],
  ];
  assert.deepEqual(
    snapshot.instances.map((i: { controllerName: string; savedDevice: object }) => [
      i.controllerName,
      i.savedDevice,
    ]),
    saved,
  );
  snapshot.instances[0].savedDevice.localConnection.hdc_path = '/untrusted/path';
  snapshot.instances[1].savedDevice.localConnection.connection = 'untrusted-provider';
  app.getState().importConfig(snapshot);
  assert.deepEqual(
    app.getState().instances.map((i) => [i.controllerName, i.savedDevice]),
    saved,
  );
});

test('backend snapshots cannot finish local requests, and cancelled results cannot overwrite a retry', () => {
  const app = store.useAppStore;
  const id = app.getState().createInstance();
  const first = app.getState().beginLocalConnectionAttempt(id)!;
  const nativeSnapshot = {
    cachedAdbDevices: [],
    cachedWin32Windows: [],
    cachedWlrootsSockets: [],
    cachedGamescopeInstances: [],
    instances: {},
  };
  app.getState().restoreBackendStates(nativeSnapshot);
  assert.equal(app.getState().instanceConnectionStatus[id], 'Connecting');
  app.getState().restoreBackendStates({
    ...nativeSnapshot,
    instances: { [id]: { connected: false, resourceLoaded: false, isRunning: false } },
  });
  assert.equal(app.getState().instanceConnectionStatus[id], 'Connecting');
  app.getState().cancelLocalConnectionAttempt(id);
  const retry = app.getState().beginLocalConnectionAttempt(id)!;
  assert.equal(app.getState().finishLocalConnectionAttempt(id, first, 'Connected'), false);
  assert.equal(app.getState().instanceConnectionStatus[id], 'Connecting');
  assert.equal(app.getState().finishLocalConnectionAttempt(id, retry, 'Disconnected'), true);
  assert.equal(app.getState().instanceConnectionStatus[id], 'Disconnected');
  const success = app.getState().beginLocalConnectionAttempt(id)!;
  assert.equal(app.getState().finishLocalConnectionAttempt(id, success, 'Connected'), true);
  assert.equal(app.getState().instanceConnectionStatus[id], 'Connected');
});

test('closing an instance releases its RDP Provider without tearing down native connections', (t) => {
  const app = store.useAppStore;
  app.getState().setProjectInterface({
    ...project(),
    controller: [...project().controller, { name: 'Phone', type: 'Adb' }],
  });
  const rdp = app.getState().createInstance();
  const switched = app.getState().createInstance();
  const native = app.getState().createInstance();
  for (const id of [rdp, switched]) {
    app.getState().setInstanceSavedDevice(id, { localConnection: { type: 'Win32ChildSession' } });
  }
  app.getState().setSelectedController(switched, 'Phone');
  const destroy = t.mock.method(maa.maaService, 'destroyInstance', async () => {});
  for (const id of [rdp, switched, native]) app.getState().removeInstance(id);
  assert.deepEqual(
    destroy.mock.calls.map((call) => call.arguments),
    [[rdp]],
  );
});

const project = () => ({
  interface_version: 2 as const,
  name: 'test',
  controller: [{ name: 'Desktop', type: 'Win32' as const }],
  resource: [{ name: 'Base', path: ['./resource'] }],
  task: [{ name: 'Run', entry: 'Node', option: ['Parent'] }],
  option: {
    Parent: {
      type: 'checkbox' as const,
      default_case: ['A', 'B'],
      cases: [
        { name: 'A', option: ['ChildA'], pipeline_override: { Node: { order: 'A' } } },
        { name: 'B', option: ['ChildB'], pipeline_override: { Node: { order: 'B' } } },
      ],
    },
    ChildA: {
      type: 'input' as const,
      inputs: [{ name: 'count', default: '1', pipeline_type: 'int' as const }],
      pipeline_override: { Node: { count: '{count}' } },
    },
    ChildB: {
      type: 'input' as const,
      controller: ['Other'],
      inputs: [{ name: 'text', default: 'hidden' }],
      pipeline_override: { Node: { hidden: '{text}' } },
    },
  },
  pretask: [
    { name: 'Prepare', exec: 'python', option: ['Parent'] },
    { name: 'Check', exec: 'python' },
  ],
  preset: [
    { name: 'Daily', task: [{ name: 'Run' }] },
    { name: 'Explicit', pretask: [{ name: 'Check', enabled: true }] },
  ],
});

beforeEach(() => {
  store?.useAppStore.setState({
    projectInterface: null,
    instances: [],
    selectedController: {},
    selectedResource: {},
    globalOptionValues: {},
    configPersistenceReady: false,
  });
  focus?.useFocusStore.setState({ dialogs: [], closed: new Set() });
});

test('hotkey placeholders accept both suffix spellings and require referenced modifiers', () => {
  const pi = {
    ...project(),
    option: {
      Parent: {
        type: 'hotkey' as const,
        hotkeys: [{ name: 'combo', default: 'Ctrl+A' }],
        pipeline_override: {
          Node: {
            keys: [
              '{combo}',
              '{combo}.primary',
              '{combo.primary}',
              '{combo}.modifier1',
              '{combo.modifier1}',
            ],
          },
        },
      },
    },
  };
  const values = helpers.initializeAllOptionValues(['Parent'], pi.option);
  const task = { id: 't', taskName: 'Run', enabled: true, expanded: true, optionValues: values };
  const generate = () => pipeline.generateTaskPipelineOverride(task, pi, 'Desktop', 'Base');
  assert.deepEqual(JSON.parse(generate()), [{ Node: { keys: [65, 65, 65, 17, 17] } }]);
  for (const missing of ['{combo}.modifier2', '{combo.modifier2}']) {
    pi.option.Parent.pipeline_override.Node.keys = [missing];
    assert.throws(generate, (e) => e instanceof Error && e.message.includes(missing));
  }
});

test('invalid hotkeys cannot change a pending task or append a task to an active run', () => {
  const shortcut = {
    type: 'hotkey' as const,
    hotkeys: [{ name: 'combo', default: 'Ctrl+A' }],
    pipeline_override: { Node: { key: '{combo}.modifier1' } },
  };
  const pi = { ...project(), option: { Parent: shortcut } };
  const app = store.useAppStore;
  app.setState({ projectInterface: pi });
  const instanceId = app.getState().createInstance();
  const queued = app.getState().addTaskToInstance(instanceId, pi.task[0])!;
  app.getState().updateInstance(instanceId, { isRunning: true });
  app.setState({ instanceTaskRunStatus: { [instanceId]: { [queued.id]: 'pending' } } });
  const selected = () => app.getState().instances.find((i) => i.id === instanceId)!.selectedTasks;
  app.getState().setTaskOptionValue(instanceId, queued.id, 'Parent', {
    type: 'hotkey',
    values: { combo: 'A' },
  });
  assert.equal(
    selected().find((t) => t.id === queued.id),
    queued,
  );
  const count = selected().length;
  app.setState({
    projectInterface: {
      ...pi,
      option: { Parent: { ...shortcut, hotkeys: [{ name: 'combo', default: 'A' }] } },
    },
  });
  assert.equal(app.getState().addTaskToInstance(instanceId, pi.task[0]), undefined);
  assert.equal(selected().length, count);
});

test('checkbox 子选项按 case 定义顺序递归生成覆盖，并跳过不适用的子项', () => {
  const pi = project();
  const values = helpers.initializeAllOptionValues(['Parent'], pi.option);
  assert.equal(values.ChildA.type, 'input');
  values.Parent = { type: 'checkbox', caseNames: ['B', 'A'] };
  values.ChildA = { type: 'input', values: { count: '42' } };
  const task = { id: 't', taskName: 'Run', enabled: true, expanded: true, optionValues: values };
  assert.deepEqual(JSON.parse(pipeline.generateTaskPipelineOverride(task, pi, 'Desktop', 'Base')), [
    { Node: { order: 'A' } },
    { Node: { count: 42 } },
    { Node: { order: 'B' } },
  ]);
  assert.deepEqual(
    JSON.parse(pretasks.serializePretaskOptions(pi.pretask[0], values, pi, 'Desktop', 'Base')!),
    { Parent: ['A', 'B'], ChildA: { count: '42' } },
  );
});

test('共享桌面和 Linux 控制器构建保留 PI 缩放，Gamepad 保留型号与截图方法', () => {
  for (const type of ['Win32', 'MacOS', 'Gamepad'] as const) {
    const config = controllers.buildDesktopWindowControllerConfig(
      {
        name: type,
        type,
        display_expand: [1920, 1080],
        gamepad: { gamepad_type: 'DualShock4', screencap: 'FramePool' },
      },
      42,
    );
    assert.deepEqual(config?.display_expand, [1920, 1080]);
    if (config?.type === 'Gamepad') {
      assert.equal(config.gamepad_type, 'DualShock4');
      assert.equal(config.screencap_method, 2);
    }
  }
  const defaultGamepad = controllers.buildDesktopWindowControllerConfig(
    { name: 'Gamepad', type: 'Gamepad' },
    42,
  );
  assert.equal(
    defaultGamepad?.type === 'Gamepad' ? defaultGamepad.screencap_method : null,
    undefined,
  );
  const linux = controllers.buildLinuxControllerConfig(
    { name: 'Linux', type: 'Linux', display_raw: true, linux: { screencap: 'Wlr', input: 'Wlr' } },
    { wlrSocketPath: '/run/wayland-0' },
  );
  assert.equal(linux.display_raw, true);
});

test('macOS 控制器传递 Gesture，并保留现有输入方式和默认值', () => {
  for (const [input, expected] of [
    ['Gesture', 4],
    ['PostToPid', 2],
    ['GlobalEvent', 1],
    [undefined, 1],
  ] as const) {
    const config = controllers.buildDesktopWindowControllerConfig(
      { name: 'macOS window', type: 'MacOS', macos: { input } },
      42,
    );
    assert.equal(config?.type, 'MacOS');
    assert.equal(config.input_method, expected);
    assert.equal(config.screencap_method, 1);
    assert.equal(config.handle, 42);
  }
});

test('预设未指定 pretask 时保留已有 ID、勾选和参数；显式列表按声明顺序禁用未列出项', () => {
  const pi = project();
  store.useAppStore.getState().setProjectInterface(pi);
  const id = store.useAppStore.getState().createInstance();
  const original = store.useAppStore.getState().instances[0].selectedTasks;
  assert.equal(original.length, 2);
  assert.ok(original.every((task) => task.enabled));
  store.useAppStore.getState().applyPreset(id, 'Daily');
  assert.deepEqual(store.useAppStore.getState().instances[0].selectedTasks.slice(0, 2), original);
  store.useAppStore.getState().applyPreset(id, 'Explicit');
  const result = store.useAppStore.getState().instances[0].selectedTasks;
  assert.equal(result[0].taskName, pretasks.pretaskName(pi.pretask[0]));
  assert.equal(result[0].enabled, false);
  assert.equal(result[1].enabled, true);
});

test('focus 确认请求去重，确认先于异步内容加载完成时不会重新打开', () => {
  const dialog = {
    id: 'focus-session-1',
    instanceId: 'instance',
    message: 'Confirm',
    blocking: true,
  };
  focus.useFocusStore.getState().enqueue(dialog);
  focus.useFocusStore.getState().enqueue(dialog);
  assert.equal(focus.useFocusStore.getState().dialogs.length, 1);
  focus.useFocusStore.getState().close(dialog.id);
  focus.useFocusStore.getState().enqueue(dialog);
  assert.equal(focus.useFocusStore.getState().dialogs.length, 0);
});

test('密码在日志和 JSON 转义文本中脱敏，预任务调用仍收到原文且通过 HTTP 执行', async () => {
  const pi = project();
  pi.option = {
    ...pi.option,
    Login: { type: 'input', inputs: [{ name: 'token', password: true }] },
  } as typeof pi.option;
  const marker = 'unique-test-password\\"123';
  store.useAppStore.setState({
    projectInterface: pi,
    globalOptionValues: { Login: { type: 'input', values: { token: marker } } },
  });
  assert.equal(secrets.redactLogText(marker), '******');
  assert.equal(secrets.redactLogText(JSON.stringify(marker)), '"******"');
  const requests: { url: string; body: Record<string, unknown> }[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    requests.push({ url: String(input), body: JSON.parse(String(init?.body)) });
    return new Response(JSON.stringify({ exitCode: 7 }), {
      headers: { 'Content-Type': 'application/json' },
    });
  };
  try {
    const args = ['script.py', JSON.stringify({ token: marker })];
    assert.equal(await maa.maaService.runPretask('instance', 'python', args, '/project'), 7);
    assert.ok(requests[0].url.endsWith('/log-secrets'));
    assert.deepEqual(requests[1].body.args, args);
    assert.ok(requests[1].url.endsWith('/instance/pretask'));
    store.useAppStore.getState().addLog('instance', { type: 'info', message: marker });
    assert.equal(store.useAppStore.getState().instanceLogs.instance.at(-1)?.message, '******');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('PI controller configuration reaches the v6 native controller interfaces', () => {
  for (const version of [null, 'unknown', 'v5.16.1', 'v6.0.0-beta.4']) {
    assert.equal(controllers.supportsDeferredWin32Target(version), false);
  }
  assert.equal(controllers.supportsDeferredWin32Target('v6.0.0'), true);
  const linux = (screencap: string, wlr_socket_path?: string) => ({
    name: 'Linux',
    type: 'Linux' as const,
    linux: { screencap, input: 'Wlr', wlr_socket_path },
  });
  const socket = { wlrSocketPath: 'wayland-2' };
  for (const [method, bit] of [
    ['ExtImage', 2],
    ['Weston', 8],
  ] as const) {
    const item = linux(method);
    assert.equal(controllers.getLinuxDiscoveryNeeds(item).needWlrSocket, true);
    assert.equal(controllers.getLinuxDiscoveryNeeds(item).needGamescopeNode, false);
    const config = controllers.buildLinuxControllerConfig(item, socket);
    assert.ok(config.type === 'Linux');
    assert.equal(config.screencap_method, bit);
    assert.equal(config.wlr_socket_path, 'wayland-2');
    assert.equal(config.weston_socket_path, method === 'Weston' ? 'wayland-2' : undefined);
    assert.equal(controllers.getLinuxDeviceName(item, socket), 'wayland-2');
  }
  const fixedSocket = '/run/user/1000/wayland-1';
  for (const method of ['ExtImage', 'Weston']) {
    const fixed = linux(method, fixedSocket);
    assert.equal(controllers.getLinuxDiscoveryNeeds(fixed).needWlrSocket, false);
    for (const discovery of [{}, socket]) {
      const config = controllers.buildLinuxControllerConfig(fixed, discovery);
      assert.ok(config.type === 'Linux');
      assert.equal(config.wlr_socket_path, fixedSocket);
      assert.equal(config.weston_socket_path, method === 'Weston' ? fixedSocket : undefined);
      assert.equal(controllers.getLinuxDeviceName(fixed, discovery), 'wayland-1');
    }
  }
  const win = controllers.buildDesktopWindowControllerConfig({ name: 'Win32', type: 'Win32' }, 0);
  assert.ok(win?.type === 'Win32');
  assert.equal(win.handle, 0);
  const custom = controllers.buildCustomControllerConfig({
    type: 'Custom',
    name: 'Device',
    custom: { library: 'controllers/libdemo.so', config: { brightness: 1 } },
  });
  assert.ok(custom.type === 'Custom');
  assert.equal(custom.name, 'Device');
  assert.ok(!('library' in custom) && !('config' in custom));
});
