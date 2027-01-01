import { useState, useCallback } from 'react';
import { isTauri } from '@/utils/paths';
import { loggers } from '@/utils/logger';
import { useAppStore } from '@/stores/appStore';
import { maaService } from '@/services/maaService';

export type ExportStatus = 'idle' | 'exporting' | 'success' | 'error';

export interface ExportLogsState {
  show: boolean;
  status: ExportStatus;
  zipPaths?: string[];
  error?: string;
}

export function useExportLogs() {
  const projectInterface = useAppStore((state) => state.projectInterface);
  const [exportModal, setExportModal] = useState<ExportLogsState>({
    show: false,
    status: 'idle',
  });

  const handleExportLogs = useCallback(async () => {
    if (!isTauri()) {
      loggers.ui.warn('仅 Tauri 环境支持导出日志');
      return;
    }

    setExportModal({ show: true, status: 'exporting' });
    try {
      await maaService.registerLogSecrets();
      const { invoke } = await import('@tauri-apps/api/core');
      const zipPaths = await invoke<string[]>('export_logs', {
        projectName: projectInterface?.name,
        projectVersion: projectInterface?.version,
      });
      loggers.ui.info('日志已导出:', zipPaths);

      setExportModal({ show: true, status: 'success', zipPaths });

      // 打开所在目录并选中全部分卷
      const { revealItemInDir } = await import('@tauri-apps/plugin-opener');
      await revealItemInDir(zipPaths);
    } catch (err) {
      loggers.ui.error('导出日志失败:', err);
      setExportModal({
        show: true,
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }, [projectInterface?.name, projectInterface?.version]);

  const closeExportModal = useCallback(() => {
    setExportModal({ show: false, status: 'idle' });
  }, []);

  const openExportedFile = useCallback(async () => {
    if (!exportModal.zipPaths) return;
    try {
      const { revealItemInDir } = await import('@tauri-apps/plugin-opener');
      await revealItemInDir(exportModal.zipPaths);
    } catch (err) {
      loggers.ui.error('打开导出文件失败:', err);
    }
  }, [exportModal.zipPaths]);

  return {
    exportModal,
    handleExportLogs,
    closeExportModal,
    openExportedFile,
  };
}
