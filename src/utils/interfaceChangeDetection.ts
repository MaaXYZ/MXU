/**
 * interface.json 任务 / 选项定义变更检测。
 *
 * 通过把当前任务与选项定义序列化为稳定字符串再取指纹，与配置中保存的快照对比，
 * 找出被修改过的任务和选项。指纹只依赖定义内容，与对象键顺序无关。
 */
import type { OptionDefinition, ProjectInterface, TaskItem } from '@/types/interface';

/** 当前 interface 的完整指纹快照 */
export interface InterfaceSnapshot {
  taskNames: string[];
  /** 任务名 -> 任务定义指纹 */
  taskHashes: Record<string, string>;
  /** 选项键 -> 选项定义指纹 */
  optionHashes: Record<string, string>;
}

/** 上次保存配置时记录的快照与用户尚未查看的标记 */
export interface InterfaceChangeBaseline {
  interfaceTaskSnapshot?: string[];
  interfaceTaskHashes?: Record<string, string>;
  interfaceOptionHashes?: Record<string, string>;
  newTaskNames?: string[];
  changedTaskNames?: string[];
  changedOptionNames?: string[];
}

export interface InterfaceChangeDetectionResult {
  newTaskNames: string[];
  changedTaskNames: string[];
  changedOptionNames: string[];
}

const EMPTY_SNAPSHOT: InterfaceSnapshot = {
  taskNames: [],
  taskHashes: {},
  optionHashes: {},
};

/** 任意 JSON 值 -> 键顺序稳定的字符串（与 JSON.stringify 的省略规则一致） */
export function stableStringify(value: unknown): string | undefined {
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value !== 'object') return undefined; // undefined / function / symbol
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item) ?? 'null').join(',')}]`;
  }

  const record = value as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of Object.keys(record).sort()) {
    const serialized = stableStringify(record[key]);
    if (serialized === undefined) continue;
    parts.push(`${JSON.stringify(key)}:${serialized}`);
  }
  return `{${parts.join(',')}}`;
}

/** cyrb53 变体：返回 16 位十六进制字符串，足够用于定义内容比对 */
function hashString(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

/** 计算单个任务 / 选项定义的指纹 */
export function hashInterfaceDefinition(value: unknown): string {
  return hashString(stableStringify(value) ?? 'null');
}

/** 不带缓存地计算当前 interface 的快照 */
export function computeInterfaceSnapshot(
  pi: ProjectInterface | null | undefined,
): InterfaceSnapshot {
  if (!pi) return EMPTY_SNAPSHOT;
  const taskNames: string[] = [];
  const taskHashes: Record<string, string> = {};
  for (const task of pi.task || []) {
    taskNames.push(task.name);
    taskHashes[task.name] = hashInterfaceDefinition(task);
  }
  const optionHashes: Record<string, string> = {};
  for (const [optionKey, optionDef] of Object.entries(pi.option || {})) {
    optionHashes[optionKey] = hashInterfaceDefinition(optionDef);
  }
  return { taskNames, taskHashes, optionHashes };
}

const snapshotCache = new WeakMap<ProjectInterface, InterfaceSnapshot>();

/** 带缓存的 interface 快照（projectInterface 引用不变时复用结果） */
export function getInterfaceSnapshot(pi: ProjectInterface | null | undefined): InterfaceSnapshot {
  if (!pi) return EMPTY_SNAPSHOT;
  const cached = snapshotCache.get(pi);
  if (cached) return cached;
  const snapshot = computeInterfaceSnapshot(pi);
  snapshotCache.set(pi, snapshot);
  return snapshot;
}

/** 收集一组选项键通过 case 引用可达的全部选项键（含嵌套子选项） */
function collectReachableOptionKeys(
  optionKeys: Iterable<string>,
  allOptions: Record<string, OptionDefinition> | undefined,
): Set<string> {
  const keys = new Set<string>();
  if (!allOptions) return keys;

  const visit = (roots: Iterable<string>) => {
    for (const optionKey of roots) {
      if (keys.has(optionKey)) continue;
      const optionDef = allOptions[optionKey];
      if (!optionDef) continue;
      keys.add(optionKey);
      if ('cases' in optionDef && Array.isArray(optionDef.cases)) {
        for (const caseDef of optionDef.cases) {
          if (caseDef.option) visit(caseDef.option);
        }
      }
    }
  };

  visit(optionKeys);
  return keys;
}

/** 收集一个任务通过 option 引用可达的全部选项键（含嵌套 case 的子选项） */
export function collectTaskOptionKeys(
  task: TaskItem,
  allOptions: Record<string, OptionDefinition> | undefined,
): Set<string> {
  return collectReachableOptionKeys(task.option || [], allOptions);
}

/**
 * 对比当前 interface 与上次保存的快照，返回仍需提醒用户的新增任务、
 * 已变更任务与已变更选项。
 *
 * - 任务名快照缺失时保持原有行为：所有任务都视为新增（首次加载 / 旧配置升级）。
 * - 定义指纹快照缺失时无法判断变更，不会误报；下次保存后建立基线。
 * - 未查看的已变更标记会在后续加载中保留，直到用户主动消除。
 */
export function detectInterfaceChanges(
  pi: ProjectInterface | null | undefined,
  baseline: InterfaceChangeBaseline,
): InterfaceChangeDetectionResult {
  if (!pi) {
    return { newTaskNames: [], changedTaskNames: [], changedOptionNames: [] };
  }

  const current = getInterfaceSnapshot(pi);
  const previousTaskNames = new Set(baseline.interfaceTaskSnapshot || []);
  const previousTaskHashes = baseline.interfaceTaskHashes;
  const previousOptionHashes = baseline.interfaceOptionHashes;
  const savedNewTaskNames = new Set(baseline.newTaskNames || []);
  const savedChangedTaskNames = new Set(baseline.changedTaskNames || []);
  const savedChangedOptionNames = new Set(baseline.changedOptionNames || []);

  const newTaskNameSet = new Set<string>();
  for (const task of pi.task || []) {
    // 任务在快照中不存在即为新增任务，或者之前已标记为新增但用户未查看
    if (!previousTaskNames.has(task.name) || savedNewTaskNames.has(task.name)) {
      newTaskNameSet.add(task.name);
    }
  }
  const newTaskNames = (pi.task || [])
    .filter((task) => newTaskNameSet.has(task.name))
    .map((task) => task.name);

  // 收集「非新增任务」及全局 / 控制器 / 资源 / 预任务 / 设置页引用到的选项，
  // 用于判断一个新增选项是否属于已有配置（仅随新任务出现的新选项不重复提醒「已更新」）。
  const nonNewOptionRoots = new Set<string>();
  const addOptionRoots = (keys?: string[]) => {
    for (const key of keys || []) nonNewOptionRoots.add(key);
  };
  for (const task of pi.task || []) {
    if (!newTaskNameSet.has(task.name)) addOptionRoots(task.option);
  }
  addOptionRoots(pi.global_option);
  for (const controller of pi.controller || []) addOptionRoots(controller.option);
  for (const resource of pi.resource || []) addOptionRoots(resource.option);
  for (const section of pi.setting || []) addOptionRoots(section.option);
  const pretasks = Array.isArray(pi.pretask) ? pi.pretask : pi.pretask ? [pi.pretask] : [];
  for (const pretask of pretasks) addOptionRoots(pretask.option);
  const optionsInNonNewContexts = collectReachableOptionKeys(nonNewOptionRoots, pi.option);

  // 选项本身被修改，或基线之后新增了选项
  const changedOptionNameSet = new Set<string>();
  for (const optionKey of Object.keys(pi.option || {})) {
    if (savedChangedOptionNames.has(optionKey)) {
      changedOptionNameSet.add(optionKey);
      continue;
    }
    if (!previousOptionHashes) continue;
    const previousHash = previousOptionHashes[optionKey];
    if (previousHash === undefined) {
      // 新增选项：仅当它出现在已有任务 / 全局设置等上下文中才提醒
      if (optionsInNonNewContexts.has(optionKey)) {
        changedOptionNameSet.add(optionKey);
      }
      continue;
    }
    if (previousHash !== current.optionHashes[optionKey]) {
      changedOptionNameSet.add(optionKey);
    }
  }

  // 任务本身被修改，或任务引用到的任一选项被修改
  const changedTaskNameSet = new Set<string>();
  for (const task of pi.task || []) {
    // 新任务已有 new 标记，不再叠加 changed 标记
    if (newTaskNameSet.has(task.name)) continue;

    let changed = savedChangedTaskNames.has(task.name);
    if (!changed && previousTaskHashes) {
      const previousHash = previousTaskHashes[task.name];
      if (previousHash !== undefined && previousHash !== current.taskHashes[task.name]) {
        changed = true;
      }
    }
    if (!changed && changedOptionNameSet.size > 0) {
      for (const optionKey of collectTaskOptionKeys(task, pi.option)) {
        if (changedOptionNameSet.has(optionKey)) {
          changed = true;
          break;
        }
      }
    }
    if (changed) changedTaskNameSet.add(task.name);
  }

  return {
    newTaskNames,
    changedTaskNames: (pi.task || [])
      .filter((task) => changedTaskNameSet.has(task.name))
      .map((task) => task.name),
    changedOptionNames: Object.keys(pi.option || {}).filter((key) => changedOptionNameSet.has(key)),
  };
}
