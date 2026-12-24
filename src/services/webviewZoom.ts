import { loggers } from '@/utils/logger';
import { normalizeInterfaceZoom } from '@/utils/interfaceZoom';
import { isTauri } from '@/utils/paths';

const log = loggers.ui;

let desiredZoom = 100;
let desiredGeneration = 0;
let appliedZoom: number | null = null;
let applyLoop: Promise<boolean> | null = null;

function canApplyNativeZoom(): boolean {
  return isTauri() && typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

async function setNativeZoom(percent: number): Promise<void> {
  const { getCurrentWebview } = await import('@tauri-apps/api/webview');
  await getCurrentWebview().setZoom(percent / 100);
}

export function getAppliedInterfaceZoom(): number | null {
  return appliedZoom;
}

/**
 * 将界面缩放百分比应用到当前 WebView。
 *
 * 连续按键时只保留最后一次目标值，串行调用 setZoom，避免旧的异步请求覆盖新值。
 * 返回是否成功应用到最终目标值。
 */
export function applyInterfaceZoom(percent: number): Promise<boolean> {
  const normalized = normalizeInterfaceZoom(percent);
  if (desiredZoom !== normalized) {
    desiredZoom = normalized;
    desiredGeneration += 1;
  }

  if (!canApplyNativeZoom()) {
    return Promise.resolve(true);
  }

  if (applyLoop) {
    return applyLoop;
  }

  if (appliedZoom === normalized) {
    return Promise.resolve(true);
  }

  applyLoop = (async () => {
    let applied = true;
    try {
      while (appliedZoom !== desiredZoom) {
        const next = desiredZoom;
        const generation = desiredGeneration;
        try {
          await setNativeZoom(next);
          appliedZoom = next;
        } catch (error) {
          log.warn('应用界面缩放失败:', error);
          // 目标在调用期间变更过时，这次失败属于旧请求，按最新目标再试一次
          if (desiredGeneration === generation) {
            applied = false;
            break;
          }
        }
      }
    } finally {
      applyLoop = null;
    }
    return applied;
  })();

  return applyLoop;
}
