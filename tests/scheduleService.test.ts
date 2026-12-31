import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import * as taskErrors from '../src/utils/taskErrors.ts';

const source = readFileSync(new URL('../src/services/scheduleService.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
});

function fixture(storage = new Map<string, string>()) {
  const policy = { name: 'daily', enabled: true, weekdays: [1], times: ['12:00'] };
  const state = {
    instances: [{ id: 'a', name: 'test', isRunning: false, schedulePolicies: [policy] }],
    instanceStarting: {} as Record<string, number>,
    permissionRequests: [] as { id: string }[],
    restartingAsAdmin: false,
  };
  const waits: Array<() => void> = [];
  const polls = new Set<number>();
  const timers = new Map<number, () => void>();
  let poll: () => void;
  const calls: string[] = [];
  const modules = {
    '@/stores/appStore': { useAppStore: { getState: () => state } },
    '@/utils': { loggers: { task: { info() {}, warn() {}, error() {} } } },
    '@/utils/taskErrors': taskErrors,
  };
  const service = {} as typeof import('../src/services/scheduleService.ts');
  let now = new Date(2026, 0, 5, 11, 59, 53).getTime(); // Monday, local time
  runInNewContext(outputText, {
    exports: service,
    require: (id: keyof typeof modules) => modules[id],
    document: new EventTarget(),
    window: new EventTarget(),
    AbortController,
    localStorage: {
      getItem: (k: string) => storage.get(k),
      setItem: (k: string, v: string) => storage.set(k, v),
    },
    setTimeout: (callback: () => void, ms: number) => {
      timers.set(ms, callback);
      return ms;
    },
    clearTimeout: (id: number) => timers.delete(id),
    setInterval: (callback: () => void, ms: number) => {
      poll = callback;
      polls.add(ms);
      return ms;
    },
    clearInterval: (id: number) => polls.delete(id),
    Date: class extends Date {
      constructor(...args: [] | [number, number, number, number, number]) {
        if (args.length === 0) super(now);
        else super(...args);
      }
      static now() {
        return now;
      }
    },
  });
  const scheduler = service.scheduleService;
  scheduler.setTriggerCallback(async (_, name, time) => {
    calls.push(name + ' ' + time);
    return false;
  });
  return {
    scheduler,
    state,
    policy,
    calls,
    polls,
    waits,
    timers,
    poll: () => poll(),
    at(minute: number, seconds = 0) {
      now = new Date(2026, 0, 5, 12, minute, seconds).getTime();
    },
    wait: () => new Promise<void>((resolve) => waits.push(resolve)),
    async tick(minute: number) {
      now = new Date(2026, 0, 5, 12, minute).getTime();
      waits.shift()!();
      await setImmediate();
    },
  };
}

test('macOS uses one native wait and does not retry a failed launch on focus checks', async () => {
  const f = fixture();
  f.scheduler.start(f.wait);
  f.scheduler.start(f.wait);
  assert.equal(f.waits.length, 1);
  assert.equal(f.polls.size, 0);
  await f.tick(0);
  await f.scheduler.check();
  assert.deepEqual(f.calls, ['daily 12:00']);
  f.scheduler.stop();
  await f.tick(1);
  assert.equal(f.waits.length, 0);
});

test('only a permission-blocked slot can retry after a restart in the same minute', async () => {
  const storage = new Map<string, string>();
  const before = fixture(storage);
  before.at(0);
  before.state.instances.push({ ...before.state.instances[0], id: 'b' });
  before.scheduler.setTriggerCallback(async ({ id }) => {
    before.calls.push(id);
    if (id === 'a') before.state.permissionRequests.push({ id });
    return false;
  });
  await before.scheduler.check();
  await before.scheduler.check();
  assert.deepEqual(before.calls, ['a', 'b']);

  const after = fixture(storage);
  after.state.instances = before.state.instances;
  after.at(0, 45);
  after.scheduler.setTriggerCallback(async ({ id }) => {
    after.calls.push(id);
    return true;
  });
  await after.scheduler.check();
  await after.scheduler.check();
  assert.deepEqual(after.calls, ['a']);
});

test('an elevation prompt in progress does not start or consume scheduled work', async () => {
  const f = fixture();
  f.at(0);
  f.state.restartingAsAdmin = true;
  await f.scheduler.check();
  assert.deepEqual(f.calls, []);
  f.state.restartingAsAdmin = false;
  await f.scheduler.check();
  assert.deepEqual(f.calls, ['daily 12:00']);
});

test('only a host elevation rejection leaves the current slot available after WebUI restart or cancellation', async () => {
  for (const restart of [false, true]) {
    const storage = new Map<string, string>();
    const before = fixture(storage);
    before.state.instances.push({ ...before.state.instances[0], id: 'b' });
    before.at(0);
    before.scheduler.setTriggerCallback(async ({ id }) => {
      const code = id === 'a' ? 'TASKER_STOPPING' : 'ADMIN_RESTARTING';
      throw taskErrors.localizeTaskError(code, () => 'localized');
    });
    await before.scheduler.check();
    const after = restart ? fixture(storage) : before;
    after.state.instances = before.state.instances;
    after.at(0, 45);
    after.scheduler.setTriggerCallback(async ({ id }) => {
      after.calls.push(id);
      return true;
    });
    await after.scheduler.check();
    await after.scheduler.check();
    assert.deepEqual(after.calls, ['b']);
  }
});

test('declined slots are skipped when another instance requests a restart', async () => {
  const storage = new Map<string, string>();
  const before = fixture(storage);
  before.at(0);
  before.state.instances.push({ ...before.state.instances[0], id: 'b' });
  before.scheduler.setTriggerCallback(async ({ id }) => {
    before.state.permissionRequests.push({ id });
    return false;
  });
  await before.scheduler.check();
  before.state.permissionRequests.shift();
  before.scheduler.cancelPendingSlot('a');
  const after = fixture(storage);
  after.state.instances = before.state.instances;
  after.at(0, 40);
  after.scheduler.setTriggerCallback(async ({ id }) => {
    after.calls.push(id);
    return true;
  });
  await after.scheduler.check();
  assert.deepEqual(after.calls, ['b']);
});

test('a stale result after disarming cannot fire a replacement schedule', async () => {
  const f = fixture();
  f.scheduler.start(f.wait);
  f.scheduler.stop();
  f.scheduler.start(f.wait);
  await f.tick(0);
  assert.deepEqual(f.calls, []);
  f.policy.name = 'edited';
  await f.tick(0);
  assert.deepEqual(f.calls, ['edited 12:00']);
  f.scheduler.stop();
});

test('wake checks only the current minute and the current policy and queue state', async () => {
  for (const condition of ['late', 'disabled', 'weekday', 'busy', 'starting']) {
    const f = fixture();
    f.scheduler.start(f.wait);
    if (condition === 'disabled') f.policy.enabled = false;
    if (condition === 'weekday') f.policy.weekdays = [0];
    if (condition === 'busy') f.state.instances[0].isRunning = true;
    if (condition === 'starting') f.state.instanceStarting.a = 1;
    await f.tick(condition === 'late' ? 1 : 0);
    assert.deepEqual(f.calls, [], condition);
    f.scheduler.stop();
  }
});

test('the existing 30-second poll remains available without a native clock or on IPC error', async () => {
  for (const wait of [
    undefined,
    async () => {
      throw new Error('unavailable');
    },
  ]) {
    const f = fixture();
    f.scheduler.start(wait);
    await setImmediate();
    assert.deepEqual([...f.polls], [30000]);
    f.scheduler.stop();
    assert.equal(f.polls.size, 0);
  }
});

test('a policy disabled while an earlier instance starts is skipped in the same minute', async () => {
  const f = fixture();
  const b = { ...f.state.instances[0], id: 'b' };
  f.state.instances.push(b);
  f.scheduler.setTriggerCallback(async (instance) => {
    f.calls.push(instance.id);
    if (instance.id === 'a') await f.wait();
    return true;
  });
  f.at(0);
  const check = f.scheduler.check();
  f.state.instances = [
    f.state.instances[0],
    { ...b, schedulePolicies: [{ ...f.policy, enabled: false }] },
  ];
  f.waits.shift()!();
  await check;
  assert.deepEqual(f.calls, ['a']);
});

test('a launch spanning a minute does not swallow the next instance or replay an expired slot', async () => {
  for (const finishMinute of [1, 2]) {
    const f = fixture();
    f.state.instances.push({
      ...f.state.instances[0],
      id: 'b',
      schedulePolicies: [{ ...f.policy, times: ['12:01'] }],
    });
    let finish!: () => void;
    const started = new Promise<void>((resolve) => {
      finish = resolve;
    });
    f.scheduler.setTriggerCallback(async (instance) => {
      f.calls.push(instance.id);
      if (instance.id === 'a') await started;
      return true;
    });
    f.scheduler.start(f.wait);
    await f.tick(0);
    await f.tick(1);
    await f.scheduler.check();
    f.at(finishMinute, 5);
    finish();
    await setImmediate();
    assert.deepEqual(f.calls, finishMinute === 1 ? ['a', 'b'] : ['a']);
    f.scheduler.stop();
  }
});

test('failed IPC checks immediately and still skips instances already starting during polling', async () => {
  const f = fixture();
  let fail!: () => void;
  f.scheduler.start(
    () =>
      new Promise<void>((_, reject) => {
        fail = () => reject(new Error('IPC'));
      }),
  );
  f.at(0, 45);
  fail();
  await setImmediate();
  assert.deepEqual(f.calls, ['daily 12:00']);
  f.policy.times = ['12:01'];
  f.state.instanceStarting.a = 1;
  f.at(1);
  f.poll();
  assert.deepEqual(f.calls, ['daily 12:00']);
  f.scheduler.stop();
});

test('hung IPC falls back once and ignores a late reply', async () => {
  const f = fixture();
  f.scheduler.start(f.wait);
  f.at(0, 5);
  f.timers.get(12000)!();
  await setImmediate();
  assert.deepEqual(f.calls, ['daily 12:00']);
  assert.deepEqual([...f.polls], [30000]);
  await f.tick(1);
  assert.equal(f.waits.length, 0);
  assert.equal(f.timers.size, 0);
  f.scheduler.stop();
});

test('invalid weekday data does not break other schedules', async () => {
  const f = fixture();
  f.state.instances.unshift({
    ...f.state.instances[0],
    id: 'bad',
    schedulePolicies: [{ ...f.policy, weekdays: null as unknown as number[] }],
  });
  f.scheduler.start(f.wait);
  await f.tick(0);
  assert.deepEqual(f.calls, ['daily 12:00']);
  f.scheduler.stop();
});
