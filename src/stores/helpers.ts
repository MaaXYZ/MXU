import type { OptionValue, OptionDefinition, PresetOptionValue, TaskItem } from '@/types/interface';
import { getSelectedCasesWithOptions } from '@/utils/optionHelpers';
import { createDefaultOptionValue } from '@/utils/optionValues';
import type { AppState } from './types';

/** 生成唯一 ID */
export const generateId = () => Math.random().toString(36).substring(2, 9);

/**
 * 递归初始化所有选项（包括嵌套选项）的默认值
 * @param optionKeys 顶层选项键列表
 * @param allOptions 所有选项定义
 * @param result 结果对象（用于递归累积）
 */
export const initializeAllOptionValues = (
  optionKeys: string[],
  allOptions: Record<string, OptionDefinition>,
  result: Record<string, OptionValue> = {},
): Record<string, OptionValue> => {
  for (const optKey of optionKeys) {
    const optDef = allOptions[optKey];
    if (!optDef) continue;

    // 如果已经初始化过，跳过（避免循环引用）
    if (result[optKey]) continue;

    // 创建当前选项的默认值
    result[optKey] = createDefaultOptionValue(optDef);

    // 处理嵌套选项：根据当前默认值找到对应的 case，递归初始化其子选项
    for (const selectedCase of getSelectedCasesWithOptions(optDef, result[optKey])) {
      initializeAllOptionValues(selectedCase.option ?? [], allOptions, result);
    }
  }

  return result;
};

/**
 * v2.3.0: 将预设的选项值转换为运行时 OptionValue
 */
export const convertPresetOptionValue = (
  optionKey: string,
  presetValue: PresetOptionValue,
  allOptions: Record<string, OptionDefinition>,
): OptionValue | null => {
  const optDef = allOptions[optionKey];
  if (!optDef) return null;

  if (optDef.type === 'switch' && typeof presetValue === 'string') {
    const isYes = ['Yes', 'yes', 'Y', 'y'].includes(presetValue);
    return { type: 'switch', value: isYes };
  }

  if (optDef.type === 'checkbox' && Array.isArray(presetValue)) {
    const validNames = new Set((optDef.cases || []).map((c) => c.name));
    const caseNames = (presetValue as string[]).filter((name) => validNames.has(name));
    return { type: 'checkbox', caseNames };
  }

  if (optDef.type === 'input' && typeof presetValue === 'object' && !Array.isArray(presetValue)) {
    return { type: 'input', values: presetValue as Record<string, string> };
  }

  if (optDef.type === 'hotkey' && typeof presetValue === 'object' && !Array.isArray(presetValue)) {
    return { type: 'hotkey', values: presetValue as Record<string, string> };
  }

  if ((!optDef.type || optDef.type === 'select') && typeof presetValue === 'string') {
    return { type: 'select', caseName: presetValue };
  }

  return null;
};

/** 获取实例当前控制器和资源名称（统一 fallback 顺序） */
export const getCurrentControllerAndResource = (
  state: Pick<
    AppState,
    'projectInterface' | 'instances' | 'selectedController' | 'selectedResource'
  >,
  instanceId: string,
) => {
  const pi = state.projectInterface;
  const instance = state.instances.find((i) => i.id === instanceId);

  const controllerName =
    state.selectedController[instanceId] || instance?.controllerName || pi?.controller[0]?.name;

  const resourceName =
    state.selectedResource[instanceId] || instance?.resourceName || pi?.resource[0]?.name;

  return { controllerName, resourceName };
};

export const isWin32ChildSession = (state: AppState, instanceId: string) => {
  const { controllerName } = getCurrentControllerAndResource(state, instanceId);
  return (
    state.projectInterface?.controller.find((c) => c.name === controllerName)?.type ===
    'Win32ChildSession'
  );
};

/** 检查任务是否与指定控制器/资源兼容 */
export const isTaskCompatible = (
  taskDef: TaskItem | undefined | null,
  controllerName: string | undefined,
  resourceName: string | undefined,
): boolean => {
  if (
    taskDef?.controller &&
    taskDef.controller.length > 0 &&
    controllerName &&
    !taskDef.controller.includes(controllerName)
  ) {
    return false;
  }
  if (
    taskDef?.resource &&
    taskDef.resource.length > 0 &&
    resourceName &&
    !taskDef.resource.includes(resourceName)
  ) {
    return false;
  }
  return true;
};
