import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import * as semver from 'semver';

const mirrorDigest = 'a1'.repeat(32);
const image = '/fixture/cache/update.dmg';
const mirror = {
  url: 'https://mirror.invalid/update.dmg',
  version_name: '2.0.0',
  sha256: mirrorDigest,
};
const expected = { image, version: mirror.version_name, skipStartupTasks: true };

function installer(mac?: {
  unsupported?: boolean;
  error?: string;
  source?: 'mirrorchyan' | 'github' | 'unknown';
  previous?: Promise<void>;
  recovery?: 'dmgRestored' | 'dmgFailed' | 'dmgManual';
}) {
  const calls: string[] = [];
  const downloadSource = mac?.source === 'unknown' ? undefined : (mac?.source ?? 'github');
  const update = {
    versionName: mirror.version_name,
    hasUpdate: true,
    downloadSource,
    releaseNote: 'notes',
    sha256: downloadSource === 'mirrorchyan' ? mirrorDigest : undefined,
  };
  const state = {
    backendOS: mac ? 'macos' : 'windows',
    backendArch: 'arm64',
    autoTasksRanInSession: true,
    projectInterface: { github: 'https://github.com/example/app', version: 'v1.0.0' },
    instances: [{ isRunning: false }],
    instanceStarting: { id: 0 },
    updateInfo: update,
    proxySettings: { url: 'http://invalid.test:8090' },
    mirrorChyanSettings: {
      cdk: downloadSource === 'mirrorchyan' ? 'mock' : '',
      githubPat: 'fixture',
    },
    downloadStatus: 'idle',
    setDownloadStatus(status: string) {
      state.downloadStatus = status;
    },
    setDownloadProgress() {},
    setDownloadSavePath() {},
    failedInstall: null as null | { version: string; dmg: boolean },
    setFailedInstall(failure: typeof state.failedInstall) {
      state.failedInstall = failure;
    },
    resetDownloadState() {
      calls.push('reset-download');
    },
  };
  const requests: Record<string, unknown>[] = [];
  const storage = new Map<string, string>();
  let cleanupError: unknown;
  const log = { info() {}, warn() {}, error() {} };
  const dependencies: Record<string, unknown> = {
    '@/stores/appStore': { useAppStore: { getState: () => state } },
    '@/utils/logger': { loggers: { app: log } },
    '@/utils/pendingUpdateVersion': { isPendingUpdateObsolete: () => false },
    '@/utils/paths': { joinPath: posix.join, getCacheDir: async () => '/fixture/cache' },
    '@tauri-apps/api/core': {
      invoke: async (command: string, { request }: { request?: Record<string, unknown> } = {}) => {
        calls.push(command);
        if (command === 'cleanup_extract_dir' && cleanupError) throw cleanupError;
        if (command === 'dmg_recovery')
          return mac?.recovery && { ...update, downloadSavePath: image, dmgRetry: mac.recovery };
        if (command === 'get_github_release_by_version') throw new Error('GitHub offline');
        if (command === 'install_dmg') {
          requests.push(request!);
          if (mac?.error) throw mac.error;
          return !mac?.unsupported;
        }
        if (command === 'check_changes_json') return null;
        if (command === 'fallback_update') throw new Error('Unexpected fallback');
      },
    },
    '@tauri-apps/api/event': { listen: async () => () => {} },
    '@tauri-apps/api/path': { dirname: posix.dirname },
    '@tauri-apps/plugin-fs': { exists: async () => true },
    '@tauri-apps/plugin-http': {
      fetch: async (url: string) => {
        assert.equal(new URL(url).hostname, 'mirrorchyan.com');
        calls.push('mirror-check');
        return { json: async () => ({ code: 0, data: mirror }) };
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
      proxySettingsForUpdateDownload: (source: string) =>
        source === 'github' && !state.mirrorChyanSettings.cdk ? state.proxySettings : undefined,
      downloadWithProxy: async (url: string, _path: string, opts: { proxyUrl?: string }) => {
        if (mac?.previous && url !== mirror.url) {
          await mac.previous;
          return { actual_save_path: 'old.dmg', session_id: 1 };
        }
        assert.equal(url, mirror.url);
        assert.equal(opts.proxyUrl, undefined);
        calls.push('download');
        return { actual_save_path: image, session_id: 1 };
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
    downloadSavePath: mac ? image : '/fixture/cache/update.zip',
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

    state,
    requests,
    update,
    install: () => service.installUpdate(options),
    pending: () => service.getPendingUpdateInfo('1.0.0'),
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
  assert.deepEqual({ ...fixture.state.failedInstall }, { version: '2.0.0', dmg: false });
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

test('GitHub handoff uses the current version, never a stale mirror digest', async () => {
  const f = installer({});
  f.update.sha256 = mirrorDigest;
  const progress: string[] = [];
  const result = await f.service.installUpdate({
    ...f.options,
    onProgress: (step) => progress.push(step),
  });
  assert.equal(result, 'restarting');
  assert.deepEqual(progress, ['preparingDmg']);
  assert.deepEqual(f.calls, ['backup-config', 'install_dmg']);
  const proxy = f.state.proxySettings.url;
  assert.deepEqual(
    { ...f.requests[0] },
    { ...expected, downloadSource: 'github', githubPat: 'fixture', proxy },
  );
  const marker = f.service.peekUpdateCompleteInfo();
  assert.ok(marker?.requireVersionCheck && marker.dmgRestart);
});

test('a running or starting task prevents handoff', async () => {
  for (const starting of [true, false]) {
    const f = installer({});
    f.state.instances[0].isRunning = !starting;
    f.state.instanceStarting.id = Number(starting);
    await assert.rejects(f.install(), /dmgBusy/);
    assert.deepEqual(f.calls, ['backup-config']);
    assert.equal(f.service.peekUpdateCompleteInfo(), null);
  }
});

for (const [error, reason] of [
  ['invalid signature', 'dmgFailed'],
  ['manual', 'dmgManual'],
  ['busy', 'dmgBusy'],
]) {
  test(error + ' keeps the unopened DMG for manual retry', async () => {
    const f = installer({ error });
    await assert.rejects(f.install(), new RegExp(reason));
    assert.deepEqual(f.calls, ['backup-config', 'install_dmg']);
    assert.equal(f.service.peekUpdateCompleteInfo(), null);
    const pending = await f.pending();
    assert.equal(pending?.downloadSavePath, image);
    assert.equal(pending?.dmgRetry, reason);
    assert.equal(f.state.failedInstall?.version, '2.0.0');
  });
}

test('portable apps, unknown sources and legacy mirrors without a digest use Finder', async () => {
  for (const options of [
    { unsupported: true },
    { source: 'unknown' },
    { source: 'mirrorchyan' },
  ] as const) {
    const f = installer(options);
    f.update.sha256 = undefined;
    assert.equal(await f.install(), true);
    assert.equal(f.calls.at(-1), 'open-path');
    assert.equal(f.requests.length, 'unsupported' in options ? 1 : 0);
    assert.equal(f.service.peekUpdateCompleteInfo(), null);
  }
});

test('recovery restores cleared retry metadata and distinguishes pre-swap failure from rollback', async () => {
  for (const recovery of ['dmgRestored', 'dmgFailed', 'dmgManual'] as const) {
    const f = installer({ source: 'mirrorchyan', recovery });
    await f.install();
    f.service.consumeUpdateCompleteInfo();
    f.service.clearPendingUpdateInfo();
    assert.ok(await f.service.recoverDmgUpdate());
    const pending = await f.pending();
    assert.equal(pending?.dmgRetry, recovery);
    assert.equal(pending?.downloadSavePath, image);
    assert.equal(pending?.downloadSource, 'mirrorchyan');
    assert.equal(pending?.sha256, mirrorDigest);
    assert.equal(f.state.failedInstall?.version, '2.0.0');
  }
});

test('MirrorChyan downloads once and installs with GitHub offline and a hidden proxy', async () => {
  const f = installer({ source: 'mirrorchyan' });
  f.state.failedInstall = { version: '1.5.0', dmg: true };
  const info = await f.service.checkAndPrepareDownload({
    resourceId: 'example',
    currentVersion: '1.0.0',
    cdk: 'mock',
    githubUrl: f.state.projectInterface.github,
  });
  assert.ok(info?.downloadUrl);
  await Promise.all([f.service.downloadUpdate(info, 'settings'), f.service.downloadUpdate(info)]);
  assert.equal(f.state.downloadStatus, 'completed');
  assert.equal(f.state.failedInstall, null);
  const pending = await f.pending();
  assert.equal(pending?.sha256, mirrorDigest);
  assert.equal(pending?.downloadSource, 'mirrorchyan');
  assert.ok(!('downloadUrl' in pending!));
  Object.assign(f.update, pending);
  assert.equal(await f.install(), 'restarting');
  assert.deepEqual(f.calls, ['mirror-check', 'download', 'backup-config', 'install_dmg']);
  assert.deepEqual(
    { ...f.requests[0] },
    { ...expected, downloadSource: 'mirrorchyan', sha256: mirrorDigest },
  );
});

test('a cancelled GitHub download cannot replace a newer MirrorChyan package', async () => {
  let finish!: () => void;
  const previous = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const { service, update, state } = installer({ previous });
  const old = service.downloadUpdate({ ...update, downloadUrl: 'https://github.invalid/old.dmg' });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.ok(await service.cancelDownload());
  state.mirrorChyanSettings.cdk = 'mock';
  await service.downloadUpdate({
    ...update,
    downloadUrl: mirror.url,
    downloadSource: 'mirrorchyan',
    sha256: mirrorDigest,
  });
  finish();
  await old;
  const pending = await service.getPendingUpdateInfo('1.0.0');
  assert.equal(pending?.downloadSavePath, image);
  assert.equal(pending?.sha256, mirrorDigest);
  assert.equal(state.downloadStatus, 'completed');
});
