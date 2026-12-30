import i18n from '@/i18n';
import { useAppStore } from '@/stores/appStore';
import type { ControllerItem, Instance } from '@/types/interface';
import type { TaskRunFilterOptions } from '@/utils/taskRunFilter';
import { showWindow } from '@/utils/windowUtils';
import { maaService } from './maaService';

/** 按实际目标实例检查，必须早于预任务和前置程序。仅用户确认后才提权。 */
export async function checkTaskPermission(instanceId: string, controller?: ControllerItem) {
  if (!controller?.permission_required || (await maaService.isElevated())) return true;

  const state = useAppStore.getState();
  state.addLog(instanceId, { type: 'warning', message: i18n.t('permission.message') });
  state.setPermissionInstanceId(instanceId);
  // 自启动和托盘中的定时任务可能没有可见窗口，确认框需要随主窗口显示。
  void showWindow(true);
  return false;
}

export type AutoConnectPhase = 'idle' | 'searching' | 'connecting' | 'loading_resource';

export interface TaskStartOptions extends TaskRunFilterOptions {
  /** 应用启动后自动执行的任务 */
  startupRun?: boolean;
  /** 定时策略名称（定时执行时传入） */
  schedulePolicyName?: string;
  /** 自动连接阶段变化回调（用于 UI 状态更新） */
  onPhaseChange?: (phase: AutoConnectPhase) => void;
}

export type TaskStartHandler = (instance: Instance, options?: TaskStartOptions) => Promise<boolean>;

let handler: TaskStartHandler | null = null;

export const taskStartService = {
  setHandler(fn: TaskStartHandler | null) {
    handler = fn;
  },

  async start(instance: Instance, options?: TaskStartOptions): Promise<boolean> {
    if (!handler) return false;
    return handler(instance, options);
  },
};
