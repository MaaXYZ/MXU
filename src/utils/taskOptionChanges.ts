import type { MxuConfig } from '@/types/config';
import type { Instance, ProjectInterface } from '@/types/interface';
import { getPretaskItems, pretaskName } from '@/types/pretasks';

/** 旧配置没有选项快照，只提示恢复已有任务时实际补上的键。 */
function getRestoredKeys(config: MxuConfig, instances: Instance[]) {
  const missing = new Map<string, Set<string>>();
  for (const { selectedTasks } of instances) {
    for (const { taskName, optionValues } of selectedTasks) {
      const keys = missing.get(taskName) ?? new Set<string>();
      for (const key of Object.keys(optionValues)) keys.add(key);
      missing.set(taskName, keys);
    }
  }
  // 任意实例保存过这个键，就不能断定它是新增选项。
  for (const { tasks } of config.instances) {
    for (const { taskName, optionValues } of tasks) {
      const keys = missing.get(taskName);
      if (keys) for (const key of Object.keys(optionValues)) keys.delete(key);
    }
  }
  return missing;
}

/** 比较任务引用的选项键，不受默认值、选中分支、描述或排列顺序影响。 */
export function detectNewTaskOptions(
  pi: ProjectInterface | null,
  config: MxuConfig,
  instances: Instance[],
) {
  const knownTaskOptions: Record<string, string[]> = Object.create(null);
  const newTaskOptions: Record<string, string[]> = Object.create(null);
  const previous = config.knownTaskOptions;
  const restored = previous ? undefined : getRestoredKeys(config, instances);

  function inspect(name: string, roots: string[] = []) {
    const keys = new Set<string>();
    function visit(key: string) {
      const def = pi?.option?.[key];
      if (!def || keys.has(key)) return;
      keys.add(key);
      if ('cases' in def) {
        for (const item of def.cases) item.option?.forEach(visit);
      }
    }
    roots.forEach(visit);

    const before = previous?.[name];
    const seen = Array.isArray(before) ? new Set(before) : undefined;
    const added: string[] = [];
    const known: string[] = [];
    for (const key of keys) {
      if (seen ? !seen.has(key) : restored?.get(name)?.has(key)) added.push(key);
      else known.push(key);
    }
    // 保留空数组，区分“原来没有选项”和“首次出现的任务”。
    knownTaskOptions[name] = known;
    if (added.length) newTaskOptions[name] = added;
  }

  for (const task of pi?.task ?? []) inspect(task.name, task.option);
  for (const item of getPretaskItems(pi)) inspect(pretaskName(item), item.option);
  return { knownTaskOptions, newTaskOptions };
}
