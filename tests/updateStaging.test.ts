import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import * as semver from 'semver';

function installer(mac?: {
  running?: boolean;
  starting?: boolean;
  unsupported?: boolean;
  fail?: boolean;
  manual?: boolean;
  mirror?: boolean;
  unknownSource?: boolean;
  noDigest?: boolean;
  recovery?: 'restored' | 'failed' | 'manual';
}) {
  const calls: string[] = [];
  const mirrorDigest = 'a1'.repeat(32);
  const update = {
    versionName: '2.0.0',
    downloadSource: mac?.unknownSource ? undefined : mac?.mirror ? 'mirrorchyan' : 'github',
    sha256: mac?.mirror && !mac.noDigest ? mirrorDigest : undefined,
  };
  let request: Record<string, unknown> | undefined;
  let failedVersion: string | null = null;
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
          backendArch: 'arm64',
          updateInfo: update,
          failedDmgVersion: failedVersion,
          setFailedDmgVersion(version: string | null) {
            failedVersion = version;
          },
          proxySettings: { url: 'http://invalid.test:8090' },
          mirrorChyanSettings: { cdk: mac?.mirror ? 'mock' : '', githubPat: 'fixture' },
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
                ...update,
                image: '/fixture/cache/update.dmg',
                version: '2.0.0',
                restored: mac.recovery === 'restored',
                manual: mac.recovery === 'manual',
              }
            : null;
        }
        if (command === 'get_github_release_by_version') throw new Error('GitHub offline');
        if (command === 'install_dmg') {
          request = payload?.request;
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
    '@tauri-apps/plugin-http': {
      fetch: async (url: string) => {
        assert.equal(new URL(url).hostname, 'mirrorchyan.com');
        calls.push('mirror-check');
        return {
          json: async () => ({
            code: 0,
            data: {
              url: 'https://mirror.invalid/update.dmg',
              version_name: '2.0.0',
              sha256: mirrorDigest,
            },
          }),
        };
      },
    },
    '@tauri-apps/plugin-opener': { openPath: async () => calls.push('open-path') },
    semver,
    i18next: { default: { t: (key: string) => key } },
    './configService': {
      backupConfigBeforeUpdate: async () => {
        calls.push('backup-config');
      },
    },
    './proxyService': {
      proxySettingsForUpdateDownload: () => {
        if (mac?.mirror) throw new Error('Unexpected proxy access');
        return undefined;
      },
      downloadWithProxy: async (url: string, _path: string, opts: { proxyUrl?: string }) => {
        assert.equal(url, 'https://mirror.invalid/update.dmg');
        assert.equal(opts.proxyUrl, undefined);
        calls.push('download');
        return { actual_save_path: '/fixture/cache/update.dmg', session_id: 1 };
      },
    },
  };
  const exports: Record<string, unknown> = {};
  const source = readFileSync(new URL('../src/services/updateService.ts', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  runInNewContext(compiled.outputText, {
    exports,
    URL,
    URLSearchParams,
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
    releaseNote: '',
    downloadSavePath: mac ? '/fixture/cache/update.dmg' : '/fixture/cache/update.zip',
    timestamp: 100,
    ...update,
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
    get request() {
      return request;
    },
    get failedVersion() {
      return failedVersion;
    },
    update,
    mirrorDigest,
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

test('MirrorChyan DMG uses the response digest with GitHub offline and downloads once', async () => {
  const f = installer({ mirror: true });
  f.service.suppressDmgAutoRetry('1.5.0');
  const info = await f.service.checkAndPrepareDownload({
    resourceId: 'example',
    currentVersion: '1.0.0',
    cdk: 'mock',
    githubUrl: 'https://github.com/example/app',
  });
  assert.equal(info?.downloadSource, 'mirrorchyan');
  assert.equal(info?.sha256, f.mirrorDigest);
  const result = await f.service.downloadUpdate({
    url: info!.downloadUrl!,
    savePath: f.options.zipPath,
  });
  assert.ok(result.success);
  assert.equal(f.failedVersion, null);
  assert.equal(f.service.hasInstallFailedInSession(), false);
  f.service.saveDownloadedUpdate(info!, result.actualSavePath);
  const pending = await f.service.getPendingUpdateInfo('1.0.0');
  assert.equal(pending?.downloadSource, 'mirrorchyan');
  assert.equal(pending?.sha256, f.mirrorDigest);
  Object.assign(f.update, pending);
  assert.equal(await f.service.installUpdate(f.options), 'restarting');
  assert.deepEqual(f.calls, ['mirror-check', 'download', 'backup-config', 'install_dmg']);
  assert.equal(f.request?.downloadSource, 'mirrorchyan');
  assert.equal(f.request?.sha256, f.mirrorDigest);
  assert.ok(!('proxy' in f.request!) && !('githubPat' in f.request!));
});

test('a mirror rollback recovers the source and digest without the original pending record', async () => {
  const f = installer({ mirror: true, recovery: 'restored' });
  f.service.clearPendingUpdateInfo();
  await f.service.recoverDmgUpdate();
  const pending = await f.service.getPendingUpdateInfo('1.0.0');
  assert.equal(pending?.downloadSource, 'mirrorchyan');
  assert.equal(pending?.sha256, f.mirrorDigest);
  assert.equal(f.failedVersion, '2.0.0');
});

test('unknown sources and legacy mirror packages with no digest open in Finder', async () => {
  for (const options of [{ unknownSource: true }, { mirror: true, noDigest: true }]) {
    const f = installer(options);
    assert.equal(await f.service.installUpdate(f.options), true);
    assert.deepEqual(f.calls, ['backup-config', 'set_executable', 'open-path']);
  }
});

test('a GitHub DMG never borrows a MirrorChyan digest', async () => {
  const f = installer({});
  f.update.sha256 = f.mirrorDigest;
  assert.equal(await f.service.installUpdate(f.options), 'restarting');
  assert.equal(f.request?.downloadSource, 'github');
  assert.ok(!('sha256' in f.request!));
});
