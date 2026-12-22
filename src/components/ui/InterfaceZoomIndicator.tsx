import { useTranslation } from 'react-i18next';
import { ModalPortal } from './Modal';

interface InterfaceZoomIndicatorProps {
  percent: number | null;
}

export function InterfaceZoomIndicator({ percent }: InterfaceZoomIndicatorProps) {
  const { t } = useTranslation();

  return (
    <ModalPortal>
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="pointer-events-none fixed bottom-16 left-1/2 z-[10000] -translate-x-1/2"
      >
        {percent !== null && (
          <div className="mxu-overlay-surface rounded-full border border-border bg-bg-secondary px-4 py-2 text-sm font-medium text-text-primary shadow-2xl tabular-nums">
            {t('settings.interfaceZoomIndicator', { percent })}
          </div>
        )}
      </div>
    </ModalPortal>
  );
}
