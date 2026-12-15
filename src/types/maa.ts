import type { ControllerDisplayOptions, IOSConfig } from './interface';
// MaaFramework 类型定义

/** ADB 设备信息 */
export interface AdbDevice {
  name: string;
  adb_path: string;
  address: string;
  screencap_methods: string; // u64 作为字符串传递，避免 JS 精度丢失
  input_methods: string; // u64 作为字符串传递
  config: string;
}

/** Win32 窗口信息 */
export interface Win32Window {
  handle: number;
  class_name: string;
  window_name: string;
}

/** gamescope 实例（同一 display 上的截图节点 + libei 输入 socket） */
export interface GamescopeInstance {
  display_no: number;
  pipewire_node_id: number;
  eis_socket_path: string;
}

/** ADB 控制器配置 */
export interface AdbControllerConfig extends ControllerDisplayOptions {
  type: 'Adb';
  adb_path: string;
  address: string;
  screencap_methods: string; // u64 作为字符串传递
  input_methods: string; // u64 作为字符串传递
  config: string;
}

/** Win32 控制器配置 */
export interface Win32ControllerConfig extends ControllerDisplayOptions {
  type: 'Win32';
  handle: number;
  screencap_method: number;
  mouse_method: number;
  keyboard_method: number;
}

/** macOS 原生窗口控制器配置 */
export interface MacOSControllerConfig extends ControllerDisplayOptions {
  type: 'MacOS';
  handle: number;
  screencap_method: number;
  input_method: number;
}

/** Linux 原生控制器配置（截图：Wlr/PipeWire，输入：Wlr/UInput/Libei） */
export interface LinuxControllerConfig extends ControllerDisplayOptions {
  type: 'Linux';
  screencap_method: number;
  input_method: number;
  pipewire_source?: 'Gamescope' | 'Portal';
  wlr_socket_path?: string;
  weston_socket_path?: string;
  pw_socket_fd?: number;
  pw_node_id?: number;
  uinput_path?: string;
  uinput_screen_width?: number;
  uinput_screen_height?: number;
  eis_socket_path?: string;
  use_win32_vk_code?: boolean;
}

/** PlayCover 控制器配置 (macOS) */
export interface PlayCoverControllerConfig extends ControllerDisplayOptions {
  type: 'PlayCover';
  address: string;
  uuid?: string;
}

/** Gamepad 控制器配置 */
export interface GamepadControllerConfig extends ControllerDisplayOptions {
  type: 'Gamepad';
  handle: number;
  gamepad_type?: string;
  screencap_method?: number;
}

/** 控制器配置 */
export type ControllerTarget =
  | { name: string; hdc_path: string; hdc_serial: string }
  | { title: string; url: string; target_id: string };

export type ControllerConfig =
  | ({
      type: 'HarmonyOS';
      name: string;
      hdc_path: string;
      hdc_serial: string;
    } & ControllerDisplayOptions)
  | ({
      type: 'Browser';
      name: string;
      target_id: string;
      endpoint?: string;
      executable?: string;
      user_data_dir?: string;
    } & ControllerDisplayOptions)
  | ({ type: 'Win32ChildSession'; name: string } & ControllerDisplayOptions)
  | ({ type: 'Win32Deferred'; name: string } & Omit<Win32ControllerConfig, 'type' | 'handle'>)
  | AdbControllerConfig
  | Win32ControllerConfig
  | MacOSControllerConfig
  | LinuxControllerConfig
  | (ControllerDisplayOptions & {
      type: 'IOS';
      udid: string;
      connection: NonNullable<IOSConfig['connection']>;
      screencap?: string;
      config: NonNullable<IOSConfig['config']>;
    })
  | PlayCoverControllerConfig
  | GamepadControllerConfig
  | ({ type: 'Custom'; name: string } & ControllerDisplayOptions);

/** 连接状态 */
export type ConnectionStatus = 'Disconnected' | 'Connecting' | 'Connected' | { Failed: string };

/** 任务状态 */
export type TaskStatus = 'Pending' | 'Running' | 'Succeeded' | 'Failed' | 'Cancelled';

/** MaaFramework 初始化状态 */
export interface MaaInitState {
  initialized: boolean;
  version: string | null;
  error: string | null;
}

/** 实例运行时信息 */
export interface InstanceRuntimeInfo {
  connectionStatus: ConnectionStatus;
  resourceLoaded: boolean;
  isRunning: boolean;
  currentTaskId: number | null;
}

// PI 只允许选择一种方式。AnchoredTouch 仅适用于鼠标。
const win32KeyboardMethods = {
  Seize: 1,
  SendMessage: 1 << 1,
  PostMessage: 1 << 2,
  LegacyEvent: 1 << 3,
  SendMessageWithCursorPos: 1 << 5,
  PostMessageWithCursorPos: 1 << 6,
  SendMessageWithWindowPos: 1 << 7,
  PostMessageWithWindowPos: 1 << 8,
  Interception: 1 << 9,
};

const gamepadScreencapMethods = {
  GDI: 1,
  FramePool: 1 << 1,
  DXGI_DesktopDup: 1 << 2,
  DXGI_DesktopDup_Window: 1 << 3,
  PrintWindow: 1 << 4,
  ScreenDC: 1 << 5,
};

const windowsMethods = {
  'win32.mouse': { ...win32KeyboardMethods, AnchoredTouch: 1 << 10 },
  'win32.keyboard': win32KeyboardMethods,
  'win32.screencap': {
    ...gamepadScreencapMethods,
    Foreground: gamepadScreencapMethods.DXGI_DesktopDup_Window | gamepadScreencapMethods.ScreenDC,
    Background: gamepadScreencapMethods.FramePool | gamepadScreencapMethods.PrintWindow,
  },
  'gamepad.screencap': gamepadScreencapMethods,
};

export function parseWindowsMethod(field: keyof typeof windowsMethods, name: string): number {
  const methods: Record<string, number> = windowsMethods[field];
  if (typeof name !== 'string' || !Object.prototype.hasOwnProperty.call(methods, name)) {
    throw new Error(`PI_CONTROLLER_METHOD_INVALID: ${field}`);
  }
  return methods[name];
}

/** macOS 截图方法 */
export const MacOSScreencapMethod = {
  None: 0n,
  ScreenCaptureKit: 1n,
} as const;

/** macOS 输入方法 */
export const MacOSInputMethod = {
  None: 0n,
  GlobalEvent: 1n,
  PostToPid: 1n << 1n,
  Gesture: 1n << 2n,
} as const;

/** macOS 截图方法名称映射 */
export const MacOSScreencapMethodNames: Record<string, bigint> = {
  ScreenCaptureKit: MacOSScreencapMethod.ScreenCaptureKit,
};

/** macOS 输入方法名称映射 */
export const MacOSInputMethodNames: Record<string, bigint> = {
  GlobalEvent: MacOSInputMethod.GlobalEvent,
  PostToPid: MacOSInputMethod.PostToPid,
  Gesture: MacOSInputMethod.Gesture,
};

/** 解析 macOS 截图方法名称；协议未提供默认值时使用 ScreenCaptureKit */
export function parseMacOSScreencapMethod(name: string): number {
  const method = MacOSScreencapMethodNames[name];
  return Number(method ?? MacOSScreencapMethod.ScreenCaptureKit);
}

/** 解析 macOS 输入方法名称；协议未提供默认值时使用 GlobalEvent */
export function parseMacOSInputMethod(name: string): number {
  const method = MacOSInputMethodNames[name];
  return Number(method ?? MacOSInputMethod.GlobalEvent);
}

/** Linux 截图方法 */
export const LinuxScreencapMethod = {
  None: 0,
  Wlr: 1,
  ExtImage: 2,
  PipeWire: 4,
  Weston: 8,
} as const;

/** Linux 输入方法 */
export const LinuxInputMethod = {
  None: 0,
  Wlr: 1,
  UInput: 2,
  Libei: 4,
} as const;

/** Linux 截图方法名称映射 */
export const LinuxScreencapMethodNames: Record<string, number> = {
  Wlr: LinuxScreencapMethod.Wlr,
  ExtImage: LinuxScreencapMethod.ExtImage,
  Weston: LinuxScreencapMethod.Weston,
  PipeWire: LinuxScreencapMethod.PipeWire,
};

/** Linux 输入方法名称映射 */
export const LinuxInputMethodNames: Record<string, number> = {
  Wlr: LinuxInputMethod.Wlr,
  UInput: LinuxInputMethod.UInput,
  Libei: LinuxInputMethod.Libei,
};

/** 解析 Linux 截图方法名称；协议未提供默认值时使用 PipeWire */
export function parseLinuxScreencapMethod(name: string | undefined): number {
  if (!name) return LinuxScreencapMethod.PipeWire;
  return LinuxScreencapMethodNames[name] ?? LinuxScreencapMethod.PipeWire;
}

/** 解析 Linux 输入方法名称；协议未提供默认值时使用 Libei */
export function parseLinuxInputMethod(name: string | undefined): number {
  if (!name) return LinuxInputMethod.Libei;
  return LinuxInputMethodNames[name] ?? LinuxInputMethod.Libei;
}

/** Agent 配置（用于启动子进程） */
export type { AgentConfig } from './interface';

/** 任务配置 */
export interface TaskConfig {
  entry: string;
  pipeline_override: string;
  /** 对应的前端选中任务 ID（用于后端跟踪 per-task 状态） */
  selected_task_id?: string;
  /** interface 任务名（如 `SwitchTeam`），仅用于遥测埋点 */
  task_name?: string;
  /** 已脱敏的任务选项摘要，仅用于遥测埋点 */
  options?: Record<string, string>;
}

/** 当前 controller 描述（仅用于遥测埋点） */
export interface ControllerTelemetryInfo {
  name?: string;
  type?: string;
}
