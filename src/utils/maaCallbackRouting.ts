import type { MaaCallbackDetails, MaaCallbackEvent } from '@/services/maaService';

export type MaaCallbackHandler = (
  message: string,
  details: MaaCallbackDetails,
  instanceId?: string | null,
) => void;

/** Keep the framework's JSON pointer intact so resource authors can locate the failing field. */
export function formatResourceLoadErrors(errors: unknown): string[] {
  if (!Array.isArray(errors)) return [];
  const lines: string[] = [];
  for (const error of errors) {
    if (!error || typeof error.code !== 'string') continue;
    const source = typeof error.file === 'string' ? error.file : '';
    const pointer = typeof error.pointer === 'string' ? error.pointer : '';
    const location = source + (pointer ? '#' + pointer : '');
    const fields = [!pointer && error.node, error.field, error.target].filter(
      (value) => typeof value === 'string' && value.length > 0,
    );
    lines.push([error.code, location, ...fields].filter(Boolean).join(' · '));
  }
  return lines;
}

export type TaskCallbackResult = 'succeeded' | 'failed' | 'cancelled';

export function getTaskCallbackResult(
  message: string,
  reason?: string,
  status?: number,
): TaskCallbackResult | null {
  if (
    message === 'Tasker.Task.Succeeded' ||
    message === 'Tasker.Task.Failed' ||
    message === 'Tasker.Task.Cancelled'
  ) {
    if (status === 6000) return 'cancelled';
    if (status === 3000) return 'succeeded';
    if (status === 4000) return 'failed';
  }
  switch (message) {
    case 'Tasker.Task.Succeeded':
      return reason === 'cancelled' ? 'cancelled' : 'succeeded';
    case 'Tasker.Task.Failed':
      return reason === 'cancelled' ? 'cancelled' : 'failed';
    case 'Tasker.Task.Cancelled':
      return 'cancelled';
    default:
      return null;
  }
}

/** 两种传输共用同一解码入口，解析失败也必须保留来源。 */
export function dispatchMaaCallback(
  event: MaaCallbackEvent,
  callback: MaaCallbackHandler,
  onInvalidDetails: (details: string) => void,
): void {
  let details: MaaCallbackDetails;
  try {
    const parsed: unknown = JSON.parse(event.details);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Callback details must be an object');
    }
    details = parsed as MaaCallbackDetails;
  } catch {
    onInvalidDetails(event.details);
    details = {};
  }
  callback(event.message, details, event.instance_id);
}

/**
 * 仅将有明确来源的回调路由到仍存在的实例。
 * 框架全局事件、旧服务端事件和已销毁实例的迟到回调不能归属到当前活动标签页。
 */
export function getCallbackInstanceId(
  sourceInstanceId: string | null | undefined,
  instances: readonly { id: string }[],
): string | undefined {
  if (!sourceInstanceId) return undefined;
  return instances.some((instance) => instance.id === sourceInstanceId)
    ? sourceInstanceId
    : undefined;
}
