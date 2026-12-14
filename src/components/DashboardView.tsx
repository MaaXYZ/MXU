import { useState, useEffect, useRef, useCallback, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import {
  LayoutGrid,
  Monitor,
  Play,
  Pause,
  RefreshCw,
  Download,
  Unplug,
  Maximize2,
  Copy,
  X,
  Wifi,
  WifiOff,
  CheckCircle,
  Loader2,
  StopCircle,
  AlignLeft,
  AlignCenter,
  AlignRight,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import clsx from 'clsx';
import { useAppStore } from '@/stores/appStore';
import { maaService } from '@/services/maaService';
import { preservesTaskRun } from '@/utils/taskErrors';
import { buildTaskOptionSummary } from '@/services/telemetryService';
import { collectPasswordPlaintextsFromRunnableTasks } from '@/utils/passwordOptionValues';
import { ContextMenu, useContextMenu, type MenuItem } from './ContextMenu';
import { FrameRateSelector, getFrameInterval } from './FrameRateSelector';
import { resolveI18nText } from '@/services/contentResolver';
import { loggers, generateTaskPipelineOverride } from '@/utils';
import type { TaskConfig } from '@/types/maa';
import { normalizeAgentConfigs } from '@/types/interface';
import type { PretaskItem } from '@/types/interface';
import { getLinuxDeviceName } from '@/utils/controller';
import { getInterfaceLangKey } from '@/i18n';
import { getMxuSpecialTask } from '@/types/specialTasks';
import { useObjectUrl } from '@/hooks/useObjectUrl';
import { useScreenshotStream } from '@/hooks/useScreenshotStream';
import {
  isPretaskName,
  getPretaskItem,
  buildPretaskArgs,
  isQueueTaskCompatible,
} from '@/types/pretasks';
import { getWeekdayOf, filterTasksForRun, createTaskRunSelection } from '@/utils/taskRunFilter';
import { resolveTaskLabel } from '@/utils/taskLabel';
import { useCurrentWeekday } from '@/hooks/useCurrentWeekday';
import { startGlobalCallbackListener } from '@/components/connection/callbackCache';
import { stopInstanceTasks } from '@/services/taskStopService';
import { buildPiEnvVars } from '@/utils/piEnv';
import {
  formatCheckboxCountViolation,
  validateInstanceCheckboxCounts,
} from '@/utils/checkboxOptionValidation';

const log = loggers.ui;

interface InstanceCardProps {
  instanceId: string;
  instanceName: string;
  isActive: boolean;
  onSelect: () => void;
}

function InstanceCard({ instanceId, instanceName, isActive, onSelect }: InstanceCardProps) {
  const { t } = useTranslation();
  const {
    instances,
    instanceConnectionStatus,
    instanceTaskStatus,
    instanceScreenshotStreaming,
    setInstanceScreenshotStreaming,
    setInstanceConnectionStatus,
    projectInterface,
    selectedController,
    selectedResource,
    interfaceTranslations,
    language,
    instanceTaskRunStatus,
    instanceResourceLoaded,
    resolveI18nText: storeResolveI18nText,
    // 任务控制相关
    updateInstance,
    setInstanceTaskStatus,
    setTaskRunSelection,
    setInstanceCurrentTaskId,
    clearScheduleExecution,
    basePath,
    registerTaskIdName,
    registerEntryTaskName,
    screenshotFrameRate,
    setShowAddTaskPanel,
    addLog,
    tcpCompatMode,
    maaVersion,
  } = useAppStore();

  const langKey = getInterfaceLangKey(language);
  const translations = interfaceTranslations[langKey];

  const { state: menuState, show: showMenu, hide: hideMenu } = useContextMenu();

  const [screenshot, setScreenshot] = useState<Blob | null>(null);
  const screenshotUrl = useObjectUrl(screenshot);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [isStopping, setIsStopping] = useState(false);
  const connectionVersion = useRef(0);

  const connectionStatus = instanceConnectionStatus[instanceId];
  const taskStatus = instanceTaskStatus[instanceId];
  const isStreaming = instanceScreenshotStreaming[instanceId] ?? false;
  const isConnected = connectionStatus === 'Connected';
  const isResourceLoaded = instanceResourceLoaded[instanceId] || false;

  // 获取当前实例
  const instance = instances.find((i) => i.id === instanceId);
  const isRunning = instance?.isRunning || false;
  const tasks = instance?.selectedTasks || [];
  const currentControllerName =
    selectedController[instanceId] ||
    instance?.controllerName ||
    projectInterface?.controller[0]?.name;
  const currentResourceName =
    selectedResource[instanceId] || instance?.resourceName || projectInterface?.resource[0]?.name;
  // 周计划：只有兼容当前控制器/资源、已勾选、且今天未被周计划跳过的任务参与运行。
  // 本视图的启动流程是独立实现（不走 Toolbar.startTasksForInstance），
  // 因此这里必须自行过滤，否则周计划在 Dashboard 视图下会失效。
  const compatibleTasks = tasks.filter((task) =>
    isQueueTaskCompatible(
      projectInterface,
      task.taskName,
      currentControllerName,
      currentResourceName,
    ),
  );
  const todayWeekday = useCurrentWeekday();
  const runPreview = filterTasksForRun(compatibleTasks, todayWeekday);
  const canRun = isConnected && isResourceLoaded && runPreview.tasks.length > 0;

  // 获取连接状态信息
  const getStatusInfo = useCallback(() => {
    const controllers = projectInterface?.controller || [];
    const resources = projectInterface?.resource || [];
    const currentController = controllers.find((c) => c.name === currentControllerName);
    const currentResource = resources.find((r) => r.name === currentResourceName);

    // 获取设备名称
    const savedDevice = instance?.savedDevice;
    let deviceName = '';
    if (currentController?.type === 'IOS') {
      deviceName = currentController.ios?.udid || savedDevice?.iosUdid || '';
    } else if (savedDevice?.adbDeviceName) {
      deviceName = savedDevice.adbDeviceName;
    } else if (savedDevice?.windowName) {
      deviceName = savedDevice.windowName;
    } else if (currentController?.type === 'Linux' && savedDevice) {
      // Linux：按当前配置输出实际使用的设备（portal/uinput 等忽略残留的 gamescope-<n>）
      deviceName = getLinuxDeviceName(
        currentController,
        {
          wlrSocketPath: savedDevice.wlrSocketPath,
          gamescopeDisplayNo: savedDevice.gamescopeDisplayNo,
        },
        { portal: t('controller.portal'), linux: t('controller.linux') },
      );
    } else if (savedDevice?.wlrSocketPath) {
      deviceName = savedDevice.wlrSocketPath;
    } else if (savedDevice?.playcoverAddress) {
      deviceName = savedDevice.playcoverAddress;
    }

    const controllerLabel = currentController
      ? resolveI18nText(currentController.label, translations) || currentController.name
      : '';
    const resourceLabel = currentResource
      ? resolveI18nText(currentResource.label, translations) || currentResource.name
      : '';

    return { controllerLabel, resourceLabel, deviceName };
  }, [projectInterface, currentControllerName, currentResourceName, instance, translations, t]);

  const statusInfo = getStatusInfo();

  // 获取当前正在运行的任务名称
  const getRunningTaskName = useCallback(() => {
    if (!instance?.isRunning) return null;

    const taskRunStatus = instanceTaskRunStatus[instanceId];
    if (!taskRunStatus) return null;

    // 找到状态为 running 的任务
    const runningTaskId = Object.entries(taskRunStatus).find(
      ([, status]) => status === 'running',
    )?.[0];

    if (!runningTaskId) return null;

    // 找到对应的 selectedTask
    const selectedTask = instance.selectedTasks.find((t) => t.id === runningTaskId);
    if (!selectedTask) return null;

    // 如果有自定义名称，使用自定义名称
    if (selectedTask.customName) return selectedTask.customName;

    // 否则从 projectInterface 获取任务的显示名称
    const taskDef = projectInterface?.task.find((t) => t.name === selectedTask.taskName);
    if (taskDef) {
      return storeResolveI18nText(taskDef.label, langKey) || taskDef.name;
    }

    return selectedTask.taskName;
  }, [
    instance,
    instanceId,
    instanceTaskRunStatus,
    projectInterface,
    storeResolveI18nText,
    langKey,
  ]);

  const runningTaskName = getRunningTaskName();

  // 启动/停止任务
  const handleStartStop = useCallback(
    async (e: React.MouseEvent) => {
      e.stopPropagation();

      if (!instance) return;

      if (isRunning) {
        // 停止任务
        try {
          log.info(`[${instanceName}] 停止任务...`);
          setIsStopping(true);
          const stopped = await stopInstanceTasks(instanceId);
          if (!stopped) {
            log.warn(`[${instanceName}] 等待任务停止超时，保留当前运行状态`);
          }
        } catch (err) {
          log.error(`[${instanceName}] 停止任务失败:`, err);
        } finally {
          setIsStopping(false);
        }
      } else {
        // 启动任务
        if (!isConnected || !isResourceLoaded) return;

        // 以点击启动时刻和最新任务列表构建快照，运行中跨天不再改变本批任务。
        const runWeekday = getWeekdayOf();
        const latestTasks =
          useAppStore.getState().instances.find((item) => item.id === instanceId)?.selectedTasks ||
          [];
        const runTasks = latestTasks.filter((task) =>
          isQueueTaskCompatible(
            projectInterface,
            task.taskName,
            currentControllerName,
            currentResourceName,
          ),
        );
        const runSelection = filterTasksForRun(runTasks, runWeekday);
        const enabledTasks = runSelection.tasks;
        setTaskRunSelection(instanceId, createTaskRunSelection(runSelection, runWeekday));

        // 周计划：记录本次被跳过的任务，避免"任务莫名没跑"
        runSelection.skippedByWeeklySchedule.forEach((task) => {
          addLog(instanceId, {
            type: 'info',
            message: t('taskList.taskSkippedByWeeklySchedule', {
              taskName: resolveTaskLabel(task, projectInterface, translations, t),
            }),
          });
        });

        if (enabledTasks.length === 0) return;

        setIsStarting(true);
        // 启动流程中 isRunning 尚未置位，标记启动中以阻止自动安装更新替换文件
        useAppStore.getState().beginInstanceStarting(instanceId);

        try {
          const checkboxViolations = validateInstanceCheckboxCounts(
            enabledTasks,
            projectInterface,
            currentControllerName,
            currentResourceName,
            useAppStore.getState().globalOptionValues,
          );
          if (checkboxViolations.length > 0) {
            for (const violation of checkboxViolations) {
              const message = formatCheckboxCountViolation(
                violation,
                enabledTasks,
                projectInterface,
                translations,
                t,
              );
              log.warn(`[${instanceName}] ${message}`);
              addLog(instanceId, { type: 'error', message });
            }
            setIsStarting(false);
            return;
          }

          // v2.7.0: 连接 Controller 前执行 pretask（如游戏设置）
          // pretask 以伪任务形式存在于任务列表中，此处从已启用任务中筛出。
          const enabledPretasks = enabledTasks
            .filter((task) => isPretaskName(task.taskName))
            .map((task) => ({ task, item: getPretaskItem(projectInterface, task.taskName) }))
            .filter((p): p is { task: (typeof enabledTasks)[0]; item: PretaskItem } => !!p.item);
          for (const { task, item } of enabledPretasks) {
            const args = buildPretaskArgs(
              item,
              task.optionValues ?? {},
              projectInterface,
              currentControllerName,
              currentResourceName,
            );
            log.info(`[${instanceName}] 执行预任务:`, item.exec, args);
            try {
              const exitCode = await maaService.runPretask(instanceId, item.exec, args, basePath);
              if (exitCode !== 0) {
                log.warn(`[${instanceName}] 预任务退出码非零: ${exitCode}`);
              }
            } catch (err) {
              log.error(`[${instanceName}] 预任务执行失败:`, err);
            }
          }

          const runnableTasks = enabledTasks
            .map((selectedTask) => {
              // pretask 不进入 Tasker 队列，已在连接 Controller 前单独执行
              if (isPretaskName(selectedTask.taskName)) return null;
              const specialTask = getMxuSpecialTask(selectedTask.taskName);
              const taskDef =
                specialTask?.taskDef ||
                projectInterface?.task.find((t) => t.name === selectedTask.taskName);
              if (!taskDef) return null;
              return {
                taskName: selectedTask.taskName,
                selectedTask,
                taskDef,
                specialTask,
              };
            })
            .filter((item): item is NonNullable<typeof item> => item !== null);

          log.info(`[${instanceName}] 开始执行任务, 数量: ${runnableTasks.length}`);

          if (runnableTasks.length === 0) {
            log.warn(`[${instanceName}] 没有可执行的任务`);
            setIsStarting(false);
            return;
          }

          const taskConfigs: TaskConfig[] = runnableTasks.map(
            ({ selectedTask, taskDef, specialTask }) => {
              const taskDisplayName =
                selectedTask.customName ||
                (specialTask && taskDef.label
                  ? t(taskDef.label)
                  : resolveI18nText(taskDef.label, translations)) ||
                selectedTask.taskName;
              registerEntryTaskName(taskDef.entry, taskDisplayName);

              return {
                entry: taskDef.entry,
                pipeline_override: generateTaskPipelineOverride(
                  selectedTask,
                  projectInterface,
                  currentControllerName,
                  currentResourceName,
                  useAppStore.getState().globalOptionValues,
                ),
                selected_task_id: selectedTask.id,
                task_name: taskDef.name,
                options: buildTaskOptionSummary(
                  selectedTask,
                  taskDef.option,
                  specialTask?.optionDefs ?? projectInterface?.option,
                ),
              };
            },
          );

          // 准备 Agent 配置（支持单个或多个 Agent）
          const agentConfigs = normalizeAgentConfigs(projectInterface?.agent);

          // PI v2.5.0: 构建 Agent 子进程环境变量
          const piEnvs = agentConfigs?.length
            ? buildPiEnvVars({
                projectInterface,
                controllerName: currentControllerName,
                resourceName: currentResourceName,
                translations,
                language,
                maaVersion,
              })
            : undefined;

          updateInstance(instanceId, { isRunning: true });
          setInstanceTaskStatus(instanceId, 'Running');
          setShowAddTaskPanel(false);

          // 任务可能在 startTasks 返回前就瞬时结束，先启动全局回调缓存再提交。
          await startGlobalCallbackListener();

          const startedTaskIds = await maaService.startTasks(
            instanceId,
            taskConfigs,
            agentConfigs,
            basePath,
            tcpCompatMode,
            piEnvs,
            {
              name: currentControllerName,
              type: projectInterface?.controller.find((c) => c.name === currentControllerName)
                ?.type,
            },
            collectPasswordPlaintextsFromRunnableTasks(
              runnableTasks,
              useAppStore.getState().globalOptionValues,
              projectInterface?.option ?? {},
            ),
          );

          startedTaskIds.forEach((maaTaskId, index) => {
            const runnable = runnableTasks[index];
            if (!runnable) return;
            const { selectedTask, taskDef, specialTask } = runnable;
            const taskDisplayName =
              selectedTask.customName ||
              (specialTask && taskDef.label
                ? t(taskDef.label)
                : resolveI18nText(taskDef.label, translations)) ||
              selectedTask.taskName;
            registerTaskIdName(maaTaskId, taskDisplayName);
          });

          log.info(`[${instanceName}] 任务已提交, task_ids:`, startedTaskIds);

          setIsStarting(false);
        } catch (err) {
          log.error(`[${instanceName}] 任务启动异常:`, err);
          addLog(instanceId, {
            type: 'error',
            message: `${t('taskList.autoConnect.startFailed')}: ${err instanceof Error ? err.message : String(err)}`,
          });
          if (preservesTaskRun(err)) {
            const backendStates = await maaService.getAllStates();
            if (backendStates) useAppStore.getState().restoreBackendStates(backendStates);
            setIsStarting(false);
            return;
          }
          // Backend startup owns rollback; do not stop a later client's run.
          updateInstance(instanceId, { isRunning: false });
          setInstanceTaskStatus(instanceId, 'Failed');
          setInstanceCurrentTaskId(instanceId, null);
          clearScheduleExecution(instanceId);
          setIsStarting(false);
        } finally {
          useAppStore.getState().endInstanceStarting(instanceId);
        }
      }
    },
    [
      instance,
      instanceId,
      instanceName,
      isRunning,
      isConnected,
      isResourceLoaded,
      currentControllerName,
      currentResourceName,
      language,
      maaVersion,
      t,
      projectInterface,
      basePath,
      updateInstance,
      setInstanceTaskStatus,
      setTaskRunSelection,
      setInstanceCurrentTaskId,
      clearScheduleExecution,
      registerTaskIdName,
      registerEntryTaskName,
      setShowAddTaskPanel,
      addLog,
      translations,
      tcpCompatMode,
    ],
  );

  // 获取最新缓存截图（后端截图循环负责更新缓存，前端无需主动触发 postScreencap）
  const captureFrame = useCallback(async (): Promise<Blob | null> => {
    if (!isConnected) return null;
    const version = connectionVersion.current;
    try {
      const imageData = await maaService.getCachedImage(instanceId);
      return version === connectionVersion.current ? imageData : null;
    } catch {
      return null;
    }
  }, [instanceId, isConnected]);

  // A new connection starts live view. A pause lasts until the next connection.
  useEffect(() => {
    setInstanceScreenshotStreaming(instanceId, isConnected);
    if (!isConnected) setScreenshot(null);
    return () => {
      connectionVersion.current++;
    };
  }, [instanceId, isConnected, setInstanceScreenshotStreaming]);

  useScreenshotStream(
    instanceId,
    isConnected && isStreaming,
    getFrameInterval(screenshotFrameRate),
    captureFrame,
    setScreenshot,
  );

  // 全屏模式切换
  const toggleFullscreen = useCallback(
    (e?: React.MouseEvent) => {
      e?.stopPropagation();
      setIsFullscreen(!isFullscreen);
    },
    [isFullscreen],
  );

  // ESC 键退出全屏
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isFullscreen) {
        setIsFullscreen(false);
      }
    };

    if (isFullscreen) {
      document.addEventListener('keydown', handleKeyDown);
    }

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isFullscreen]);

  // 保存截图
  const saveScreenshot = useCallback(async () => {
    if (!screenshot) return;
    // 显示用的 URL 会在下一帧撤销，菜单点击时可能已失效，所以单独创建
    const url = URL.createObjectURL(screenshot);
    try {
      const link = document.createElement('a');
      link.href = url;
      link.download = `screenshot_${instanceName}_${Date.now()}.png`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch {
      // 静默处理
    } finally {
      // WebView 可能在 click 返回后才读取下载 URL
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }, [screenshot, instanceName]);

  // 复制截图到剪贴板
  const copyScreenshot = useCallback(async () => {
    if (!screenshot) return;
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': screenshot })]);
    } catch (err) {
      log.warn('复制截图失败:', err);
    }
  }, [screenshot]);

  // 断开连接
  const disconnect = useCallback(async () => {
    try {
      await maaService.destroyInstance(instanceId);
      setInstanceConnectionStatus(instanceId, 'Disconnected');
      useAppStore.getState().setInstanceResourceLoaded(instanceId, false);
      setScreenshot(null);
    } catch {
      // 静默处理
    }
  }, [instanceId, setInstanceConnectionStatus]);

  // 强制刷新
  const forceRefresh = useCallback(async () => {
    const imageData = await captureFrame();
    if (imageData) {
      setScreenshot(imageData);
    }
  }, [captureFrame]);

  // 右键菜单（复用首页截图面板的菜单结构）
  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();

      const menuItems: MenuItem[] = [
        {
          id: 'stream',
          label: isStreaming ? t('contextMenu.stopStream') : t('contextMenu.startStream'),
          icon: isStreaming ? Pause : Play,
          disabled: !isConnected,
          onClick: () => {
            if (!instanceId || !isConnected) return;
            setInstanceScreenshotStreaming(instanceId, !isStreaming);
          },
        },
        {
          id: 'refresh',
          label: t('contextMenu.forceRefresh'),
          icon: RefreshCw,
          disabled: !isConnected,
          onClick: forceRefresh,
        },
        { id: 'divider-1', label: '', divider: true },
        {
          id: 'fullscreen',
          label: t('contextMenu.fullscreen'),
          icon: Maximize2,
          disabled: !screenshotUrl,
          onClick: () => setIsFullscreen(true),
        },
        { id: 'divider-2', label: '', divider: true },
        {
          id: 'save',
          label: t('contextMenu.saveScreenshot'),
          icon: Download,
          disabled: !screenshotUrl,
          onClick: saveScreenshot,
        },
        {
          id: 'copy',
          label: t('contextMenu.copyScreenshot'),
          icon: Copy,
          disabled: !screenshotUrl,
          onClick: copyScreenshot,
        },
        { id: 'divider-3', label: '', divider: true },
        {
          id: 'disconnect',
          label: t('contextMenu.disconnect'),
          icon: Unplug,
          disabled: !isConnected,
          danger: true,
          onClick: disconnect,
        },
      ];

      showMenu(e, menuItems);
    },
    [
      t,
      instanceId,
      isConnected,
      isStreaming,
      screenshotUrl,
      setInstanceScreenshotStreaming,
      forceRefresh,
      saveScreenshot,
      copyScreenshot,
      disconnect,
      showMenu,
    ],
  );

  return (
    <div
      onClick={onSelect}
      onContextMenu={handleContextMenu}
      className={clsx(
        'group relative bg-bg-secondary rounded-xl border overflow-hidden cursor-pointer transition-shadow hover:shadow-md',
        isActive ? 'border-accent ring-1 ring-accent' : 'border-border hover:border-accent/50',
      )}
    >
      {/* 截图区域 */}
      <div className="aspect-video bg-bg-tertiary relative overflow-hidden">
        {screenshotUrl ? (
          <>
            <img src={screenshotUrl} alt="Screenshot" className="w-full h-full object-contain" />
            {/* 流状态指示器 */}
            {isStreaming && (
              <div className="absolute top-2 right-2 flex items-center gap-1 px-1.5 py-0.5 bg-success rounded text-on-accent text-xs">
                <span className="w-1.5 h-1.5 bg-current rounded-full animate-pulse" />
                LIVE
              </div>
            )}
          </>
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center text-text-muted">
            <Monitor className="w-8 h-8 opacity-30 mb-1" />
            <span className="text-xs">
              {isConnected ? t('screenshot.noScreenshot') : t('screenshot.connectFirst')}
            </span>
          </div>
        )}

        {/* 任务控制按钮 */}
        {(isConnected || isRunning) && (
          <button
            onClick={handleStartStop}
            disabled={isStarting || isStopping || (!canRun && !isRunning)}
            className={clsx(
              'absolute bottom-2 right-2 p-1.5 rounded-md transition-all',
              isStarting || isStopping
                ? 'bg-warning text-black'
                : isRunning
                  ? 'bg-error hover:bg-error/90 text-black'
                  : canRun
                    ? 'accent-action'
                    : 'bg-black/30 text-white/50 cursor-not-allowed',
              'row-action',
            )}
            title={
              isStarting
                ? t('taskList.startingTasks')
                : isStopping
                  ? t('taskList.stoppingTasks')
                  : isRunning
                    ? t('taskList.stopTasks')
                    : canRun
                      ? t('taskList.startTasks')
                      : runPreview.skippedByWeeklySchedule.length > 0
                        ? t('taskList.allTasksSkippedByWeeklySchedule')
                        : t('dashboard.noEnabledTasks')
            }
          >
            {isStarting || isStopping ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : isRunning ? (
              <StopCircle className="w-3 h-3" />
            ) : (
              <Play className="w-3 h-3" />
            )}
          </button>
        )}
      </div>

      {/* 实例信息栏 */}
      <div className="px-3 py-2 border-t border-border">
        <div className="flex items-center justify-between gap-2">
          {/* 左侧：实例名称 + 控制器/设备信息 */}
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onSelect();
              }}
              className={clsx(
                'font-semibold truncate min-w-0',
                isActive ? 'text-accent' : 'text-text-primary',
              )}
            >
              {instanceName}
            </button>
            {/* 控制器/设备信息标签 */}
            {(statusInfo.controllerLabel || statusInfo.deviceName) && (
              <div className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-bg-tertiary text-text-secondary text-xs truncate min-w-0">
                {isConnected ? (
                  <Wifi className="w-3 h-3 text-success flex-shrink-0" />
                ) : (
                  <WifiOff className="w-3 h-3 text-text-muted flex-shrink-0" />
                )}
                <span className="truncate">
                  {statusInfo.deviceName || statusInfo.controllerLabel}
                </span>
              </div>
            )}
            {/* 资源信息标签 - 单独显示以增加间距 */}
            {statusInfo.resourceLabel && (
              <div className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-bg-tertiary text-text-secondary text-xs truncate min-w-0">
                <CheckCircle className="w-3 h-3 text-success flex-shrink-0" />
                <span className="truncate">{statusInfo.resourceLabel}</span>
              </div>
            )}
          </div>

          {/* 右侧：状态按钮（类似"开始任务"按钮样式） */}
          <div
            className={clsx(
              'flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors flex-shrink-0',
              isRunning || taskStatus === 'Running'
                ? 'bg-success text-on-accent'
                : taskStatus === 'Failed'
                  ? 'bg-error text-black'
                  : taskStatus === 'Succeeded'
                    ? 'bg-accent text-on-accent'
                    : isConnected
                      ? 'bg-bg-tertiary text-text-secondary'
                      : 'bg-bg-active text-text-tertiary',
            )}
          >
            {isRunning || taskStatus === 'Running' ? (
              <>
                <Loader2 className="w-3 h-3 animate-spin" />
                <span className="truncate max-w-[80px]">
                  {runningTaskName || t('dashboard.running')}
                </span>
              </>
            ) : taskStatus === 'Failed' ? (
              <>
                <StopCircle className="w-3 h-3" />
                <span>{t('dashboard.failed')}</span>
              </>
            ) : taskStatus === 'Succeeded' ? (
              <>
                <CheckCircle className="w-3 h-3" />
                <span>{t('dashboard.succeeded')}</span>
              </>
            ) : isConnected ? (
              <>
                <Play className="w-3 h-3" />
                <span>{t('controller.connected')}</span>
              </>
            ) : (
              <>
                <WifiOff className="w-3 h-3" />
                <span>{t('controller.disconnected')}</span>
              </>
            )}
          </div>
        </div>
      </div>

      {/* 运行中动画边框 */}
      {taskStatus === 'Running' && (
        <div className="absolute inset-0 pointer-events-none">
          <div className="absolute inset-0 rounded-xl border-2 border-green-500/50 animate-pulse" />
        </div>
      )}

      {/* 右键菜单 */}
      {menuState.isOpen && (
        <ContextMenu items={menuState.items} position={menuState.position} onClose={hideMenu} />
      )}

      {/* 全屏模态框 */}
      {isFullscreen && screenshotUrl && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-8"
          onClick={toggleFullscreen}
        >
          {/* 卡片容器 */}
          <div
            className="mxu-overlay-surface relative bg-bg-secondary rounded-xl border border-border shadow-2xl max-w-[90vw] max-h-[90vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
            onContextMenu={handleContextMenu}
          >
            {/* 卡片标题栏 */}
            <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-bg-tertiary/50">
              <div className="flex items-center gap-2">
                <Monitor className="w-4 h-4 text-text-secondary" />
                <span className="text-sm font-medium text-text-primary">{instanceName}</span>
                {/* 流模式指示器 */}
                {isStreaming && (
                  <div className="flex items-center gap-1 px-2 py-0.5 bg-success rounded text-on-accent text-xs ml-2">
                    <span className="w-1.5 h-1.5 bg-current rounded-full animate-pulse" />
                    LIVE
                  </div>
                )}
              </div>
              <button
                onClick={toggleFullscreen}
                className="p-1.5 rounded-md hover:bg-bg-hover text-text-secondary hover:text-text-primary transition-colors"
                title={t('screenshot.exitFullscreen')}
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* 图片内容区 */}
            <div className="p-4 bg-bg-primary flex items-center justify-center overflow-auto">
              <img
                src={screenshotUrl}
                alt="Screenshot"
                className="max-w-full max-h-[calc(90vh-80px)] object-contain rounded-md"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

interface DashboardViewProps {
  onClose?: () => void;
}

export function DashboardView({ onClose }: DashboardViewProps) {
  const { t } = useTranslation();
  const { instances, activeInstanceId, setActiveInstance, toggleDashboardView } = useAppStore();

  // 实例网格对齐方式：left / center / right
  const [align, setAlign] = useState<'left' | 'center' | 'right'>('center');
  // 实例网格缩放
  const [zoom, setZoom] = useState(1);

  const handleZoom = (delta: number) => {
    setZoom((prev) => {
      const next = Math.min(1.5, Math.max(0.6, prev + delta));
      return Math.round(next * 100) / 100;
    });
  };

  const handleClose = onClose ?? toggleDashboardView;

  const handleSelectInstance = (instanceId: string) => {
    setActiveInstance(instanceId);
    handleClose();
  };

  return (
    <div className="h-full flex flex-col bg-bg-primary overflow-hidden">
      {/* 中控台标题和视图工具 */}
      <header className="dashboard-heading">
        <div className="flex items-center gap-3">
          <LayoutGrid className="w-5 h-5 text-accent" />
          <h1 className="text-xl font-semibold tracking-tight text-text-primary">
            {t('dashboard.title')}
          </h1>
          <span className="text-sm text-text-secondary tabular-nums">
            {instances.length} {t('dashboard.instances')}
          </span>
        </div>

        {/* 排列和缩放 */}
        <div className="flex items-center flex-wrap gap-2">
          {/* 对齐方式切换 */}
          <div className="flex items-center gap-1 bg-bg-tertiary rounded-md px-1.5 py-1">
            <button
              type="button"
              aria-pressed={align === 'left'}
              onClick={() => setAlign('left')}
              className={clsx(
                'p-1.5 rounded-md text-xs flex items-center justify-center',
                align === 'left'
                  ? 'bg-bg-secondary text-text-primary shadow-sm'
                  : 'text-text-secondary hover:bg-bg-hover',
              )}
              title={t('dashboard.alignLeft')}
            >
              <AlignLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              aria-pressed={align === 'center'}
              onClick={() => setAlign('center')}
              className={clsx(
                'p-1.5 rounded-md text-xs flex items-center justify-center',
                align === 'center'
                  ? 'bg-bg-secondary text-text-primary shadow-sm'
                  : 'text-text-secondary hover:bg-bg-hover',
              )}
              title={t('dashboard.alignCenter')}
            >
              <AlignCenter className="w-4 h-4" />
            </button>
            <button
              type="button"
              aria-pressed={align === 'right'}
              onClick={() => setAlign('right')}
              className={clsx(
                'p-1.5 rounded-md text-xs flex items-center justify-center',
                align === 'right'
                  ? 'bg-bg-secondary text-text-primary shadow-sm'
                  : 'text-text-secondary hover:bg-bg-hover',
              )}
              title={t('dashboard.alignRight')}
            >
              <AlignRight className="w-4 h-4" />
            </button>
          </div>

          {/* 缩放调整 */}
          <div className="flex items-center gap-1 bg-bg-tertiary rounded-md px-1.5 py-1">
            <button
              type="button"
              onClick={() => handleZoom(-0.1)}
              className="p-1.5 rounded-md text-xs flex items-center justify-center text-text-secondary hover:bg-bg-hover"
              title={t('dashboard.zoomOut')}
            >
              <ZoomOut className="w-4 h-4" />
            </button>
            <span className="px-1 text-xs text-text-secondary w-10 text-center select-none">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => handleZoom(0.1)}
              className="p-1.5 rounded-md text-xs flex items-center justify-center text-text-secondary hover:bg-bg-hover"
              title={t('dashboard.zoomIn')}
            >
              <ZoomIn className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 右侧：帧率 + 退出按钮 */}
        <div className="flex items-center gap-2">
          <FrameRateSelector compact />
          <button
            onClick={handleClose}
            className="px-3 py-1.5 text-sm bg-bg-hover hover:bg-bg-active text-text-secondary rounded-lg transition-colors"
          >
            {t('dashboard.exit')}
          </button>
        </div>
      </header>
      {/* 实例网格 */}
      <div className="flex-1 min-h-0 overflow-auto p-3 sm:p-5 lg:p-6">
        {instances.length === 0 ? (
          <div className="h-full flex items-center justify-center text-text-muted">
            <p>{t('dashboard.noInstances')}</p>
          </div>
        ) : (
          <div
            className={clsx(
              'w-full flex',
              align === 'left' && 'justify-start',
              align === 'center' && 'justify-center',
              align === 'right' && 'justify-end',
            )}
          >
            <div
              className={clsx(
                'grid w-full gap-4',
                instances.length === 1
                  ? 'grid-cols-1 max-w-2xl'
                  : instances.length === 2
                    ? 'grid-cols-1 sm:grid-cols-2 max-w-4xl'
                    : instances.length <= 4
                      ? 'grid-cols-1 sm:grid-cols-2 max-w-5xl'
                      : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4',
              )}
              style={
                {
                  transform: `scale(${zoom})`,
                  transformOrigin:
                    align === 'left' ? 'top left' : align === 'right' ? 'top right' : 'top center',
                } as CSSProperties
              }
            >
              {instances.map((instance) => (
                <InstanceCard
                  key={instance.id}
                  instanceId={instance.id}
                  instanceName={instance.name}
                  isActive={instance.id === activeInstanceId}
                  onSelect={() => handleSelectInstance(instance.id)}
                />
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
