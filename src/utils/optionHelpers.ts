/**
 * 选项相关的工具函数。
 *
 * 取值 / 选 case / switch 辅助的唯一实现位于 optionValues.ts；
 * 本文件仅保留既有导入路径的兼容 re-export，避免形成运行时循环依赖。
 */

export {
  findSwitchCase,
  getSelectedCases,
  getSelectedCasesWithOptions,
  getSwitchDefaultValue,
  isSwitchChecked,
} from './optionValues';
