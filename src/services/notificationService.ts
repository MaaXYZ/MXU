import { emit, listen } from '@tauri-apps/api/event';
import { fetch } from '@tauri-apps/plugin-http';
import i18n from '@/i18n';
import type { AppState } from '@/stores/types';
import type { NotificationChannel } from '@/types/notification';
import { loggers } from '@/utils/logger';
import { isTauri } from '@/utils/paths';
import { buildPushMessage } from '@/utils/notificationMessage';
import { channelLabel, matchingChannels } from '@/utils/notificationSettings';
import {
  buildNotificationRequest,
  notificationAccepted,
  type NotificationMessage,
} from '@/utils/notificationRequest';
import { getRunProgress, waitForRunLogs } from './runHistoryService';

const TIMEOUT_MS = 10000;

interface PushRequest {
  instanceId: string;
  taskId: number;
  requestId: number;
}

async function deliver(
  channel: NotificationChannel,
  message: NotificationMessage,
  signal: AbortSignal,
) {
  const request = buildNotificationRequest(channel, message);
  if (!request) return false;
  const response = await fetch(request.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...request.headers },
    body: typeof request.body === 'string' ? request.body : JSON.stringify(request.body),
    maxRedirections: 0,
    connectTimeout: TIMEOUT_MS,
    signal,
  });
  return notificationAccepted(channel.provider, response);
}

/** 测试和实际推送共用发送入口，失败信息不包含 URL、凭据或响应正文。 */
export async function sendNotification(channel: NotificationChannel, message: NotificationMessage) {
  if (!isTauri()) return false;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      deliver(channel, message, controller.signal),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => {
          controller.abort();
          resolve(false);
        }, TIMEOUT_MS);
      }),
    ]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function runPushTask(state: AppState, request: PushRequest) {
  const { instanceId, taskId } = request;
  const settings = state.notificationSettings;
  const channels = matchingChannels(settings, instanceId);
  // 显式关闭或未选中此实例属于跳过，不中断队列中的后续任务。
  if (!channels.length) {
    state.addLog(instanceId, {
      taskId,
      type: 'warning',
      message: i18n.t(settings.enabled ? 'notifications.noMatch' : 'notifications.disabled'),
    });
    return true;
  }
  if (!(await waitForRunLogs(instanceId))) return false;
  // WebUI 重开后可能先执行推送，桌面端尚未同步到恢复的标签。
  const restored = state.recentlyClosed.find((item) => item.id === instanceId);
  const message = buildPushMessage(
    { instanceId, event: 'push' },
    restored ? [...state.instances, restored] : state.instances,
    state.projectInterface?.name,
    getRunProgress(instanceId, taskId),
    i18n.t,
    settings.delivery,
  );
  if (!message) return false;
  const results = await Promise.all(channels.map((channel) => sendNotification(channel, message)));
  const failed = channels.filter((_, index) => !results[index]);
  state.addLog(instanceId, {
    runId: message.runId || null,
    taskId,
    type: failed.length ? 'error' : 'success',
    message: failed.length
      ? i18n.t('notifications.deliveryFailed', {
          channels: failed.map((c) => channelLabel(c, settings.channels, i18n.t)).join(', '),
        })
      : i18n.t('notifications.delivered', { count: channels.length }),
  });
  return !failed.length;
}

/** 只有桌面主窗口投递。由动作携带实例和请求 ID，并发执行时各自回执。 */
export function listenForPushTasks(getState: () => AppState) {
  if (!isTauri()) return;
  let disposed = false;
  const unsubscribe = listen<PushRequest>('mxu-push-requested', ({ payload }) => {
    if (disposed) return;
    void runPushTask(getState(), payload)
      .catch(() => false)
      .then((success) => emit(`mxu-push-result-${payload.requestId}`, success))
      .catch(() => loggers.task.warn('通知推送回执失败'));
  }).catch(() => loggers.task.warn('通知推送监听失败'));
  return () => {
    disposed = true;
    void unsubscribe.then((unlisten) => unlisten?.());
  };
}
