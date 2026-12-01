import type { LogEntry } from '@/stores/types';
import { DEFAULT_MAX_LOGS_PER_INSTANCE } from '@/types/config';

/** 旧版本保存在 localStorage 的运行日志，现已改为运行历史记录 */
const LEGACY_RUNTIME_LOG_STORAGE_KEY = 'mxu.runtime-logs.v1';

export function removeLegacyPersistedRuntimeLogs(): void {
  try {
    window.localStorage.removeItem(LEGACY_RUNTIME_LOG_STORAGE_KEY);
  } catch {
    // 尽力清理即可
  }
}

function normalizeLimit(limit: number): number {
  if (!Number.isFinite(limit)) return DEFAULT_MAX_LOGS_PER_INSTANCE;
  return Math.min(10000, Math.max(100, Math.floor(limit)));
}

/** 合并多个来源的运行日志：按 id 去重、按时间排序，并截取每个实例最新的若干条 */
export function mergeRuntimeLogs(
  maxLogsPerInstance: number,
  ...sources: Array<Record<string, readonly LogEntry[]>>
): Record<string, LogEntry[]> {
  const limit = normalizeLimit(maxLogsPerInstance);
  const merged = new Map<string, Map<string, LogEntry>>();

  for (const source of sources) {
    for (const [instanceId, entries] of Object.entries(source)) {
      const deduped = merged.get(instanceId) ?? new Map<string, LogEntry>();
      for (const entry of entries) {
        if (Number.isNaN(entry.timestamp.getTime())) continue;
        deduped.set(entry.id, entry);
      }
      merged.set(instanceId, deduped);
    }
  }

  return Object.fromEntries(
    [...merged.entries()]
      .map(
        ([instanceId, entries]) =>
          [
            instanceId,
            [...entries.values()]
              .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime())
              .slice(-limit),
          ] as const,
      )
      .filter(([, entries]) => entries.length > 0),
  );
}
