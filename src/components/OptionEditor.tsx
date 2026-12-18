import { PiDescription, PiIcon as AsyncIcon } from './PiContent';
import {
  useState,
  useMemo,
  useEffect,
  useLayoutEffect,
  useCallback,
  useRef,
  useId,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '@/stores/appStore';
import { useResolvedContent } from '@/services/contentResolver';
import type { OptionValue, CaseItem, InputItem, OptionDefinition } from '@/types/interface';
import { findMxuOptionByKey, getMxuInputUi, type MxuInputUi } from '@/types/specialTasks';
import clsx from 'clsx';
import {
  Info,
  AlertCircle,
  Loader2,
  FileText,
  Link,
  ChevronDown,
  Check,
  ChevronRight,
  RefreshCw,
} from 'lucide-react';
import { getInterfaceLangKey } from '@/i18n';
import { getSelectedCasesWithOptions, findSwitchCase } from '@/utils/optionHelpers';
import { isPasswordInput } from '@/utils/passwordOptionValues';
import { getCheckboxMaxCount, getCheckboxMinCount } from '@/utils/checkboxOptionValidation';
import { SwitchButton, TextInput, FileInput, TimeInput, HotkeyInput } from './FormControls';
import { Tooltip } from './ui/Tooltip';
import { UpdatedTag } from './ui/UpdatedTag';

/** 判断 switch 类型的选项是否有子选项 */
export function switchHasNestedOptions(optionDef: OptionDefinition): boolean {
  if (optionDef.type !== 'switch') return false;
  // SwitchOption 的 cases 是 [CaseItem, CaseItem]，始终有两个元素
  return optionDef.cases.some((c: CaseItem) => c.option && c.option.length > 0);
}

/** 嵌套子选项分组：checkbox 多选时，不同 case 的子项需要分开渲染才能区分归属 */
interface NestedOptionGroup {
  caseName: string;
  label: string;
  optionKeys: string[];
}

/** 子选项折叠箭头：复用任务标题的 ChevronRight 样式，位于开关/下拉框左侧 */
function OptionCollapseArrow({
  collapsed,
  onToggle,
  disabled = false,
}: {
  collapsed: boolean;
  onToggle: () => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={(e) => {
        // 所在行整体点击会切换开关/下拉框，必须阻止冒泡
        e.stopPropagation();
        onToggle();
      }}
      disabled={disabled}
      aria-expanded={!collapsed}
      aria-label={collapsed ? t('optionEditor.expandOptions') : t('optionEditor.collapseOptions')}
      title={collapsed ? t('optionEditor.expandOptions') : t('optionEditor.collapseOptions')}
      className="p-1 rounded hover:bg-bg-hover flex-shrink-0 disabled:cursor-not-allowed disabled:opacity-50"
    >
      <ChevronRight
        className={clsx(
          'w-4 h-4 text-text-secondary transition-transform duration-150 ease-out',
          !collapsed && 'rotate-90',
        )}
      />
    </button>
  );
}

interface OptionEditorProps {
  /** 全局作用域下可省略（值读写 store.globalOptionValues） */
  instanceId?: string;
  taskId?: string;
  optionKey: string;
  value?: OptionValue;
  /** 嵌套层级，用于缩进显示 */
  depth?: number;
  /** 是否禁用编辑（只读模式） */
  disabled?: boolean;
  /** 全局作用域：值读写 store.globalOptionValues，用于设置页全局设置编辑 */
  globalScope?: boolean;
  /** 是否继承父级不兼容状态 */
  controllerIncompatible?: boolean;
  /** 父级不兼容原因（用于嵌套提示文案） */
  parentIncompatibilityReason?: IncompatibilityReason;
}

type IncompatibilityReason = 'controller' | 'resource';

/** 显示带图标的标签（仅标签本身） */
function OptionLabel({
  label,
  icon,
  basePath,
}: {
  label: string;
  icon?: string;
  basePath: string;
}) {
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      {icon && (
        <AsyncIcon
          icon={icon}
          basePath={basePath}
          className="w-4 h-4 object-contain flex-shrink-0"
        />
      )}
      {/* 标签可能被自定义成任意长（甚至含不可断长串）：
          这里给出单行省略而不是让它把同级内容挤成竖排 */}
      <span className="min-w-0 truncate text-sm text-text-secondary" title={label}>
        {label}
      </span>
    </div>
  );
}

/** 显示带图标的标签 + 控制器不兼容警告提示 */
function OptionLabelWithIncompatible({
  label,
  icon,
  basePath,
  incompatibleReason,
  isChanged,
  onDismissChanged,
}: {
  label: string;
  icon?: string;
  basePath: string;
  incompatibleReason?: string;
  isChanged?: boolean;
  onDismissChanged?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className={clsx('flex min-w-0 items-center gap-1.5', isChanged && 'flex-wrap')}>
      <OptionLabel label={label} icon={icon} basePath={basePath} />
      {isChanged && (
        <UpdatedTag
          label={t('optionEditor.updatedTag')}
          title={t('optionEditor.updatedHint')}
          onDismiss={onDismissChanged}
        />
      )}
      {incompatibleReason && (
        <Tooltip content={incompatibleReason}>
          <AlertCircle className="w-3.5 h-3.5 text-warning flex-shrink-0" />
        </Tooltip>
      )}
    </div>
  );
}

function isOptionControllerIncompatible(
  optionDef: OptionDefinition | null | undefined,
  controllerName: string | undefined,
): boolean {
  if (!optionDef?.controller || optionDef.controller.length === 0) return false;
  if (!controllerName) return false;
  return !optionDef.controller.includes(controllerName);
}

function isOptionResourceIncompatible(
  optionDef: OptionDefinition | null | undefined,
  resourceName: string | undefined,
): boolean {
  if (!optionDef?.resource || optionDef.resource.length === 0) return false;
  if (!resourceName) return false;
  return !optionDef.resource.includes(resourceName);
}

/** 显示选项描述文本（支持文件/URL/直接文本，以及 Markdown/HTML 和本地图片） */
function OptionDescription({
  description,
  basePath,
  translations,
}: {
  description?: string;
  basePath: string;
  translations?: Record<string, string>;
}) {
  const { t } = useTranslation();
  const resolved = useResolvedContent(description, basePath, translations);

  if (!description && !resolved.loading) return null;

  if (resolved.loading) {
    return (
      <div className="flex items-center gap-1.5 text-xs text-text-muted">
        <Loader2 className="w-3 h-3 animate-spin" />
        <span>{t('optionEditor.loadingDescription')}</span>
      </div>
    );
  }

  return (
    <div className="space-y-1">
      {/* 来源提示 */}
      {resolved.loaded && resolved.type !== 'text' && (
        <div className="flex items-center gap-1 text-[10px] text-text-muted">
          {resolved.type === 'file' ? (
            <FileText className="w-3 h-3" />
          ) : (
            <Link className="w-3 h-3" />
          )}
          <span>
            {t(
              resolved.type === 'file'
                ? 'optionEditor.loadedFromFile'
                : 'optionEditor.loadedFromUrl',
            )}
          </span>
        </div>
      )}
      {/* 加载错误提示 */}
      {resolved.error && resolved.type !== 'text' && (
        <div className="flex items-center gap-1 text-[10px] text-warning">
          <AlertCircle className="w-3 h-3" />
          <span>
            {t('optionEditor.loadDescriptionFailed')}: {resolved.error}
          </span>
        </div>
      )}
      {/* 内容 */}
      {resolved.html && (
        <div
          // [overflow-wrap:anywhere]：描述里可能带 base64 / URL 这类不可断长串，
          // 不强制断行会被撑出容器（min-content 撑大 flex 子项），把同级标签挤扁
          className="text-xs text-text-secondary [overflow-wrap:anywhere] [&_a]:text-accent [&_a]:hover:underline [&_img]:max-w-full [&_p]:my-0.5"
          dangerouslySetInnerHTML={{ __html: resolved.html }}
        />
      )}
    </div>
  );
}

/** 输入字段组件，支持验证 */
function InputField({
  input,
  value,
  onChange,
  langKey,
  resolveI18nText,
  mxuUi,
  disabled,
  isMxuOption = false,
  isHotkey = false,
  t,
}: {
  input: InputItem;
  value: string;
  onChange: (val: string) => void;
  langKey: string;
  resolveI18nText: (text: string | undefined, lang: string) => string;
  mxuUi?: MxuInputUi;
  disabled?: boolean;
  isMxuOption?: boolean;
  isHotkey?: boolean;
  t?: (key: string) => string;
}) {
  // 对于 MXU 内置选项，使用 t() 翻译
  const inputLabel =
    isMxuOption && t
      ? t(input.label || input.name)
      : resolveI18nText(input.label, langKey) || input.name;
  const inputDescription =
    isMxuOption && t
      ? input.description
        ? t(input.description)
        : undefined
      : resolveI18nText(input.description, langKey);
  const patternMsg =
    isMxuOption && t
      ? input.pattern_msg
        ? t(input.pattern_msg)
        : undefined
      : resolveI18nText(input.pattern_msg, langKey);
  const inputPlaceholder =
    isMxuOption && t && mxuUi?.placeholderKey
      ? t(mxuUi.placeholderKey)
      : input.default || undefined;

  // 验证输入
  const validationError = useMemo(() => {
    if (!input.verify || !value) return null;
    try {
      const regex = new RegExp(input.verify);
      if (!regex.test(value)) {
        return patternMsg || `输入不符合格式要求`;
      }
    } catch {
      // 正则无效，跳过验证
    }
    return null;
  }, [input.verify, value, patternMsg]);

  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-3 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0 flex-1 basis-[14rem]">
          <span className="text-sm text-text-tertiary truncate">{inputLabel}</span>
          {inputDescription && (
            <Tooltip
              content={<PiDescription source={inputDescription} />}
              side="top"
              align="start"
              maxWidth="max-w-[200px]"
            >
              <Info className="w-3.5 h-3.5 text-text-muted cursor-help flex-shrink-0" />
            </Tooltip>
          )}
        </div>
        {isHotkey ? (
          <HotkeyInput
            value={value}
            onChange={onChange}
            placeholder={inputPlaceholder}
            disabled={disabled}
            className="min-w-[min(12rem,100%)] flex-1 basis-[30%]"
          />
        ) : input.input_type === 'file' || input.input_type === 'directory' ? (
          <FileInput
            value={value}
            onChange={onChange}
            placeholder={inputPlaceholder}
            directory={input.input_type === 'directory'}
            password={input.password === true}
            disabled={disabled}
            filters={[]}
            hasError={!!validationError}
            className="min-w-[min(12rem,100%)] flex-1 basis-[30%]"
          />
        ) : isMxuOption && mxuUi?.timePicker ? (
          <TimeInput
            value={value}
            onChange={onChange}
            disabled={disabled}
            className="min-w-[min(12rem,100%)] flex-1 basis-[30%]"
          />
        ) : (
          <TextInput
            value={value}
            onChange={onChange}
            placeholder={inputPlaceholder}
            disabled={disabled}
            hasError={!!validationError}
            className="min-w-[min(12rem,100%)] flex-1 basis-[30%]"
            type={input.password ? 'password' : input.pipeline_type === 'int' ? 'number' : 'text'}
            inputMode={input.pipeline_type === 'int' ? 'numeric' : undefined}
            step={input.pipeline_type === 'int' ? 1 : undefined}
            integerOnly={input.pipeline_type === 'int'}
          />
        )}
      </div>
      {validationError && (
        <div className="flex items-center gap-1 text-xs text-error justify-end">
          <AlertCircle className="w-3 h-3" />
          <span>{validationError}</span>
        </div>
      )}
    </div>
  );
}

export function OptionEditor({
  instanceId = '',
  taskId = '',
  optionKey,
  value,
  depth = 0,
  disabled = false,
  globalScope = false,
  controllerIncompatible = false,
  parentIncompatibilityReason,
}: OptionEditorProps) {
  const { t } = useTranslation();
  const {
    projectInterface,
    setTaskOptionValue,
    globalOptionValues,
    setGlobalOptionValue,
    resolveI18nText,
    language,
    basePath,
    interfaceTranslations,
    instances,
    changedOptionNames,
    dismissChangedOption,
  } = useAppStore();

  // 支持 MXU 内置选项定义（检查 optionKey 是否以 __MXU_ 开头）
  const isMxuOption = optionKey.startsWith('__MXU_');
  // 通过 optionKey 从所有注册的特殊任务中反查选项定义
  const mxuOptionDef = isMxuOption ? findMxuOptionByKey(optionKey) : null;
  const optionDef = isMxuOption ? mxuOptionDef : projectInterface?.option?.[optionKey];

  // 获取当前任务的所有选项值（用于嵌套选项）；全局作用域下取 globalOptionValues
  const allOptionValues = useMemo(() => {
    if (globalScope) return globalOptionValues;
    const instance = instances.find((i) => i.id === instanceId);
    const task = instance?.selectedTasks.find((t) => t.id === taskId);
    return task?.optionValues || {};
  }, [globalScope, globalOptionValues, instances, instanceId, taskId]);
  const instance = useMemo(
    () => instances.find((item) => item.id === instanceId),
    [instances, instanceId],
  );
  // 子选项折叠状态：任务作用域存 store（随配置持久化）；全局作用域用本地 state 兜底
  const collapsedOptions = useMemo(() => {
    if (globalScope) return undefined;
    const instance = instances.find((i) => i.id === instanceId);
    const task = instance?.selectedTasks.find((t) => t.id === taskId);
    return task?.collapsedOptions;
  }, [globalScope, instances, instanceId, taskId]);
  const [localCollapsed, setLocalCollapsed] = useState(false);

  if (!optionDef) return null;

  // 全局作用域下顶层值取自 globalOptionValues；否则用传入的 value
  const effectiveValue = globalScope ? (value ?? globalOptionValues[optionKey]) : value;
  const isChanged = !isMxuOption && changedOptionNames.includes(optionKey);
  // 统一提交入口：全局作用域写 globalOptionValues，否则写任务实例
  const commitOptionValue = (next: OptionValue) => {
    if (globalScope) {
      setGlobalOptionValue(optionKey, next);
    } else {
      setTaskOptionValue(instanceId, taskId, optionKey, next);
    }
    // 用户已经调整过该选项，消除「已更新」提醒
    if (isChanged) dismissChangedOption(optionKey);
  };

  const langKey = getInterfaceLangKey(language);
  // 对于 MXU 内置选项，使用 t() 翻译
  const optionLabel = isMxuOption
    ? t(optionDef.label || optionKey)
    : resolveI18nText(optionDef.label, langKey) || optionKey;
  const optionDescription = isMxuOption
    ? optionDef.description
      ? t(optionDef.description)
      : undefined
    : resolveI18nText(optionDef.description, langKey);
  const translations = interfaceTranslations[langKey];
  const currentControllerName = instance?.controllerName || projectInterface?.controller[0]?.name;
  const currentResourceName = instance?.resourceName || projectInterface?.resource[0]?.name;
  const selfControllerIncompatible = isOptionControllerIncompatible(
    optionDef,
    currentControllerName,
  );
  const selfResourceIncompatible = isOptionResourceIncompatible(optionDef, currentResourceName);
  const isOptionIncompatible =
    controllerIncompatible || selfControllerIncompatible || selfResourceIncompatible;
  const incompatibleReasonType: IncompatibilityReason | undefined = selfControllerIncompatible
    ? 'controller'
    : selfResourceIncompatible
      ? 'resource'
      : controllerIncompatible
        ? parentIncompatibilityReason
        : undefined;
  const incompatibleReason =
    incompatibleReasonType === 'controller'
      ? t('optionEditor.incompatibleController')
      : incompatibleReasonType === 'resource'
        ? t('optionEditor.incompatibleResource')
        : undefined;
  const effectiveDisabled = disabled || isOptionIncompatible;

  // 嵌套子选项分组：switch/select 单选取当前 case；checkbox 为多选，
  // 协议允许任意 case 挂 option，故按被选中的 case 逐组汇总（每组保留标签用于区分来源）
  const toNestedGroup = (caseItem: CaseItem): NestedOptionGroup => ({
    caseName: caseItem.name,
    label: isMxuOption
      ? t(caseItem.label || caseItem.name)
      : resolveI18nText(caseItem.label, langKey) || caseItem.name,
    optionKeys: caseItem.option ?? [],
  });

  const selectedCaseDescriptions =
    'cases' in optionDef
      ? optionDef.cases.filter((item) => {
          if (effectiveValue?.type === 'checkbox')
            return effectiveValue.caseNames.includes(item.name);
          if (effectiveValue?.type === 'switch')
            return findSwitchCase(optionDef.cases, effectiveValue.value)?.name === item.name;
          const name =
            effectiveValue?.type === 'select'
              ? effectiveValue.caseName
              : typeof optionDef.default_case === 'string'
                ? optionDef.default_case
                : optionDef.cases[0]?.name;
          return item.name === name;
        })
      : [];
  const caseDescriptions = selectedCaseDescriptions.map((item) => (
    <PiDescription key={item.name} source={item.description} />
  ));
  const nestedGroups = getSelectedCasesWithOptions(optionDef, effectiveValue).map(toNestedGroup);
  const nestedOptionKeys = nestedGroups.flatMap((g) => g.optionKeys);

  // 当前选项的子选项是否处于折叠状态。
  // 顶层分组（depth 0）缺省折叠，让长选项任务一眼能看全；更深层缺省展开。
  const collapsedByDefault = !globalScope && depth === 0;
  const isCollapsed = globalScope
    ? localCollapsed
    : (collapsedOptions?.[optionKey] ?? collapsedByDefault);
  const handleToggleCollapsed = () => {
    if (effectiveDisabled) return;
    if (globalScope) {
      setLocalCollapsed((prev) => !prev);
    } else {
      useAppStore.getState().setOptionCollapsed(instanceId, taskId, optionKey, !isCollapsed);
    }
  };

  // 折叠态摘要：取子树里最多 2 个「有实际取值」的叶子项，拼成「标签 值」，
  // 让人不展开也能确认当前配置（密码类输入一律打码）。
  //
  // 刻意不用 useMemo：它必须写在 `if (!optionDef) return null` 之后，
  // 而 Hook 不能位于条件返回之后 —— optionDef 出现/消失会改变 Hook 数量并抛错。
  const buildCollapsedSummary = () => {
    if (!isCollapsed || nestedOptionKeys.length === 0) return '';
    const parts: string[] = [];
    const isMxuKey = (key: string) => key.startsWith('__MXU_');
    const resolveDef = (key: string) =>
      isMxuKey(key) ? findMxuOptionByKey(key) : projectInterface?.option?.[key];
    // MXU 内置选项的 label 是 i18n key，必须走 t()；PI 侧才是 $ 前缀的协议文本
    const resolveOptionLabel = (key: string) => {
      const def = resolveDef(key);
      if (!def) return '';
      return isMxuKey(key) ? t(def.label || key) : resolveI18nText(def.label, langKey) || key;
    };
    const resolveCaseLabel = (key: string, item: CaseItem) =>
      isMxuKey(key)
        ? t(item.label || item.name)
        : resolveI18nText(item.label, langKey) || item.name;

    // 摘要里单个值最多保留 14 个字符：足够辨认，又不会撑破行宽
    const shorten = (raw: string) => (raw.length > 14 ? `${raw.slice(0, 14)}…` : raw);

    const walk = (key: string, level: number, seen: Set<string>) => {
      if (parts.length >= 2 || level > 3 || seen.has(key)) return;
      seen.add(key);
      const def = resolveDef(key);
      if (!def) return;

      const children = getSelectedCasesWithOptions(def, allOptionValues[key]).flatMap(
        (c) => c.option ?? [],
      );
      if (children.length > 0) {
        children.forEach((child) => walk(child, level + 1, seen));
        return;
      }

      const value = allOptionValues[key];
      let text = '';
      if (def.type === 'checkbox') {
        const total = def.cases.length;
        // 没有显式值时，展开态用的是 default_case，摘要必须跟着用，否则显示 0/N
        const selected =
          value?.type === 'checkbox'
            ? value.caseNames.length
            : ((def.default_case as string[] | undefined)?.length ?? 0);
        if (total > 0) text = `${selected}/${total}`;
      } else if (def.type === 'input') {
        const first = def.inputs[0];
        if (first) {
          const raw = value?.type === 'input' ? value.values[first.name] : first.default;
          // 输入值可能是长 URL / base64：摘要里只留开头，避免整条塞进去把行撑爆
          if (raw) text = isPasswordInput(first) ? '••••' : shorten(String(raw));
        }
      } else if (def.type === 'select' || def.type === undefined) {
        const caseName =
          value?.type === 'select' ? value.caseName : (def.default_case ?? def.cases[0]?.name);
        const item = def.cases.find((c) => c.name === caseName) ?? def.cases[0];
        if (item) text = resolveCaseLabel(key, item);
      }
      if (!text) return;
      parts.push(`${resolveOptionLabel(key).slice(0, 8)} ${text}`);
    };

    const seen = new Set<string>();
    for (const key of nestedOptionKeys) walk(key, 0, seen);
    return parts.join(' · ');
  };
  const collapsedSummary = buildCollapsedSummary();

  // Switch 类型
  if (optionDef.type === 'switch') {
    const isChecked = effectiveValue?.type === 'switch' ? effectiveValue.value : false;
    const handleToggleSwitch = () => {
      if (effectiveDisabled) return;
      commitOptionValue({
        type: 'switch',
        value: !isChecked,
      });
    };
    // 只有点击开关本身才切换开关；有子选项时点击行切换折叠，无子选项时行不可点击
    const rowTogglesCollapse = nestedOptionKeys.length > 0;
    const handleSwitchRowKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.target !== event.currentTarget) return;
      if (event.repeat) return;
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      handleToggleCollapsed();
    };

    return (
      <div
        className={clsx('option-fields', depth > 0 && 'ml-4 pl-3 border-l-2 border-border')}
        data-option-key={optionKey}
        data-option-depth={depth}
      >
        <div
          className={clsx(
            'option-row flex items-center gap-2 rounded-md transition-colors',
            rowTogglesCollapse && !effectiveDisabled && 'cursor-pointer hover:bg-bg-hover',
            effectiveDisabled && 'cursor-not-allowed',
            isOptionIncompatible && 'opacity-60',
          )}
          {...(rowTogglesCollapse && {
            onClick: (e: ReactMouseEvent<HTMLDivElement>) => {
              if ((e.target as HTMLElement).closest('a')) return;
              handleToggleCollapsed();
            },
            onKeyDown: handleSwitchRowKeyDown,
            role: 'button',
            tabIndex: effectiveDisabled ? -1 : 0,
            'aria-expanded': !isCollapsed,
            'aria-disabled': effectiveDisabled,
          })}
        >
          <div className="min-w-0 flex-1">
            <OptionLabelWithIncompatible
              label={optionLabel}
              icon={optionDef.icon}
              basePath={basePath}
              incompatibleReason={incompatibleReason}
              isChanged={isChanged}
              onDismissChanged={() => dismissChangedOption(optionKey)}
            />
            <OptionDescription
              description={optionDescription}
              basePath={basePath}
              translations={translations}
            />
          </div>
          {isCollapsed && collapsedSummary && (
            <span
              className="hidden min-w-0 max-w-[32%] shrink truncate text-right text-xs text-text-muted sm:inline"
              title={collapsedSummary}
            >
              {collapsedSummary}
            </span>
          )}
          {rowTogglesCollapse && (
            <OptionCollapseArrow collapsed={isCollapsed} onToggle={handleToggleCollapsed} />
          )}
          {/* 阻止冒泡，避免点击开关时同时触发行的折叠切换 */}
          <div className="flex-shrink-0" onClick={(e) => e.stopPropagation()}>
            <SwitchButton
              value={isChecked}
              onChange={handleToggleSwitch}
              disabled={effectiveDisabled}
            />
          </div>
        </div>
        {caseDescriptions}
        {/* 渲染嵌套选项（可折叠，复用任务标题的 grid 展开动画） */}
        {nestedOptionKeys.length > 0 && (
          <div
            inert={isCollapsed}
            className="grid transition-[grid-template-rows] duration-150 ease-out"
            style={{
              gridTemplateRows: isCollapsed ? '0fr' : '1fr',
            }}
          >
            <div className={clsx('min-h-0', isCollapsed ? 'overflow-hidden' : 'overflow-visible')}>
              <div className="space-y-3">
                {nestedOptionKeys.map((nestedKey) => (
                  <OptionEditor
                    key={nestedKey}
                    instanceId={instanceId}
                    taskId={taskId}
                    optionKey={nestedKey}
                    value={allOptionValues[nestedKey]}
                    depth={depth + 1}
                    disabled={effectiveDisabled}
                    globalScope={globalScope}
                    controllerIncompatible={isOptionIncompatible}
                    parentIncompatibilityReason={incompatibleReasonType}
                  />
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // Checkbox 类型 (多选)
  if (optionDef.type === 'checkbox') {
    const selectedCases =
      effectiveValue?.type === 'checkbox' ? effectiveValue.caseNames : optionDef.default_case || [];
    const selectedCount = new Set(selectedCases).size;
    const minCount = getCheckboxMinCount(optionDef);
    const maxCount = getCheckboxMaxCount(optionDef);
    const isBelowMinimum = selectedCount < minCount;
    const isAtMaximum = maxCount !== undefined && selectedCount >= maxCount;
    const countConstraint =
      minCount > 0 && maxCount !== undefined
        ? t('optionEditor.checkboxCountRange', { min: minCount, max: maxCount })
        : minCount > 0
          ? t('optionEditor.checkboxCountMinimum', { min: minCount })
          : maxCount !== undefined
            ? t('optionEditor.checkboxCountMaximum', { max: maxCount })
            : null;

    return (
      <div
        className={clsx(
          'option-fields',
          depth > 0 && 'ml-4 pl-3 border-l-2 border-border',
          isOptionIncompatible && 'opacity-60',
        )}
        data-option-key={optionKey}
        data-option-depth={depth}
      >
        <div className="option-row flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <OptionLabelWithIncompatible
              label={optionLabel}
              icon={optionDef.icon}
              basePath={basePath}
              incompatibleReason={incompatibleReason}
              isChanged={isChanged}
              onDismissChanged={() => dismissChangedOption(optionKey)}
            />
            <OptionDescription
              description={optionDescription}
              basePath={basePath}
              translations={translations}
            />
          </div>
          {isCollapsed && collapsedSummary && (
            <span
              className="hidden min-w-0 max-w-[32%] shrink truncate text-right text-xs text-text-muted sm:inline"
              title={collapsedSummary}
            >
              {collapsedSummary}
            </span>
          )}
          {nestedOptionKeys.length > 0 && (
            <OptionCollapseArrow collapsed={isCollapsed} onToggle={handleToggleCollapsed} />
          )}
        </div>
        <div className="option-choice-grid">
          {optionDef.cases.map((caseItem) => {
            const caseLabel = isMxuOption
              ? t(caseItem.label || caseItem.name)
              : resolveI18nText(caseItem.label, langKey) || caseItem.name;
            const isChecked = selectedCases.includes(caseItem.name);
            const isCaseDisabled = effectiveDisabled || (!isChecked && isAtMaximum);
            return (
              <button
                key={caseItem.name}
                type="button"
                onClick={() => {
                  if (isCaseDisabled) return;
                  const newCases = isChecked
                    ? selectedCases.filter((n) => n !== caseItem.name)
                    : [...selectedCases, caseItem.name];
                  commitOptionValue({
                    type: 'checkbox',
                    caseNames: newCases,
                  });
                }}
                disabled={isCaseDisabled}
                className={clsx(
                  'px-2 py-1.5 text-xs rounded border transition-colors min-w-0',
                  isChecked
                    ? 'bg-accent text-on-accent border-accent'
                    : 'bg-bg-primary text-text-secondary border-border hover:border-accent hover:text-accent',
                  isCaseDisabled && 'opacity-60 cursor-not-allowed',
                )}
                title={
                  !isChecked && isAtMaximum
                    ? `${caseLabel} — ${t('optionEditor.checkboxMaximumReached', { max: maxCount })}`
                    : caseLabel
                }
                aria-pressed={isChecked}
              >
                <span className="flex items-center gap-1.5 min-w-0">
                  {caseItem.icon && (
                    <AsyncIcon
                      icon={caseItem.icon}
                      basePath={basePath}
                      className="w-4 h-4 object-contain flex-shrink-0"
                    />
                  )}
                  <span className="truncate">{caseLabel}</span>
                </span>
              </button>
            );
          })}
        </div>
        {caseDescriptions}
        {countConstraint && (
          <div
            className={clsx(
              'flex items-center gap-1 text-xs',
              isBelowMinimum ? 'text-error' : 'text-text-muted',
            )}
          >
            {isBelowMinimum && <AlertCircle className="w-3 h-3 flex-shrink-0" />}
            <span>
              {isBelowMinimum
                ? t('optionEditor.checkboxMinimumRequired', {
                    min: minCount,
                    count: selectedCount,
                  })
                : t('optionEditor.checkboxSelectedCount', {
                    count: selectedCount,
                    constraint: countConstraint,
                  })}
            </span>
          </div>
        )}
        {/* 渲染嵌套选项（可折叠，复用任务标题的 grid 展开动画）。
            checkbox 多选时同一层可能挂多组子项，按 case 分组并标注归属，避免来源混淆 */}
        {nestedOptionKeys.length > 0 && (
          <div
            inert={isCollapsed}
            className="grid transition-[grid-template-rows] duration-150 ease-out"
            style={{
              gridTemplateRows: isCollapsed ? '0fr' : '1fr',
            }}
          >
            <div className={clsx('min-h-0', isCollapsed ? 'overflow-hidden' : 'overflow-visible')}>
              <div className="space-y-3">
                {nestedGroups.map((group) => (
                  <div key={group.caseName} className="space-y-3">
                    {nestedGroups.length > 1 && (
                      <div className="text-xs text-text-muted">
                        <span className="inline-block max-w-full truncate rounded bg-bg-hover px-1.5 py-0.5">
                          {group.label}
                        </span>
                      </div>
                    )}
                    {group.optionKeys.map((nestedKey) => (
                      <OptionEditor
                        key={`${group.caseName}:${nestedKey}`}
                        instanceId={instanceId}
                        taskId={taskId}
                        optionKey={nestedKey}
                        value={allOptionValues[nestedKey]}
                        depth={depth + 1}
                        disabled={effectiveDisabled}
                        globalScope={globalScope}
                        controllerIncompatible={isOptionIncompatible}
                        parentIncompatibilityReason={incompatibleReasonType}
                      />
                    ))}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // Input / Hotkey 类型
  if (optionDef.type === 'input' || optionDef.type === 'hotkey') {
    const fields =
      optionDef.type === 'input'
        ? optionDef.inputs
        : optionDef.hotkeys.map(({ name, label, description, default: defaultValue }) => ({
            name,
            label,
            description,
            default: defaultValue,
          }));
    const inputValues =
      effectiveValue?.type === 'input' || effectiveValue?.type === 'hotkey'
        ? effectiveValue.values
        : {};

    return (
      <div
        className={clsx(
          'option-fields',
          depth > 0 && 'ml-4 pl-3 border-l-2 border-border',
          isOptionIncompatible && 'opacity-60',
        )}
        data-option-key={optionKey}
        data-option-depth={depth}
      >
        {/* 标题与描述原先被限制在 60% 宽，右侧留空；60% 本是给 switch/select
            行右侧控件让位，而 input/hotkey 的标题区右侧没有控件（输入字段各自
            成行排布），因此这里放开整行，让描述与内联图片按可用宽度显示。 */}
        <div className="max-w-full">
          <OptionLabelWithIncompatible
            label={optionLabel}
            icon={optionDef.icon}
            basePath={basePath}
            incompatibleReason={incompatibleReason}
            isChanged={isChanged}
            onDismissChanged={() => dismissChangedOption(optionKey)}
          />
          <OptionDescription
            description={optionDescription}
            basePath={basePath}
            translations={translations}
          />
        </div>
        {fields.map((input) => {
          const inputValue = inputValues[input.name] ?? input.default ?? '';
          const isHotkey = optionDef.type === 'hotkey';

          return (
            <InputField
              key={input.name}
              input={input}
              value={inputValue}
              isHotkey={isHotkey}
              onChange={(newVal) => {
                if (effectiveDisabled) return;
                commitOptionValue({
                  type: isHotkey ? 'hotkey' : 'input',
                  values: { ...inputValues, [input.name]: newVal },
                });
              }}
              langKey={langKey}
              resolveI18nText={resolveI18nText}
              mxuUi={isMxuOption ? getMxuInputUi(optionKey, input.name) : undefined}
              disabled={effectiveDisabled}
              isMxuOption={isMxuOption}
              t={t}
            />
          );
        })}
      </div>
    );
  }

  // Select 类型 (默认)
  const selectedCaseName =
    effectiveValue?.type === 'select'
      ? effectiveValue.caseName
      : optionDef.default_case || optionDef.cases[0]?.name;

  // 选项超过 4 个时使用 ComboBox（带搜索功能）
  const useComboBox = optionDef.cases.length > 4;
  const SelectComponent = useComboBox ? OptionSelectComboBox : OptionSelectDropdown;

  return (
    <div
      className={clsx(
        'option-fields',
        depth > 0 && 'ml-4 pl-3 border-l-2 border-border',
        isOptionIncompatible && 'opacity-60',
      )}
      data-option-key={optionKey}
      data-option-depth={depth}
    >
      <div className="option-row flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <OptionLabelWithIncompatible
            label={optionLabel}
            icon={optionDef.icon}
            basePath={basePath}
            incompatibleReason={incompatibleReason}
            isChanged={isChanged}
            onDismissChanged={() => dismissChangedOption(optionKey)}
          />
          <OptionDescription
            description={optionDescription}
            basePath={basePath}
            translations={translations}
          />
        </div>
        {isCollapsed && collapsedSummary && (
          <span
            className="hidden min-w-0 max-w-[32%] shrink truncate text-right text-xs text-text-muted sm:inline"
            title={collapsedSummary}
          >
            {collapsedSummary}
          </span>
        )}
        {nestedOptionKeys.length > 0 && (
          <OptionCollapseArrow collapsed={isCollapsed} onToggle={handleToggleCollapsed} />
        )}
        <SelectComponent
          className="w-[36%] max-w-64 flex-shrink-0"
          value={selectedCaseName}
          disabled={effectiveDisabled}
          basePath={basePath}
          options={optionDef.cases.map((caseItem) => {
            const label = isMxuOption
              ? t(caseItem.label || caseItem.name)
              : resolveI18nText(caseItem.label, langKey) || caseItem.name;
            return {
              value: caseItem.name,
              label,
              icon: caseItem.icon,
            };
          })}
          onChange={(next) => {
            if (effectiveDisabled) return;
            commitOptionValue({
              type: 'select',
              caseName: next,
            });
          }}
        />
      </div>
      {caseDescriptions}
      {/* 渲染嵌套选项（可折叠，复用任务标题的 grid 展开动画） */}
      {nestedOptionKeys.length > 0 && (
        <div
          inert={isCollapsed}
          className="grid transition-[grid-template-rows] duration-150 ease-out"
          style={{
            gridTemplateRows: isCollapsed ? '0fr' : '1fr',
          }}
        >
          <div className={clsx('min-h-0', isCollapsed ? 'overflow-hidden' : 'overflow-visible')}>
            <div className="space-y-3">
              {nestedOptionKeys.map((nestedKey) => (
                <OptionEditor
                  key={nestedKey}
                  instanceId={instanceId}
                  taskId={taskId}
                  optionKey={nestedKey}
                  value={allOptionValues[nestedKey]}
                  depth={depth + 1}
                  disabled={effectiveDisabled}
                  globalScope={globalScope}
                  controllerIncompatible={isOptionIncompatible}
                  parentIncompatibilityReason={incompatibleReasonType}
                />
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

interface DropdownPosition {
  top?: number;
  bottom?: number;
  left: number;
  width: number;
  maxHeight: number;
  placement: 'top' | 'bottom';
}

/** 下拉框浮层定位 Hook：通过 Portal 脱离父级容器 overflow 裁切，支持智能翻转与视口避让 */
function useDropdownPosition({
  open,
  triggerRef,
  menuRef,
  onClose,
  minWidth = 220,
}: {
  open: boolean;
  triggerRef: React.RefObject<HTMLElement | null>;
  menuRef: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  minWidth?: number;
}) {
  const [position, setPosition] = useState<DropdownPosition | null>(null);

  const updatePosition = useCallback(() => {
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();

    // 如果 trigger 已经离开可视区域（例如在可滚动面板中被滚出屏幕），则自动关闭
    if (rect.bottom < 0 || rect.top > window.innerHeight) {
      onClose();
      return;
    }

    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;

    const targetWidth = Math.min(Math.max(rect.width, minWidth), viewportWidth - 16);

    // 水平对齐：优先右对齐（向左展开），如果左边缘越界则靠左
    let left = rect.right - targetWidth;
    if (left < 8) {
      left = Math.max(8, rect.left);
    }
    if (left + targetWidth > viewportWidth - 8) {
      left = Math.max(8, viewportWidth - targetWidth - 8);
    }

    const offset = 4;
    const margin = 8;
    const spaceBelow = viewportHeight - rect.bottom - offset - margin;
    const spaceAbove = rect.top - offset - margin;

    // 当下方剩余空间不足 200px 且上方空间大于下方空间时向上弹出
    const shouldFlip = spaceBelow < 200 && spaceAbove > spaceBelow;

    if (shouldFlip) {
      const maxHeight = Math.min(260, Math.max(120, spaceAbove));
      setPosition({
        bottom: viewportHeight - rect.top + offset,
        left,
        width: targetWidth,
        maxHeight,
        placement: 'top',
      });
    } else {
      const maxHeight = Math.min(260, Math.max(120, spaceBelow));
      setPosition({
        top: rect.bottom + offset,
        left,
        width: targetWidth,
        maxHeight,
        placement: 'bottom',
      });
    }
  }, [triggerRef, minWidth, onClose]);

  // 打开时使用 useLayoutEffect 立即计算位置，避免闪烁
  useLayoutEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }
    updatePosition();
  }, [open, updatePosition]);

  // 监听 resize、scroll（捕获阶段）以及点击外部
  useEffect(() => {
    if (!open) return;

    const handleScroll = (event: Event) => {
      const target = event.target;
      // 菜单内部滚动不影响展开状态；祖先面板滚动时关闭，避免浮层脱离任务。
      if (target instanceof Node && menuRef.current?.contains(target)) return;
      if (target instanceof Node && triggerRef.current && target.contains(triggerRef.current)) {
        onClose();
      }
    };

    const handleResize = () => {
      updatePosition();
    };

    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        triggerRef.current &&
        !triggerRef.current.contains(target) &&
        menuRef.current &&
        !menuRef.current.contains(target)
      ) {
        onClose();
      }
    };

    window.addEventListener('resize', handleResize);
    window.addEventListener('scroll', handleScroll, true);
    document.addEventListener('mousedown', handleClickOutside);

    return () => {
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('scroll', handleScroll, true);
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [open, updatePosition, triggerRef, menuRef, onClose]);

  return position;
}

interface OptionSelectDropdownProps {
  value: string;
  options: { value: string; label: string; icon?: string }[];
  disabled?: boolean;
  className?: string;
  basePath: string;
  onChange: (value: string) => void;
}

function OptionSelectDropdown({
  value,
  options,
  disabled = false,
  className,
  basePath,
  onChange,
}: OptionSelectDropdownProps) {
  const triggerId = useId();
  const listboxId = useId();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const listboxRef = useRef<HTMLDivElement | null>(null);

  const initialIndex = Math.max(
    0,
    options.findIndex((opt) => opt.value === value),
  );
  const [activeIndex, setActiveIndex] = useState(initialIndex);

  const selectedOption = options.find((opt) => opt.value === value) ?? options[0];

  const closeDropdown = useCallback(() => {
    setOpen(false);
  }, []);

  const closeAndFocusTrigger = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  }, []);

  const dropdownPos = useDropdownPosition({
    open,
    triggerRef,
    menuRef: listboxRef,
    onClose: closeDropdown,
    minWidth: 220,
  });

  // 打开时初始化活动项并将焦点移动到列表
  useEffect(() => {
    if (open && !disabled) {
      const index = Math.max(
        0,
        options.findIndex((opt) => opt.value === value),
      );
      setActiveIndex(index);
      setTimeout(() => {
        listboxRef.current?.focus();
      }, 0);
    }
  }, [open, disabled, options, value]);

  // 滚动活动项到视图中
  useEffect(() => {
    if (!open || !listboxRef.current) return;
    const activeElement = listboxRef.current.querySelector(`[data-index="${activeIndex}"]`);
    if (activeElement) {
      activeElement.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex, open]);

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      setOpen((prev) => !prev);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      setOpen(true);
    } else if (event.key === 'Escape') {
      if (open) {
        event.preventDefault();
        closeAndFocusTrigger();
      }
    }
  };

  const handleListboxKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Tab') {
      // 在默认 Tab 导航前回到原 DOM 位置，兼容 Shift+Tab。
      closeAndFocusTrigger();
      return;
    }
    if (options.length === 0) return;

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((prev) => Math.min(options.length - 1, prev + 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((prev) => Math.max(0, prev - 1));
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActiveIndex(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      setActiveIndex(options.length - 1);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closeAndFocusTrigger();
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      const opt = options[activeIndex];
      if (opt) {
        onChange(opt.value);
        closeAndFocusTrigger();
      }
    }
  };

  const isDisabled = disabled || options.length === 0;

  return (
    <div ref={containerRef} className={clsx('relative', className)}>
      <button
        type="button"
        id={triggerId}
        ref={triggerRef}
        disabled={isDisabled}
        className={clsx(
          'w-full px-3 py-1.5 text-sm rounded-md border flex items-center justify-between gap-2',
          'bg-bg-secondary text-text-primary border-border',
          'focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent/20',
          isDisabled
            ? 'cursor-not-allowed opacity-60'
            : 'cursor-pointer hover:bg-bg-hover transition-colors',
        )}
        onClick={() => {
          if (isDisabled) return;
          setOpen((prev) => !prev);
        }}
        onKeyDown={handleTriggerKeyDown}
        role="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
      >
        <span className="flex items-center gap-1.5 truncate">
          {selectedOption?.icon && (
            <AsyncIcon
              icon={selectedOption.icon}
              basePath={basePath}
              className="w-4 h-4 object-contain flex-shrink-0"
            />
          )}
          {selectedOption?.label ?? ''}
        </span>
        <ChevronDown
          className={clsx('w-4 h-4 text-text-secondary transition-transform', open && 'rotate-180')}
        />
      </button>

      {open &&
        !isDisabled &&
        dropdownPos &&
        createPortal(
          <div
            id={listboxId}
            ref={listboxRef}
            className="mxu-overlay-surface fixed z-[9999] overflow-y-auto rounded-lg border border-border bg-bg-primary shadow-xl outline-none animate-in fade-in zoom-in-95 duration-100"
            style={{
              top: dropdownPos.top,
              bottom: dropdownPos.bottom,
              left: dropdownPos.left,
              width: dropdownPos.width,
              maxHeight: dropdownPos.maxHeight,
            }}
            role="listbox"
            aria-labelledby={triggerId}
            tabIndex={-1}
            onKeyDown={handleListboxKeyDown}
          >
            {options.map((opt, index) => {
              const isSelected = opt.value === value;
              const isActive = index === activeIndex;
              const optionId = `${listboxId}-option-${opt.value}`;
              return (
                <button
                  key={optionId}
                  id={optionId}
                  type="button"
                  data-index={index}
                  onClick={() => {
                    onChange(opt.value);
                    closeAndFocusTrigger();
                  }}
                  onMouseEnter={() => setActiveIndex(index)}
                  className={clsx(
                    'w-full px-3 py-2 text-left text-sm flex items-center justify-between gap-2',
                    isActive
                      ? 'bg-bg-active text-text-primary'
                      : isSelected
                        ? 'bg-accent/10 text-accent'
                        : 'text-text-primary hover:bg-bg-hover',
                  )}
                  role="option"
                  aria-selected={isSelected}
                  title={opt.label}
                >
                  <span className="flex items-center gap-1.5 truncate">
                    {opt.icon && (
                      <AsyncIcon
                        icon={opt.icon}
                        basePath={basePath}
                        className="w-4 h-4 object-contain flex-shrink-0"
                      />
                    )}
                    {opt.label}
                  </span>
                  {isSelected && <Check className="w-4 h-4 flex-shrink-0" />}
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </div>
  );
}

/** 带搜索功能的 ComboBox 组件（用于选项数量较多时） */
function OptionSelectComboBox({
  value,
  options,
  disabled = false,
  className,
  basePath,
  onChange,
}: OptionSelectDropdownProps) {
  const { t } = useTranslation();
  const triggerId = useId();
  const listboxId = useId();
  const [open, setOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listboxRef = useRef<HTMLDivElement | null>(null);

  const selectedOption = options.find((opt) => opt.value === value) ?? options[0];

  // 按选项名称和取值过滤
  const filteredOptions = useMemo(() => {
    if (!searchQuery.trim()) return options;
    const query = searchQuery.toLowerCase();
    return options.filter(
      (opt) => opt.label.toLowerCase().includes(query) || opt.value.toLowerCase().includes(query),
    );
  }, [options, searchQuery]);

  const [activeIndex, setActiveIndex] = useState(0);

  const closeDropdown = useCallback(() => {
    setOpen(false);
    setSearchQuery('');
  }, []);

  const closeAndFocusTrigger = useCallback(() => {
    setOpen(false);
    setSearchQuery('');
    triggerRef.current?.focus({ preventScroll: true });
  }, []);

  const dropdownPos = useDropdownPosition({
    open,
    triggerRef,
    menuRef,
    onClose: closeDropdown,
    minWidth: 220,
  });

  const openDropdown = () => {
    setSearchQuery('');
    setActiveIndex(
      Math.max(
        0,
        options.findIndex((opt) => opt.value === value),
      ),
    );
    setOpen(true);
  };

  // 搜索初始化在打开动作中进行，避免父组件重渲染时清空输入。
  useEffect(() => {
    if (open && !disabled) {
      const timeout = setTimeout(() => {
        inputRef.current?.focus();
      }, 0);
      return () => clearTimeout(timeout);
    }
  }, [open, disabled]);

  // 当过滤结果变化时，重置活动索引
  useEffect(() => {
    setActiveIndex(0);
  }, [filteredOptions.length]);

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      if (open) closeDropdown();
      else openDropdown();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!open) openDropdown();
    } else if (event.key === 'Escape') {
      if (open) {
        event.preventDefault();
        closeAndFocusTrigger();
      }
    }
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Tab') {
      closeAndFocusTrigger();
      return;
    }
    if (filteredOptions.length === 0) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeAndFocusTrigger();
      }
      return;
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((prev) => Math.min(filteredOptions.length - 1, prev + 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((prev) => Math.max(0, prev - 1));
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActiveIndex(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      setActiveIndex(filteredOptions.length - 1);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closeAndFocusTrigger();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const opt = filteredOptions[activeIndex];
      if (opt) {
        onChange(opt.value);
        closeAndFocusTrigger();
      }
    }
  };

  // 滚动活动项到视图中
  useEffect(() => {
    if (!open || !listboxRef.current) return;
    const activeElement = listboxRef.current.querySelector(`[data-index="${activeIndex}"]`);
    if (activeElement) {
      activeElement.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex, open]);

  const isDisabled = disabled || options.length === 0;

  return (
    <div ref={containerRef} className={clsx('relative', className)}>
      <button
        type="button"
        id={triggerId}
        ref={triggerRef}
        disabled={isDisabled}
        className={clsx(
          'w-full px-3 py-1.5 text-sm rounded-md border flex items-center justify-between gap-2',
          'bg-bg-secondary text-text-primary border-border',
          'focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent/20',
          isDisabled
            ? 'cursor-not-allowed opacity-60'
            : 'cursor-pointer hover:bg-bg-hover transition-colors',
        )}
        onClick={() => {
          if (isDisabled) return;
          if (open) closeDropdown();
          else openDropdown();
        }}
        onKeyDown={handleTriggerKeyDown}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
      >
        <span className="flex items-center gap-1.5 truncate">
          {selectedOption?.icon && (
            <AsyncIcon
              icon={selectedOption.icon}
              basePath={basePath}
              className="w-4 h-4 object-contain flex-shrink-0"
            />
          )}
          {selectedOption?.label ?? ''}
        </span>
        <ChevronDown
          className={clsx('w-4 h-4 text-text-secondary transition-transform', open && 'rotate-180')}
        />
      </button>

      {open &&
        !isDisabled &&
        dropdownPos &&
        createPortal(
          <div
            ref={menuRef}
            className="mxu-overlay-surface fixed z-[9999] rounded-lg border border-border bg-bg-primary shadow-xl overflow-hidden flex flex-col animate-in fade-in zoom-in-95 duration-100"
            style={{
              top: dropdownPos.top,
              bottom: dropdownPos.bottom,
              left: dropdownPos.left,
              width: dropdownPos.width,
              maxHeight: dropdownPos.maxHeight,
            }}
          >
            {/* 搜索输入框 */}
            <div className="p-2 border-b border-border flex-shrink-0">
              <input
                ref={inputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={handleInputKeyDown}
                placeholder={t('optionEditor.searchPlaceholder')}
                className={clsx(
                  'w-full px-2.5 py-1.5 text-sm rounded-md border',
                  'bg-bg-secondary text-text-primary border-border',
                  'focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent/20',
                  'placeholder:text-text-muted',
                )}
              />
            </div>

            {/* 选项列表 */}
            <div
              id={listboxId}
              ref={listboxRef}
              className="overflow-y-auto outline-none flex-1 min-h-0"
              role="listbox"
              aria-labelledby={triggerId}
            >
              {filteredOptions.length === 0 ? (
                <div className="px-3 py-2 text-sm text-text-muted text-center">
                  {t('optionEditor.noMatchingOptions')}
                </div>
              ) : (
                filteredOptions.map((opt, index) => {
                  const isSelected = opt.value === value;
                  const isActive = index === activeIndex;
                  const optionId = `${listboxId}-option-${opt.value}`;
                  return (
                    <button
                      key={optionId}
                      id={optionId}
                      type="button"
                      data-index={index}
                      onClick={() => {
                        onChange(opt.value);
                        closeAndFocusTrigger();
                      }}
                      onMouseEnter={() => setActiveIndex(index)}
                      className={clsx(
                        'w-full px-3 py-2 text-left text-sm flex items-center justify-between gap-2',
                        isActive
                          ? 'bg-bg-active text-text-primary'
                          : isSelected
                            ? 'bg-accent/10 text-accent'
                            : 'text-text-primary hover:bg-bg-hover',
                      )}
                      role="option"
                      aria-selected={isSelected}
                      title={opt.label}
                    >
                      <span className="flex items-center gap-1.5 truncate">
                        {opt.icon && (
                          <AsyncIcon
                            icon={opt.icon}
                            basePath={basePath}
                            className="w-4 h-4 object-contain flex-shrink-0"
                          />
                        )}
                        {opt.label}
                      </span>
                      {isSelected && <Check className="w-4 h-4 flex-shrink-0" />}
                    </button>
                  );
                })
              )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

/** Switch 网格组件的单个项 */
interface SwitchGridItemData {
  optionKey: string;
  label: string;
  description?: string;
  isChecked: boolean;
  controllerIncompatible?: boolean;
  /** 选项定义是否发生变更（已更新提醒） */
  isChanged?: boolean;
}

interface SwitchGridProps {
  instanceId: string;
  taskId: string;
  items: SwitchGridItemData[];
  disabled?: boolean;
}

/** Switch 网格组件：用于显示多个无子选项的 switch */
export function SwitchGrid({ instanceId, taskId, items, disabled = false }: SwitchGridProps) {
  const { setTaskOptionValue, dismissChangedOption } = useAppStore();
  const { t } = useTranslation();

  const handleToggle = (item: SwitchGridItemData, itemDisabled: boolean) => {
    if (disabled || itemDisabled) return;
    setTaskOptionValue(instanceId, taskId, item.optionKey, {
      type: 'switch',
      value: !item.isChecked,
    });
    if (item.isChanged) dismissChangedOption(item.optionKey);
  };

  return (
    <div className="option-choice-grid">
      {items.map((item) => {
        const itemDisabled = disabled || !!item.controllerIncompatible;
        const tooltipContent = item.controllerIncompatible
          ? item.description
            ? `${t('optionEditor.incompatibleController')} — ${item.description}`
            : t('optionEditor.incompatibleController')
          : item.description;
        const tooltipWithChange = item.isChanged
          ? tooltipContent
            ? `${tooltipContent} — ${t('optionEditor.updatedHint')}`
            : t('optionEditor.updatedHint')
          : tooltipContent;
        return (
          <Tooltip key={item.optionKey} content={tooltipWithChange}>
            <button
              type="button"
              onClick={() => handleToggle(item, itemDisabled)}
              disabled={itemDisabled}
              className={clsx(
                'px-2 py-1.5 text-xs rounded border transition-colors truncate',
                item.isChecked
                  ? 'bg-accent text-on-accent border-accent'
                  : 'bg-bg-primary text-text-secondary border-border hover:border-accent hover:text-accent',
                itemDisabled && 'opacity-60 cursor-not-allowed',
              )}
              title={item.description || item.label}
            >
              <span className="inline-flex min-w-0 max-w-full items-center gap-1">
                {item.isChanged && (
                  <span
                    className="inline-flex shrink-0 text-warning"
                    title={t('optionEditor.updatedHint')}
                    aria-label={t('optionEditor.updatedTag')}
                    role="img"
                  >
                    <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  </span>
                )}
                {item.label}
              </span>
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}
