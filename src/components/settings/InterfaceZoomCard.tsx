import { useTranslation } from 'react-i18next';
import { ZoomIn } from 'lucide-react';
import clsx from 'clsx';
import { useAppStore } from '@/stores/appStore';
import {
  INTERFACE_ZOOM_DEFAULT,
  INTERFACE_ZOOM_LEVELS,
  isMacPlatform,
} from '@/utils/interfaceZoom';
import { isTauri } from '@/utils/paths';

export function InterfaceZoomCard() {
  const { t } = useTranslation();
  const interfaceZoom = useAppStore((state) => state.interfaceZoom);
  const setInterfaceZoom = useAppStore((state) => state.setInterfaceZoom);
  const desktop = isTauri();
  const modifier = isMacPlatform() ? '⌘' : 'Ctrl';

  return (
    <div className="bg-bg-secondary rounded-xl p-4 border border-border space-y-4">
      <div className="flex items-center gap-3">
        <ZoomIn className="w-5 h-5 text-accent" aria-hidden="true" />
        <div className="min-w-0">
          <span id="settings-interface-zoom-label" className="font-medium text-text-primary">
            {t('settings.interfaceZoom')}
          </span>
          <p id="settings-interface-zoom-hint" className="text-xs text-text-muted mt-0.5">
            {desktop ? t('settings.interfaceZoomHint') : t('settings.interfaceZoomWebHint')}
          </p>
        </div>
      </div>

      {desktop && (
        <>
          <div
            role="group"
            aria-labelledby="settings-interface-zoom-label"
            aria-describedby="settings-interface-zoom-hint settings-interface-zoom-shortcut"
            className="inline-flex flex-wrap gap-0.5 rounded-lg bg-bg-tertiary p-0.5"
          >
            {INTERFACE_ZOOM_LEVELS.map((level) => {
              const selected = interfaceZoom === level;
              return (
                <button
                  key={level}
                  type="button"
                  aria-pressed={selected}
                  aria-label={t('settings.interfaceZoomIndicator', { percent: level })}
                  onClick={() => setInterfaceZoom(level)}
                  className={clsx(
                    'rounded-md px-2.5 py-1.5 text-sm tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
                    selected
                      ? 'bg-bg-secondary text-text-primary font-semibold shadow-sm'
                      : 'text-text-secondary hover:bg-bg-hover',
                  )}
                >
                  {level}%
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <p id="settings-interface-zoom-shortcut" className="text-xs text-text-muted">
              {t('settings.interfaceZoomShortcut', { modifier })}
            </p>
            <button
              type="button"
              onClick={() => setInterfaceZoom(INTERFACE_ZOOM_DEFAULT)}
              disabled={interfaceZoom === INTERFACE_ZOOM_DEFAULT}
              className="px-3 py-1.5 text-sm font-medium bg-bg-tertiary hover:bg-bg-hover rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {t('settings.interfaceZoomReset')}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
