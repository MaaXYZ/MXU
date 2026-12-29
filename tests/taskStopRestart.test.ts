import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';
import type { MaaCallbackHandler } from '../src/utils/maaCallbackRouting';

const instanceId = 'stop-restart-fixture';
const stopPath = `/api/maa/instances/${instanceId}/tasks/stop`;
const runPath = `/api/maa/instances/${instanceId}/tasks/run`;
const statePath = '/api/maa/state';
const originalWindow = globalThis.window;
const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
let server: ViteDevServer;
let stop: typeof import('../src/services/taskStopService').stopInstanceTasks;
let appendTaskIfRunning: typeof import('../src/services/taskStopService').appendTaskIfRunning;
let maaService: typeof import('../src/services/maaService').maaService;
let store: typeof import('../src/stores/appStore').useAppStore;

before(async () => {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => null },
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
  ({ useAppStore: store } = await server.ssrLoadModule('/src/stores/appStore.ts'));
  ({ maaService } = await server.ssrLoadModule('/src/services/maaService.ts'));
  ({ stopInstanceTasks: stop, appendTaskIfRunning } = await server.ssrLoadModule(
    '/src/services/taskStopService.ts',
  ));
});

after(async () => {
  await server?.close();
  globalThis.window = originalWindow;
  if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
  else Reflect.deleteProperty(globalThis, 'localStorage');
});

function markRunning() {
  store.setState({
    instances: [{ id: instanceId, name: 'Fixture', isRunning: true, selectedTasks: [] }],
    instanceTaskStatus: { [instanceId]: 'Running' },
  });
}

function stateResponse(isRunning: boolean) {
  return Response.json({
    instances: { [instanceId]: { connected: true, resource_loaded: true, is_running: isRunning } },
  });
}

function appendDelay(id = store.getState().addMxuSpecialTask(instanceId, '__MXU_SLEEP__')) {
  return appendTaskIfRunning(instanceId, 'MXU_SLEEP', id, 'Delay');
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

test('appending requires a live queue and a task still in the list', async (t) => {
  markRunning();
  const id = store.getState().addMxuSpecialTask(instanceId, '__MXU_SLEEP__');
  const posted: string[] = [];
  let running: boolean | null = false;
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (url === runPath) {
      posted.push(JSON.parse(String(init?.body))[0].selected_task_id);
      return Response.json({ taskIds: [123] });
    }
    assert.equal(url, statePath);
    return running === null ? new Response('offline', { status: 503 }) : stateResponse(running);
  });
  await appendDelay(id);
  running = null;
  await appendDelay(id);
  assert.deepEqual(posted, []);
  running = true;
  await appendDelay(id);
  assert.deepEqual(posted, [id]);
  assert.equal(store.getState().getTaskName(123), 'Delay');

  const pending = appendDelay(id);
  store.getState().removeTaskFromInstance(instanceId, id);
  await pending;
  assert.deepEqual(posted, [id]);
});

test('appends are posted in click order even when the first state check is slow', async (t) => {
  markRunning();
  const first = deferred<boolean>();
  const checks = t.mock.method(maaService, 'isRunning', async () => true);
  checks.mock.mockImplementationOnce(() => first.promise);
  const posts = t.mock.method(maaService, 'runTask', async () => 1);
  const a = appendDelay();
  const b = appendDelay();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(checks.mock.callCount(), 1);
  first.resolve(true);
  await Promise.all([a, b]);
  assert.deepEqual(
    posts.mock.calls.map((call) => call.arguments[3]),
    store.getState().instances[0].selectedTasks.map((task) => task.id),
  );
});

for (const first of [false, null] as const) {
  test(`the first running check returns ${first} while another append is queued`, async (t) => {
    markRunning();
    const checks = t.mock.method(maaService, 'isRunning', async () => true);
    checks.mock.mockImplementationOnce(async () => first);
    const posts = t.mock.method(maaService, 'runTask', async () => 1);

    await Promise.all([appendDelay(), appendDelay()]);
    const tasks = store.getState().instances[0].selectedTasks;
    assert.equal(tasks.length, 2);
    assert.equal(posts.mock.callCount(), first === false ? 0 : 1);
    assert.equal(checks.mock.callCount(), first === false ? 1 : 2);
    if (first === null) assert.equal(posts.mock.calls[0].arguments[3], tasks[1].id);
  });
}

test('a late idle response cannot cancel appends in a replacement queue', async (t) => {
  markRunning();
  const old = deferred<boolean>();
  const fresh = deferred<boolean>();
  const checks = t.mock.method(maaService, 'isRunning', () => fresh.promise);
  checks.mock.mockImplementationOnce(() => old.promise);
  const posts = t.mock.method(maaService, 'runTask', async () => 1);
  const pending = appendDelay();
  await new Promise((resolve) => setImmediate(resolve));

  store.getState().updateInstance(instanceId, { isRunning: false });
  store.getState().updateInstance(instanceId, { isRunning: true });
  const next = appendDelay();
  old.resolve(false);
  await pending;
  fresh.resolve(true);
  await next;

  assert.equal(posts.mock.callCount(), 1);
  assert.equal(posts.mock.calls[0].arguments[3], store.getState().instances[0].selectedTasks[1].id);
});

test('a timed-out state check does not block the next append or submit late', async (t) => {
  markRunning();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const slow = deferred<boolean>();
  const checks = t.mock.method(maaService, 'isRunning', async () => true);
  checks.mock.mockImplementationOnce(() => slow.promise);
  const posts = t.mock.method(maaService, 'runTask', async () => 1);
  const a = appendDelay();
  const b = appendDelay();
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(5000);
  await Promise.all([a, b]);
  slow.resolve(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(posts.mock.callCount(), 1);
  assert.equal(posts.mock.calls[0].arguments[3], store.getState().instances[0].selectedTasks[1].id);
});

for (const stage of ['state check', 'log registration', 'remote idle'] as const) {
  test(
    `a pending append at ${stage} cannot reach a restarted queue`,
    { timeout: 4000 },
    async (t) => {
      markRunning();
      const started = deferred();
      const resume = deferred();
      const pause = async () => {
        started.resolve();
        await resume.promise;
      };
      if (stage === 'log registration') t.mock.method(maaService, 'registerLogSecrets', pause);
      let stopped = false;
      let posts = 0;
      t.mock.method(globalThis, 'fetch', async (url: string) => {
        if (url === stopPath) {
          stopped = true;
          return new Response(null, { status: 204 });
        }
        if (url === runPath) {
          posts++;
          return Response.json({ taskIds: [42] });
        }
        assert.equal(url, statePath);
        if (stopped) return stateResponse(false);
        if (stage !== 'log registration') await pause();
        return stateResponse(true);
      });
      const pending = appendDelay();
      await started.promise;
      if (stage === 'remote idle')
        store.getState().updateInstance(instanceId, { isRunning: false });
      else assert.equal(await stop(instanceId), true);
      store.getState().updateInstance(instanceId, { isRunning: true });
      resume.resolve();
      await pending;
      assert.equal(posts, 0);
    },
  );
}

test('appends stay local while Stop is waiting for the backend', async (t) => {
  markRunning();
  const acknowledge = deferred();
  const stops = t.mock.method(maaService, 'stopTask', () => acknowledge.promise);
  const status = t.mock.method(maaService, 'isRunning', async () => true);
  const posts = t.mock.method(maaService, 'runTask', async () => 1);
  const stopping = stop(instanceId);
  await appendDelay();
  assert.equal(stops.mock.callCount(), 1);
  assert.equal(status.mock.callCount(), 0);
  assert.equal(posts.mock.callCount(), 0);
  status.mock.mockImplementation(async () => false);
  acknowledge.resolve();
  assert.equal(await stopping, true);
});

test(
  'overlapping Stop calls send one request, wait for idle, then allow another Stop',
  { timeout: 4000 },
  async (t) => {
    markRunning();
    let posts = 0;
    let reads = 0;
    t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
      if (url === stopPath && init?.method === 'POST') {
        posts++;
        return new Response(null, { status: 204 });
      }
      assert.equal(url, statePath);
      return stateResponse(++reads === 1);
    });
    assert.deepEqual(await Promise.all([stop(instanceId), stop(instanceId)]), [true, true]);
    assert.equal(posts, 1);
    assert.equal(reads, 2);
    assert.equal(store.getState().instances[0].isRunning, false);

    markRunning();
    assert.equal(await stop(instanceId), true);
    assert.equal(posts, 2);
  },
);

test(
  "an acknowledged Stop cannot stop a second client's new queue between polls",
  { timeout: 4000 },
  async (t) => {
    markRunning();
    let run = 'A';
    const stopped: string[] = [];
    let clock = 0;
    t.mock.method(Date, 'now', () => clock);
    t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
      if (url === stopPath && init?.method === 'POST') {
        stopped.push(run);
        // A is now idle. A second client starts B before the first state query.
        run = run === 'A' ? 'B' : 'idle';
        return new Response(null, { status: 204 });
      }
      assert.equal(url, statePath);
      clock += 4000;
      return stateResponse(run !== 'idle');
    });
    const result = await stop(instanceId);
    assert.deepEqual(stopped, ['A']);
    assert.equal(run, 'B');
    assert.equal(result, false, 'the instance never confirmed idle to this client');
    assert.equal(store.getState().instances[0].isRunning, true);
  },
);

test(
  'an unreachable Web backend cannot confirm that Stop succeeded',
  { timeout: 4000 },
  async (t) => {
    markRunning();
    t.mock.method(globalThis, 'fetch', async () => new Response('offline', { status: 503 }));
    await assert.rejects(stop(instanceId), /503/);
    assert.equal(store.getState().instances[0].isRunning, true);
    assert.equal(store.getState().instanceTaskStatus[instanceId], 'Running');
  },
);

test(
  'an acknowledged Stop waits past an unreadable snapshot until idle is confirmed',
  { timeout: 4000 },
  async (t) => {
    markRunning();
    let reads = 0;
    t.mock.method(globalThis, 'fetch', async (url: string) => {
      if (url === stopPath) return new Response(null, { status: 204 });
      assert.equal(url, statePath);
      reads++;
      return reads === 1 ? new Response('offline', { status: 503 }) : stateResponse(false);
    });
    assert.equal(await stop(instanceId), true);
    assert.equal(reads, 2);
  },
);

test('terminal callbacks wake subscribed and late task waiters on both framework versions', async (t) => {
  const { startGlobalCallbackListener, waitForTaskResult } = await server.ssrLoadModule(
    '/src/components/connection/callbackCache.ts',
  );
  let receive!: MaaCallbackHandler;
  t.mock.method(maaService, 'onCallback', async (listener: typeof receive) => {
    receive = listener;
    return () => {};
  });
  await startGlobalCallbackListener();
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const events = [
    ['Tasker.Task.Succeeded', undefined, 'cancelled', 6000],
    ['Tasker.Task.Failed', undefined, 'cancelled', 6000],
    ['Tasker.Task.Succeeded', 'cancelled', 'succeeded', 3000],
    ['Tasker.Task.Succeeded', 'cancelled', 'cancelled'],
    ['Tasker.Task.Failed', 'cancelled', 'cancelled'],
    ['Tasker.Task.Cancelled', undefined, 'cancelled'],
    ['Tasker.Task.Succeeded', 'completed', 'succeeded'],
    ['Tasker.Task.Failed', 'recognition_timeout', 'failed'],
  ] as const;
  for (const [index, [message, reason, expected, status]] of events.entries()) {
    const details = { task_id: 100 + index, reason, status };
    const wait = () => waitForTaskResult(details.task_id, { timeoutMs: 1000 });
    const first = wait();
    const second = wait();
    receive('Tasker.Task.Starting', details);
    receive('Node.Action.Succeeded', details);
    receive(message, details);
    const late = wait();
    // A missing notification or cache entry must fail this test without hanging.
    t.mock.timers.tick(1000);
    assert.deepEqual(await Promise.all([first, second, late]), [expected, expected, expected]);
  }
});
