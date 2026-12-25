/**
 * 选项取值的纯函数层：默认值、校验、解析与补全。
 *
 * UI（OptionEditor）、pipeline_override 生成、遥测、pretask 序列化等所有需要
 * “这个选项最终是什么值”的地方都必须走这里，避免出现“界面显示关、实际按开执行”。
 *
 * 注意：本模块只依赖相对路径与纯类型，不依赖 @/ 别名或运行环境，便于 node:test + tsx 单测。
 */

import type { CaseItem, OptionDefinition, OptionValue } from '../types/interface';
import { findSwitchCase, getSwitchDefaultValue } from './optionHelpers';

/** 选项取值告警回调（通常接入 loggers.config / loggers.task） */
export type OptionValueSanitizeLogger = (message: string) => void;

/** 创建选项默认值 */
export const createDefaultOptionValue = (optionDef: OptionDefinition): OptionValue => {
  if (optionDef.type === 'input') {
    const values: Record<string, string> = {};
    optionDef.inputs.forEach((input) => {
      values[input.name] = input.default || '';
    });
    return { type: 'input', values };
  }

  if (optionDef.type === 'hotkey') {
    const values: Record<string, string> = {};
    optionDef.hotkeys.forEach((input) => {
      values[input.name] = input.default || '';
    });
    return { type: 'hotkey', values };
  }

  if (optionDef.type === 'switch') {
    return { type: 'switch', value: getSwitchDefaultValue(optionDef) };
  }

  if (optionDef.type === 'checkbox') {
    const defaultCases = optionDef.default_case || [];
    return { type: 'checkbox', caseNames: [...defaultCases] };
  }

  // select type (default)
  const defaultCase = optionDef.default_case || optionDef.cases[0]?.name || '';
  return { type: 'select', caseName: defaultCase };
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

  if ((!optionDef.type || optionDef.type === 'select') && value.type === 'select') {
    const caseExists = optionDef.cases.some((caseDef) => caseDef.name === value.caseName);
    if (!caseExists) {
      warn?.(`选项 "${optionKey}" 的 case "${value.caseName}" 已不存在，已重置为默认值`);
      return null;
    }
    return value;
  }

  if (optionDef.type === 'checkbox' && value.type === 'checkbox') {
    const validNames = new Set(optionDef.cases.map((caseDef) => caseDef.name));
    const caseNames = value.caseNames.filter((caseName) => validNames.has(caseName));
    if (caseNames.length !== value.caseNames.length) {
      const removedNames = value.caseNames.filter((caseName) => !validNames.has(caseName));
      warn?.(`选项 "${optionKey}" 包含已不存在的 case "${removedNames.join(', ')}"，已过滤`);
    }
    if (value.caseNames.length > 0 && caseNames.length === 0) {
      warn?.(`选项 "${optionKey}" 保存的 case 已全部失效，已重置为默认值`);
      return null;
    }
    return { type: 'checkbox', caseNames };
  }

  if (optionDef.type === 'input' && value.type === 'input') {
    const validNames = new Set(optionDef.inputs.map((input) => input.name));
    const values: Record<string, string> = {};
    for (const [name, val] of Object.entries(value.values)) {
      if (validNames.has(name)) values[name] = val;
    }
    const encryptedValues: Record<string, string> = {};
    if (value.encryptedValues) {
      for (const [name, val] of Object.entries(value.encryptedValues)) {
        if (validNames.has(name)) encryptedValues[name] = val;
      }
    }
    return {
      type: 'input',
      values,
      ...(Object.keys(encryptedValues).length > 0 ? { encryptedValues } : {}),
    };
  }

  return value;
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
 * 解析选项的最终生效值。
 * 无值（配置里缺这个键）或保存值类型与当前定义不符时，回退到 default_case，
 * 与 select / checkbox 的既有行为保持一致；否则原样返回保存值。
 */
export const resolveOptionValue = (
  optionDef: OptionDefinition,
  savedValue?: OptionValue | null,
): OptionValue => {
  if (!savedValue) return createDefaultOptionValue(optionDef);

  const expectedType = optionDef.type || 'select';
  if (savedValue.type !== expectedType) return createDefaultOptionValue(optionDef);

  return savedValue;
};

/**
 * 解析选项生效值当前对应的 case（用于渲染/触发嵌套选项、选择 pipeline_override）。
 * UI 与 override 生成共用此函数，保证两者对“当前选中哪个 case”的判断完全一致。
 */
export const resolveOptionCase = (
  optionDef: OptionDefinition,
  savedValue?: OptionValue | null,
): CaseItem | undefined => {
  if (!('cases' in optionDef)) return undefined;

  const optionValue = resolveOptionValue(optionDef, savedValue);
  if (optionValue.type === 'switch') {
    return findSwitchCase(optionDef.cases, optionValue.value);
  }
  if (optionValue.type === 'select') {
    return optionDef.cases.find((caseDef) => caseDef.name === optionValue.caseName);
  }
  return undefined;
};

/**
 * 按默认值补齐缺失或失效的选项（已有有效值不覆盖）。
 *
 * 递归下钻时使用“有效值”（已存 → sanitize → 默认）选择 case：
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

      // 只补缺失/失效的键，已有有效值保持不变
      if (!sanitizedValue) {
        existing[optionKey] = createDefaultOptionValue(optionDef);
      }

      const effectiveValue = sanitizedValue ?? createDefaultOptionValue(optionDef);
      const selectedCase = resolveOptionCase(optionDef, effectiveValue);
      if (selectedCase?.option && selectedCase.option.length > 0) {
        visit(selectedCase.option);
      }
    }
  };

  visit(optionKeys);
  return existing;
};
