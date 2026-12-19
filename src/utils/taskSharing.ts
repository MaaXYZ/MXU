import type { SavedTask } from '@/types/config';
import type { OptionDefinition, SelectedTask } from '@/types/interface';
import { isPasswordInput } from '@/utils/passwordOptionValues';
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

/** 导出前转换为分享结构，剪贴板任务分享不包含密码值或密文。 */
function removePasswordOptionValues(
  optionValues: SelectedTask['optionValues'],
  allOptions: Record<string, OptionDefinition> = {},
): SelectedTask['optionValues'] {
  const result = { ...optionValues };
  for (const [optionKey, value] of Object.entries(result)) {
    if (value.type !== 'input') continue;
    const optionDef = allOptions[optionKey];
    const values = { ...value.values };
    const encryptedValues = value.encryptedValues ? { ...value.encryptedValues } : undefined;
    if (optionDef?.type !== 'input') {
      result[optionKey] = {
        type: 'input',
        values: Object.fromEntries(Object.keys(values).map((name) => [name, ''])),
      };
      continue;
    }
    const passwordNames = optionDef.inputs.filter(isPasswordInput).map((input) => input.name);
    for (const name of passwordNames) {
      values[name] = '';
      delete encryptedValues?.[name];
    }

    result[optionKey] = {
      type: 'input',
      values,
      ...(encryptedValues && Object.keys(encryptedValues).length > 0 ? { encryptedValues } : {}),
    };
  }
  return result;
}

function toSavedTask(task: SelectedTask, allOptions?: Record<string, OptionDefinition>): SavedTask {
  return {
    id: task.id,
    taskName: task.taskName,
    customName: task.customName,
    enabled: task.enabled,
    enabledByController: task.enabledByController,
    optionValues: removePasswordOptionValues(task.optionValues, allOptions),
  };
}

/**
 * 将任务序列化为剪贴板分享文本。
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
    t: tasks.map((task) => encodeTask(toSavedTask(task, allOptions))),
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

  const dataLine = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.includes(`://${PROTOCOL_SEGMENT}/`));
  if (!dataLine) {
    if (raw.includes(`://${TAB_PROTOCOL_SEGMENT}/`)) {
      throw createImportError('is_tab_config');
    }
    throw createImportError('invalid_format');
  }

  const text = dataLine;
  const protocolPrefix = `${projectName}://${PROTOCOL_SEGMENT}/`;
  if (!text.startsWith(protocolPrefix)) {
    throw createImportError('project_mismatch');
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
