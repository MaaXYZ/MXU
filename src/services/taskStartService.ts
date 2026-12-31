import i18n from '@/i18n';
import { useAppStore } from '@/stores/appStore';
import type { ControllerItem, Instance } from '@/types/interface';
import type { TaskRunFilterOptions } from '@/utils/taskRunFilter';
import { maaService } from './maaService';

/** 工具栏和仪表盘都要在进入启动流程前同步检查。 */
export function isTaskStartBlocked(state: ReturnType<typeof useAppStore.getState>) {
  return (
    state.restartingAsAdmin || (state.backendOS === 'macos' && state.installStatus === 'installing')
  );
}

/** 按实际目标实例检查，必须早于预任务和前置程序。仅用户确认后才提权。 */
export async function checkTaskPermission(
  instanceId: string,
  controller?: ControllerItem,
  startupRun = false,
) {
  if (controller?.permission_required !== true) return true;
  const state = useAppStore.getState();
  // 已在等待答复时只合并请求来源，避免异步查询在用户取消后重新排队。
  if (!state.permissionRequests.some(({ id }) => id === instanceId)) {
    if (await maaService.isElevated()) return true;
    state.addLog(instanceId, { type: 'warning', message: i18n.t('permission.message') });
  }
  state.requestPermission(instanceId, startupRun);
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
