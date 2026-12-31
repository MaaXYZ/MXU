import { useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from 'react-i18next';
import { ShieldAlert, Loader2 } from 'lucide-react';
import clsx from 'clsx';
import { flushSaveConfig, useAppStore } from '@/stores/appStore';
import { maaService } from '@/services/maaService';
import { scheduleService } from '@/services/scheduleService';
import { isAnyInstanceBusy } from '@/services/updateService';
import { loggers } from '@/utils/logger';
import { isTauri, showWindow } from '@/utils/windowUtils';
import { ModalPortal, useModalFocusTrap } from '@/components/ui/Modal';

async function cancelPermission(id: string) {
  const state = useAppStore.getState();
  const request = state.permissionRequests[0];
  if (state.restartingAsAdmin || request?.id !== id) return;
  if (request.startupRun && isTauri()) {
    // 先告知宿主，避免下一实例从桌面或 WebUI 提权时重放已取消的启动任务。
    try {
      await invoke('cancel_startup_tasks');
      state.setAutoTasksRanInSession(true);
    } catch (err) {
      loggers.task.error('取消启动任务失败:', err);
      return;
    }
  }
  state.dismissPermission(id);
  scheduleService.cancelPendingSlot(id);
}

async function restartForPermission(id: string) {
  const state = useAppStore.getState();
  if (
    state.permissionRequests[0]?.id !== id ||
    state.restartingAsAdmin ||
    isAnyInstanceBusy(state)
  ) {
    return;
  }
  state.setRestartingAsAdmin(true);
  try {
    if (isTauri()) await flushSaveConfig();
    await maaService.restartAsAdmin();
  } catch (err) {
    loggers.task.error('以管理员身份重启失败:', err);
    state.setRestartingAsAdmin(false);
  }
}

export function PermissionModal() {
  const { t } = useTranslation();
  const instance = useAppStore((state) => {
    const id = state.permissionRequests[0]?.id;
    // 等发起请求的启动流程退出 finally，再显示可操作的提示。
    if (!id || state.instanceStarting[id]) return;
    return state.instances.find((item) => item.id === id);
  });
  const busy = useAppStore(isAnyInstanceBusy);
  const isRestarting = useAppStore((state) => state.restartingAsAdmin);
  const containerRef = useRef<HTMLDivElement>(null);
  const onCancel = () => {
    if (instance) void cancelPermission(instance.id);
  };
  useModalFocusTrap({ active: !!instance, containerRef, onEscape: onCancel });

  // 自启动和定时任务可能在托盘中触发。主窗口无法恢复时改用系统确认框。
  const id = instance?.id;
  const name = instance?.name;
  useEffect(() => {
    // 提权失败后重新尝试显示主窗口，仍不可见时让用户再次选择。
    if (!id || isRestarting || !isTauri()) return;
    let active = true;
    let stopWaiting: (() => void) | undefined;
    const reveal = async () => {
      if ((await showWindow(true)) || !active) return;
      const { confirm } = await import('@tauri-apps/plugin-dialog');
      if (!active) return;
      const restart = await confirm(t('permission.message'), {
        title: `${name} · ${t('permission.title')}`,
        kind: 'warning',
        okLabel: t('permission.restart'),
        cancelLabel: t('common.cancel'),
      });
      if (!active) return;
      if (!restart) return cancelPermission(id);
      if (!isAnyInstanceBusy(useAppStore.getState())) return restartForPermission(id);

      // 系统确认框打开后，其他实例的忙闲变化不能取消答复或再次弹窗。
      stopWaiting = useAppStore.subscribe(isAnyInstanceBusy, (busy) => {
        if (busy) return;
        stopWaiting?.();
        void restartForPermission(id);
      });
    };
    void reveal().catch((err) => loggers.task.error('显示权限提示失败:', err));
    return () => {
      active = false;
      stopWaiting?.();
    };
  }, [id, name, isRestarting, t]);

  if (!instance) return null;

  return (
    <ModalPortal>
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
        <div
          ref={containerRef}
          role="dialog"
          aria-modal="true"
          aria-label={t('permission.title')}
          className="mxu-overlay-surface bg-bg-primary rounded-xl shadow-xl max-w-md w-full mx-4 overflow-hidden"
        >
          {/* 标题栏 */}
          <div className="flex items-center gap-3 px-5 py-4 border-b border-border bg-bg-secondary">
            <ShieldAlert className="w-5 h-5 text-warning" />
            <h3 className="font-medium text-text-primary break-all">
              {instance.name} · {t('permission.title')}
            </h3>
          </div>

          {/* 内容 */}
          <div className="px-5 py-4">
            <p className="text-text-secondary text-sm leading-relaxed">{t('permission.message')}</p>
            <p className="text-text-muted text-xs mt-3">
              {t(busy ? 'permission.busy' : 'permission.hint')}
            </p>
          </div>

          {/* 按钮 */}
          <div className="flex justify-end gap-2 px-5 py-4 border-t border-border bg-bg-secondary">
            <button
              onClick={onCancel}
              disabled={isRestarting}
              className="px-4 py-2 rounded-lg text-sm text-text-secondary hover:bg-bg-hover transition-colors"
            >
              {t('common.cancel')}
            </button>
            <button
              onClick={() => restartForPermission(instance.id)}
              disabled={isRestarting || busy}
              className={clsx(
                'flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors disabled:opacity-50',
                isRestarting ? 'bg-accent text-on-accent cursor-wait' : 'accent-action',
              )}
            >
              {isRestarting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{t('permission.restarting')}</span>
                </>
              ) : (
                <>
                  <ShieldAlert className="w-4 h-4" />
                  <span>{t('permission.restart')}</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </ModalPortal>
  );
}
