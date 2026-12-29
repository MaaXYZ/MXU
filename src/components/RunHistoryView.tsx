import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import clsx from 'clsx';
import {
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Circle,
  CircleDot,
  CircleStop,
  XCircle,
} from 'lucide-react';
import {
  loadRunHistory,
  RUN_HISTORY_UPDATED_EVENT,
  type RunHistoryLog,
  type RunHistoryRecord,
  type RunHistoryResult,
  type RunHistoryTask,
  type RunHistoryTaskStatus,
} from '@/services/runHistoryService';
import { loggers } from '@/utils/logger';
import { LogDivider, LogLine } from './LogLine';

const log = loggers.ui;

const PRELUDE_GROUP = 'prelude';
const OTHER_GROUP = 'other';

interface LogGroup {
  key: string;
  label: string;
  task?: RunHistoryTask;
  logs: RunHistoryLog[];
}

function ResultIcon({ result }: { result: RunHistoryResult }) {
  if (result === 'succeeded') return <CheckCircle2 className="w-3.5 h-3.5 text-success shrink-0" />;
  if (result === 'stopped') return <CircleStop className="w-3.5 h-3.5 text-text-muted shrink-0" />;
  return <XCircle className="w-3.5 h-3.5 text-error shrink-0" />;
}

function TaskStatusIcon({ status }: { status: RunHistoryTaskStatus }) {
  switch (status) {
    case 'succeeded':
      return <CheckCircle2 className="w-3.5 h-3.5 text-success shrink-0" />;
    case 'cancelled':
      return <CircleStop className="w-3.5 h-3.5 text-text-muted shrink-0" />;
    case 'failed':
      return <XCircle className="w-3.5 h-3.5 text-error shrink-0" />;
    case 'running':
      return <CircleDot className="w-3.5 h-3.5 text-info shrink-0" />;
    default:
      return <Circle className="w-3.5 h-3.5 text-text-muted shrink-0" />;
  }
}

function succeededCount(record: RunHistoryRecord) {
  return record.tasks.filter((task) => task.status === 'succeeded').length;
}

function buildGroups(
  record: RunHistoryRecord,
  labels: { prelude: string; other: string },
): LogGroup[] {
  const firstTaggedIndex = record.logs.findIndex((entry) => entry.taskId !== undefined);
  const prelude: RunHistoryLog[] = [];
  const other: RunHistoryLog[] = [];
  const byTask = new Map<number, RunHistoryLog[]>();

  record.logs.forEach((entry, index) => {
    if (entry.taskId !== undefined) {
      const list = byTask.get(entry.taskId) ?? [];
      list.push(entry);
      byTask.set(entry.taskId, list);
    } else if (firstTaggedIndex === -1 || index < firstTaggedIndex) {
      prelude.push(entry);
    } else {
      other.push(entry);
    }
  });

  const groups: LogGroup[] = [];
  if (prelude.length > 0) groups.push({ key: PRELUDE_GROUP, label: labels.prelude, logs: prelude });
  for (const task of record.tasks) {
    groups.push({
      key: `task-${task.maaTaskId}`,
      label: task.name,
      task,
      logs: byTask.get(task.maaTaskId) ?? [],
    });
  }
  if (other.length > 0) groups.push({ key: OTHER_GROUP, label: labels.other, logs: other });
  return groups;
}

function defaultExpandedKeys(record: RunHistoryRecord, groups: LogGroup[]): Set<string> {
  const failed = groups
    .filter((group) => group.task?.status === 'failed')
    .map((group) => group.key);
  if (failed.length > 0) return new Set(failed);
  // 没有任务信息时（如启动失败）直接展开全部日志
  if (record.tasks.length === 0) return new Set(groups.map((group) => group.key));
  return new Set();
}

export function RunHistoryDetail({
  record,
  onBack,
}: {
  record: RunHistoryRecord;
  onBack: () => void;
}) {
  const { t, i18n } = useTranslation();
  const groups = useMemo(
    () =>
      buildGroups(record, {
        prelude: t('logs.history.prelude'),
        other: t('logs.history.other'),
      }),
    [record, t],
  );
  const [expanded, setExpanded] = useState(() => defaultExpandedKeys(record, groups));
  const expandableKeys = groups.filter((group) => group.logs.length > 0).map((group) => group.key);
  const allExpanded = expandableKeys.length > 0 && expandableKeys.every((key) => expanded.has(key));

  const toggleGroup = (key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const startedAt = new Date(record.startedAt);

  return (
    <div className="flex flex-col min-h-0 h-full">
      <div className="flex items-center gap-2 px-1 pb-2 mb-1 border-b border-border/60 font-sans text-xs">
        <button
          type="button"
          onClick={onBack}
          className="p-1 rounded-md text-text-secondary hover:bg-bg-hover hover:text-text-primary transition-colors"
          title={t('logs.history.back')}
        >
          <ArrowLeft className="w-3.5 h-3.5" />
        </button>
        <ResultIcon result={record.result} />
        <span className="text-text-primary tabular-nums">
          {startedAt.toLocaleString(i18n.language, {
            hour12: false,
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
          })}
        </span>
        <span className="text-text-muted tabular-nums">
          {succeededCount(record)}/{record.tasks.length}
        </span>
        <span className="flex-1" />
        {expandableKeys.length > 0 && (
          <button
            type="button"
            onClick={() => setExpanded(allExpanded ? new Set() : new Set(expandableKeys))}
            className="p-1 rounded-md text-text-secondary hover:bg-bg-hover hover:text-text-primary transition-colors"
            title={allExpanded ? t('logs.history.collapseAll') : t('logs.history.expandAll')}
          >
            {allExpanded ? (
              <ChevronsDownUp className="w-3.5 h-3.5" />
            ) : (
              <ChevronsUpDown className="w-3.5 h-3.5" />
            )}
          </button>
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto">
        {groups.map((group) => {
          const hasLogs = group.logs.length > 0;
          const isOpen = hasLogs && expanded.has(group.key);
          const duration = group.task && formatDuration(group.task, t);
          return (
            <div key={group.key}>
              <button
                type="button"
                disabled={!hasLogs}
                onClick={() => toggleGroup(group.key)}
                className={clsx(
                  'w-full flex items-center gap-2 px-1 py-1.5 rounded-md font-sans text-xs text-left transition-colors',
                  hasLogs
                    ? 'hover:bg-bg-hover text-text-primary'
                    : 'text-text-muted cursor-default',
                )}
              >
                {hasLogs ? (
                  isOpen ? (
                    <ChevronDown className="w-3.5 h-3.5 text-text-muted shrink-0" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5 text-text-muted shrink-0" />
                  )
                ) : (
                  <span className="w-3.5 shrink-0" />
                )}
                {group.task && <TaskStatusIcon status={group.task.status} />}
                <span className="min-w-0 flex-1 truncate">{group.label}</span>
                {duration && (
                  <span className="text-text-muted shrink-0 tabular-nums">{duration}</span>
                )}
              </button>
              {isOpen && (
                <div className="ml-3 pl-2 border-l border-border/60 mb-1">
                  {group.logs.map((entry, index) => (
                    <Fragment key={entry.id}>
                      <LogLine
                        type={entry.type}
                        timestamp={new Date(entry.timestamp)}
                        message={entry.message}
                        html={entry.html}
                        locale={i18n.language}
                      />
                      {index < group.logs.length - 1 && <LogDivider />}
                    </Fragment>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** 运行或单个任务的用时。旧记录和回调不完整的任务留空。 */
function formatDuration(record: RunHistoryRecord | RunHistoryTask, t: TFunction) {
  if (!record.startedAt || !record.endedAt) return null;
  const elapsed = Date.parse(record.endedAt) - Date.parse(record.startedAt);
  if (!Number.isFinite(elapsed) || elapsed < 0) return null;
  const totalSeconds = Math.round(elapsed / 1000);
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const sec = totalSeconds % 60;
  if (h > 0) return t('logs.history.durationHours', { h, m: String(m).padStart(2, '0') });
  if (m > 0) return t('logs.history.durationMinutes', { m, s: String(sec).padStart(2, '0') });
  return t('logs.history.durationSeconds', { s: sec });
}

function dayLabel(date: Date, locale: string, today: string, yesterday: string) {
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const diffDays = Math.round(
    (startOfToday.getTime() - new Date(date).setHours(0, 0, 0, 0)) / 86_400_000,
  );
  if (diffDays === 0) return today;
  if (diffDays === 1) return yesterday;
  return date.toLocaleDateString(locale, { year: 'numeric', month: '2-digit', day: '2-digit' });
}

/** 当前实例的运行历史：列表 + 按任务分组的日志详情 */
export function RunHistoryView({ instanceId }: { instanceId: string }) {
  const { t, i18n } = useTranslation();
  const [records, setRecords] = useState<RunHistoryRecord[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // 只采用最新一次请求的结果，避免切换实例后旧实例较慢的响应覆盖当前列表
  const requestSeqRef = useRef(0);

  const reload = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    try {
      const loaded = await loadRunHistory(instanceId);
      if (seq !== requestSeqRef.current) return;
      setRecords(loaded);
      setLoadFailed(false);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      log.warn('读取运行历史失败:', err);
      setRecords([]);
      setLoadFailed(true);
    }
  }, [instanceId]);

  useEffect(() => {
    setRecords(null);
    setSelectedId(null);
    void reload();

    const handleUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ instanceId: string }>).detail;
      if (detail?.instanceId === instanceId) void reload();
    };
    window.addEventListener(RUN_HISTORY_UPDATED_EVENT, handleUpdated);
    return () => window.removeEventListener(RUN_HISTORY_UPDATED_EVENT, handleUpdated);
  }, [instanceId, reload]);

  const selected = records?.find((record) => record.id === selectedId);
  if (selected) {
    return (
      <RunHistoryDetail key={selected.id} record={selected} onBack={() => setSelectedId(null)} />
    );
  }

  if (records === null) return null;

  if (records.length === 0) {
    return (
      <div className="h-full flex items-center justify-center text-text-muted">
        {loadFailed ? t('logs.history.loadFailed') : t('logs.history.empty')}
      </div>
    );
  }

  let lastDay = '';
  return (
    <div className="font-sans text-xs">
      {records.map((record) => {
        const startedAt = new Date(record.startedAt);
        const day = dayLabel(
          startedAt,
          i18n.language,
          t('logs.history.today'),
          t('logs.history.yesterday'),
        );
        const showDay = day !== lastDay;
        lastDay = day;
        return (
          <Fragment key={record.id}>
            {showDay && <div className="px-1 pt-2 pb-1 text-text-muted first:pt-0">{day}</div>}
            <button
              type="button"
              onClick={() => setSelectedId(record.id)}
              className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-left text-text-primary hover:bg-bg-hover transition-colors"
            >
              <ResultIcon result={record.result} />
              <span className="tabular-nums shrink-0">
                {startedAt.toLocaleTimeString(i18n.language, {
                  hour12: false,
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
              <span className="text-text-muted tabular-nums shrink-0">
                {succeededCount(record)}/{record.tasks.length}
              </span>
              {record.result === 'stopped' && (
                <span className="text-text-muted shrink-0">{t('logs.history.stopped')}</span>
              )}
              <span className="flex-1" />
              <span className="text-text-muted tabular-nums shrink-0">
                {formatDuration(record, t)}
              </span>
              <ChevronRight className="w-3.5 h-3.5 text-text-muted shrink-0" />
            </button>
          </Fragment>
        );
      })}
    </div>
  );
}
