import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ShieldAlert, Loader2 } from 'lucide-react';
import clsx from 'clsx';
import { useAppStore } from '@/stores/appStore';
import { maaService } from '@/services/maaService';
import { isAnyInstanceBusy } from '@/services/updateService';
import { loggers } from '@/utils/logger';
import { ModalPortal, useModalFocusTrap } from '@/components/ui/Modal';

export function PermissionModal() {
  const { t } = useTranslation();
  const instance = useAppStore((state) =>
    state.instances.find((item) => item.id === state.permissionInstanceId),
  );
  const setPermissionInstanceId = useAppStore((state) => state.setPermissionInstanceId);
  const busy = useAppStore(isAnyInstanceBusy);
  const [isRestarting, setIsRestarting] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const onCancel = () => {
    if (!isRestarting) setPermissionInstanceId(null);
  };
  useModalFocusTrap({ active: !!instance, containerRef, onEscape: onCancel });

  const onRestart = async () => {
    if (isRestarting || isAnyInstanceBusy(useAppStore.getState())) return;
    setIsRestarting(true);
    try {
      await maaService.restartAsAdmin();
    } catch (err) {
      loggers.task.error('以管理员身份重启失败:', err);
      setIsRestarting(false);
    }
  };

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
              onClick={onRestart}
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
