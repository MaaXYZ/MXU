export const INTERFACE_ZOOM_DEFAULT = 100;
export const INTERFACE_ZOOM_MIN = 50;
export const INTERFACE_ZOOM_MAX = 150;

export const INTERFACE_ZOOM_LEVELS = [50, 67, 75, 80, 90, 100, 110, 125, 150] as const;

export type InterfaceZoomLevel = (typeof INTERFACE_ZOOM_LEVELS)[number];
export type InterfaceZoomShortcutAction = 'in' | 'out' | 'reset';

export interface InterfaceZoomKeyEvent {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  defaultPrevented?: boolean;
  isComposing?: boolean;
}

export function normalizeInterfaceZoom(value: unknown): InterfaceZoomLevel {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return INTERFACE_ZOOM_DEFAULT;
  }

  const clamped = Math.max(INTERFACE_ZOOM_MIN, Math.min(INTERFACE_ZOOM_MAX, value));
  let nearest: InterfaceZoomLevel = INTERFACE_ZOOM_LEVELS[0];
  let bestDistance = Math.abs(clamped - nearest);

  for (const level of INTERFACE_ZOOM_LEVELS) {
    const distance = Math.abs(clamped - level);
    if (distance < bestDistance) {
      nearest = level;
      bestDistance = distance;
    }
  }

  return nearest;
}

export function stepInterfaceZoom(current: number, direction: 1 | -1): InterfaceZoomLevel {
  const normalized = normalizeInterfaceZoom(current);
  const index = INTERFACE_ZOOM_LEVELS.indexOf(normalized);
  const nextIndex = Math.max(0, Math.min(INTERFACE_ZOOM_LEVELS.length - 1, index + direction));
  return INTERFACE_ZOOM_LEVELS[nextIndex];
}

export function resolveInterfaceZoomShortcut(
  event: InterfaceZoomKeyEvent,
  isMac: boolean,
): InterfaceZoomShortcutAction | null {
  if (event.defaultPrevented || event.isComposing || event.altKey) {
    return null;
  }

  const primaryModifier = isMac ? event.metaKey : event.ctrlKey;
  if (!primaryModifier) {
    return null;
  }

  if (event.key === '0') {
    return 'reset';
  }
  if (event.key === '=' || event.key === '+' || event.code === 'NumpadAdd') {
    return 'in';
  }
  if (event.key === '-' || event.key === '_' || event.code === 'NumpadSubtract') {
    return 'out';
  }

  return null;
}

export function isReservedInterfaceZoomHotkey(combo: string): boolean {
  let rest = combo.trim();
  const modifiers: string[] = [];

  while (rest) {
    const match = /^(Ctrl|Meta|Alt|Shift)\+/.exec(rest);
    if (!match) break;
    modifiers.push(match[1]);
    rest = rest.slice(match[0].length);
  }

  if (!rest) return false;
  if (!modifiers.includes('Ctrl') && !modifiers.includes('Meta')) return false;
  if (modifiers.includes('Alt')) return false;

  return rest === '=' || rest === '+' || rest === '-' || rest === '_' || rest === '0';
}

export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /mac/i.test(navigator.platform || '') || /mac/i.test(navigator.userAgent || '');
}
