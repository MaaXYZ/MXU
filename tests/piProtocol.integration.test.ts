import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type ViteDevServer } from 'vite';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fillMissingOptionValues } from '../src/utils/optionValues.ts';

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
  const localized = maa.localizeControllerError('CONTROLLER_MAAFW_VERSION_REQUIRED: v6.1.0-beta.1');
  assert.ok(localized instanceof Error);
  assert.equal(
    localized.message,
    i18n.t('controller.frameworkVersionRequired', { version: 'v6.1.0-beta.1' }),
  );
});

test('Win32 按 PI 区分鼠标、键盘和截图方式，仅省略字段时使用默认值', () => {
  const build = (win32: import('../src/types/interface.ts').Win32Config) => {
    const config = controllers.buildDesktopWindowControllerConfig(
      { name: 'Desktop', type: 'Win32', win32 },
      42,
    );
    assert.ok(config?.type === 'Win32');
    return [config.mouse_method, config.keyboard_method, config.screencap_method];
  };
  assert.deepEqual(build({}), [1, 1, 2]);
  for (const [method, value] of Object.entries({
    Seize: 1,
    SendMessage: 2,
    PostMessage: 4,
    LegacyEvent: 8,
    SendMessageWithCursorPos: 32,
    PostMessageWithCursorPos: 64,
    SendMessageWithWindowPos: 128,
    PostMessageWithWindowPos: 256,
    Interception: 512,
  })) {
    assert.deepEqual(build({ mouse: method, keyboard: method }), [value, value, 2]);
  }
  assert.deepEqual(build({ mouse: 'AnchoredTouch', keyboard: 'PostMessage' }), [1024, 4, 2]);
  for (const [screencap, value] of Object.entries({
    GDI: 1,
    FramePool: 2,
    DXGI_DesktopDup: 4,
    DXGI_DesktopDup_Window: 8,
    PrintWindow: 16,
    ScreenDC: 32,
    Foreground: 40,
    Background: 18,
  })) {
    assert.deepEqual(build({ screencap }), [1, 1, value]);
  }
  for (const [field, value] of [
    ['keyboard', 'AnchoredTouch'],
    ['mouse', 'PostThreadMessage'],
    ['mouse', ''],
    ['keyboard', 'constructor'],
    ['screencap', 'Unknown'],
    ['screencap', ['GDI', 'FramePool']],
  ] as const) {
    assert.throws(
      () => build({ [field]: value }),
      (error) =>
        maa.controllerErrorMessage(error) ===
        i18n.t('controller.methodInvalid', { field: `win32.${field}` }),
    );
  }
});

test('Gamepad 只接受 PI 声明的单一截图方式', () => {
  const build = (screencap: string) =>
    controllers.buildDesktopWindowControllerConfig(
      { type: 'Gamepad', name: 'Pad', gamepad: { window_regex: 'Game', screencap } },
      42,
    );
  const config = build('PrintWindow');
  assert.ok(config?.type === 'Gamepad');
  assert.equal(config.screencap_method, 16);
  assert.throws(() => build('Background'), /PI_CONTROLLER_METHOD_INVALID: gamepad.screencap/);
});

test('旧配置和最近关闭的实例移除连接覆盖项，保留原生设备与控制器', (t) => {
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
  const snapshot = JSON.parse(JSON.stringify(store.captureConfigForDraft()));
  const phone = { adbDeviceName: 'Emulator', adbDeviceAddress: 'localhost:5555' };
  snapshot.instances[0].savedDevice = {
    ...phone,
    localConnection: { type: 'HarmonyOS', serial: 'target' },
  };
  snapshot.instances[1].savedDevice = {
    localConnection: { type: 'Win32ChildSession' },
    deferredWin32Target: true,
  };
  snapshot.recentlyClosed = [
    {
      ...snapshot.instances[1],
      id: 'closed',
      savedDevice: { windowName: 'Endfield', deferredWin32Target: true },
    },
  ];
  app.getState().importConfig(snapshot);
  const saved = store.captureConfigForDraft()!;
  assert.deepEqual(
    saved.instances.map((i) => [i.controllerName, i.savedDevice]),
    [
      ['Phone', phone],
      ['Desktop', undefined],
    ],
  );
  assert.deepEqual(saved.recentlyClosed?.[0].savedDevice, { windowName: 'Endfield' });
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
    assert.equal(controllers.getLinuxDiscoveryNeeds(fixed).needWlrSocket, method === 'Weston');
    for (const discovery of [{}, socket]) {
      const config = controllers.buildLinuxControllerConfig(fixed, discovery);
      assert.ok(config.type === 'Linux');
      const selected = 'wlrSocketPath' in discovery ? discovery.wlrSocketPath : undefined;
      assert.equal(config.wlr_socket_path, method === 'Weston' ? selected : fixedSocket);
      assert.equal(config.weston_socket_path, method === 'Weston' ? selected : undefined);
      assert.equal(
        controllers.getLinuxDeviceName(fixed, discovery),
        method === 'Weston' ? selected || 'Linux' : 'wayland-1',
      );
    }
  }
  const desktop = { name: 'Win32', type: 'Win32' as const };
  assert.equal(controllers.buildDesktopWindowControllerConfig(desktop, 0), null);
  const win = controllers.buildDesktopWindowControllerConfig(desktop, 42);
  assert.ok(win?.type === 'Win32');
  assert.equal(win.handle, 42);
  const custom = controllers.buildCustomControllerConfig({
    type: 'Custom',
    name: 'Device',
    custom: { library: 'controllers/libdemo.so', config: { brightness: 1 } },
  });
  assert.ok(custom.type === 'Custom');
  assert.equal(custom.name, 'Device');
  assert.ok(!('library' in custom) && !('config' in custom));
});

test('PI v2.13 only allows deferred binding for an explicit, unfiltered Win32 declaration', () => {
  const desktop = { name: 'desktop', type: 'Win32' as const, win32: { deferred_binding: true } };
  assert.ok(controllers.connectsWithoutTarget(desktop));
  assert.equal(controllers.buildProjectConnection(desktop)?.config.type, 'Win32Deferred');
  for (const key of ['class_regex', 'window_regex']) {
    assert.throws(
      () =>
        controllers.buildProjectConnection({ ...desktop, win32: { ...desktop.win32, [key]: '' } }),
      /deferred_binding/,
    );
  }
  assert.equal(controllers.buildProjectConnection({ name: 'desktop', type: 'Win32' }), null);
  assert.equal(
    controllers.buildProjectConnection({ name: 'desktop', type: 'Win32ChildSession' })?.config.type,
    'Win32ChildSession',
  );
  assert.equal(controllers.requiresUnlockedWorkstation('Win32ChildSession'), false);
  const mac = controllers.buildDesktopWindowControllerConfig(
    { name: 'mac', type: 'MacOS', macos: { input: 'Gesture' } },
    1,
  );
  assert.ok(mac?.type === 'MacOS' && mac.input_method === 4);
});

test('HDC matches both fields and Browser uses the declared connection on reconnect', () => {
  const device = { name: 'phone', hdc_path: '/bin/hdc', hdc_serial: '123' };
  const phone = controllers.buildProjectConnection({ name: 'system', type: 'HarmonyOS' }, device);
  assert.equal(controllers.matchControllerTarget([device]), device);
  assert.deepEqual(phone?.saved, {
    harmonyos: { hdc_path: device.hdc_path, hdc_serial: device.hdc_serial },
  });
  for (const changed of [{ hdc_path: 'other' }, { hdc_serial: '456' }]) {
    assert.equal(
      controllers.matchControllerTarget([{ ...device, ...changed }], phone?.saved),
      undefined,
    );
  }
  const page = { title: 'Test', url: 'https://example.org', target_id: 'tab' };
  const item = { type: 'Browser' as const, name: 'Web' };
  const attach = controllers.buildProjectConnection(item, page, { executable: 'other' });
  assert.equal(controllers.matchControllerTarget([page]), undefined);
  assert.equal(controllers.matchControllerTarget([page], attach?.saved), page);
  assert.ok(attach?.config.type === 'Browser' && !('executable' in attach.config));
  assert.equal(
    controllers.matchControllerTarget([{ ...page, target_id: 'new' }], attach.saved),
    undefined,
  );
  const endpoint = controllers.buildProjectConnection(
    { ...item, browser: { connection: 'Endpoint', endpoint: 'http://localhost:9222' } },
    page,
    { endpoint: 'http://other' },
  );
  assert.equal(endpoint?.saved?.browser?.endpoint, 'http://localhost:9222');
  const launch = controllers.buildProjectConnection(
    { ...item, browser: { connection: 'Launch', url: page.url } },
    page,
    { executable: 'chrome' },
  );
  assert.ok(
    launch?.config.type === 'Browser' &&
      launch.config.target_id === '' &&
      launch.config.executable === 'chrome',
  );
});

test('HarmonyOS uses Android single keys and browser and child desktop use Windows keys', () => {
  const generate = (type: 'Browser' | 'Win32ChildSession' | 'HarmonyOS', combo: string) => {
    const pi = {
      ...project(),
      controller: [{ name: 'Desktop', type }],
      option: {
        Parent: {
          type: 'hotkey' as const,
          hotkeys: [{ name: 'combo', default: combo }],
          pipeline_override: { Node: { key: '{combo}' } },
        },
      },
    };
    const optionValues = helpers.initializeAllOptionValues(['Parent'], pi.option);
    const task = { id: 't', taskName: 'Run', enabled: true, expanded: true, optionValues };
    return JSON.parse(pipeline.generateTaskPipelineOverride(task, pi, 'Desktop', 'Base'))[0].Node
      .key;
  };
  assert.equal(generate('HarmonyOS', 'A'), 29);
  assert.throws(() => generate('HarmonyOS', 'Ctrl+A'), /HarmonyOS|鸿蒙|鴻蒙/);
  assert.equal(generate('Win32ChildSession', 'A'), 65);
  assert.equal(generate('Browser', 'A'), 65);
});

test('PI reports v2.13.0 and passes the declaration without local target data to agents', async () => {
  const { buildPiEnvVars } = await server.ssrLoadModule('/src/utils/piEnv.ts');
  for (const type of ['HarmonyOS', 'Win32ChildSession', 'Browser'] as const) {
    const controller = { name: 'PI', type };
    const projectInterface = { ...project(), controller: [controller] };
    const env = buildPiEnvVars({
      projectInterface,
      controllerName: controller.name,
      language: 'zh-CN',
      maaVersion: 'v6.1.0-rc.1',
    });
    assert.equal(env.PI_INTERFACE_VERSION, 'v2.13.0');
    assert.deepEqual(JSON.parse(env.PI_CONTROLLER), controller);
  }
});

test('checkbox 多选嵌套子项缺失时，补齐前后 override 一致且按定义顺序', () => {
  const pi = project();
  const optionValues: Record<string, import('../src/types/interface.ts').OptionValue> = {
    Parent: { type: 'checkbox', caseNames: ['B', 'A'] },
  };
  const task = { id: 't', taskName: 'Run', enabled: true, expanded: true, optionValues };
  const generate = () =>
    JSON.parse(pipeline.generateTaskPipelineOverride(task, pi, 'Desktop', 'Base'));
  const expected = [{ Node: { order: 'A' } }, { Node: { count: 1 } }, { Node: { order: 'B' } }];

  // 配置缺失 ChildA/ChildB 时，override 仍按默认值生成
  assert.deepEqual(generate(), expected);

  fillMissingOptionValues(['Parent'], pi.option, optionValues, () => {});
  assert.deepEqual(optionValues.ChildA, { type: 'input', values: { count: '1' } });
  assert.deepEqual(optionValues.ChildB, { type: 'input', values: { text: 'hidden' } });
  assert.deepEqual(generate(), expected);
});

test('setTaskOptionValue：勾选 checkbox case 时补齐子项默认值并写入 store', () => {
  const pi = project();
  const app = store.useAppStore;
  app.setState({ projectInterface: pi });
  const instanceId = app.getState().createInstance();
  const task = app.getState().addTaskToInstance(instanceId, pi.task[0])!;

  // 模拟旧配置：只有 Parent 勾选了 A，ChildA 缺失
  app.setState((state) => ({
    instances: state.instances.map((inst) =>
      inst.id !== instanceId
        ? inst
        : {
            ...inst,
            selectedTasks: inst.selectedTasks.map((t) =>
              t.id !== task.id
                ? t
                : {
                    ...t,
                    optionValues: { Parent: { type: 'checkbox', caseNames: ['A'] } },
                  },
            ),
          },
    ),
  }));

  app.getState().setTaskOptionValue(instanceId, task.id, 'Parent', {
    type: 'checkbox',
    caseNames: ['A', 'B'],
  });

  const stored = app
    .getState()
    .instances.find((inst) => inst.id === instanceId)!
    .selectedTasks.find((t) => t.id === task.id)!;
  assert.deepEqual(stored.optionValues.Parent, { type: 'checkbox', caseNames: ['A', 'B'] });
  assert.deepEqual(stored.optionValues.ChildA, { type: 'input', values: { count: '1' } });
  assert.deepEqual(stored.optionValues.ChildB, { type: 'input', values: { text: 'hidden' } });
});

const extendedProject = () => {
  const base = project();
  return {
    ...base,
    global_option: ['GlobalCheck'],
    setting: [
      {
        name: 'General',
        option: ['SettingInput', 'GlobalCheck', 'MissingSettingOption'],
      },
    ],
    controller: [{ name: 'Desktop', type: 'Win32' as const, option: ['CtrlOpt'] }],
    resource: [{ name: 'Base', path: ['./resource'], option: ['ResOpt'] }],
    task: [{ name: 'Run', entry: 'Node', option: ['Parent', 'TaskInput'] }],
    option: {
      ...base.option,
      Parent: {
        type: 'checkbox' as const,
        default_case: ['A', 'B'],
        cases: [
          { name: 'A', option: ['ChildA'], pipeline_override: { Node: { order: 'A' } } },
          { name: 'B', option: ['ChildB'], pipeline_override: { Node: { order: 'B' } } },
        ],
      },
      TaskInput: {
        type: 'input' as const,
        inputs: [
          { name: 'host', default: 'localhost' },
          { name: 'port', default: '8080' },
        ],
      },
      GlobalCheck: {
        type: 'checkbox' as const,
        default_case: ['G1'],
        cases: [{ name: 'G1', option: ['GlobalChild'] }, { name: 'G2' }],
      },
      GlobalChild: {
        type: 'input' as const,
        inputs: [
          { name: 'x', default: '1' },
          { name: 'y', default: '2' },
        ],
      },
      SettingInput: {
        type: 'input' as const,
        inputs: [
          { name: 'host', default: 'default-host' },
          { name: 'port', default: '9000' },
        ],
      },
      CtrlOpt: {
        type: 'switch' as const,
        cases: [{ name: 'Yes' }, { name: 'No' }] as const,
        default_case: 'Yes',
      },
      ResOpt: {
        type: 'select' as const,
        cases: [{ name: 'R1' }, { name: 'R2' }],
        default_case: 'R2',
      },
    },
  };
};

test('prepareInstanceForRun：物化全局/setting、普通任务、controller/resource 与特殊任务配置，且幂等', () => {
  const pi = extendedProject();
  const app = store.useAppStore;
  app.setState({ projectInterface: pi });
  const instanceId = app.getState().createInstance();
  const runTask = app.getState().addTaskToInstance(instanceId, pi.task[0])!;
  const sleepTaskId = app.getState().addMxuSpecialTask(instanceId, '__MXU_SLEEP__');

  // 模拟旧配置：字段/键缺失、全局选项只存在于 setting、显式 false、特殊任务无默认字段
  app.setState((state) => ({
    globalOptionValues: {
      GlobalCheck: { type: 'checkbox', caseNames: ['G1'] },
      SettingInput: { type: 'input', values: { host: 'kept-host' } },
    },
    instances: state.instances.map((inst) =>
      inst.id !== instanceId
        ? inst
        : {
            ...inst,
            selectedTasks: inst.selectedTasks.map((t) => {
              if (t.id === runTask.id) {
                return {
                  ...t,
                  optionValues: {
                    Parent: { type: 'checkbox', caseNames: ['A'] },
                    TaskInput: { type: 'input', values: { host: 'kept' } },
                    CtrlOpt: { type: 'switch', value: false },
                  },
                };
              }
              if (t.id === sleepTaskId) {
                return {
                  ...t,
                  optionValues: {
                    __MXU_SLEEP_OPTION__: { type: 'input', values: {} },
                  },
                };
              }
              return t;
            }),
          },
    ),
  }));

  const prepared = app.getState().prepareInstanceForRun(instanceId);
  assert.ok(prepared);
  assert.equal(
    prepared,
    app.getState().instances.find((inst) => inst.id === instanceId),
  );

  // 全局作用域：global_option + setting[].option，checkbox 子项与 input 字段补齐
  const globalValues = app.getState().globalOptionValues;
  assert.deepEqual(globalValues.GlobalCheck, { type: 'checkbox', caseNames: ['G1'] });
  assert.deepEqual(globalValues.GlobalChild, { type: 'input', values: { x: '1', y: '2' } });
  assert.deepEqual(globalValues.SettingInput, {
    type: 'input',
    values: { host: 'kept-host', port: '9000' },
  });

  const run = prepared.selectedTasks.find((t) => t.id === runTask.id)!;
  assert.deepEqual(run.optionValues, {
    Parent: { type: 'checkbox', caseNames: ['A'] },
    TaskInput: { type: 'input', values: { host: 'kept', port: '8080' } },
    CtrlOpt: { type: 'switch', value: false },
    ResOpt: { type: 'select', caseName: 'R2' },
    ChildA: { type: 'input', values: { count: '1' } },
  });
  assert.equal('ChildB' in run.optionValues, false);

  const sleepTask = prepared.selectedTasks.find((t) => t.id === sleepTaskId)!;
  assert.deepEqual(sleepTask.optionValues, {
    __MXU_SLEEP_OPTION__: { type: 'input', values: { sleep_time: '5' } },
  });

  // 幂等：无变化时不写回 store，保持原对象引用
  const instancesRef = app.getState().instances;
  const globalRef = app.getState().globalOptionValues;
  const preparedAgain = app.getState().prepareInstanceForRun(instanceId);
  assert.equal(preparedAgain, prepared);
  assert.equal(app.getState().instances, instancesRef);
  assert.equal(app.getState().globalOptionValues, globalRef);

  // 找不到实例返回 null，且不影响状态
  assert.equal(app.getState().prepareInstanceForRun('missing-instance'), null);
  assert.equal(app.getState().instances, instancesRef);
});

test('importConfig：MXU 特殊任务按 defs 规范化，setting 选项纳入全局初始化', (t) => {
  const pi = extendedProject();
  const app = store.useAppStore;
  app.setState({ projectInterface: pi });
  app.getState().createInstance();
  const snapshot = JSON.parse(JSON.stringify(store.captureConfigForDraft()!));
  snapshot.instances[0].tasks = [
    {
      id: 't-run',
      taskName: 'Run',
      enabled: true,
      optionValues: {
        Parent: { type: 'checkbox', caseNames: ['A'] },
        TaskInput: { type: 'input', values: { host: 'old' } },
        CtrlOpt: { type: 'switch', value: false },
      },
      expanded: true,
    },
    {
      id: 't-sleep',
      taskName: '__MXU_SLEEP__',
      enabled: true,
      optionValues: {
        __MXU_SLEEP_OPTION__: { type: 'input', values: { removed: 'x' } },
      },
      expanded: false,
    },
  ];
  snapshot.globalOptionValues = {
    GlobalCheck: { type: 'checkbox', caseNames: ['G1'] },
    SettingInput: { type: 'input', values: { host: 'saved-host' } },
  };

  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { documentElement: { classList: { toggle() {} }, style: { setProperty() {} } } },
  });
  t.after(() => Reflect.deleteProperty(globalThis, 'document'));

  app.getState().importConfig(snapshot);

  const restored = app.getState().instances[0];
  const run = restored.selectedTasks.find((task) => task.id === 't-run')!;
  assert.deepEqual(run.optionValues, {
    Parent: { type: 'checkbox', caseNames: ['A'] },
    TaskInput: { type: 'input', values: { host: 'old', port: '8080' } },
    CtrlOpt: { type: 'switch', value: false },
    ResOpt: { type: 'select', caseName: 'R2' },
    ChildA: { type: 'input', values: { count: '1' } },
  });

  const sleepTask = restored.selectedTasks.find((task) => task.id === 't-sleep')!;
  assert.deepEqual(sleepTask.optionValues, {
    __MXU_SLEEP_OPTION__: { type: 'input', values: { sleep_time: '5' } },
  });

  const globalValues = app.getState().globalOptionValues;
  assert.deepEqual(globalValues.GlobalCheck, { type: 'checkbox', caseNames: ['G1'] });
  assert.deepEqual(globalValues.GlobalChild, { type: 'input', values: { x: '1', y: '2' } });
  assert.deepEqual(globalValues.SettingInput, {
    type: 'input',
    values: { host: 'saved-host', port: '9000' },
  });
});
