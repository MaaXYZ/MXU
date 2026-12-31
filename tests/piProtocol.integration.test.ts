import { test, before, after, beforeEach, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type ViteDevServer } from 'vite';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { defaultConfig, type SavedTask } from '../src/types/config.ts';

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

function mockThemeDocument(t: TestContext) {
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { documentElement: { classList: { toggle() {} }, style: { setProperty() {} } } },
  });
  t.after(() => Reflect.deleteProperty(globalThis, 'document'));
}

test('旧配置和最近关闭的实例移除连接覆盖项，保留原生设备与控制器', (t) => {
  mockThemeDocument(t);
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

const emptyConfig = {
  ...defaultConfig,
  settings: { ...defaultConfig.settings, theme: 'light' as const },
};

test('选项提醒按任务记录，覆盖未激活的分支，重启后只保留未读项', (t) => {
  mockThemeDocument(t);
  const app = store.useAppStore;
  const pi = project();
  pi.option.Parent.default_case = ['A'];
  app.getState().setProjectInterface(pi);
  app.getState().importConfig(emptyConfig);
  assert.deepEqual(Object.keys(app.getState().newTaskOptions), []);
  const save = () => store.captureConfigForDraft()!;
  const before = save();
  assert.deepEqual(before.knownTaskOptions?.Run, ['Parent', 'ChildA', 'ChildB']);

  // 同一个选项新挂到普通任务和前置任务的非默认分支。新增任务本身不重复提醒。
  const next = project();
  next.option.Parent.default_case = ['A'];
  next.option.Parent.cases[1].option.push('Nested');
  const updated = {
    ...next,
    task: [...next.task, { name: 'Fresh', entry: 'Fresh', option: ['Nested'] }],
    option: {
      ...next.option,
      Nested: { type: 'checkbox' as const, cases: [{ name: 'Loop', option: ['Parent'] }] },
    },
  };
  app.getState().setProjectInterface(updated);
  app.getState().importConfig(before);
  const prepare = pretasks.pretaskName(pi.pretask[0]);
  assert.deepEqual(
    { ...app.getState().newTaskOptions },
    { Run: ['Nested'], [prepare]: ['Nested'] },
  );
  app.getState().importConfig(save());
  assert.deepEqual(app.getState().newTaskOptions.Run, ['Nested']);
  app.getState().markTaskOptionsRead('Run');
  app.getState().importConfig(save());
  assert.deepEqual({ ...app.getState().newTaskOptions }, { [prepare]: ['Nested'] });

  // 删除待查看的子项、改变已有选项的默认值都不产生新增提醒。
  const after = save();
  app.getState().setProjectInterface(project());
  app.getState().importConfig(after);
  assert.deepEqual(Object.keys(app.getState().newTaskOptions), []);
});

test('旧配置按实际补齐的键提醒，保留空选择及其他实例已有的选项', (t) => {
  mockThemeDocument(t);
  const app = store.useAppStore;
  app.getState().setProjectInterface(project());
  const instance = (id: string, optionValues: SavedTask['optionValues']) => ({
    id,
    name: id,
    tasks: [{ id, taskName: 'Run', enabled: true, optionValues }],
  });
  const old = {
    ...emptyConfig,
    instances: [
      instance('first', { Parent: { type: 'checkbox', caseNames: ['A', 'B'] } }),
      instance('second', {
        Parent: { type: 'checkbox', caseNames: [] },
        ChildB: { type: 'input', values: { text: '' } },
      }),
    ],
  };
  app.getState().importConfig(old);
  assert.deepEqual(app.getState().newTaskOptions.Run, ['ChildA']);
  const snapshot = store.captureConfigForDraft()!;
  assert.deepEqual(snapshot.instances[0].tasks[0].optionValues.ChildA, {
    type: 'input',
    values: { count: '1' },
  });
  assert.deepEqual(
    snapshot.instances[1].tasks[0].optionValues,
    old.instances[1].tasks[0].optionValues,
  );
  app.getState().importConfig(snapshot);
  assert.deepEqual(app.getState().newTaskOptions.Run, ['ChildA']);
  app.getState().markTaskOptionsRead('Run');
  app.getState().importConfig(store.captureConfigForDraft()!);
  assert.deepEqual(Object.keys(app.getState().newTaskOptions), []);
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

test('任务转移按目标控制器和资源禁用不兼容项，且切换控制器不恢复勾选', () => {
  const pi = {
    ...project(),
    controller: [
      { name: 'Desktop', type: 'Win32' as const },
      { name: 'Phone', type: 'Adb' as const },
      { name: 'Tablet', type: 'Adb' as const },
    ],
    resource: [
      { name: 'Base', path: ['./resource'] },
      { name: 'Other', path: ['./other'] },
    ],
    task: [
      { name: 'Any', entry: 'Any' },
      { name: 'PhoneOnly', entry: 'Phone', controller: ['Phone'] },
      { name: 'OtherOnly', entry: 'Other', resource: ['Other'] },
      { name: 'Mobile', entry: 'Mobile', controller: ['Phone', 'Tablet'] },
    ],
  };
  const app = store.useAppStore;
  app.setState({ projectInterface: pi });
  const source = app.getState().createInstance('Source');
  const target = app.getState().createInstance('Target');
  app.getState().setSelectedController(source, 'Phone');
  app.getState().updateInstance(source, {
    selectedTasks: [
      { id: 'any', taskName: 'Any', enabled: true, optionValues: {} },
      { id: 'phone', taskName: 'PhoneOnly', enabled: true, optionValues: {} },
      { id: 'resource', taskName: 'OtherOnly', enabled: true, optionValues: {} },
    ],
  });
  app.getState().setSelectedController(target, 'Phone');
  app.getState().setSelectedResource(target, 'Base');
  const tasks = [
    { id: 'any', taskName: 'Any', enabled: true, optionValues: {} },
    { id: 'phone', taskName: 'PhoneOnly', enabled: true, optionValues: {} },
    { id: 'resource', taskName: 'OtherOnly', enabled: true, optionValues: {} },
  ];
  const targetTasks = () =>
    app.getState().instances.find((item) => item.id === target)!.selectedTasks;

  assert.equal(app.getState().copyTaskToInstance(source, 'phone', target), true);
  assert.equal(targetTasks().at(-1)?.enabled, true);
  assert.equal(app.getState().copyTaskToInstance(source, 'resource', target), true);
  assert.equal(targetTasks().at(-1)?.enabled, false);
  assert.equal(targetTasks().at(-1)?.enabledByController?.Phone, false);

  const beforeImport = targetTasks().length;
  assert.equal(
    app.getState().importTasksToInstance(
      target,
      tasks.map(({ id: _id, ...task }) => task),
      'Desktop',
    ),
    true,
  );
  const imported = targetTasks().slice(beforeImport);
  assert.equal(imported.length, tasks.length);
  const importedPhone = imported.find((task) => task.taskName === 'PhoneOnly');
  const importedResource = imported.find((task) => task.taskName === 'OtherOnly');
  assert.equal(importedPhone?.enabled, true);
  assert.equal(importedResource?.enabled, false);
  assert.equal(importedResource?.enabledByController?.Phone, false);
  assert.ok(importedResource);
  const resourceTask = () => targetTasks().find((task) => task.id === importedResource.id);

  app.getState().setSelectedResource(target, 'Other');
  assert.equal(resourceTask()?.enabled, false);
  app.getState().setSelectedResource(target, 'Base');
  assert.equal(resourceTask()?.enabled, false);
  app.getState().setSelectedResource(target, 'Other');
  assert.equal(resourceTask()?.enabled, false);
  app.getState().setSelectedController(target, 'Desktop');
  app.getState().setSelectedController(target, 'Phone');
  assert.equal(resourceTask()?.enabled, false);
  app.getState().setSelectedResource(target, 'Base');
  assert.equal(resourceTask()?.enabled, false);
});

test('不可用控制器和资源不覆盖其他控制器的勾选状态', () => {
  const pi = {
    ...project(),
    controller: [
      { name: 'Phone', type: 'Adb' as const },
      { name: 'Tablet', type: 'Adb' as const },
      { name: 'Desktop', type: 'Win32' as const },
    ],
    resource: [
      { name: 'Base', path: ['./resource'] },
      { name: 'Other', path: ['./other'] },
    ],
    task: [
      { name: 'Mobile', entry: 'Mobile', controller: ['Phone', 'Tablet'] },
      { name: 'PhoneOnly', entry: 'Phone', controller: ['Phone'] },
    ],
  };
  const app = store.useAppStore;
  app.setState({ projectInterface: pi });
  const instance = app.getState().createInstance('State');
  app.getState().setSelectedController(instance, 'Phone');
  app.getState().setSelectedResource(instance, 'Base');
  app.getState().updateInstance(instance, {
    selectedTasks: [
      { id: 'mobile', taskName: 'Mobile', enabled: true, optionValues: {} },
      { id: 'phone', taskName: 'PhoneOnly', enabled: true, optionValues: {} },
    ],
  });
  const task = (id: string) =>
    app
      .getState()
      .instances.find((item) => item.id === instance)
      ?.selectedTasks.find((item) => item.id === id);

  app.getState().setSelectedController(instance, 'Desktop');
  assert.equal(task('mobile')?.enabled, false);
  assert.equal(task('phone')?.enabled, false);

  app.getState().setSelectedResource(instance, 'Other');
  app.getState().setSelectedController(instance, 'Tablet');
  assert.equal(task('mobile')?.enabled, true);
  app.getState().setSelectedController(instance, 'Phone');
  assert.equal(task('phone')?.enabled, true);
  assert.equal(task('mobile')?.enabled, true);
});

test('copyTaskToInstance refuses copies after the source starts running', () => {
  const app = store.useAppStore;
  const pi = { ...project(), task: [{ name: 'Run', entry: 'Node' }] };
  app.setState({ projectInterface: pi });
  const source = app.getState().createInstance('Source');
  const target = app.getState().createInstance('Target');
  app.getState().updateInstance(target, { selectedTasks: [] });
  app.getState().updateInstance(source, {
    selectedTasks: [
      {
        id: 'copy-source-task',
        taskName: 'Run',
        enabled: true,
        optionValues: {},
      },
    ],
  });
  app.getState().updateInstance(source, { isRunning: true });
  assert.equal(app.getState().copyTaskToInstance(source, 'copy-source-task', target), false);
  assert.equal(
    app.getState().instances.find((item) => item.id === target)?.selectedTasks.length,
    0,
  );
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
