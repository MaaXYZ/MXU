import type { TFunction } from 'i18next';
import type { RunHistoryLog, RunProgress } from '@/services/runHistoryService';
import type { Instance } from '@/types/interface';
import { defaultDelivery, type DeliverySettings } from '@/types/notification';
import { formatNotificationTemplate, type NotificationMessage } from './notificationRequest';
import { redactLogText } from './logSecrets';
import { htmlToPlainText } from './richText';
import { formatDuration, formatLogTime, succeededCount } from './runHistory';

type Profile = Pick<Instance, 'id' | 'name'>;

export function notificationProjectName(name?: string) {
  return name?.trim() || 'MXU';
}

function notificationInstanceLabel(instance: Profile, instances: Profile[]) {
  const duplicate = instances.some(
    (item) => item.id !== instance.id && item.name === instance.name,
  );
  return duplicate ? `${instance.name} (${instance.id})` : instance.name;
}

const logMarks = { info: '›', success: '✓', warning: '⚠', error: '✗', agent: '·', focus: '◆' };
// 给短消息渠道的标题、实例名和统计行留出空间。按 UTF-8 字节截断，保留完整字符。
const MAX_LOG_BYTES = 1536;

function formatLog(entry: RunHistoryLog, excluded: string[]) {
  const text = entry.html ? htmlToPlainText(entry.html) : entry.message;
  const lines = text.split(/\r?\n/);
  // Agent 会把多行输出合并成一条日志，只移除其中的调试行。
  const visible =
    entry.type === 'agent' ? lines.filter((line) => !/^\s*\[(DEBUG|TRACE)\]/i.test(line)) : lines;
  const content = visible.join('\n    ').trim();
  if (!content || excluded.some((keyword) => content.includes(keyword))) return '';
  const time = formatLogTime(new Date(entry.timestamp));
  return `[${time}] ${logMarks[entry.type]} ${content}`;
}

/** 从最近的日志向前取，展示时恢复执行顺序。先脱敏再截断，避免截出部分凭据。 */
function recentLogs(progress: RunProgress, settings: DeliverySettings, t: TFunction) {
  const { logs } = progress;
  const cutoff = settings.logMinutes
    ? Date.parse(progress.endedAt) - settings.logMinutes * 60000
    : 0;
  const excluded = settings.filterLogs
    ? settings.excludeKeywords
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  const encoder = new TextEncoder();
  const buffer = new Uint8Array(MAX_LOG_BYTES);
  const lines: string[] = [];
  let remaining = MAX_LOG_BYTES;
  for (let i = logs.length - 1; i >= 0; i--) {
    const entry = logs[i];
    if (cutoff && Date.parse(entry.timestamp) < cutoff) continue;
    if (settings.filterLogs && !settings.logTypes.includes(entry.type)) continue;
    const line = formatLog(entry, excluded);
    if (!line) continue;
    const safe = redactLogText(line);
    const { read, written } = encoder.encodeInto(safe, buffer.subarray(0, remaining));
    if (read < safe.length || lines.length === settings.logLimit) {
      const omitted = lines.length > 0 || i > 0;
      if (!lines.length) lines.push(`${safe.slice(0, read)}…`);
      if (omitted) lines.push(t('notifications.earlierLogs'));
      break;
    }
    lines.push(safe);
    remaining = Math.max(0, remaining - written - 1);
  }
  return lines.reverse().join('\n');
}

export function buildPushMessage(
  request: Pick<NotificationMessage, 'event' | 'instanceId'>,
  instances: Profile[],
  projectName: string | undefined,
  progress: RunProgress | null,
  t: TFunction,
  settings: DeliverySettings = defaultDelivery,
): NotificationMessage | null {
  const instance = instances.find((item) => item.id === request.instanceId);
  if (!instance) return null;
  const project = notificationProjectName(projectName);
  const label = redactLogText(notificationInstanceLabel(instance, instances));
  const isTest = request.event === 'test';
  const logs = isTest
    ? t('notifications.testBody')
    : progress
      ? recentLogs(progress, settings, t)
      : '';
  const tasks = progress?.tasks ?? [];
  const succeeded = progress ? succeededCount(progress) : 0;
  const failed = tasks.filter((task) => task.status === 'failed');
  const failedTasks = failed.map((task) => task.name).join(', ');
  const duration = progress ? formatDuration(progress, t) : '';
  const total = tasks.length;
  const summary = total
    ? t('notifications.progress', { instance: label, succeeded, total, duration })
    : logs
      ? label
      : `${label} · ${t('logs.noLogs')}`;
  const overview = failedTasks
    ? `${summary}\n${t('notifications.failures', { names: failedTasks })}`
    : summary;
  const content = logs ? `${overview}\n\n${logs}` : overview;
  const title = t(isTest ? 'notifications.testTitle' : 'notifications.defaultTitle', { project });
  const values = {
    project,
    instance: label,
    profile: label,
    instanceId: instance.id,
    event: request.event,
    runId: progress?.id ?? '',
    task: tasks[total - 1]?.name ?? '',
    time: formatLogTime(progress ? new Date(progress.endedAt) : new Date()),
    duration,
    succeeded,
    total,
    failed: failed.length,
    failedTasks,
    summary,
    logs,
    title,
    content,
  };
  const render = (enabled: boolean, template: string, fallback: string) =>
    redactLogText((enabled && formatNotificationTemplate(template, values).trim()) || fallback);
  return {
    title: render(settings.customTitle, settings.title, title),
    content: render(settings.customContent, settings.content, content),
    instance: label,
    instanceId: instance.id,
    project,
    event: request.event,
    runId: values.runId,
  };
}
