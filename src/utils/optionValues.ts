/**
 * 选项取值的纯函数层：默认值、校验、解析与补全。
 *
 * UI（OptionEditor）、pipeline_override 生成、遥测、pretask 序列化等所有需要
 * “这个选项最终是什么值”的地方都必须走这里，避免出现“界面显示关、实际按开执行”。
 *
 * 注意：本模块只依赖相对路径与纯类型，不依赖 @/ 别名或运行环境，便于 node:test + tsx 单测。
 */

import type { CaseItem, OptionDefinition, OptionValue, SwitchOption } from '../types/interface';

/** 选项取值告警回调（通常接入 loggers.config / loggers.task） */
export type OptionValueSanitizeLogger = (message: string) => void;

const YES_CASE_NAMES = ['Yes', 'yes', 'Y', 'y'] as const;
const NO_CASE_NAMES = ['No', 'no', 'N', 'n'] as const;

/** 根据 switch 的选中状态查找对应的 case（Yes/No 及大小写别名） */
export function findSwitchCase(
  cases: CaseItem[] | undefined,
  isChecked: boolean,
): CaseItem | undefined {
  if (!cases) return undefined;
  const targetNames: readonly string[] = isChecked ? YES_CASE_NAMES : NO_CASE_NAMES;
  return cases.find((c) => targetNames.includes(c.name));
}

/** switch 未保存值时的默认开关态：default_case 缺失时取首个 case */
export function getSwitchDefaultValue(
  optionDef: Pick<SwitchOption, 'cases' | 'default_case'>,
): boolean {
  const defaultCase = optionDef.default_case || optionDef.cases[0]?.name || 'Yes';
  return (YES_CASE_NAMES as readonly string[]).includes(defaultCase);
}

/** switch 的生效开关态：缺键时按 default_case 回退 */
export function isSwitchChecked(
  optionDef: Pick<SwitchOption, 'cases' | 'default_case'>,
  value?: OptionValue | null,
): boolean {
  return value?.type === 'switch' ? value.value : getSwitchDefaultValue(optionDef);
}

/** 创建选项默认值 */
export const createDefaultOptionValue = (optionDef: OptionDefinition): OptionValue => {
  if (optionDef.type === 'input') {
    const values: Record<string, string> = {};
    for (const input of optionDef.inputs) {
      values[input.name] = input.default ?? '';
    }
    return { type: 'input', values };
  }

  if (optionDef.type === 'hotkey') {
    const values: Record<string, string> = {};
    for (const hotkey of optionDef.hotkeys) {
      values[hotkey.name] = hotkey.default ?? '';
    }
    return { type: 'hotkey', values };
  }

  if (optionDef.type === 'switch') {
    return { type: 'switch', value: getSwitchDefaultValue(optionDef) };
  }

  if (optionDef.type === 'checkbox') {
    const validNames = new Set(optionDef.cases.map((caseDef) => caseDef.name));
    const defaultCases = (optionDef.default_case ?? []).filter((name) => validNames.has(name));
    return { type: 'checkbox', caseNames: defaultCases };
  }

  // select type (default)
  const cases = optionDef.cases ?? [];
  const defaultCase =
    optionDef.default_case && cases.some((caseDef) => caseDef.name === optionDef.default_case)
      ? optionDef.default_case
      : (cases[0]?.name ?? '');
  return { type: 'select', caseName: defaultCase };
};

/**
 * 按当前选项定义规范化一个已存在的取值：过滤失效的 case/字段，补齐 input/hotkey
 * 缺失字段的默认值。类型不符或 select 的 case 失效时返回 null（由调用方回退默认值）。
 */
const normalizeOptionValue = (
  optionDef: OptionDefinition,
  value: OptionValue | null | undefined,
): OptionValue | null => {
  if (!value) return null;

  const expectedType = optionDef.type || 'select';
  if (value.type !== expectedType) return null;

  if (!optionDef.type || optionDef.type === 'select') {
    if (value.type !== 'select') return null;
    const caseExists = optionDef.cases.some((caseDef) => caseDef.name === value.caseName);
    return caseExists ? { type: 'select', caseName: value.caseName } : null;
  }

  if (optionDef.type === 'checkbox') {
    if (value.type !== 'checkbox') return null;
    const validNames = new Set(optionDef.cases.map((caseDef) => caseDef.name));
    const caseNames = value.caseNames.filter((caseName) => validNames.has(caseName));
    // 原来非空但全部失效：交由调用方回退默认值；原本显式清空（[]）仍是有效值
    if (value.caseNames.length > 0 && caseNames.length === 0) return null;
    return { type: 'checkbox', caseNames };
  }

  if (optionDef.type === 'switch') {
    if (value.type !== 'switch') return null;
    return { type: 'switch', value: value.value };
  }

  if (optionDef.type === 'input') {
    if (value.type !== 'input') return null;
    const validNames = new Set(optionDef.inputs.map((input) => input.name));
    const values: Record<string, string> = {};
    for (const input of optionDef.inputs) {
      const saved = value.values?.[input.name];
      values[input.name] = typeof saved === 'string' ? saved : (input.default ?? '');
    }
    const encryptedValues: Record<string, string> = {};
    for (const [name, encrypted] of Object.entries(value.encryptedValues ?? {})) {
      if (validNames.has(name) && typeof encrypted === 'string') {
        encryptedValues[name] = encrypted;
      }
    }
    return {
      type: 'input',
      values,
      ...(Object.keys(encryptedValues).length > 0 ? { encryptedValues } : {}),
    };
  }

  // hotkey
  if (optionDef.type === 'hotkey') {
    if (value.type !== 'hotkey') return null;
    const values: Record<string, string> = {};
    for (const hotkey of optionDef.hotkeys) {
      const saved = value.values?.[hotkey.name];
      values[hotkey.name] = typeof saved === 'string' ? saved : (hotkey.default ?? '');
    }
    return { type: 'hotkey', values };
  }

  return null;
};

/**
 * 校验保存的选项值是否仍符合当前 Project Interface 定义。
 * 返回 null 表示应丢弃保存值并回退到当前默认值。
 */
export const sanitizeOptionValue = (
  optionKey: string,
  value: OptionValue,
  allOptions: Record<string, OptionDefinition>,
  warn?: OptionValueSanitizeLogger,
): OptionValue | null => {
  const optionDef = allOptions[optionKey];
  if (!optionDef) {
    warn?.(`选项 "${optionKey}" 已不存在，已丢弃保存值`);
    return null;
  }

  const expectedType = optionDef.type || 'select';
  if (value.type !== expectedType) {
    warn?.(
      `选项 "${optionKey}" 的类型已从 "${value.type}" 变更为 "${expectedType}"，已重置为默认值`,
    );
    return null;
  }

  if (!optionDef.type || optionDef.type === 'select') {
    if (value.type === 'select') {
      const caseExists = optionDef.cases.some((caseDef) => caseDef.name === value.caseName);
      if (!caseExists) {
        warn?.(`选项 "${optionKey}" 的 case "${value.caseName}" 已不存在，已重置为默认值`);
        return null;
      }
    }
    return normalizeOptionValue(optionDef, value);
  }

  if (optionDef.type === 'checkbox' && value.type === 'checkbox') {
    const validNames = new Set(optionDef.cases.map((caseDef) => caseDef.name));
    const removedNames = value.caseNames.filter((caseName) => !validNames.has(caseName));
    if (removedNames.length > 0) {
      warn?.(`选项 "${optionKey}" 包含已不存在的 case "${removedNames.join(', ')}"，已过滤`);
    }
    if (value.caseNames.length > 0 && removedNames.length === value.caseNames.length) {
      warn?.(`选项 "${optionKey}" 保存的 case 已全部失效，已重置为默认值`);
      return null;
    }
    return normalizeOptionValue(optionDef, value);
  }

  return normalizeOptionValue(optionDef, value);
};

export const sanitizeOptionValues = (
  optionValues: Record<string, OptionValue>,
  allOptions: Record<string, OptionDefinition>,
  warn?: OptionValueSanitizeLogger,
): Record<string, OptionValue> => {
  const cleaned: Record<string, OptionValue> = {};
  for (const [optionKey, value] of Object.entries(optionValues)) {
    const sanitized = sanitizeOptionValue(optionKey, value, allOptions, warn);
    if (sanitized) {
      cleaned[optionKey] = sanitized;
    }
  }
  return cleaned;
};

/**
 * 解析选项的最终生效值：无值 / 类型不符 / select 的 case 失效时回退默认值；
 * 有效保存值会被规范化（input/hotkey 补齐缺失字段、checkbox 过滤失效 case）。
 */
export const resolveOptionValue = (
  optionDef: OptionDefinition,
  savedValue?: OptionValue | null,
): OptionValue => {
  return normalizeOptionValue(optionDef, savedValue) ?? createDefaultOptionValue(optionDef);
};

/**
 * 返回当前生效值对应的全部选中 case：
 * - checkbox：按 cases 定义顺序返回全部匹配 case
 * - switch：按 Yes/No 别名匹配的单个 case
 * - select：按 caseName 匹配的单个 case
 * - input / hotkey：返回空数组
 */
export const getSelectedCases = (
  optionDef: OptionDefinition,
  savedValue?: OptionValue | null,
): CaseItem[] => {
  if (!('cases' in optionDef) || !optionDef.cases) return [];

  const optionValue = resolveOptionValue(optionDef, savedValue);
  if (optionValue.type === 'checkbox') {
    const selectedNames = new Set(optionValue.caseNames);
    return optionDef.cases.filter((caseDef) => selectedNames.has(caseDef.name));
  }
  if (optionValue.type === 'switch') {
    const matched = findSwitchCase(optionDef.cases, optionValue.value);
    return matched ? [matched] : [];
  }
  if (optionValue.type === 'select') {
    const matched = optionDef.cases.find((caseDef) => caseDef.name === optionValue.caseName);
    return matched ? [matched] : [];
  }
  return [];
};

/** 返回当前选中且带子选项的 case 列表，供渲染嵌套 option 使用 */
export const getSelectedCasesWithOptions = (
  optionDef: OptionDefinition,
  savedValue?: OptionValue | null,
): CaseItem[] => {
  return getSelectedCases(optionDef, savedValue).filter(
    (caseDef) => (caseDef.option?.length ?? 0) > 0,
  );
};

/** 解析选项生效值当前对应的首个 case（兼容既有调用与测试） */
export const resolveOptionCase = (
  optionDef: OptionDefinition,
  savedValue?: OptionValue | null,
): CaseItem | undefined => {
  return getSelectedCases(optionDef, savedValue)[0];
};

/**
 * 按默认值补齐缺失或失效的选项（已有有效值不覆盖）。
 *
 * 递归下钻时使用“有效值”（已存 → sanitize → 默认）选择 case，
 * 因此父选项缺键时会进入 default_case，而不是按 false 或首个 case 下钻。
 * 用 visited 集合防止选项定义循环引用导致死循环。
 *
 * @returns 传入的 existing 对象（就地补全，便于在 set() 中直接复用）
 */
export const fillMissingOptionValues = (
  optionKeys: string[],
  allOptions: Record<string, OptionDefinition>,
  existing: Record<string, OptionValue>,
  warn?: OptionValueSanitizeLogger,
): Record<string, OptionValue> => {
  const visited = new Set<string>();

  const visit = (keys: string[]) => {
    for (const optionKey of keys) {
      if (visited.has(optionKey)) continue;
      visited.add(optionKey);

      const optionDef = allOptions[optionKey];
      if (!optionDef) {
        warn?.(`选项 "${optionKey}" 已不存在，无法补全默认值`);
        continue;
      }

      const savedValue = existing[optionKey];
      const sanitizedValue = savedValue
        ? sanitizeOptionValue(optionKey, savedValue, allOptions, warn)
        : null;

      const effectiveValue = sanitizedValue ?? createDefaultOptionValue(optionDef);
      // 写回规范化后的值：补齐 input/hotkey 新增字段、过滤 checkbox 失效项
      existing[optionKey] = effectiveValue;

      for (const selectedCase of getSelectedCases(optionDef, effectiveValue)) {
        if (selectedCase.option && selectedCase.option.length > 0) {
          visit(selectedCase.option);
        }
      }
    }
  };

  visit(optionKeys);
  return existing;
};
