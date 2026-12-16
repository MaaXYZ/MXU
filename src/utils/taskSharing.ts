import type { SavedTask } from '@/types/config';
import type { OptionDefinition, SelectedTask } from '@/types/interface';
import { encryptPasswordOptionValues } from '@/utils/passwordOptionValues';
import {
  createImportError,
  decodeTask,
  encodeTask,
  isWireTask,
  packWirePayload,
  unpackWirePayload,
  type WireTask,
} from '@/utils/tabExportImport';

const PROTOCOL_SEGMENT = 'task-sharing';
const CURRENT_VERSION = 'v1';
const TAB_PROTOCOL_SEGMENT = 'tab-sharing';

interface WireTaskPayload {
  cn?: string;
  t: WireTask[];
}

export interface TaskSharingImport {
  sourceControllerName?: string;
  tasks: SavedTask[];
}

/** 导出前转换为持久化结构，密码类选项加密后写入，剪贴板中不出现明文。 */
function toSavedTask(
  task: SelectedTask,
  projectName: string,
  allOptions?: Record<string, OptionDefinition>,
): SavedTask {
  return {
    id: task.id,
    taskName: task.taskName,
    customName: task.customName,
    enabled: task.enabled,
    enabledByController: task.enabledByController,
    optionValues: allOptions
      ? encryptPasswordOptionValues(task.optionValues, allOptions, projectName)
      : task.optionValues,
  };
}

/**
 * 将任务序列化并写入剪贴板。
 * 格式（三行）：
 *   {hint}          ← 开头说明（调用方传入，本地化）
 *   {projectName}://task-sharing/v1/{base64url(deflate(JSON))}
 *   {footer}        ← 结尾签名（调用方传入，本地化）
 */
export async function buildTaskSharingText(
  tasks: SelectedTask[],
  projectName: string,
  hint?: string,
  footer?: string,
  allOptions?: Record<string, OptionDefinition>,
  sourceControllerName?: string,
): Promise<string> {
  const wire: WireTaskPayload = {
    cn: sourceControllerName,
    t: tasks.map((task) => encodeTask(toSavedTask(task, projectName, allOptions))),
  };

  const dataLine = `${projectName}://${PROTOCOL_SEGMENT}/${CURRENT_VERSION}/${await packWirePayload(wire)}`;
  const hintLine = hint ?? `[MXU] ${projectName}`;
  return footer ? `${hintLine}\n${dataLine}\n${footer}` : `${hintLine}\n${dataLine}`;
}

export async function exportTasksToClipboard(
  tasks: SelectedTask[],
  projectName: string,
  hint?: string,
  footer?: string,
  allOptions?: Record<string, OptionDefinition>,
  sourceControllerName?: string,
): Promise<void> {
  const lines = await buildTaskSharingText(
    tasks,
    projectName,
    hint,
    footer,
    allOptions,
    sourceControllerName,
  );
  await navigator.clipboard.writeText(lines);
}

/**
 * 解析任务分享串，返回其中的任务列表。
 * 整份配置的分享串不属于本协议，抛出 is_tab_config 交由「导入配置」处理。
 */
export async function importTasksFromText(
  projectName: string,
  rawText: string,
): Promise<TaskSharingImport> {
  const raw = rawText.trim();

  const escapedSegment = PROTOCOL_SEGMENT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const dataLineMatch = raw.match(new RegExp(`(.+://${escapedSegment}/.+)`, 'm'));
  if (!dataLineMatch) {
    if (raw.includes(`://${TAB_PROTOCOL_SEGMENT}/`)) {
      throw createImportError('is_tab_config');
    }
    throw createImportError('invalid_format');
  }

  const text = dataLineMatch[1].trim();
  const protocolPrefix = `${projectName}://${PROTOCOL_SEGMENT}/`;
  if (!text.startsWith(protocolPrefix)) {
    const mismatchRegex = new RegExp(`^.+://${escapedSegment}/`);
    if (mismatchRegex.test(text)) {
      throw createImportError('project_mismatch');
    }
    throw createImportError('invalid_format');
  }

  // rest = "v1/{base64url}"
  const parts = text.slice(protocolPrefix.length).split('/');
  if (parts.length < 2) {
    throw createImportError('invalid_format');
  }
  if (parts[0] !== CURRENT_VERSION) {
    throw createImportError('unsupported_version');
  }

  const base64Data = parts.slice(1).join('/');

  let wire: unknown;
  try {
    wire = await unpackWirePayload<unknown>(base64Data);
  } catch {
    throw createImportError('invalid_format');
  }

  if (typeof wire !== 'object' || wire === null || !('t' in wire)) {
    throw createImportError('invalid_format');
  }
  const { t: tasks } = wire;
  const sourceControllerName = 'cn' in wire ? wire.cn : undefined;
  if (
    (sourceControllerName !== undefined && typeof sourceControllerName !== 'string') ||
    !Array.isArray(tasks) ||
    tasks.length === 0 ||
    !tasks.every(isWireTask)
  ) {
    throw createImportError('invalid_format');
  }

  return { sourceControllerName, tasks: tasks.map(decodeTask) };
}

export async function importTasksFromClipboard(projectName: string): Promise<TaskSharingImport> {
  let rawText: string;
  try {
    rawText = await navigator.clipboard.readText();
  } catch {
    throw createImportError('clipboard_read_failed');
  }
  return importTasksFromText(projectName, rawText);
}
