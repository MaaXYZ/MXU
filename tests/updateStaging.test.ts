import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

function installer(mac?: {
  running?: boolean;
  starting?: boolean;
  unsupported?: boolean;
  fail?: boolean;
  manual?: boolean;
  recovery?: 'restored' | 'failed' | 'manual';
}) {
  const calls: string[] = [];
  const storage = new Map<string, string>();
  let cleanupError: unknown;
  const log = { info() {}, warn() {}, error() {} };
  const dependencies: Record<string, unknown> = {
    '@/stores/appStore': {
      useAppStore: {
        getState: () => ({
          backendOS: mac ? 'macos' : 'windows',
          projectInterface: { github: 'https://github.com/example/app', version: 'v1.0.0' },
          instances: [{ isRunning: mac?.running }],
          instanceStarting: mac?.starting ? { id: 1 } : {},
          mirrorChyanSettings: {},
          autoTasksRanInSession: true,
          resetDownloadState() {
            calls.push('reset-download');
          },
        }),
      },
    },
    '@/utils/logger': { loggers: { app: log } },
    '@/utils/pendingUpdateVersion': { isPendingUpdateObsolete: () => false },
    '@/utils/paths': { joinPath: posix.join, getCacheDir: async () => '/fixture/cache' },
    '@tauri-apps/api/core': {
      invoke: async (
        command: string,
        payload?: { request: { skipStartupTasks: boolean; image: string; version: string } },
      ) => {
        calls.push(command);
        if (command === 'cleanup_extract_dir' && cleanupError) throw cleanupError;
        if (command === 'dmg_recovery') {
          return mac?.recovery
            ? {
                image: '/fixture/cache/update.dmg',
                version: '2.0.0',
                restored: mac.recovery === 'restored',
                manual: mac.recovery === 'manual',
              }
            : null;
        }
        if (command === 'install_dmg') {
          if (mac?.manual) throw 'manual';
          assert.equal(payload?.request.skipStartupTasks, true);
          assert.equal(payload?.request.version, '2.0.0');
          assert.equal(payload?.request.image, '/fixture/cache/update.dmg');
          if (mac?.fail) throw new Error('invalid signature');
          return !mac?.unsupported;
        }
        if (command === 'check_changes_json') return null;
        if (command === 'fallback_update') throw new Error('Unexpected fallback');
      },
    },
    '@tauri-apps/api/path': { dirname: posix.dirname },
    '@tauri-apps/plugin-fs': { exists: async () => true },
    '@tauri-apps/plugin-http': {},
    '@tauri-apps/plugin-opener': { openPath: async () => calls.push('open-path') },
    semver: {},
    i18next: { default: { t: (key: string) => key } },
    './configService': {
      backupConfigBeforeUpdate: async () => {
        calls.push('backup-config');
      },
    },
    './proxyService': {},
  };
  const exports: Record<string, unknown> = {};
  const source = readFileSync(new URL('../src/services/updateService.ts', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  runInNewContext(compiled.outputText, {
    exports,
    require(name: string) {
      assert.ok(Object.hasOwn(dependencies, name), 'Unexpected dependency ' + name);
      return dependencies[name];
    },
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
  });
  const service = exports as unknown as typeof import('../src/services/updateService.ts');
  const pending = {
    versionName: '2.0.0',
    releaseNote: '',
    downloadSavePath: mac ? '/fixture/cache/update.dmg' : '/fixture/cache/update.zip',
    timestamp: 100,
  };
  service.savePendingUpdateInfo(pending);
  const options = {
    zipPath: pending.downloadSavePath,
    targetDir: '/fixture/app',
    dataPath: '/fixture',
    newVersion: pending.versionName,
  };
  return {
    calls,
    storage,
    service,
    options,
    failCleanup(error?: unknown) {
      cleanupError = error;
    },
  };
}

test('failed staging cleanup preserves the pending package and aborts before extraction or apply', async () => {
  const fixture = installer();
  const pending = fixture.storage.get('mxu-pending-update');
  fixture.failCleanup('The previous changes.json is still in use');
  await assert.rejects(fixture.service.installUpdate(fixture.options), (error: Error) => {
    assert.equal(error.name, 'UpdateInstallError');
    assert.equal((error as Error & { code: string }).code, 'extractFailed');
    assert.match(error.message, /changes.json is still in use/);
    return true;
  });
  assert.deepEqual(fixture.calls, ['validate_update_target', 'cleanup_extract_dir']);
  assert.equal(fixture.storage.get('mxu-pending-update'), pending);
  assert.equal(fixture.service.hasInstallFailedInSession(), true);
});

test('a manual retry after staging is released can extract and install the saved package', async () => {
  const fixture = installer();
  fixture.failCleanup(new Error('File in use'));
  await assert.rejects(fixture.service.installUpdate(fixture.options));

  fixture.failCleanup();
  fixture.calls.length = 0;
  assert.equal(await fixture.service.installUpdate(fixture.options), true);
  assert.deepEqual(fixture.calls, [
    'validate_update_target',
    'cleanup_extract_dir',
    'extract_zip',
    'backup-config',
    'check_changes_json',
    'apply_full_update',
    'cleanup_extract_dir',
    'move_update_package_to_old',
    'cleanup_update_artifacts',
  ]);
  assert.equal(fixture.storage.has('mxu-pending-update'), false);
});

test('macOS hands off a DMG without opening Finder or reporting completion', async () => {
  const { service, options, calls } = installer({});
  const progress: string[] = [];
  assert.equal(
    await service.installUpdate({ ...options, onProgress: (stage) => progress.push(stage) }),
    'restarting',
  );
  assert.deepEqual(calls, ['backup-config', 'install_dmg']);
  assert.deepEqual(progress, ['preparingDmg']);
  assert.equal(service.peekUpdateCompleteInfo()?.requireVersionCheck, true);
  assert.equal(service.peekUpdateCompleteInfo()?.dmgRestart, true);
});

test('running and starting tasks block DMG installation', async () => {
  for (const flags of [{ starting: true }, { running: true }]) {
    const { service, options, calls } = installer(flags);
    await assert.rejects(service.installUpdate(options), /dmgBusy/);
    assert.ok(!calls.includes('install_dmg'));
    assert.equal(service.peekUpdateCompleteInfo(), null);
  }
});

test('failed verification leaves the image unopened and clears the restart marker', async () => {
  const { service, options, calls } = installer({ fail: true });
  await assert.rejects(service.installUpdate(options), /dmgFailed/);
  assert.ok(!calls.includes('open-path'));
  assert.equal(service.peekUpdateCompleteInfo(), null);
});

test('portable clients still use the system opener', async () => {
  const { service, options, calls } = installer({ unsupported: true });
  assert.equal(await service.installUpdate(options), true);
  assert.equal(calls.at(-1), 'open-path');
  assert.equal(service.peekUpdateCompleteInfo(), null);
});

test('verification failure preserves the cached DMG for an explicit retry', async () => {
  const { service, options } = installer({ fail: true });
  await assert.rejects(service.installUpdate(options), /dmgFailed/);
  const pending = await service.getPendingUpdateInfo('1.0.0');
  assert.equal(pending?.downloadSavePath, options.zipPath);
  assert.equal(pending?.dmgRetry, 'dmgFailed');
});

test('permission failures leave the image available for Finder without mounting it', async () => {
  const { service, options, calls } = installer({ manual: true });
  await assert.rejects(service.installUpdate(options), /dmgManual/);
  assert.equal((await service.getPendingUpdateInfo('1.0.0'))?.dmgRetry, 'dmgManual');
  assert.ok(!calls.includes('open-path'));
});

test('the old client can restore retry state after the new WebView consumed both markers', async () => {
  const { service, options } = installer({ recovery: 'restored' });
  await service.installUpdate(options);
  service.consumeUpdateCompleteInfo();
  service.clearPendingUpdateInfo();
  assert.equal(await service.recoverDmgUpdate(), true);
  assert.equal(service.hasInstallFailedInSession(), true);
  const pending = await service.getPendingUpdateInfo('1.0.0');
  assert.equal(pending?.dmgRetry, 'dmgRestored');
  assert.equal(pending?.downloadSavePath, options.zipPath);
});

test('a pre-swap failure is not reported as a rollback', async () => {
  const { service } = installer({ recovery: 'failed' });
  await service.recoverDmgUpdate();
  assert.equal((await service.getPendingUpdateInfo('1.0.0'))?.dmgRetry, 'dmgFailed');
});
