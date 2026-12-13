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
  const resolve = (value?: string) => {
    if (!value?.startsWith('$')) return value;
    const key = value.slice(1);
    // 与 appStore.resolveI18nText 保持一致，缺译时按钮显示的键名也应可搜索。
    return translations?.[key] || key;
  };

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

// 在同一个名称中尝试不同起点，不为每个候选片段分配子串或编辑距离矩阵。
function matchesTypo(word: string[], name: string) {
  const chars = Array.from(name);
  // 三字中文在长名称中只允许同一连续片段内错一个字，避免宽泛地命中任意两字。
  if (word.length === 3 && chars.length > 3) {
    for (let i = 0; i <= chars.length - 3; i++) {
      const matches =
        Number(chars[i] === word[0]) +
        Number(chars[i + 1] === word[1]) +
        Number(chars[i + 2] === word[2]);
      if (matches >= 2) return true;
    }
    return false;
  }

  function matchesRest(i: number, j: number) {
    for (; i < word.length; i++, j++) if (word[i] !== chars[j]) return false;
    return true;
  }

  const lastStart = chars.length - word.length + 1;
  for (let start = 0; start <= lastStart; start++) {
    // 一次编辑至多影响开头的一个字符，先排除首字和次字都无法对齐的起点。
    if (
      chars[start] !== word[0] &&
      chars[start] !== word[1] &&
      chars[start + 1] !== word[1] &&
      chars[start + 1] !== word[0]
    )
      continue;
    let i = 0;
    while (i < word.length && word[i] === chars[start + i]) i++;
    if (i === word.length) return true;

    // 首个差异只能是替换、多字、漏字或相邻换位，之后必须连续命中剩余字符。
    const j = start + i;
    if (matchesRest(i + 1, j + 1) || matchesRest(i + 1, j) || matchesRest(i, j + 1)) return true;
    if (word[i] === chars[j + 1] && word[i + 1] === chars[j] && matchesRest(i + 2, j + 2)) {
      return true;
    }
  }
  return false;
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
  if (partial.length) return tasks(partial);

  // 整次查询只纠正一个词，其余词仍须直接命中，避免和跳字叠加导致误匹配。
  const candidates = words.map((word) => {
    const chars = Array.from(word);
    if (chars.length > 32 || (chars.length < 4 && !/^\p{Script=Han}{3}$/u.test(word))) return;
    return chars;
  });
  return tasks(
    index.filter(({ text, names }) => {
      let missing: string[] | undefined;
      for (let i = 0; i < words.length; i++) {
        if (text.includes(words[i])) continue;
        if (missing) return false;
        missing = candidates[i];
        if (!missing) return false;
      }
      return missing && names.some((name) => matchesTypo(missing, name));
    }),
  );
}
