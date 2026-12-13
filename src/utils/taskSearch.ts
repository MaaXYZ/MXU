import type { ProjectInterface, TaskItem } from '@/types/interface';

interface TaskSearchEntry {
  task: TaskItem;
  text: string;
  names: string[];
}

function normalize(text: string) {
  return text.normalize('NFKC').toLowerCase();
}

export function buildTaskSearchIndex(
  pi: Pick<ProjectInterface, 'task' | 'group' | 'option'>,
  translations: Record<string, string> | undefined,
  detectContentType: (content: string) => string,
): TaskSearchEntry[] {
  const groups = new Map(pi.group?.map((group) => [group.name, group.label]));
  const resolve = (value?: string) =>
    value?.startsWith('$') ? translations?.[value.slice(1)] : value;

  return pi.task.map((task) => {
    const names = new Set<string>();
    const descriptions = new Set<string>();
    function addName(name?: string) {
      if (name) names.add(normalize(name));
    }
    function addFields(item: { label?: string; description?: string }, fallback?: string) {
      addName(resolve(item.label) || fallback);
      const description = resolve(item.description);
      if (description && detectContentType(description) === 'text') {
        descriptions.add(normalize(description));
      }
    }

    addName(task.name);
    addName(task.entry);
    addFields(task);
    for (const group of task.group ?? []) {
      addName(group);
      addName(resolve(groups.get(group)));
    }

    // Set 迭代会继续访问新增项，覆盖未选中的子分支，同时截断循环和重复引用。
    const options = new Set(task.option);
    for (const key of options) {
      const option = pi.option?.[key];
      if (!option) continue;
      addFields(option, key);
      if (option.type === 'input' || option.type === 'hotkey') {
        const items = option.type === 'input' ? option.inputs : option.hotkeys;
        for (const item of items ?? []) addFields(item, item.name);
      } else {
        for (const choice of option.cases ?? []) {
          addFields(choice, choice.name);
          for (const child of choice.option ?? []) options.add(child);
        }
      }
    }

    return {
      task,
      text: [...names, ...descriptions].join('\n'),
      // 名称两端的图标和标点不占用纠错次数。描述只参与普通匹配。
      names: [...names].map((name) => name.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')),
    };
  });
}

function isSubsequence(word: string, name: string) {
  let start = 0;
  for (const char of word) {
    const pos = name.indexOf(char, start);
    if (pos < 0) return false;
    start = pos + char.length;
  }
  return true;
}

// 跳过首个差异后，剩余字符必须完全相同，不再叠加跳字或第二次纠错。
function matchesTypo(word: string[], name: string) {
  const chars = Array.from(name);
  if (word.length === 3 && chars.length > 3) {
    // 三字中文可命中较长名称中的连续片段，如“信用店”匹配“信用点购物”。
    for (let i = 0; i <= chars.length - 3; i++) {
      const matches =
        Number(chars[i] === word[0]) +
        Number(chars[i + 1] === word[1]) +
        Number(chars[i + 2] === word[2]);
      if (matches >= 2) return true;
    }
    return false;
  }

  if (Math.abs(word.length - chars.length) > 1) return false;
  let i = 0;
  while (i < word.length && word[i] === chars[i]) i++;
  if (i === word.length) return true;
  let j = i;
  if (word.length > chars.length) i++;
  else if (word.length < chars.length) j++;
  else {
    const swapped = word[i] === chars[i + 1] && word[i + 1] === chars[i];
    i += swapped ? 2 : 1;
    j = i;
  }
  for (; i < word.length; i++, j++) if (word[i] !== chars[j]) return false;
  return true;
}

export function searchTasks(index: TaskSearchEntry[], query: string): TaskItem[] {
  const words = normalize(query).trim().split(/\s+/);
  const tasks = (entries: TaskSearchEntry[]) => entries.map(({ task }) => task);
  if (!words[0]) return tasks(index);

  // 按整个结果集逐级放宽，避免把较弱的命中混入正常结果或改变 PI 顺序。
  const exact = index.filter(({ text }) => words.every((word) => text.includes(word)));
  if (exact.length) return tasks(exact);

  const partial = index.filter(({ text, names }) =>
    words.every(
      (word) =>
        text.includes(word) ||
        (word.length >= 2 && names.some((name) => isSubsequence(word, name))),
    ),
  );
  if (partial.length || words.length !== 1) return tasks(partial);

  const word = Array.from(words[0]);
  if (word.length > 32 || (word.length < 4 && !/^\p{Script=Han}{3}$/u.test(words[0]))) return [];
  return tasks(index.filter(({ names }) => names.some((name) => matchesTypo(word, name))));
}
