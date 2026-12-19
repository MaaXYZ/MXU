import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { OptionDefinition, ProjectInterface, TaskItem } from '../src/types/interface.ts';
import {
  computeInterfaceSnapshot,
  detectInterfaceChanges,
  getChangedOptionsForTask,
  getInterfaceSnapshot,
  hashInterfaceDefinition,
} from '../src/utils/interfaceChangeDetection.ts';

function makeTask(name: string, option?: string[], extra: Partial<TaskItem> = {}): TaskItem {
  return {
    name,
    entry: name,
    ...(option ? { option } : {}),
    ...extra,
  };
}

function makeSelect(cases: string[]): OptionDefinition {
  return {
    type: 'select',
    cases: cases.map((name) => ({ name })),
  };
}

function makeProject(overrides: Partial<ProjectInterface> = {}): ProjectInterface {
  return {
    interface_version: 2,
    name: 'test',
    controller: [],
    resource: [],
    task: [],
    option: {},
    ...overrides,
  };
}

function baselineOf(pi: ProjectInterface) {
  const snapshot = computeInterfaceSnapshot(pi);
  return {
    interfaceTaskSnapshot: snapshot.taskNames,
    interfaceTaskHashes: snapshot.taskHashes,
    interfaceOptionHashes: snapshot.optionHashes,
  };
}

test('定义指纹与对象键顺序无关，内容变化会改变指纹', () => {
  assert.equal(
    hashInterfaceDefinition({ a: 1, nested: { b: [1, 2, 3], a: 'x' } }),
    hashInterfaceDefinition({ nested: { a: 'x', b: [1, 2, 3] }, a: 1 }),
  );
  assert.notEqual(hashInterfaceDefinition({ a: 1 }), hashInterfaceDefinition({ a: 2 }));
  assert.notEqual(hashInterfaceDefinition({ a: [1, 2] }), hashInterfaceDefinition({ a: [2, 1] }));
});

test('未变化时不产生提醒；没有指纹基线时不误报', () => {
  const pi = makeProject({
    task: [makeTask('A', ['Mode'])],
    option: { Mode: makeSelect(['x', 'y']) },
  });

  assert.deepEqual(detectInterfaceChanges(pi, baselineOf(pi)), {
    newTaskNames: [],
    changedTaskNames: [],
    changedOptionNames: [],
  });

  // 旧版配置只有任务名快照，没有定义指纹，不能判断变更
  assert.deepEqual(detectInterfaceChanges(pi, { interfaceTaskSnapshot: ['A'] }), {
    newTaskNames: [],
    changedTaskNames: [],
    changedOptionNames: [],
  });
});

test('任务定义变化会标记任务', () => {
  const prev = makeProject({
    task: [makeTask('A', ['Mode'])],
    option: { Mode: makeSelect(['x', 'y']) },
  });
  const curr = makeProject({
    task: [makeTask('A', ['Mode'], { label: 'A 新名称' })],
    option: prev.option,
  });

  assert.deepEqual(detectInterfaceChanges(curr, baselineOf(prev)), {
    newTaskNames: [],
    changedTaskNames: ['A'],
    changedOptionNames: [],
  });
});

test('选项定义变化（包括嵌套子选项）只标记选项，任务提醒由界面推导', () => {
  const prev = makeProject({
    task: [makeTask('A', ['Outer'])],
    option: {
      Outer: {
        type: 'select',
        cases: [{ name: 'one', option: ['Inner'] }, { name: 'two' }],
      },
      Inner: { type: 'input', inputs: [{ name: 'value', default: '1' }] },
    },
  });
  const curr = makeProject({
    task: [makeTask('A', ['Outer'])],
    option: {
      Outer: prev.option!.Outer,
      Inner: { type: 'input', inputs: [{ name: 'value', default: '2' }] },
    },
  });

  const result = detectInterfaceChanges(curr, baselineOf(prev));
  assert.deepEqual(result, {
    newTaskNames: [],
    changedTaskNames: [],
    changedOptionNames: ['Inner'],
  });
  assert.deepEqual(getChangedOptionsForTask(curr.task[0], curr.option, result.changedOptionNames), [
    'Inner',
  ]);
});

test('新任务不叠加变更标记，仅随新任务出现的新选项也不提示已更新', () => {
  const prev = makeProject({
    task: [makeTask('A', ['Mode'])],
    option: { Mode: makeSelect(['x', 'y']) },
  });
  const curr = makeProject({
    task: [makeTask('A', ['Mode']), makeTask('B', ['NewOption'])],
    option: {
      ...prev.option,
      NewOption: makeSelect(['x']),
    },
  });

  assert.deepEqual(detectInterfaceChanges(curr, baselineOf(prev)), {
    newTaskNames: ['B'],
    changedTaskNames: [],
    changedOptionNames: [],
  });
});

test('已有任务新增选项时同时标记任务自身与选项', () => {
  const prev = makeProject({
    task: [makeTask('A', ['Mode'])],
    option: { Mode: makeSelect(['x', 'y']) },
  });
  const curr = makeProject({
    task: [makeTask('A', ['Mode', 'Extra'])],
    option: { ...prev.option, Extra: makeSelect(['z']) },
  });

  assert.deepEqual(detectInterfaceChanges(curr, baselineOf(prev)), {
    newTaskNames: [],
    changedTaskNames: ['A'],
    changedOptionNames: ['Extra'],
  });
});

test('未查看的变更标记会保留；已不存在的任务和选项标记被丢弃', () => {
  const prev = makeProject({
    task: [makeTask('A', ['Mode']), makeTask('Removed', ['Mode'])],
    option: { Mode: makeSelect(['x', 'y']), RemovedOption: makeSelect(['x']) },
  });
  const curr = makeProject({
    task: [makeTask('A', ['Mode'])],
    option: { Mode: makeSelect(['x', 'y']) },
  });

  assert.deepEqual(
    detectInterfaceChanges(curr, {
      ...baselineOf(prev),
      changedTaskNames: ['A', 'Removed'],
      changedOptionNames: ['Mode', 'RemovedOption'],
    }),
    {
      newTaskNames: [],
      changedTaskNames: ['A'],
      changedOptionNames: ['Mode'],
    },
  );
});

test('删除仍被任务引用的选项会进入变更集合，便于标出受影响任务', () => {
  const prev = makeProject({
    task: [makeTask('A', ['Mode'])],
    option: { Mode: makeSelect(['x', 'y']) },
  });
  const curr = makeProject({
    task: [makeTask('A', ['Mode'])],
    option: {},
  });

  const result = detectInterfaceChanges(curr, baselineOf(prev));
  assert.deepEqual(result, {
    newTaskNames: [],
    changedTaskNames: [],
    changedOptionNames: ['Mode'],
  });
  assert.deepEqual(getChangedOptionsForTask(curr.task[0], curr.option, result.changedOptionNames), [
    'Mode',
  ]);

  // 任务也移除了该选项引用时，任务指纹变化会提醒任务；已无人引用的删除选项不再保留标记
  const currWithoutRef = makeProject({
    task: [makeTask('A')],
    option: {},
  });
  assert.deepEqual(detectInterfaceChanges(currWithoutRef, baselineOf(prev)), {
    newTaskNames: [],
    changedTaskNames: ['A'],
    changedOptionNames: [],
  });
});

test('循环引用的嵌套选项不会导致死循环', () => {
  const prev = makeProject({
    task: [makeTask('A', ['Outer'])],
    option: {
      Outer: { type: 'select', cases: [{ name: 'one', option: ['Inner'] }] },
      Inner: { type: 'select', label: '旧名称', cases: [{ name: 'two', option: ['Outer'] }] },
    },
  });
  const curr = makeProject({
    task: [makeTask('A', ['Outer'])],
    option: {
      Outer: prev.option!.Outer,
      Inner: {
        type: 'select',
        label: '新名称',
        cases: [{ name: 'two', option: ['Outer'] }],
      },
    },
  });

  const result = detectInterfaceChanges(curr, baselineOf(prev));
  assert.deepEqual(result, {
    newTaskNames: [],
    changedTaskNames: [],
    changedOptionNames: ['Inner'],
  });
  assert.deepEqual(getChangedOptionsForTask(curr.task[0], curr.option, result.changedOptionNames), [
    'Inner',
  ]);
});

test('已消除的任务提醒不会因仍待处理的选项提醒而复活', () => {
  const pi = makeProject({
    task: [makeTask('A', ['Mode'])],
    option: { Mode: makeSelect(['x', 'y']) },
  });
  const baseline = {
    ...baselineOf(pi),
    changedOptionNames: ['Mode'],
    changedTaskNames: [],
  };

  const result = detectInterfaceChanges(pi, baseline);
  assert.deepEqual(result, {
    newTaskNames: [],
    changedTaskNames: [],
    changedOptionNames: ['Mode'],
  });
  // 界面仍根据待处理选项提示任务；点击任务标记时会连带消除这些选项提醒
  assert.deepEqual(getChangedOptionsForTask(pi.task[0], pi.option, result.changedOptionNames), [
    'Mode',
  ]);
});

test('格式异常的持久化标记与哈希不会中断检测或误报', () => {
  const pi = makeProject({
    task: [makeTask('A', ['Mode'])],
    option: { Mode: makeSelect(['x', 'y']) },
  });
  const malformed = {
    interfaceTaskSnapshot: ['A'],
    interfaceTaskHashes: 'bad',
    interfaceOptionHashes: ['bad'],
    newTaskNames: { bad: true },
    changedTaskNames: { bad: true },
    changedOptionNames: 'bad',
  } as unknown as Parameters<typeof detectInterfaceChanges>[1];

  assert.deepEqual(detectInterfaceChanges(pi, malformed), {
    newTaskNames: [],
    changedTaskNames: [],
    changedOptionNames: [],
  });
});

test('任务名或选项键为 __proto__ 时哈希仍能保存并检测变更', () => {
  const protoKey = '__proto__';
  const prev = makeProject({
    task: [makeTask(protoKey, [protoKey], { description: '旧描述' })],
    option: { [protoKey]: makeSelect(['x']) },
  });
  const curr = makeProject({
    task: [makeTask(protoKey, [protoKey], { description: '新描述' })],
    option: { [protoKey]: makeSelect(['x', 'y']) },
  });

  const snapshot = computeInterfaceSnapshot(prev);
  assert.equal(Object.prototype.hasOwnProperty.call(snapshot.taskHashes, protoKey), true);
  assert.equal(Object.prototype.hasOwnProperty.call(snapshot.optionHashes, protoKey), true);

  const result = detectInterfaceChanges(curr, baselineOf(prev));
  assert.deepEqual(result, {
    newTaskNames: [],
    changedTaskNames: [protoKey],
    changedOptionNames: [protoKey],
  });
});

test('原地修改 ProjectInterface 后快照会重新计算并检测到变更', () => {
  const pi = makeProject({
    task: [makeTask('A', ['Mode'])],
    option: { Mode: makeSelect(['x', 'y']) },
  });
  const baseline = baselineOf(pi);
  const before = getInterfaceSnapshot(pi);

  pi.task[0] = { ...pi.task[0], label: '原地修改后的名称' };

  const after = getInterfaceSnapshot(pi);
  assert.notEqual(before.taskHashes.A, after.taskHashes.A);
  assert.deepEqual(detectInterfaceChanges(pi, baseline), {
    newTaskNames: [],
    changedTaskNames: ['A'],
    changedOptionNames: [],
  });
});
