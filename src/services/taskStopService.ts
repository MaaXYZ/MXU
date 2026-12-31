import { loggers } from '@/utils/logger';
import { isTauri } from '@/utils/paths';
import { useAppStore } from '@/stores/appStore';
import { getCurrentControllerAndResource } from '@/stores/helpers';
import { MXU_KILLPROC_ENTRY, MXU_POWER_ENTRY } from '@/types/specialTasks';
import { generateTaskPipelineOverride } from '@/utils/pipelineOverride';

import { maaService } from './maaService';
import { markRunStopRequested } from './runHistoryService';
import { cancelTaskQueueMonitor } from './taskMonitor';

const log = loggers.task;

const STOP_TIMEOUT_MS = 8000;
const STOP_POLL_INTERVAL_MS = 100;
const APPEND_STATE_TIMEOUT_MS = 3000;

const stopPromises = new Map<string, Promise<boolean>>();
const appendQueues = new Map<string, { tail: Promise<void>; unsubscribe: () => void }>();

function cancelAppends(instanceId: string) {
  appendQueues.get(instanceId)?.unsubscribe();
  appendQueues.delete(instanceId);
}

async function checkRunning(instanceId: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      maaService.isRunning(instanceId),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), APPEND_STATE_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function appendTaskIfRunning(
  instanceId: string,
  entry: string,
  taskId: string,
  displayName: string,
) {
  const getInstance = () => useAppStore.getState().instances.find((item) => item.id === instanceId);
  const instance = getInstance();
  if (!instance?.isRunning || stopPromises.has(instanceId)) return;

  // 新增时用户还没机会修改默认的关机或结束进程选项，只加入列表。
  if (entry === MXU_POWER_ENTRY || entry === MXU_KILLPROC_ENTRY) {
    return instance.selectedTasks.some((task) => task.id === taskId && task.enabled)
      ? 'deferred'
      : undefined;
  }

  // 每个实例按添加顺序提交。停止或收到其他客户端的空闲状态后，旧队列不能跨到下一次运行。
  const queue = appendQueues.get(instanceId) ?? {
    tail: Promise.resolve(),
    unsubscribe: useAppStore.subscribe(
      (state) => state.instances.find((item) => item.id === instanceId)?.isRunning,
      (running) => {
        if (!running) cancelAppends(instanceId);
      },
    ),
  };
  appendQueues.set(instanceId, queue);

  const currentTask = () => {
    if (appendQueues.get(instanceId) !== queue) return;
    return getInstance()?.selectedTasks.find((task) => task.id === taskId && task.enabled);
  };
  const pending = queue.tail
    .then(async () => {
      if (!currentTask()) return;
      const running = await checkRunning(instanceId);
      if (running === false && appendQueues.get(instanceId) === queue) cancelAppends(instanceId);
      if (running !== true) return;
      const task = currentTask();
      if (!task) return;

      const state = useAppStore.getState();
      const { controllerName, resourceName } = getCurrentControllerAndResource(state, instanceId);
      const override = generateTaskPipelineOverride(
        task,
        state.projectInterface,
        controllerName,
        resourceName,
        state.globalOptionValues,
      );
      const id = await maaService.runTask(
        instanceId,
        entry,
        override,
        taskId,
        () => !!currentTask(),
      );
      if (id !== undefined && appendQueues.get(instanceId) === queue) {
        state.registerTaskIdName(id, task.customName || displayName || task.taskName);
      }
    })
    .catch((error) => log.error('追加任务失败:', error));
  queue.tail = pending;
  await pending;
  if (queue.tail === pending && appendQueues.get(instanceId) === queue) cancelAppends(instanceId);
}

async function waitForTaskStop(instanceId: string) {
  const start = Date.now();

  while (Date.now() - start < STOP_TIMEOUT_MS) {
    const running = await maaService.isRunning(instanceId);
    if (running === false) {
      return true;
    }

    // Stop targets the instance. Reposting after another client restarts
    // would cancel its new queue if we missed the idle interval.
    await new Promise((resolve) => setTimeout(resolve, STOP_POLL_INTERVAL_MS));
  }

  return false;
}

function cleanupTaskState(instanceId: string) {
  const state = useAppStore.getState();
  state.updateInstance(instanceId, { isRunning: false });
  state.setInstanceTaskStatus(instanceId, null);
  state.setInstanceCurrentTaskId(instanceId, null);
  state.clearScheduleExecution(instanceId);
}

export async function stopInstanceTasks(instanceId: string): Promise<boolean> {
  const existing = stopPromises.get(instanceId);
  if (existing) {
    return existing;
  }

  cancelAppends(instanceId);
  const stopPromise = (async () => {
    log.info(`[task-stop#${instanceId}] 停止任务`);

    try {
      await maaService.stopTask(instanceId);
      // 停止请求被后端接受后才记为手动停止，避免停止失败但任务正常跑完时被误记
      markRunStopRequested(instanceId);
    } catch (error) {
      const stillRunning = await maaService.isRunning(instanceId).catch(() => null);
      if (stillRunning !== false) {
        throw error;
      }
      log.info(`[task-stop#${instanceId}] Tasker 已停止，跳过首次 stop 错误`);
    }

    const stopped = await waitForTaskStop(instanceId);
    if (!stopped) {
      log.warn(`[task-stop#${instanceId}] 等待任务停止超时，保留运行状态`);
      return false;
    }

    cancelTaskQueueMonitor(instanceId);

    // Backend idle already includes this run's Agent cleanup. A new stopAgent
    // RPC here could target the next run started by another client meanwhile.
    cleanupTaskState(instanceId);
    return true;
  })().finally(() => {
    stopPromises.delete(instanceId);
  });

  stopPromises.set(instanceId, stopPromise);
  return stopPromise;
}

export async function stopInstanceTasksAndExitApp(instanceId: string): Promise<boolean> {
  const stopped = await stopInstanceTasks(instanceId);
  if (!stopped) {
    return false;
  }

  if (!isTauri()) {
    return true;
  }

  log.info(`[task-stop#${instanceId}] 任务已停止，请求退出应用`);
  const { exit } = await import('@tauri-apps/plugin-process');
  await exit(0);
  return true;
}
