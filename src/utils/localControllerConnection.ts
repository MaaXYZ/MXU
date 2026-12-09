import { gte, parse } from 'semver';
import type {
  ControllerItem,
  ControllerType,
  LocalControllerConnection,
  SavedDeviceInfo,
} from '@/types/interface';
import type { ControllerConfig } from '@/types/maa';
import { getControllerDisplayOptions } from '@/utils/controllerDisplay';

export const MIN_LOCAL_CONTROLLER_VERSION = '6.1.0-beta.1';

export function supportsLocalControllerConnections(version: string | null): boolean {
  const parsed = parse(version ?? '');
  return parsed !== null && gte(parsed, MIN_LOCAL_CONTROLLER_VERSION);
}

export function getLocalControllerType(type: ControllerType | undefined) {
  if (type === 'Adb') return 'HarmonyOS';
  if (type === 'Win32') return 'Win32ChildSession';
  return undefined;
}

export function getLocalControllerConnection(
  controller: ControllerItem | undefined,
  savedDevice: SavedDeviceInfo | undefined,
): LocalControllerConnection | undefined {
  const connection = savedDevice?.localConnection;
  if (connection && connection.type === getLocalControllerType(controller?.type)) return connection;
  return undefined;
}

/** Keep config import/export compatible without persisting unrecognized provider inputs. */
export function normalizeSavedLocalConnection(
  savedDevice: SavedDeviceInfo | undefined,
): SavedDeviceInfo | undefined {
  if (!savedDevice || !Object.prototype.hasOwnProperty.call(savedDevice, 'localConnection'))
    return savedDevice;
  const { localConnection, ...nativeDevice } = savedDevice;
  if (localConnection?.type === 'HarmonyOS') {
    return {
      ...nativeDevice,
      localConnection: {
        type: 'HarmonyOS',
        serial: typeof localConnection.serial === 'string' ? localConnection.serial : '',
      },
    };
  }
  if (localConnection?.type === 'Win32ChildSession') {
    return { ...nativeDevice, localConnection: { type: 'Win32ChildSession' } };
  }
  return nativeDevice;
}

export function buildLocalControllerConfig(
  controller: ControllerItem,
  connection: LocalControllerConnection,
): ControllerConfig {
  const display = getControllerDisplayOptions(controller);
  return connection.type === 'HarmonyOS'
    ? { ...display, type: 'HarmonyOS', serial: (connection.serial ?? '').trim() }
    : { ...display, type: 'Win32ChildSession' };
}

export function getLocalControllerLabelKey(type: LocalControllerConnection['type']) {
  return type === 'HarmonyOS' ? 'controller.harmonyOS' : 'controller.win32ChildSession';
}

export function getLocalControllerTargetName(
  connection: LocalControllerConnection,
  label: string,
): string {
  return connection.type === 'HarmonyOS' ? connection.serial?.trim() || label : label;
}
