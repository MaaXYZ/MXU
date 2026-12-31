import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  INTERFACE_ZOOM_DEFAULT,
  INTERFACE_ZOOM_LEVELS,
  isReservedInterfaceZoomHotkey,
  normalizeInterfaceZoom,
  resolveInterfaceZoomShortcut,
  stepInterfaceZoom,
  type InterfaceZoomKeyEvent,
} from '../src/utils/interfaceZoom.ts';
import enUS from '../src/i18n/locales/en-US.ts';
import jaJP from '../src/i18n/locales/ja-JP.ts';
import koKR from '../src/i18n/locales/ko-KR.ts';
import zhCN from '../src/i18n/locales/zh-CN.ts';
import zhTW from '../src/i18n/locales/zh-TW.ts';

function keyEvent(overrides: Partial<InterfaceZoomKeyEvent>) {
  return {
    key: '',
    code: '',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...overrides,
  };
}

test('interface zoom normalizes missing, invalid and out-of-range values to a preset level', () => {
  assert.equal(INTERFACE_ZOOM_DEFAULT, 100);
  assert.deepEqual([...INTERFACE_ZOOM_LEVELS], [50, 67, 75, 80, 90, 100, 110, 125, 150]);

  for (const value of [undefined, null, '125', true, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(normalizeInterfaceZoom(value), 100);
  }

  assert.equal(normalizeInterfaceZoom(67), 67);
  assert.equal(normalizeInterfaceZoom(49), 50);
  assert.equal(normalizeInterfaceZoom(151), 150);
  assert.equal(normalizeInterfaceZoom(0), 50);
  assert.equal(normalizeInterfaceZoom(84.9), 80);
  assert.equal(normalizeInterfaceZoom(85), 80);
  assert.equal(normalizeInterfaceZoom(86), 90);
});

test('interface zoom stepping moves between adjacent presets and clamps at the ends', () => {
  assert.equal(stepInterfaceZoom(100, 1), 110);
  assert.equal(stepInterfaceZoom(100, -1), 90);
  assert.equal(stepInterfaceZoom(50, -1), 50);
  assert.equal(stepInterfaceZoom(50, 1), 67);
  assert.equal(stepInterfaceZoom(150, 1), 150);
  assert.equal(stepInterfaceZoom(150, -1), 125);
});

test('Chrome-style zoom shortcuts match Ctrl on Windows/Linux and Cmd on macOS', () => {
  assert.equal(resolveInterfaceZoomShortcut(keyEvent({ key: '=', ctrlKey: true }), false), 'in');
  assert.equal(
    resolveInterfaceZoomShortcut(keyEvent({ key: '+', shiftKey: true, ctrlKey: true }), false),
    'in',
  );
  assert.equal(
    resolveInterfaceZoomShortcut(keyEvent({ key: '+', code: 'NumpadAdd', ctrlKey: true }), false),
    'in',
  );
  assert.equal(resolveInterfaceZoomShortcut(keyEvent({ key: '-', ctrlKey: true }), false), 'out');
  assert.equal(
    resolveInterfaceZoomShortcut(keyEvent({ key: '_', shiftKey: true, ctrlKey: true }), false),
    'out',
  );
  assert.equal(
    resolveInterfaceZoomShortcut(
      keyEvent({ key: '-', code: 'NumpadSubtract', ctrlKey: true }),
      false,
    ),
    'out',
  );
  assert.equal(resolveInterfaceZoomShortcut(keyEvent({ key: '0', ctrlKey: true }), false), 'reset');
  assert.equal(
    resolveInterfaceZoomShortcut(keyEvent({ key: '0', code: 'Numpad0', ctrlKey: true }), false),
    'reset',
  );

  assert.equal(resolveInterfaceZoomShortcut(keyEvent({ key: '=', metaKey: true }), false), null);
  assert.equal(resolveInterfaceZoomShortcut(keyEvent({ key: '=', ctrlKey: true }), true), null);
  assert.equal(resolveInterfaceZoomShortcut(keyEvent({ key: '=', metaKey: true }), true), 'in');
  assert.equal(resolveInterfaceZoomShortcut(keyEvent({ key: '-', metaKey: true }), true), 'out');
  assert.equal(resolveInterfaceZoomShortcut(keyEvent({ key: '0', metaKey: true }), true), 'reset');
});

test('zoom shortcuts ignore modifiers and keys that do not match', () => {
  assert.equal(
    resolveInterfaceZoomShortcut(keyEvent({ key: '=', ctrlKey: true, altKey: true }), false),
    null,
  );
  assert.equal(resolveInterfaceZoomShortcut(keyEvent({ key: '=', altKey: true }), false), null);
  assert.equal(resolveInterfaceZoomShortcut(keyEvent({ key: '=' }), false), null);
  assert.equal(resolveInterfaceZoomShortcut(keyEvent({ key: 'f', ctrlKey: true }), false), null);
  assert.equal(
    resolveInterfaceZoomShortcut(
      keyEvent({ key: '0', code: 'Numpad0', ctrlKey: true, defaultPrevented: true }),
      false,
    ),
    null,
  );
  assert.equal(
    resolveInterfaceZoomShortcut(
      keyEvent({ key: '0', code: 'Numpad0', ctrlKey: true, isComposing: true }),
      false,
    ),
    null,
  );
  assert.equal(
    resolveInterfaceZoomShortcut(
      keyEvent({ key: 'Insert', code: 'Numpad0', ctrlKey: true }),
      false,
    ),
    null,
  );
  assert.equal(
    resolveInterfaceZoomShortcut(keyEvent({ key: 'ß', code: 'Minus', ctrlKey: true }), false),
    null,
  );
  assert.equal(
    resolveInterfaceZoomShortcut(keyEvent({ key: '´', code: 'Equal', ctrlKey: true }), false),
    null,
  );
});

test('task hotkey validation reserves zoom combinations', () => {
  for (const combo of [
    'Ctrl+=',
    'Ctrl++',
    'Ctrl+Shift+=',
    'Ctrl+Shift++',
    'Ctrl+-',
    'Ctrl+Shift+-',
    'Ctrl+Shift+_',
    'Ctrl+0',
    'Meta+-',
  ]) {
    assert.equal(isReservedInterfaceZoomHotkey(combo), true, combo);
  }

  for (const combo of [
    '',
    'F10',
    'Ctrl+F10',
    'Ctrl+Insert',
    'Alt+-',
    'Ctrl+Alt+-',
    'Ctrl+Shift+A',
  ]) {
    assert.equal(isReservedInterfaceZoomHotkey(combo), false, combo);
  }
});

test('all locales define the interface zoom and reserved hotkey copy', () => {
  const keys = [
    'interfaceZoom',
    'interfaceZoomHint',
    'interfaceZoomShortcut',
    'interfaceZoomReset',
    'interfaceZoomIndicator',
    'interfaceZoomWebHint',
    'interfaceZoomApplyFailed',
    'hotkeysZoomReserved',
    'hotkeysZoomReservedHint',
  ] as const;

  for (const locale of [zhCN, zhTW, enUS, jaJP, koKR]) {
    for (const key of keys) {
      assert.ok(locale.settings[key], key);
    }
  }
});
