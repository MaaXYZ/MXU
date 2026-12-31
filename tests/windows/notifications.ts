/** 在隔离的便携目录运行真实 MXU 和 MaaFramework，仅向回环地址推送。见 README.md。 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  getMxuSpecialTask,
  MXU_PUSH_TASK_NAME,
  MXU_SLEEP_TASK_NAME,
} from '../../src/types/specialTasks.ts';
import { defaultDelivery } from '../../src/types/notification.ts';
import { saveNotificationSettings } from '../../src/utils/notificationSettings.ts';
import type { NotificationMessage } from '../../src/utils/notificationRequest.ts';

const [binary, framework] = process.argv.slice(2);
assert.ok(binary && framework, 'Expected paths to mxu.exe and maafw/');
const project = 'NotificationProbe';
const scratch = resolve('src-tauri/target');
mkdirSync(scratch, { recursive: true });
const root = mkdtempSync(join(scratch, 'mxu-notifications-'));
const executable = join(root, 'mxu-test.exe');
const controller = { name: 'Windows', type: 'Win32', win32: { deferred_binding: true } };
const write = (path: string, value: unknown) =>
  writeFileSync(join(root, path), JSON.stringify(value));

function prepare(apiPort: number, port: number) {
  copyFileSync(binary, executable);
  cpSync(framework, join(root, 'maafw'), { recursive: true });
  mkdirSync(join(root, 'config'));
  mkdirSync(join(root, 'resource/pipeline'), { recursive: true });
  write('resource/pipeline/test.json', {});
  write('interface.json', {
    interface_version: 2,
    name: project,
    version: '1.0.0',
    controller: [controller],
    resource: [{ name: 'Test', path: ['./resource'] }],
    task: [],
  });
  const channel = (id: string, enabled = true) => ({
    id,
    name: id,
    provider: 'webhook' as const,
    enabled,
    fields: { url: `http://127.0.0.1:${port}/${id}` },
  });
  const notifications = saveNotificationSettings(
    {
      enabled: true,
      delivery: {
        ...defaultDelivery,
        customTitle: true,
        title: '{project} · {instance} · {succeeded}/{total}',
        customContent: true,
        content: '{summary}\n{logs}',
      },
      channels: [
        channel('a'),
        channel('b'),
        channel('shared'),
        channel('empty'),
        channel('disabled', false),
      ],
      channelIdsByInstance: { a: ['a', 'shared', 'disabled'], b: ['b', 'shared'] },
    },
    project,
  );
  const push = (id: string) => ({
    id,
    taskName: MXU_PUSH_TASK_NAME,
    enabled: true,
    optionValues: {},
  });
  const wait = {
    id: 'wait',
    taskName: MXU_SLEEP_TASK_NAME,
    enabled: true,
    optionValues: { __MXU_SLEEP_OPTION__: { type: 'input', values: { sleep_time: '1' } } },
  };
  write(`config/mxu-${project}.json`, {
    version: '1.0',
    presetInitialized: true,
    instances: [
      {
        id: 'a',
        name: 'Alpha',
        tasks: [wait, push('first'), { ...wait, id: 'wait-2' }, push('last')],
      },
      { id: 'b', name: 'Beta', tasks: [push(MXU_PUSH_TASK_NAME)] },
    ].map((i) => ({ ...i, controllerName: controller.name, resourceName: 'Test' })),
    settings: {
      notifications,
      helpImproveSoftware: false,
      webServerEnabled: true,
      webServerPort: apiPort,
      allowLanAccess: false,
      singleInstance: false,
      onboardingCompleted: true,
      language: 'en-US',
      theme: 'light',
    },
  });
}

async function listen(server: ReturnType<typeof createServer>) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return address.port;
}

// 通过 WebUI 同一套接口启动第二个实例，等待资源回调，不依赖固定加载时长。
async function startBeta(url: string) {
  const post = async (path: string, body: unknown) => {
    const response = await fetch(`${url}/maa/instances/b/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    assert.ok(response.ok, await response.text());
  };
  await post('connect', {
    type: 'Win32Deferred',
    name: controller.name,
    screencap_method: 2,
    mouse_method: 1,
    keyboard_method: 1,
  });
  const socket = new WebSocket(url.replace('http:', 'ws:') + '/ws');
  try {
    await once(socket, 'open', { signal: AbortSignal.timeout(3000) });
    let loaded = false;
    socket.onmessage = ({ data }) => {
      const { type, payload } = JSON.parse(data);
      if (
        type === 'maa-callback' &&
        payload.instance_id === 'b' &&
        payload.message === 'Resource.Loading.Succeeded'
      )
        loaded = true;
    };
    await post('resource/load', { paths: [join(root, 'resource')] });
    await waitFor(() => loaded, 3000, 'Beta resource loaded');
  } finally {
    socket.close();
  }
  function task(name: string, params: object) {
    const { entry, taskDef } = getMxuSpecialTask(name)!;
    const base = taskDef.pipeline_override![entry] as Record<string, unknown>;
    return {
      entry,
      selected_task_id: name,
      pipeline_override: JSON.stringify({
        [entry]: { ...base, pre_delay: 0, post_delay: 0, custom_action_param: params },
      }),
    };
  }
  await post('tasks/start', {
    tasks: [
      // 让 WebUI 启动的任务在桌面状态同步前进入推送卡。
      task(MXU_SLEEP_TASK_NAME, { sleep_time: 0 }),
      // 旧式任务参数不能覆盖桌面端设置。
      task(MXU_PUSH_TASK_NAME, { title: 'injected', body: 'other profile' }),
    ],
  });
}

async function waitFor(condition: () => boolean, timeout: number, label: string) {
  const deadline = Date.now() + timeout;
  while (!condition()) {
    assert.ok(Date.now() < deadline, `Timeout waiting for ${label}`);
    await delay(50);
  }
}

const calls: { path: string; message: NotificationMessage }[] = [];
let held: ServerResponse | undefined;
const server = createServer(async (request, response) => {
  let body = '';
  for await (const chunk of request.setEncoding('utf8')) body += chunk;
  const message = JSON.parse(body);
  calls.push({ path: request.url!, message });
  // 保留 Alpha 的第一次回执，验证 Beta 能继续而 Alpha 不会提前执行下一项。
  if (request.url === '/a' && !held) held = response;
  else response.writeHead(204).end();
});

async function run() {
  const port = await listen(server);
  const probe = createServer();
  const apiPort = await listen(probe);
  probe.close();
  const url = `http://127.0.0.1:${apiPort}/api`;
  prepare(apiPort, port);
  const child = spawn(executable, ['--autostart', '--instance', 'Alpha', '--quit-after-run'], {
    cwd: root,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, WEBVIEW2_USER_DATA_FOLDER: join(root, 'webview-data') },
  });
  child.stdout.resume();
  child.stderr.resume();
  const done = once(child, 'close');
  try {
    await waitFor(() => !!held || child.exitCode !== null, 25000, 'Alpha push');
    assert.ok(held, 'Alpha never reached the webhook');
    const config = await (await fetch(url + '/config')).json();
    assert.equal(config.settings.notifications, undefined);
    const file = await fetch(url + '/local-file?path=config/mxu-' + project + '.json');
    assert.equal(file.status, 403);
    await startBeta(url);
    await waitFor(
      () => calls.filter((c) => c.message.instanceId === 'b').length === 2,
      5000,
      'Beta push',
    );
    assert.equal(calls.filter((c) => c.message.instanceId === 'a').length, 2);
    held.writeHead(204).end();
    await waitFor(() => child.exitCode !== null, 15000, 'queue completion');
    assert.equal(child.exitCode, 0);
    assert.deepEqual(calls.map((c) => c.path).sort(), [
      '/a',
      '/a',
      '/b',
      '/shared',
      '/shared',
      '/shared',
    ]);
    for (const { path, message } of calls) {
      assert.ok(path === '/shared' || path === '/' + message.instanceId);
      assert.equal(message.project, project);
      assert.equal(message.event, 'push');
      assert.ok(message.runId);
      const alpha = message.instanceId === 'a';
      const last = alpha && message.title.endsWith('2/2');
      assert.match(
        message.content,
        alpha ? (last ? /Alpha · 2\/2/ : /Alpha · 1\/1/) : /Beta · 1\/1/,
      );
      assert.doesNotMatch(message.content, alpha ? /Beta/ : /Alpha/);
      assert.match(message.content, /\[\d\d:\d\d:\d\d\] ✓ /);
      assert.doesNotMatch(message.content, /Push notification|MXU_PUSH|injected|other profile/);
    }
    assert.deepEqual([...new Set(calls.map((c) => c.message.title))].sort(), [
      'NotificationProbe · Alpha · 1/1',
      'NotificationProbe · Alpha · 2/2',
      'NotificationProbe · Beta · 1/1',
    ]);
    assert.equal(new Set(calls.map((c) => c.message.runId)).size, 2);
  } finally {
    if (child.exitCode === null) child.kill();
    await done;
  }
}

try {
  console.log('Notification fixture:', root);
  await run();
  assert.equal(resolve(dirname(root)), scratch);
  assert.ok(basename(root).startsWith('mxu-notifications-'));
  // 主进程退出后，WebView2 可能还在释放缓存文件。
  await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  console.log(
    'PASS: concurrent push delivery, isolated summaries, queue order and WebUI configuration',
  );
} finally {
  server.closeAllConnections();
  server.close();
}
