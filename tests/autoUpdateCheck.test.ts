import { test } from 'node:test';
import assert from 'node:assert/strict';

import { runAutoUpdateCheck } from '../src/services/autoUpdateCheck.ts';
import type { UpdateInfo } from '../src/stores/types.ts';
import type { CheckAndDownloadOptions } from '../src/services/updateService.ts';
import type { ProjectInterface } from '../src/types/interface.ts';

type Dependencies = Parameters<typeof runAutoUpdateCheck>[1];
type CheckState = ReturnType<Dependencies['getState']>;

function createCheck() {
  const project: ProjectInterface = {
    interface_version: 2,
    name: 'Example',
    mirrorchyan_rid: 'example',
    version: 'v1.0.0',
    github: 'https://github.com/example/app',
    controller: [],
    resource: [],
    task: [],
  };
  let state: CheckState = {
    projectInterface: project,
    failedInstall: null,
    updateInfo: null,
    updateCheckLoading: false,
    setUpdateCheckLoading: (loading) => {
      state = { ...state, updateCheckLoading: loading };
    },
    downloadStatus: 'idle',
    installStatus: 'idle',
    mirrorChyanSettings: { cdk: '', channel: 'stable' },
    proxySettings: undefined,
  };
  let resolve!: (result: UpdateInfo | null) => void;
  let reject!: (error: Error) => void;
  const pending = new Promise<UpdateInfo | null>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  const requests: CheckAndDownloadOptions[] = [];
  const results: UpdateInfo[] = [];
  const retainedPackageCdkErrors: number[] = [];
  const dependencies: Dependencies = {
    getState: () => state,
    checkAndPrepareDownload: (options) => {
      requests.push(options);
      return pending;
    },
    onResult: (result) => results.push(result),
    onRetainedPackageCdkError: (code) => retainedPackageCdkErrors.push(code),
  };

  return {
    project,
    dependencies,
    requests,
    results,
    retainedPackageCdkErrors,
    resolve,
    reject,
    get state() {
      return state;
    },
    setState(changes: Partial<CheckState>) {
      state = { ...state, ...changes };
    },
  };
}

const update: UpdateInfo = {
  hasUpdate: true,
  versionName: 'v3.0.0',
  releaseNote: 'New release',
  downloadUrl: 'https://example.com/v3.zip',
};

test('overlapping startup and scheduled checks share one request and cannot overwrite its result', async () => {
  const check = createCheck();
  const startup = runAutoUpdateCheck(check.project, check.dependencies);
  assert.equal(check.state.updateCheckLoading, true);

  await runAutoUpdateCheck(check.project, check.dependencies);
  assert.equal(check.requests.length, 1);
  assert.equal(check.state.updateCheckLoading, true);

  check.resolve(update);
  await startup;
  assert.deepEqual(check.results, [update]);
  assert.equal(check.state.updateCheckLoading, false);
});

test('an active manual check keeps ownership of the shared loading state', async () => {
  const check = createCheck();
  check.setState({ updateCheckLoading: true });
  await runAutoUpdateCheck(check.project, check.dependencies);
  assert.equal(check.requests.length, 0);
  assert.equal(check.state.updateCheckLoading, true);
});

test('automatic checks leave active downloads, pending packages and installations alone', async () => {
  for (const status of [
    { downloadStatus: 'downloading' },
    { downloadStatus: 'completed' },
    { installStatus: 'installing' },
    { installStatus: 'completed' },
    { installStatus: 'failed' },
  ] satisfies Partial<CheckState>[]) {
    const check = createCheck();
    check.setState(status);
    await runAutoUpdateCheck(check.project, check.dependencies);
    assert.equal(check.requests.length, 0);
    assert.equal(check.state.updateCheckLoading, false);
  }
});

test('failed and empty responses release the loading state for the next check', async () => {
  const check = createCheck();
  const first = runAutoUpdateCheck(check.project, check.dependencies);
  check.reject(new Error('Network failed'));
  await assert.rejects(first, /Network failed/);
  assert.equal(check.state.updateCheckLoading, false);

  const retry = runAutoUpdateCheck(check.project, {
    ...check.dependencies,
    checkAndPrepareDownload: async () => null,
  });
  await retry;
  assert.equal(check.state.updateCheckLoading, false);
  assert.equal(check.results.length, 0);
});

test('startup and scheduled responses are discarded when their update parameters change', async () => {
  const changes: Partial<CheckState>[] = [
    { mirrorChyanSettings: { cdk: 'new-cdk', channel: 'stable' } },
    { mirrorChyanSettings: { cdk: '', channel: 'beta' } },
    { mirrorChyanSettings: { cdk: '', channel: 'stable', githubPat: 'new-pat' } },
    { proxySettings: { url: 'http://localhost:8080' } },
  ];
  for (const change of changes) {
    const check = createCheck();
    const request = runAutoUpdateCheck(check.project, check.dependencies);
    check.setState(change);
    check.resolve(update);
    await request;
    assert.equal(check.results.length, 0);
    assert.equal(check.state.updateCheckLoading, false);
  }
});

test('replacing the loaded project or beginning a download invalidates an in-flight result', async () => {
  for (const change of ['project', 'download'] as const) {
    const check = createCheck();
    const request = runAutoUpdateCheck(check.project, check.dependencies);
    check.setState(
      change === 'project'
        ? { projectInterface: { ...check.project, version: 'v2.0.0' } }
        : { downloadStatus: 'downloading' },
    );
    check.resolve(update);
    await request;
    assert.equal(check.results.length, 0);
    assert.equal(check.state.updateCheckLoading, false);
  }
});

test('cancelling a scheduled check discards its eventual result', async () => {
  const check = createCheck();
  let cancelled = false;
  const request = runAutoUpdateCheck(check.project, {
    ...check.dependencies,
    isCancelled: () => cancelled,
  });
  cancelled = true;
  check.resolve(update);
  await request;
  assert.equal(check.results.length, 0);
  assert.equal(check.state.updateCheckLoading, false);
});

test('equivalent settings synchronized from another client still allow the result', async () => {
  const check = createCheck();
  const request = runAutoUpdateCheck(check.project, check.dependencies);
  check.setState({
    projectInterface: { ...check.project },
    mirrorChyanSettings: { ...check.state.mirrorChyanSettings },
  });
  check.resolve(update);
  await request;
  assert.deepEqual(check.results, [update]);
});

for (const path of ['pending', 'closed', 'discarded'] as const) {
  test('DMG failure permits the next automatic download after ' + path, async () => {
    const check = createCheck();
    const failed = { ...update, versionName: 'v2.0.0' };
    check.setState({
      updateInfo: failed,
      failedInstall: { version: failed.versionName, dmg: true },
      downloadStatus: path === 'discarded' ? 'idle' : 'completed',
      installStatus: path === 'pending' ? 'failed' : 'idle',
    });
    const run = (result: UpdateInfo) =>
      runAutoUpdateCheck(check.project, {
        ...check.dependencies,
        checkAndPrepareDownload: async () => result,
      });
    await run(failed);
    await run({ ...failed, versionName: '2.0.0' });
    await run({ ...update, downloadUrl: undefined });
    await run(update);
    check.setState({ downloadStatus: 'downloading', updateInfo: update });
    await run(update);
    assert.deepEqual(check.results, [update]);
  });
}

test('a failed beta does not prevent an available stable update after a channel switch', async () => {
  const check = createCheck();
  check.setState({ failedInstall: { version: 'v4.0.0-beta.1', dmg: true } });
  const request = runAutoUpdateCheck(check.project, check.dependencies);
  check.resolve(update);
  await request;
  assert.deepEqual(check.results, [update]);
});

test('starting a manual retry while checking preserves the active installer', async () => {
  const check = createCheck();
  check.setState({
    failedInstall: { version: 'v2.0.0', dmg: true },
    updateInfo: { ...update, versionName: 'v2.0.0' },
    downloadStatus: 'completed',
  });
  const req = runAutoUpdateCheck(check.project, check.dependencies);
  check.setState({ installStatus: 'installing' });
  check.resolve(update);
  await req;
  assert.equal(check.requests.length, 1);
  assert.deepEqual(check.results, []);
});

for (const code of [7001, 7003] as const) {
  test(`CDK error ${code} notifies separately without replacing a retained DMG`, async () => {
    const check = createCheck();
    const failed = { ...update, versionName: 'v2.0.0' };
    const failedInstall = { version: failed.versionName, dmg: true };
    check.setState({
      updateInfo: failed,
      failedInstall,
      downloadStatus: 'completed',
      installStatus: 'failed',
    });
    const error = { ...update, downloadUrl: undefined, errorCode: code };
    await runAutoUpdateCheck(check.project, {
      ...check.dependencies,
      checkAndPrepareDownload: async () => error,
    });
    assert.deepEqual(check.retainedPackageCdkErrors, [code]);
    assert.deepEqual(check.results, []);
    assert.equal(check.state.updateInfo, failed);
    assert.equal(check.state.failedInstall, failedInstall);
    assert.equal(check.state.downloadStatus, 'completed');
    assert.equal(check.state.installStatus, 'failed');
    assert.equal(check.state.updateCheckLoading, false);
    await runAutoUpdateCheck(check.project, {
      ...check.dependencies,
      checkAndPrepareDownload: async () => update,
    });
    assert.deepEqual(check.results, [update]);
  });
}

test('a stale CDK error is not shown when the key changes during a check', async () => {
  const check = createCheck();
  const failed = { ...update, versionName: 'v2.0.0' };
  check.setState({
    updateInfo: failed,
    failedInstall: { version: failed.versionName, dmg: true },
    downloadStatus: 'completed',
    installStatus: 'failed',
  });
  const request = runAutoUpdateCheck(check.project, check.dependencies);
  check.setState({ mirrorChyanSettings: { cdk: 'replacement', channel: 'stable' } });
  check.resolve({ ...update, downloadUrl: undefined, errorCode: 7001 });
  await request;
  assert.deepEqual(check.retainedPackageCdkErrors, []);
  assert.deepEqual(check.results, []);
});

test('CDK error without retained DMG follows the ordinary result path', async () => {
  const check = createCheck();
  const request = runAutoUpdateCheck(check.project, check.dependencies);
  const error = { ...update, downloadUrl: undefined, errorCode: 7003 };
  check.resolve(error);
  await request;
  assert.deepEqual(check.retainedPackageCdkErrors, []);
  assert.deepEqual(check.results, [error]);
});
