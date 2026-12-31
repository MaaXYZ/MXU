import type { AppState, UpdateInfo } from '@/stores/types';
import type { ProjectInterface } from '@/types/interface';
import type { CheckAndDownloadOptions } from './updateService';

type AutoUpdateCheckState = Pick<
  AppState,
  | 'projectInterface'
  | 'failedInstall'
  | 'updateInfo'
  | 'updateCheckLoading'
  | 'setUpdateCheckLoading'
  | 'downloadStatus'
  | 'installStatus'
  | 'mirrorChyanSettings'
  | 'proxySettings'
>;

interface AutoUpdateCheckDependencies {
  getState: () => AutoUpdateCheckState;
  checkAndPrepareDownload: (options: CheckAndDownloadOptions) => Promise<UpdateInfo | null>;
  onResult: (result: UpdateInfo) => void;
  onRetainedPackageCdkError: (code: 7001 | 7003) => void;
  isCancelled?: () => boolean;
}

function isUpdateBusy(state: AutoUpdateCheckState): boolean {
  if (
    state.failedInstall?.dmg &&
    state.failedInstall.version === state.updateInfo?.versionName &&
    state.downloadStatus === 'completed' &&
    (state.installStatus === 'failed' || state.installStatus === 'idle')
  ) {
    return false;
  }
  return (
    state.downloadStatus === 'downloading' ||
    state.downloadStatus === 'completed' ||
    state.installStatus !== 'idle'
  );
}

// 启动检查和定时检查共用互斥状态，响应返回后再次确认检查参数仍然有效。
export async function runAutoUpdateCheck(
  project: ProjectInterface,
  {
    getState,
    checkAndPrepareDownload,
    onResult,
    onRetainedPackageCdkError,
    isCancelled,
  }: AutoUpdateCheckDependencies,
): Promise<void> {
  const { mirrorchyan_rid: resourceId, version: currentVersion, github, name } = project;
  if (!resourceId || !currentVersion || isCancelled?.()) return;

  const state = getState();
  if (state.updateCheckLoading || isUpdateBusy(state)) return;
  state.setUpdateCheckLoading(true);
  const { mirrorChyanSettings, proxySettings } = state;

  try {
    const result = await checkAndPrepareDownload({
      resourceId,
      currentVersion,
      cdk: mirrorChyanSettings.cdk || undefined,
      channel: mirrorChyanSettings.channel,
      userAgent: 'MXU',
      githubUrl: github,
      githubPat: mirrorChyanSettings.githubPat || undefined,
      proxyUrl: proxySettings?.url,
      projectName: name,
    });

    const current = getState();
    // 比较实际参数，避免其他客户端同步等价配置时误丢弃结果。
    if (
      isCancelled?.() ||
      isUpdateBusy(current) ||
      current.projectInterface?.mirrorchyan_rid !== resourceId ||
      current.projectInterface.version !== currentVersion ||
      current.projectInterface.github !== github ||
      current.projectInterface.name !== name ||
      current.mirrorChyanSettings.cdk !== mirrorChyanSettings.cdk ||
      current.mirrorChyanSettings.channel !== mirrorChyanSettings.channel ||
      current.mirrorChyanSettings.githubPat !== mirrorChyanSettings.githubPat ||
      current.proxySettings?.url !== proxySettings?.url
    ) {
      return;
    }

    if (!result) return;
    // 保留旧 DMG 的手动重试入口。切换频道后，只跳过失败的那个版本。
    if (
      current.failedInstall?.dmg &&
      (!result.hasUpdate ||
        !result.downloadUrl ||
        result.versionName.replace(/^v/i, '') === current.failedInstall.version.replace(/^v/i, ''))
    ) {
      // CDK 过期或下载额度耗尽时单独提示，不用新的检查结果覆盖旧包的重试状态。
      if (result.errorCode === 7001 || result.errorCode === 7003) {
        onRetainedPackageCdkError(result.errorCode);
      }
      return;
    }
    onResult(result);
  } finally {
    state.setUpdateCheckLoading(false);
  }
}
