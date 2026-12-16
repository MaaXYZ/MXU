/**
 * 任务剪贴板分享协议（task-sharing）的单测。
 *
 * 背景：任务右键菜单的「复制到剪贴板」与添加任务面板的「从剪贴板导入」共用该协议。
 * 协议必须与整份配置的 tab-sharing 分享串区分开，否则导入时会整份覆盖当前配置。
 *
 * 被测模块只依赖 Web 标准的 CompressionStream / TextEncoder，运行时无需 DOM / Tauri 环境。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildTaskSharingText, importTasksFromText } from '../src/utils/taskSharing.ts';
import { importTabConfigFromText, packWirePayload } from '../src/utils/tabExportImport.ts';
import type { OptionDefinition, SelectedTask } from '../src/types/interface.ts';

function makeTask(overrides: Partial<SelectedTask> = {}): SelectedTask {
  return {
    id: 'abc1234',
    taskName: 'StartExpedition',
    enabled: true,
    optionValues: {},
    expanded: false,
    ...overrides,
  };
}

function errorTypeOf(err: unknown): string | undefined {
  return err instanceof Error
    ? (err as Error & { importErrorType?: string }).importErrorType
    : undefined;
}

test('往返：任务字段与选项值原样保留', async () => {
  const task = makeTask({
    customName: '开始远征',
    enabledByController: { Adb: false, Win32: true },
    optionValues: {
      stage: { type: 'select', caseName: 'Main' },
      drops: { type: 'checkbox', caseNames: ['30011', '30012'] },
      auto: { type: 'switch', value: true },
      count: { type: 'input', values: { times: '3' } },
    },
  });

  const text = await buildTaskSharingText([task], 'MAA', 'hint', 'footer', undefined, 'Win32');
  const lines = text.split('\n');
  assert.equal(lines.length, 3);
  assert.equal(lines[0], 'hint');
  assert.equal(lines[2], 'footer');
  assert.ok(lines[1].startsWith('MAA://task-sharing/v1/'));

  const {
    tasks: [parsed],
    sourceControllerName,
  } = await importTasksFromText('MAA', text);
  assert.equal(sourceControllerName, 'Win32');
  assert.equal(parsed.taskName, task.taskName);
  assert.equal(parsed.customName, task.customName);
  assert.equal(parsed.enabled, true);
  assert.deepEqual(parsed.enabledByController, task.enabledByController);
  assert.deepEqual(parsed.optionValues, task.optionValues);
});

test('项目名不匹配时抛出 project_mismatch', async () => {
  const text = await buildTaskSharingText([makeTask()], 'MAA');
  await assert.rejects(
    () => importTasksFromText('OTHER', text),
    (err: unknown) => errorTypeOf(err) === 'project_mismatch',
  );
});

test('版本不支持时抛出 unsupported_version', async () => {
  await assert.rejects(
    () => importTasksFromText('MAA', 'MAA://task-sharing/v2/abc'),
    (err: unknown) => errorTypeOf(err) === 'unsupported_version',
  );
});

test('整份配置的分享串抛出 is_tab_config', async () => {
  await assert.rejects(
    () => importTasksFromText('MAA', '[MXU] MAA\nMAA://tab-sharing/v1/配置名/abc\nfooter'),
    (err: unknown) => errorTypeOf(err) === 'is_tab_config',
  );
});

test('无法解析的内容抛出 invalid_format', async () => {
  await assert.rejects(
    () => importTasksFromText('MAA', '随便一段文字'),
    (err: unknown) => errorTypeOf(err) === 'invalid_format',
  );
});

test('按解压后的 UTF-8 字节数限制任务与配置导入', async () => {
  const limit = 8 * 1024 * 1024;
  const wire = { t: [{ i: 'task', tn: 'StartExpedition', e: true, ov: {}, cn: '' }] };
  const padding = limit - Buffer.byteLength(JSON.stringify(wire));
  wire.t[0].cn = '任'.repeat(Math.floor(padding / 3)) + 'x'.repeat(padding % 3);
  const atLimit = await packWirePayload(wire);
  const {
    tasks: [task],
    sourceControllerName,
  } = await importTasksFromText('MAA', `MAA://task-sharing/v1/${atLimit}`);
  assert.equal(task.customName, wire.t[0].cn);
  assert.equal(sourceControllerName, undefined);

  wire.t[0].cn += 'x';
  const overLimit = await packWirePayload(wire);
  await assert.rejects(
    () => importTasksFromText('MAA', `MAA://task-sharing/v1/${overLimit}`),
    (err: unknown) => errorTypeOf(err) === 'invalid_format',
  );
  await assert.rejects(
    () => importTabConfigFromText('MAA', `MAA://tab-sharing/v1/Tab/${overLimit}`),
    (err: unknown) => errorTypeOf(err) === 'invalid_format',
  );
});

test('无效的压缩流会正常返回格式错误', async () => {
  await assert.rejects(
    () => importTasksFromText('MAA', 'MAA://task-sharing/v1/AAAA'),
    (err: unknown) => errorTypeOf(err) === 'invalid_format',
  );
});

test('密码类选项不会以明文进入剪贴板', async () => {
  const allOptions = {
    account: {
      type: 'input',
      label: '账号',
      inputs: [{ name: 'pwd', label: '密码', password: true }],
    },
  } as unknown as Record<string, OptionDefinition>;

  const task = makeTask({
    optionValues: { account: { type: 'input', values: { pwd: 'hunter2' } } },
  });

  const text = await buildTaskSharingText([task], 'MAA', undefined, undefined, allOptions);
  assert.ok(!text.includes('hunter2'));

  const {
    tasks: [parsed],
  } = await importTasksFromText('MAA', text);
  const value = parsed.optionValues.account;
  assert.equal(value.type, 'input');
  assert.equal(value.type === 'input' && value.values.pwd, '');
  assert.ok(value.type === 'input' && value.encryptedValues?.pwd);
});
