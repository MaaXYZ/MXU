import type { ControllerItem } from '../types/interface';
import { getControllerDisplayOptions } from './controllerDisplay';

export function buildIosControllerConfig(controller: ControllerItem, udid: string) {
  return {
    type: 'IOS' as const,
    udid,
    connection: controller.ios?.connection ?? 'Auto',
    screencap: controller.ios?.screencap,
    config: controller.ios?.config ?? {},
    ...getControllerDisplayOptions(controller),
  };
}
