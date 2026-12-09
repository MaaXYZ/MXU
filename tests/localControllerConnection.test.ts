import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ControllerItem, SavedDeviceInfo } from '../src/types/interface.ts';
import {
  buildLocalControllerConfig,
  getLocalControllerConnection,
  getLocalControllerType,
  supportsLocalControllerConnections,
} from '../src/utils/localControllerConnection.ts';

const adb: ControllerItem = { name: 'Phone', type: 'Adb', display_raw: true };
const win32: ControllerItem = { name: 'Desktop', type: 'Win32', display_long_side: 1920 };

test('local controller connections start with 6.1.0-beta.1', () => {
  for (const version of [null, 'unknown', 'v6.0.0', '6.1.0-alpha.1', 'v6.1.0-beta.0']) {
    assert.equal(supportsLocalControllerConnections(version), false, String(version));
  }
  for (const version of ['v6.1.0-beta.1', '6.1.0-beta.2', 'v6.1.0', '6.2.0-beta.1']) {
    assert.equal(supportsLocalControllerConnections(version), true, version);
  }
});

test('older saved configurations keep their native connection, and overrides match only their PI type', () => {
  assert.equal(getLocalControllerType(adb.type), 'HarmonyOS');
  assert.equal(getLocalControllerType(win32.type), 'Win32ChildSession');
  assert.equal(getLocalControllerType('MacOS'), undefined);
  assert.equal(getLocalControllerConnection(adb, { adbDeviceName: 'ADB emulator' }), undefined);
  const saved: SavedDeviceInfo = JSON.parse(
    '{"adbDeviceName":"ADB emulator","localConnection":{"type":"HarmonyOS","serial":""}}',
  );
  assert.deepEqual(getLocalControllerConnection(adb, saved), { type: 'HarmonyOS', serial: '' });
  assert.equal(getLocalControllerConnection(win32, saved), undefined);
});

test('runtime configs keep display options and never contain a client-provided executable or provider input', () => {
  assert.deepEqual(buildLocalControllerConfig(adb, { type: 'HarmonyOS', serial: '  ' }), {
    type: 'HarmonyOS',
    serial: '',
    display_short_side: undefined,
    display_raw: true,
  });
  const injectedHdc = {
    type: 'HarmonyOS' as const,
    serial: '  192.168.0.4:8710  ',
    hdc_path: '/ignored/hdc',
  };
  assert.deepEqual(buildLocalControllerConfig(adb, injectedHdc), {
    type: 'HarmonyOS',
    serial: '192.168.0.4:8710',
    display_short_side: undefined,
    display_raw: true,
  });
  const injectedProvider = {
    type: 'Win32ChildSession' as const,
    connection: 'sentinel-provider-descriptor',
  };
  assert.deepEqual(buildLocalControllerConfig(win32, injectedProvider), {
    type: 'Win32ChildSession',
    display_short_side: undefined,
    display_long_side: 1920,
  });
});
