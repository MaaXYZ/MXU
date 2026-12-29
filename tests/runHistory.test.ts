import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { mockIPC } from '@tauri-apps/api/mocks';
import { createInstance } from 'i18next';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { initReactI18next } from 'react-i18next';
import { createServer, type ViteDevServer } from 'vite';
import { createStore } from 'zustand/vanilla';
import zhCN from '../src/i18n/locales/zh-CN';
import type { RunHistoryRecord } from '../src/services/runHistoryService';
import type { AppState } from '../src/stores/types';

let server: ViteDevServer;
let history: typeof import('../src/services/runHistoryService');
let RunHistoryDetail: typeof import('../src/components/RunHistoryView').RunHistoryDetail;

before(async () => {
  server = await createServer({
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
    appType: 'custom',
  });
  history = (await server.ssrLoadModule('/src/services/runHistoryService.ts')) as typeof history;
  ({ RunHistoryDetail } = await server.ssrLoadModule('/src/components/RunHistoryView.tsx'));
  await createInstance()
    .use(initReactI18next)
    .init({
      lng: 'zh-CN',
      resources: { 'zh-CN': { translation: zhCN } },
    });
});

after(async () => {
  await server?.close();
});

function renderDetail(record: RunHistoryRecord) {
  const html = renderToStaticMarkup(createElement(RunHistoryDetail, { record, onBack() {} }));
  return html.replace(/<[^>]+>/g, '');
}

test('history times each task from its callbacks regardless of the available logs', (t) => {
  const originalWindow = globalThis.window;
  Object.assign(globalThis, { window: Object.assign(new EventTarget(), { __TAURI__: {} }) });
  t.after(() => {
    globalThis.window = originalWindow;
  });
  const saved: RunHistoryRecord[] = [];
  mockIPC((command, args) => {
    if (command === 'save_run_history' && args && 'record' in args) {
      saved.push(structuredClone(args.record as RunHistoryRecord));
    }
  });
  const instance = { id: 'a', name: 'A', selectedTasks: [], isRunning: false };
  const store = createStore(
    () =>
      ({
        instances: [instance],
        maaTaskIdMapping: {},
        instanceTaskRunStatus: {},
        taskIdToName: {},
      }) as AppState,
  );
  history.initRunHistoryRecorder(store);
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1) });
  store.setState({ instances: [{ ...instance, isRunning: true }] });
  history.markRunTaskStarted('a', 1, 'First');
  t.mock.timers.tick(5000);
  history.captureRunLog('a', { id: '1', timestamp: new Date(), type: 'info', message: 'step' });
  t.mock.timers.tick(60000);
  history.markRunTaskFinished('a', 1, 'succeeded');
  history.markRunTaskStarted('a', 2, 'Second');
  t.mock.timers.tick(3000);
  history.markRunTaskFinished('a', 2, 'failed');
  history.markRunTaskStarted('a', 3, 'Third');
  history.flushRunHistory('a');
  t.mock.timers.tick(9000);
  history.markRunTaskFinished('a', 3, 'cancelled');
  store.setState({ instances: [instance] });

  assert.equal(saved.length, 2);
  assert.equal(saved[0].tasks[2].endedAt, undefined);
  assert.match(renderDetail(saved[0]), /Third$/);
  assert.equal(saved[1].result, 'stopped');
  assert.match(renderDetail(saved[1]), /First1分05秒Second3秒Third9秒$/);
});

test('old records and incomplete callbacks leave durations blank even with timestamped logs', () => {
  const startedAt = '2026-01-01T00:00:00Z';
  const endedAt = '2026-01-01T00:01:00Z';
  const text = renderDetail({
    id: 'old',
    startedAt,
    endedAt,
    result: 'failed',
    tasks: [
      { maaTaskId: 1, name: 'Old', status: 'succeeded' },
      { maaTaskId: 2, name: 'MissingEnd', status: 'failed', startedAt },
      { maaTaskId: 3, name: 'MissingStart', status: 'cancelled', endedAt },
      { maaTaskId: 4, name: 'Pending', status: 'pending' },
    ],
    logs: [
      { id: '0', timestamp: startedAt, type: 'info', message: 'init' },
      { id: '1', timestamp: startedAt, taskId: 1, type: 'info', message: 'start' },
      { id: '2', timestamp: endedAt, taskId: 1, type: 'info', message: 'finish' },
      { id: '3', timestamp: endedAt, type: 'info', message: 'done' },
    ],
  });
  assert.match(text, /准备OldMissingEndMissingStartPending其他$/);
});
