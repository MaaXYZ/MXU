import { useAppStore } from '@/stores/appStore';
import { loggers } from '@/utils/logger';
import { checkProjectUpdate } from './autoUpdateCheck';
import { checkAndPrepareDownload, downloadUpdate, isDebugVersion } from './updateService';

export async function checkForUpdatesManually() {
  const state = useAppStore.getState();
  const project = state.projectInterface;
  if (!project || import.meta.env.DEV || isDebugVersion(project.version)) return;
  if (state.installStatus === 'installing' || state.updateCheckLoading) return;
  if (state.downloadStatus === 'completed') return state.setShowInstallConfirmModal(true);
  if (state.downloadStatus === 'downloading') return state.setShowUpdateDialog(true);

  try {
    const result = await checkProjectUpdate(project, {
      getState: useAppStore.getState,
      checkAndPrepareDownload,
    });
    if (!result) return result;
    state.setUpdateInfo(result);
    if (result.hasUpdate && result.downloadUrl) void downloadUpdate(result, 'settings');
    if (result.hasUpdate || result.errorCode) state.setShowUpdateDialog(true);
    return result;
  } catch (err) {
    loggers.app.warn('检查更新失败', err);
    return null;
  }
}
