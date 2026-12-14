import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL('../src/services/scheduleService.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
});

function fixture() {
  const policy = { name: 'daily', enabled: true, weekdays: [1], times: ['12:00'] };
  const state = {
    instances: [{ id: 'a', name: 'test', isRunning: false, schedulePolicies: [policy] }],
    instanceStarting: {} as Record<string, number>,
  };
  const storage = new Map<string, string>();
  const waits: Array<() => void> = [];
  const polls = new Set<number>();
  const calls: string[] = [];
  const modules = {
    '@/stores/appStore': { useAppStore: { getState: () => state } },
    '@/utils': { loggers: { task: { info() {}, warn() {}, error() {} } } },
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
    setInterval: (_: unknown, ms: number) => {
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
