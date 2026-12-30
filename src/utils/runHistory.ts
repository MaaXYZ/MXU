import type { TFunction } from 'i18next';
import type { RunProgress } from '@/services/runHistoryService';

export function formatLogTime(date: Date, locale?: string) {
  return date.toLocaleTimeString(locale || undefined, {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function succeededCount(record: RunProgress) {
  return record.tasks.filter((task) => task.status === 'succeeded').length;
}

/** 运行用时，如 45秒 / 12分30秒 / 1小时05分 */
export function formatDuration(record: RunProgress, t: TFunction) {
  const totalSeconds = Math.max(
    0,
    Math.round((new Date(record.endedAt).getTime() - new Date(record.startedAt).getTime()) / 1000),
  );
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const sec = totalSeconds % 60;
  if (h > 0) return t('logs.history.durationHours', { h, m: String(m).padStart(2, '0') });
  if (m > 0) return t('logs.history.durationMinutes', { m, s: String(sec).padStart(2, '0') });
  return t('logs.history.durationSeconds', { s: sec });
}
