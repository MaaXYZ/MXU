import { loggers } from '@/utils/logger';
import { normalizeInterfaceZoom } from '@/utils/interfaceZoom';
import { isTauri } from '@/utils/paths';

const log = loggers.ui;

let desiredZoom = 100;
let appliedZoom: number | null = null;
let applyLoop: Promise<void> | null = null;

function canApplyNativeZoom(): boolean {
  return isTauri() && typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

async function setNativeZoom(percent: number): Promise<void> {
  const { getCurrentWebview } = await import('@tauri-apps/api/webview');
  await getCurrentWebview().setZoom(percent / 100);
}

/**
 * 将界面缩放百分比应用到当前 WebView。
 *
 * 连续按键时只保留最后一次目标值，串行调用 setZoom，避免旧的异步请求覆盖新值。
 */
export function applyInterfaceZoom(percent: number): Promise<void> {
  const normalized = normalizeInterfaceZoom(percent);
  desiredZoom = normalized;

  if (!canApplyNativeZoom()) {
    appliedZoom = normalized;
    return Promise.resolve();
  }

  if (!applyLoop) {
    applyLoop = (async () => {
      try {
        while (appliedZoom !== desiredZoom) {
          const next = desiredZoom;
          try {
            await setNativeZoom(next);
            appliedZoom = next;
          } catch (error) {
            log.warn('应用界面缩放失败:', error);
            break;
          }
        }
      } finally {
        applyLoop = null;
      }
    })();
  }

  return applyLoop;
}
