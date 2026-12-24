import { useEffect, useRef, useState } from 'react';
import { useAppStore } from '@/stores/appStore';
import {
  INTERFACE_ZOOM_DEFAULT,
  isMacPlatform,
  resolveInterfaceZoomShortcut,
  stepInterfaceZoom,
} from '@/utils/interfaceZoom';
import { isTauri } from '@/utils/paths';

const INDICATOR_DURATION_MS = 1500;

export function useInterfaceZoomShortcuts() {
  const interfaceZoom = useAppStore((state) => state.interfaceZoom);
  const [indicatorVisible, setIndicatorVisible] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isTauri()) return;

    const isMac = isMacPlatform();

    const showIndicator = () => {
      setIndicatorVisible(true);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setIndicatorVisible(false);
      }, INDICATOR_DURATION_MS);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      const action = resolveInterfaceZoomShortcut(event, isMac);
      if (!action) return;

      event.preventDefault();

      const state = useAppStore.getState();
      const next =
        action === 'reset'
          ? INTERFACE_ZOOM_DEFAULT
          : stepInterfaceZoom(state.interfaceZoom, action === 'in' ? 1 : -1);

      if (next !== state.interfaceZoom) {
        state.setInterfaceZoom(next);
      }
      showIndicator();
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  return { indicatorPercent: indicatorVisible ? interfaceZoom : null };
}
