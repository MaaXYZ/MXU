import { InspectorHeader } from './app/InspectorHeader';
import { BuiltinSkinDecor } from './skins/BuiltinSkinDecor';
import {
  Fragment,
  useRef,
  useEffect,
  useCallback,
  useState,
  useMemo,
  useLayoutEffect,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Eraser, Copy, ChevronUp, ChevronDown, Archive, Trash2 } from 'lucide-react';
import clsx from 'clsx';
import { invoke } from '@tauri-apps/api/core';
import { useAppStore, type LogType } from '@/stores/appStore';
import { ContextMenu, useContextMenu, type MenuItem } from './ContextMenu';
import { isTauri } from '@/utils/paths';
import { useExportLogs } from '@/utils/useExportLogs';
import { ExportLogsModal } from './settings/ExportLogsModal';
import { useIsMobile } from '@/hooks/useIsMobile';
import { getCurrentLogFileName, loggers } from '@/utils/logger';
import { getAllLogsFromBackend } from '@/utils/logStdout';
import { mergeRuntimeLogs } from '@/utils/runtimeLogMerge';
import { clearRunHistory, SHOW_RUN_LOGS_EVENT } from '@/services/runHistoryService';
import type { LogEntry } from '@/stores/types';
import { ConfirmDialog } from './ConfirmDialog';
import { LogDivider, LogLine } from './LogLine';
import { RunHistoryView } from './RunHistoryView';

const DEFAULT_VISIBLE_LOG_LIMIT = 500;
const EXPANDED_LOG_LIMIT = 2000;
const BOTTOM_FOLLOW_THRESHOLD_PX = 24;

const uiLog = loggers.ui;

type LogsPanelView = 'logs' | 'history';

export function LogsPanel() {
  const { t, i18n } = useTranslation();
  const isMobile = useIsMobile();
  const logsContainerRef = useRef<HTMLDivElement>(null);
  const logsEndRef = useRef<HTMLDivElement>(null);
  const isFollowingTailRef = useRef(true);
  const [visibleLogLimit, setVisibleLogLimit] = useState(DEFAULT_VISIBLE_LOG_LIMIT);
  const [isAtTop, setIsAtTop] = useState(false);
  const [isExpandingLogs, setIsExpandingLogs] = useState(false);
  const [view, setView] = useState<LogsPanelView>('logs');
  const [showClearHistoryConfirm, setShowClearHistoryConfirm] = useState(false);

  const {
    sidePanelExpanded,
    toggleSidePanelExpanded,
    activeInstanceId,
    instanceLogs,
    clearLogs,
    setMaxLogsPerInstance,
  } = useAppStore();
  const { state: menuState, show: showMenu, hide: hideMenu } = useContextMenu();
  const { exportModal, handleExportLogs, closeExportModal, openExportedFile } = useExportLogs();

  // 获取当前实例的日志
  const logs = activeInstanceId ? instanceLogs[activeInstanceId] || [] : [];
  const visibleLogs = useMemo(() => logs.slice(-visibleLogLimit), [logs, visibleLogLimit]);
  const canShowMoreLogs =
    visibleLogLimit === DEFAULT_VISIBLE_LOG_LIMIT &&
    visibleLogs.length === DEFAULT_VISIBLE_LOG_LIMIT;
  const lastLogId = logs[logs.length - 1]?.id;

  useEffect(() => {
    setVisibleLogLimit(DEFAULT_VISIBLE_LOG_LIMIT);
    setIsAtTop(false);
    isFollowingTailRef.current = true;
  }, [activeInstanceId]);

  useLayoutEffect(() => {
    if (view !== 'logs' || !isFollowingTailRef.current) return;

    logsEndRef.current?.scrollIntoView({ block: 'end' });
  }, [lastLogId, visibleLogLimit, view]);

  useEffect(() => {
    if (view === 'logs') isFollowingTailRef.current = true;
  }, [view]);

  useEffect(() => {
    const handleShowRunLogs = (event: Event) => {
      const detail = (event as CustomEvent<{ instanceId: string }>).detail;
      if (detail?.instanceId === activeInstanceId) setView('logs');
    };
    window.addEventListener(SHOW_RUN_LOGS_EVENT, handleShowRunLogs);
    return () => window.removeEventListener(SHOW_RUN_LOGS_EVENT, handleShowRunLogs);
  }, [activeInstanceId]);

  const handleLogsScroll = useCallback(() => {
    const el = logsContainerRef.current;
    if (!el) return;

    const top = el.scrollTop <= 4;
    const bottom =
      el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_FOLLOW_THRESHOLD_PX * 2;

    setIsAtTop(top);
    isFollowingTailRef.current = bottom;
  }, []);

  const clearLogFiles = useCallback(async () => {
    if (!isTauri()) return;
    try {
      await invoke<number>('clear_log_files', {
        excludeFileName: getCurrentLogFileName(),
      });
    } catch {
      // ignore cleanup errors
    }
  }, []);

  const handleClear = useCallback(() => {
    if (activeInstanceId) {
      clearLogs(activeInstanceId);
    }
    clearLogFiles();
  }, [activeInstanceId, clearLogFiles, clearLogs]);

  const handleClearHistory = useCallback(() => {
    setShowClearHistoryConfirm(false);
    if (!activeInstanceId) return;
    clearRunHistory(activeInstanceId).catch((err) => {
      uiLog.warn('清空运行历史失败:', err);
    });
  }, [activeInstanceId]);

  const handleCopyAll = useCallback(() => {
    const text = visibleLogs
      .map((log) => `[${log.timestamp.toLocaleTimeString()}] ${log.message}`)
      .join('\n');
    navigator.clipboard.writeText(text);
  }, [visibleLogs]);

  const handleShowMoreLogs = useCallback(() => {
    if (isExpandingLogs) return;

    const targetLimit = EXPANDED_LOG_LIMIT;
    setIsExpandingLogs(true);

    void (async () => {
      try {
        const backendLogs = await getAllLogsFromBackend();
        const restoredBackendLogs: Record<string, LogEntry[]> = {};
        for (const [instanceId, entries] of Object.entries(backendLogs || {})) {
          restoredBackendLogs[instanceId] = entries.map((entry) => ({
            id: entry.id,
            timestamp: new Date(entry.timestamp),
            type: entry.type as LogType,
            message: entry.message,
            html: entry.html,
          }));
        }

        const store = useAppStore.getState();
        const mergedLogs = mergeRuntimeLogs(targetLimit, store.instanceLogs, restoredBackendLogs);

        useAppStore.setState({ instanceLogs: mergedLogs });
        setMaxLogsPerInstance(targetLimit);
        setVisibleLogLimit(targetLimit);
      } catch {
        // Rehydration failed; keep the 500-line window and allow retry.
      } finally {
        setIsExpandingLogs(false);
      }
    })();
  }, [isExpandingLogs, setMaxLogsPerInstance]);

  // 右键菜单处理
  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();

      const menuItems: MenuItem[] = [
        {
          id: 'export-logs',
          label: t('debug.exportLogs'),
          icon: Archive,
          disabled: !isTauri(),
          onClick: handleExportLogs,
        },
        {
          id: 'copy',
          label: t('logs.copyAll'),
          icon: Copy,
          disabled: logs.length === 0,
          onClick: handleCopyAll,
        },
        {
          id: 'clear',
          label: t('logs.clear'),
          icon: Eraser,
          disabled: logs.length === 0,
          danger: true,
          onClick: handleClear,
        },
        { id: 'divider-1', label: '', divider: true },
        {
          id: 'toggle-panel',
          label: sidePanelExpanded ? t('logs.collapse') : t('logs.expand'),
          icon: sidePanelExpanded ? ChevronUp : ChevronDown,
          onClick: toggleSidePanelExpanded,
        },
      ];

      showMenu(e, menuItems);
    },
    [
      t,
      logs.length,
      sidePanelExpanded,
      handleExportLogs,
      handleCopyAll,
      handleClear,
      toggleSidePanelExpanded,
      showMenu,
    ],
  );

  return (
    <div
      id="logs-panel"
      data-skin-slot="logs"
      className={clsx(
        'flex flex-col bg-bg-secondary rounded-lg border border-border overflow-hidden',
        isMobile ? 'h-[65dvh] min-h-64' : 'flex-1 min-h-50',
      )}
    >
      <InspectorHeader
        title={
          <>
            <span
              className="log-switcher inline-flex items-center"
              role="tablist"
              aria-label={t('logs.title')}
            >
              {(['logs', 'history'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  id={`activity-tab-${tab}`}
                  role="tab"
                  aria-label={tab === 'logs' ? t('logs.title') : t('logs.history.title')}
                  aria-controls="activity-content"
                  tabIndex={view === tab ? 0 : -1}
                  onKeyDown={(event) => {
                    const next =
                      event.key === 'Home'
                        ? 'logs'
                        : event.key === 'End'
                          ? 'history'
                          : event.key === 'ArrowLeft' || event.key === 'ArrowRight'
                            ? tab === 'logs'
                              ? 'history'
                              : 'logs'
                            : undefined;
                    if (!next) return;
                    event.preventDefault();
                    setView(next);
                    document.getElementById(`activity-tab-${next}`)?.focus();
                  }}
                  aria-selected={view === tab}
                  onClick={() => setView(tab)}
                  className={clsx(
                    'transition-colors',
                    view === tab
                      ? 'bg-bg-secondary text-text-primary shadow-sm'
                      : 'text-text-secondary hover:text-text-primary',
                  )}
                >
                  <span className="log-tab-label">
                    {tab === 'logs' ? t('logs.title') : t('logs.history.title')}
                  </span>
                  <span className="log-tab-compact">
                    {tab === 'logs' ? t('logs.compactTitle') : t('logs.compactHistory')}
                  </span>
                </button>
              ))}
            </span>
            <BuiltinSkinDecor slot="logs" />
          </>
        }
        actions={
          <>
            {view === 'history' ? (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setShowClearHistoryConfirm(true);
                }}
                disabled={!activeInstanceId}
                className="p-1 rounded-md transition-colors text-text-secondary hover:bg-bg-tertiary hover:text-text-primary"
                title={t('logs.history.clear')}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            ) : (
              <>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    handleExportLogs();
                  }}
                  disabled={!isTauri() || (exportModal.show && exportModal.status === 'exporting')}
                  className={clsx(
                    'p-1 rounded-md transition-colors',
                    !isTauri()
                      ? 'text-text-muted cursor-not-allowed'
                      : 'text-text-secondary hover:bg-bg-tertiary hover:text-text-primary',
                  )}
                  title={t('debug.exportLogs')}
                >
                  <Archive className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    handleClear();
                  }}
                  disabled={!isTauri() && logs.length === 0}
                  className={clsx(
                    'p-1 rounded-md transition-colors',
                    !isTauri() && logs.length === 0
                      ? 'text-text-muted cursor-not-allowed'
                      : 'text-text-secondary hover:bg-bg-tertiary hover:text-text-primary',
                  )}
                  title={t('logs.clear')}
                >
                  <Eraser className="w-3.5 h-3.5" />
                </button>
              </>
            )}
          </>
        }
        label={t(sidePanelExpanded ? 'logs.collapse' : 'logs.expand')}
        controls="inspector-device-panels"
        expanded={sidePanelExpanded}
        onToggle={isMobile ? undefined : toggleSidePanelExpanded}
      />

      {/* 日志内容 */}
      <div
        id="activity-content"
        role="tabpanel"
        aria-labelledby={`activity-tab-${view}`}
        tabIndex={0}
        ref={logsContainerRef}
        data-skin-slot="log-scroll"
        className="flex-1 min-h-0 overflow-y-auto p-2.5 font-mono text-[12px] leading-4 bg-bg-secondary"
        onScroll={view === 'logs' ? handleLogsScroll : undefined}
        onContextMenu={view === 'logs' ? handleContextMenu : undefined}
      >
        {view === 'history' ? (
          activeInstanceId && <RunHistoryView instanceId={activeInstanceId} />
        ) : visibleLogs.length === 0 ? (
          <div
            data-skin-slot="empty-logs"
            className="h-full flex items-center justify-center text-text-muted"
          >
            {t('logs.noLogs')}
          </div>
        ) : (
          <>
            {canShowMoreLogs && isAtTop && (
              <div className="flex justify-center py-3">
                <button
                  type="button"
                  onClick={handleShowMoreLogs}
                  disabled={isExpandingLogs}
                  className={clsx(
                    'px-4 py-2 rounded-full border border-border',
                    'bg-bg-secondary text-text-primary shadow-sm',
                    'hover:bg-bg-hover hover:border-accent/50 transition-colors',
                    isExpandingLogs && 'opacity-60 cursor-not-allowed',
                  )}
                >
                  {t('logs.showMoreLogs')}
                </button>
              </div>
            )}
            {visibleLogs.map((entry, index) => (
              <Fragment key={entry.id}>
                <LogLine
                  type={entry.type}
                  timestamp={entry.timestamp}
                  message={entry.message}
                  html={entry.html}
                  locale={i18n.language}
                />
                {index < visibleLogs.length - 1 && <LogDivider />}
              </Fragment>
            ))}
            <div ref={logsEndRef} aria-hidden="true" />
          </>
        )}
      </div>

      {/* 右键菜单 */}
      {menuState.isOpen && (
        <ContextMenu items={menuState.items} position={menuState.position} onClose={hideMenu} />
      )}

      <ConfirmDialog
        open={showClearHistoryConfirm}
        title={t('logs.history.clear')}
        message={t('logs.history.clearConfirm')}
        confirmText={t('common.confirm')}
        cancelText={t('common.cancel')}
        destructive
        onConfirm={handleClearHistory}
        onCancel={() => setShowClearHistoryConfirm(false)}
      />

      {/* 导出日志 Modal */}
      <ExportLogsModal
        show={exportModal.show}
        status={exportModal.status === 'idle' ? 'exporting' : exportModal.status}
        zipPath={exportModal.zipPath}
        error={exportModal.error}
        onClose={closeExportModal}
        onOpen={openExportedFile}
      />
    </div>
  );
}
