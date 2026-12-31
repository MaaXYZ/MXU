/**
 * 任务运行历史记录
 *
 * 桌面端在实例开始运行时开始记录，期间收集运行日志并按任务打标签，
 * 运行结束后整理成一条记录交给后端保存。WebUI 只读取和清空，不写入，避免多端重复记录。
 */

import { invoke } from '@tauri-apps/api/core';
import { isTauri } from '@/utils/paths';
import { apiDelete, apiGet } from '@/utils/backendApi';
import { loggers } from '@/utils/logger';
import { MXU_PUSH_ENTRY, MXU_PUSH_TASK_NAME } from '@/types/specialTasks';
import type { TaskCallbackResult } from '@/utils/maaCallbackRouting';
import type { AppState, CompletedTaskRun, LogEntry, LogType, TaskRunStatus } from '@/stores/types';
import { maaService } from './maaService';

const log = loggers.task;

export type RunHistoryResult = 'succeeded' | 'failed' | 'stopped';
export type RunHistoryTaskStatus = TaskCallbackResult | 'running' | 'pending';

export interface RunHistoryTask {
  maaTaskId: number;
  name: string;
  status: RunHistoryTaskStatus;
}

export interface RunHistoryLog {
  id: string;
  timestamp: string;
  type: LogType;
  message: string;
  html?: string;
  /** 产生这条日志时正在运行的任务；任务开始前或结束后的日志没有 */
  taskId?: number;
}

export interface RunHistoryRecord {
  id: string;
  startedAt: string;
  endedAt: string;
  result: RunHistoryResult;
  tasks: RunHistoryTask[];
  logs: RunHistoryLog[];
}

/** 某个实例的历史记录有更新时派发，detail 为 { instanceId } */
export const RUN_HISTORY_UPDATED_EVENT = 'mxu-run-history-updated';

/** 请求运行日志面板切回运行日志，detail 为 { instanceId } */
export const SHOW_RUN_LOGS_EVENT = 'mxu-show-run-logs';

const MAX_LOGS_PER_RUN = 3000;

interface ActiveRun {
  id: string;
  startedAt: Date;
  currentTaskId: number | null;
  pendingLogs: Set<Promise<void>>;
  pushTaskIds: Set<number>;
  taskNames: Map<number, string>;
  taskStatus: Map<number, 'running' | TaskCallbackResult>;
  logs: RunHistoryLog[];
  mapping: Record<number, string>;
  statuses: Record<string, TaskRunStatus>;
  stopRequested: boolean;
}

interface RecorderStore {
  getState: () => AppState;
  subscribe: (listener: (state: AppState, prevState: AppState) => void) => () => void;
}

interface PendingSave {
  run: ActiveRun;
  initialWrite: Promise<void>;
  saved: Promise<void>;
}

const activeRuns = new Map<string, ActiveRun>();
const pendingSaves = new Map<string, PendingSave[]>();
let recorderStore: RecorderStore | null = null;

function ensureRun(instanceId: string): ActiveRun | null {
  if (!recorderStore) return null;
  let run = activeRuns.get(instanceId);
  if (!run) {
    // WebUI 的首个回调可能早于桌面状态同步，不能再接收上一轮的任务映射。
    maaService.invalidatePendingStateReads();
    const startedAt = new Date();
    run = {
      id: `${startedAt.getTime()}-${Math.random().toString(36).slice(2, 8)}`,
      startedAt,
      currentTaskId: null,
      pendingLogs: new Set(),
      pushTaskIds: new Set(),
      taskNames: new Map(),
      taskStatus: new Map(),
      logs: [],
      mapping: {},
      statuses: {},
      stopRequested: false,
    };
    activeRuns.set(instanceId, run);
  }
  return run;
}

function toTaskStatus(status: TaskRunStatus | undefined): RunHistoryTaskStatus {
  return status && status !== 'idle' ? status : 'pending';
}

function buildRecord(
  instanceId: string,
  run: ActiveRun,
  state: AppState,
  finished: boolean,
): RunHistoryRecord {
  const selectedTasks =
    state.instances.find((instance) => instance.id === instanceId)?.selectedTasks ?? [];
  const maaTaskIds = new Set([...Object.keys(run.mapping).map(Number), ...run.taskStatus.keys()]);

  const tasks = [...maaTaskIds]
    .sort((a, b) => a - b)
    .map((maaTaskId): RunHistoryTask => {
      const selectedTaskId = run.mapping[maaTaskId];
      const callbackStatus = run.taskStatus.get(maaTaskId);
      const backendStatus = run.statuses[selectedTaskId];
      let status = callbackStatus ?? toTaskStatus(backendStatus);
      // 停止时后端会把未完成的任务都标成失败，没收到开始回调的任务实际是未执行
      if (run.stopRequested && !callbackStatus && status === 'failed') status = 'pending';
      // 停止时可能只收到开始回调，优先采用后端的最终结果。
      if (finished && status === 'running') {
        status =
          backendStatus === 'cancelled' || backendStatus === 'succeeded' ? backendStatus : 'failed';
      }
      const selectedTask = selectedTasks.find((task) => task.id === selectedTaskId);
      const name =
        run.taskNames.get(maaTaskId) ||
        state.taskIdToName[maaTaskId] ||
        selectedTask?.customName ||
        selectedTask?.taskName ||
        `#${maaTaskId}`;
      return { maaTaskId, name, status };
    });

  let result: RunHistoryResult;
  if (run.stopRequested || tasks.some((task) => task.status === 'cancelled')) {
    result = 'stopped';
  } else if (
    tasks.length > 0 &&
    // 提前写入（如电源操作前）时，正在运行的任务还没有结果，不算失败
    tasks.every((task) => task.status === 'succeeded' || (!finished && task.status === 'running'))
  ) {
    result = 'succeeded';
  } else {
    result = 'failed';
  }

  return {
    id: run.id,
    startedAt: run.startedAt.toISOString(),
    endedAt: new Date().toISOString(),
    result,
    tasks,
    logs: run.logs,
  };
}

async function saveRecord(instanceId: string, record: RunHistoryRecord, updateOnly = false) {
  try {
    await invoke('save_run_history', { instanceId, record, updateOnly });
    window.dispatchEvent(new CustomEvent(RUN_HISTORY_UPDATED_EVENT, { detail: { instanceId } }));
  } catch (err) {
    log.warn('保存运行历史失败:', err);
  }
}

/** 清空只等已有记录首次写入，退出时还要等异步日志补齐。 */
export function getPendingRunSave(instanceId: string, stage: 'initialWrite' | 'saved' = 'saved') {
  const queue = pendingSaves.get(instanceId);
  return queue?.[queue.length - 1]?.[stage];
}

/** 短队列可能在桌面端首次同步 isRunning 前就已结束，后端完成事件也要收尾。 */
export function finishRun(instanceId: string, state: AppState, completed?: CompletedTaskRun) {
  const run = activeRuns.get(instanceId);
  if (!run) return;
  activeRuns.delete(instanceId);
  // 首次刷新前就停止的队列也要保留没有收到回调的任务。
  if (completed) {
    run.mapping = completed.mappings;
    run.statuses = completed.statuses;
  }
  queueRunSave(instanceId, run, state, true);
}

function queueRunSave(instanceId: string, run: ActiveRun, state: AppState, finished: boolean) {
  // 固定任务状态和时间，异步日志仍按原运行 ID 补入。
  const record = buildRecord(instanceId, run, state, finished);
  const queue = pendingSaves.get(instanceId) ?? [];
  const previous = queue[queue.length - 1];
  const write = () => saveRecord(instanceId, record);
  // 按实例顺序立即写入已有进度，电脑操作和下一轮都不必等日志解析。
  const initialWrite = previous ? previous.initialWrite.then(write) : write();
  const pending = finished && run.pendingLogs.size > 0 ? drainRunLogs(run) : null;
  const saved = Promise.all([previous?.saved, initialWrite, pending]).then(() => {
    // 迟到日志只能补入原记录，不能重新插入已被 WebUI 清空或超出条数限制的记录。
    if (pending) return saveRecord(instanceId, record, true);
  });
  queue.push({ run, initialWrite, saved });
  pendingSaves.set(instanceId, queue);
  void saved.then(() => {
    queue.shift();
    if (!queue.length) pendingSaves.delete(instanceId);
  });
}

/** 启动记录器（仅桌面端），在实例 isRunning 变化时开始/结束一次运行记录 */
export function initRunHistoryRecorder(store: RecorderStore) {
  if (recorderStore || !isTauri()) return;
  recorderStore = store;

  store.subscribe((state, prevState) => {
    const instancesChanged = state.instances !== prevState.instances;
    const wasRunning = instancesChanged
      ? new Map(prevState.instances.map((instance) => [instance.id, instance.isRunning]))
      : null;

    if (wasRunning) {
      for (const instance of state.instances) {
        if (instance.isRunning && !wasRunning.get(instance.id)) ensureRun(instance.id);
      }
    }

    // 只取运行期间后端推来的新数据：刚开始运行时 store 里可能还是上一次运行的映射。
    // 后端每次运行会重置并完整给出映射，运行结束后可能被清空，所以非空时整体替换。
    for (const [instanceId, run] of activeRuns) {
      const mapping = state.maaTaskIdMapping[instanceId];
      if (
        mapping !== prevState.maaTaskIdMapping[instanceId] &&
        mapping &&
        Object.keys(mapping).length > 0
      ) {
        run.mapping = mapping;
      }
      const statuses = state.instanceTaskRunStatus[instanceId];
      if (
        statuses !== prevState.instanceTaskRunStatus[instanceId] &&
        statuses &&
        Object.keys(statuses).length > 0
      ) {
        run.statuses = statuses;
      }
    }

    if (wasRunning) {
      const runningNow = new Map(
        state.instances.map((instance) => [instance.id, instance.isRunning]),
      );
      // 只结束已移除或从运行转为空闲的实例，保留尚未同步到桌面端的 WebUI 队列。
      for (const [instanceId, running] of wasRunning) {
        if (!runningNow.has(instanceId) || (running && !runningNow.get(instanceId))) {
          finishRun(instanceId, state);
        }
      }
    }
  });
}

/** Focus 和 Agent 内容可能异步读取文件。在开始解析时确定归属。 */
export function getRunLogContext(instanceId: string, taskId?: number) {
  const run = activeRuns.get(instanceId);
  // Context::run_task 的子流水线有独立 ID，未登记的 ID 归入当前外层任务。
  const queued =
    taskId !== undefined && (run?.taskStatus.has(taskId) || run?.mapping[taskId] !== undefined);
  return { runId: run?.id ?? null, taskId: queued ? taskId : (run?.currentTaskId ?? taskId) };
}

/** 跟踪已经收到、仍在解析的日志，直到 addLog 写入完成。 */
export function trackRunLog(instanceId: string, pending: Promise<void>) {
  const logs = activeRuns.get(instanceId)?.pendingLogs;
  if (!logs) return;
  logs.add(pending);
  const remove = () => logs.delete(pending);
  void pending.then(remove, remove);
}

/** 只等已收到的日志，避免外部资源无响应时阻塞推送或历史记录。 */
async function drainRunLogs(run: ActiveRun) {
  if (!run.pendingLogs.size) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.allSettled(run.pendingLogs),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 1000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function waitForRunLogs(instanceId: string) {
  const run = activeRuns.get(instanceId);
  if (!run) return true;
  await drainRunLogs(run);
  return activeRuns.get(instanceId) === run && !run.stopRequested;
}

/** 由 addLog 调用：运行中的实例把日志记进本次运行 */
export function captureRunLog(instanceId: string, entry: LogEntry) {
  let run = activeRuns.get(instanceId);
  if (entry.runId !== undefined && entry.runId !== run?.id) {
    run = pendingSaves.get(instanceId)?.find((item) => item.run.id === entry.runId)?.run;
  }
  if (!run) return;
  const taskId = entry.taskId ?? (entry.runId === undefined ? run.currentTaskId : null);
  run.logs.push({
    id: entry.id,
    timestamp: entry.timestamp.toISOString(),
    type: entry.type,
    message: entry.message,
    ...(entry.html && { html: entry.html }),
    ...(taskId !== null && { taskId }),
  });
  if (run.logs.length > MAX_LOGS_PER_RUN) run.logs.splice(0, run.logs.length - MAX_LOGS_PER_RUN);
}

/** 任务开始回调：需在写入"开始任务"日志之前调用 */
export function markRunTaskStarted(
  instanceId: string,
  maaTaskId: number,
  name?: string,
  entry?: string,
) {
  // WebUI 启动的任务回调可以早于桌面端的状态同步，复用同一轮记录。
  const run = ensureRun(instanceId);
  if (!run) return;
  run.currentTaskId = maaTaskId;
  if (entry === MXU_PUSH_ENTRY) run.pushTaskIds.add(maaTaskId);
  run.taskStatus.set(maaTaskId, 'running');
  if (name) run.taskNames.set(maaTaskId, name);
}

/** 任务结束回调：需在写入"任务完成/失败"日志之后调用 */
export function markRunTaskFinished(
  instanceId: string,
  maaTaskId: number,
  result: TaskCallbackResult,
) {
  const run = activeRuns.get(instanceId);
  if (!run) return;
  run.taskStatus.set(maaTaskId, result);
  if (run.currentTaskId === maaTaskId) run.currentTaskId = null;
}

export function markRunStopRequested(instanceId: string) {
  const run = activeRuns.get(instanceId);
  if (run) run.stopRequested = true;
}

export type RunProgress = Pick<RunHistoryRecord, 'id' | 'startedAt' | 'endedAt' | 'tasks' | 'logs'>;

/** 仅在推送动作执行时读取，排除未结束的任务及推送卡自身的日志和回执。 */
export function getRunProgress(instanceId: string, taskId: number): RunProgress | null {
  const run = activeRuns.get(instanceId);
  if (!run || !recorderStore) return null;
  const state = recorderStore.getState();
  const { id, startedAt, endedAt, tasks, logs } = buildRecord(instanceId, run, state, false);
  const instance = state.instances.find((item) => item.id === instanceId);
  const pushIds = new Set(
    instance?.selectedTasks
      .filter((task) => task.taskName === MXU_PUSH_TASK_NAME)
      .map((task) => task.id),
  );
  const completed = tasks.filter(
    (task) =>
      task.maaTaskId !== taskId &&
      !run.pushTaskIds.has(task.maaTaskId) &&
      !pushIds.has(run.mapping[task.maaTaskId]) &&
      task.status !== 'running' &&
      task.status !== 'pending',
  );
  const ids = new Set(completed.map((task) => task.maaTaskId));
  return {
    id,
    startedAt,
    endedAt,
    tasks: completed,
    logs: logs.filter((entry) => entry.taskId === undefined || ids.has(entry.taskId)),
  };
}

/** 电源操作等进程可能马上结束的场景：先把当前进度写入，运行结束时会用同一 id 覆盖 */
export function flushRunHistory(instanceId: string) {
  const run = activeRuns.get(instanceId);
  if (!run || !recorderStore) return;
  queueRunSave(instanceId, run, recorderStore.getState(), false);
}

/** 读取实例的运行历史，最新的在前 */
export async function loadRunHistory(instanceId: string): Promise<RunHistoryRecord[]> {
  const records = isTauri()
    ? await invoke<RunHistoryRecord[]>('get_run_history', { instanceId })
    : await apiGet<RunHistoryRecord[]>(`/history/${encodeURIComponent(instanceId)}`);
  return [...(records ?? [])].reverse();
}

export async function clearRunHistory(instanceId: string): Promise<void> {
  if (isTauri()) {
    await getPendingRunSave(instanceId, 'initialWrite');
    await invoke('clear_run_history', { instanceId });
  } else {
    await apiDelete(`/history/${encodeURIComponent(instanceId)}`);
  }
  window.dispatchEvent(new CustomEvent(RUN_HISTORY_UPDATED_EVENT, { detail: { instanceId } }));
}
