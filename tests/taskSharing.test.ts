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

import {
  buildTaskSharingText,
  importTasksFromClipboard,
  importTasksFromText,
} from '../src/utils/taskSharing.ts';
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

test('往返：任务字段、普通选项值及已声明密码的清理', async () => {
  const task = makeTask({
    customName: '开始远征',
    enabledByController: { Adb: false, Win32: true },
    optionValues: {
      stage: { type: 'select', caseName: 'Main' },
      drops: { type: 'checkbox', caseNames: ['30011', '30012'] },
      auto: { type: 'switch', value: true },
      count: { type: 'input', values: { times: '3' } },
      account: { type: 'input', values: { user: 'alice', password: 'secret' } },
    },
  });

  const disabled = makeTask({ id: 'disabled', enabled: false });
  const allOptions = {
    count: { type: 'input', inputs: [{ name: 'times' }] },
    account: {
      type: 'input',
      inputs: [{ name: 'user' }, { name: 'password', password: true }],
    },
  } as unknown as Record<string, OptionDefinition>;
  const text = await buildTaskSharingText(
    [task, disabled],
    'MAA',
    'hint',
    'footer',
    allOptions,
    'Win32',
  );
  const lines = text.split('\n');
  assert.equal(lines.length, 3);
  assert.equal(lines[0], 'hint');
  assert.equal(lines[2], 'footer');
  assert.ok(lines[1].startsWith('MAA://task-sharing/v1/'));

  const { tasks, sourceControllerName } = await importTasksFromText('MAA', text);
  const [parsed] = tasks;
  assert.equal(sourceControllerName, 'Win32');
  assert.equal(parsed.taskName, task.taskName);
  assert.equal(parsed.customName, task.customName);
  assert.deepEqual(
    tasks.map(({ enabled }) => enabled),
    [task.enabled, disabled.enabled],
  );
  assert.deepEqual(parsed.enabledByController, task.enabledByController);
  assert.deepEqual(parsed.optionValues.stage, task.optionValues.stage);
  assert.deepEqual(parsed.optionValues.drops, task.optionValues.drops);
  assert.deepEqual(parsed.optionValues.auto, task.optionValues.auto);
  assert.deepEqual(parsed.optionValues.count, { type: 'input', values: { times: '3' } });
  assert.deepEqual(parsed.optionValues.account, {
    type: 'input',
    values: { user: 'alice', password: '' },
  });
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

test('剪贴板 API 不可用时抛出 clipboard_read_failed', async () => {
  await assert.rejects(
    () => importTasksFromClipboard('MAA'),
    (err: unknown) => errorTypeOf(err) === 'clipboard_read_failed',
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

test('任务分享批次拒绝格式不正确的任务或选项字段', async (t) => {
  const valid = { i: 'task', tn: 'StartExpedition', e: false, ov: {} };
  const cases = {
    '缺少任务 ID': { ...valid, i: undefined },
    任务名称不是字符串: { ...valid, tn: false },
    自定义名称不是字符串: { ...valid, cn: [] },
    启用状态不是布尔值: { ...valid, e: 'false' },
    控制器状态不是对象: { ...valid, ec: [true] },
    单个控制器状态不是布尔值: { ...valid, ec: { Adb: 0 } },
    选项集合不是对象: { ...valid, ov: [] },
    单选值不是字符串: { ...valid, ov: { stage: { t: 's', c: 1 } } },
    多选值不是数组: { ...valid, ov: { drops: { t: 'cb', c: '30011' } } },
    多选项不是字符串: { ...valid, ov: { drops: { t: 'cb', c: [30011] } } },
    开关值不是布尔值: { ...valid, ov: { auto: { t: 'sw', v: 'false' } } },
    输入值不是对象: { ...valid, ov: { count: { t: 'in', v: null } } },
    输入字段不是字符串: { ...valid, ov: { count: { t: 'in', v: { times: 3 } } } },
    加密输入字段不是字符串: { ...valid, ov: { count: { t: 'in', v: {}, ev: { times: 3 } } } },
    快捷键字段不是字符串: { ...valid, ov: { key: { t: 'hk', v: { key: 3 } } } },
    未知的选项种类: { ...valid, ov: { key: { t: 'unknown' } } },
  };

  for (const [name, invalid] of Object.entries(cases)) {
    await t.test(name, async () => {
      const data = await packWirePayload({ t: [valid, invalid] });
      await assert.rejects(
        () => importTasksFromText('MAA', `MAA://task-sharing/v1/${data}`),
        (err: unknown) => errorTypeOf(err) === 'invalid_format',
      );
    });
  }
});

test('任务分享拒绝非字符串的来源控制器', async () => {
  const data = await packWirePayload({
    cn: false,
    t: [{ i: 'task', tn: 'StartExpedition', e: true, ov: {} }],
  });
  await assert.rejects(
    () => importTasksFromText('MAA', `MAA://task-sharing/v1/${data}`),
    (err: unknown) => errorTypeOf(err) === 'invalid_format',
  );
});

test('剪贴板任务分享会移除密码值和密文，保留普通输入值', async () => {
  const allOptions = {
    account: {
      type: 'input',
      label: '账号',
      inputs: [
        { name: 'user', label: '用户名' },
        { name: 'password', label: '密码', password: true },
      ],
    },
  } as unknown as Record<string, OptionDefinition>;

  const task = makeTask({
    optionValues: {
      account: {
        type: 'input',
        values: { user: 'alice', password: 'hunter2' },
        encryptedValues: { password: 'secret-ciphertext' },
      },
    },
  });

  const text = await buildTaskSharingText([task], 'MAA', undefined, undefined, allOptions);
  assert.ok(!text.includes('hunter2'));
  assert.ok(!text.includes('secret-ciphertext'));

  const {
    tasks: [parsed],
  } = await importTasksFromText('MAA', text);
  const value = parsed.optionValues.account;
  assert.equal(value.type, 'input');
  assert.deepEqual(value, { type: 'input', values: { user: 'alice', password: '' } });
  assert.equal(task.optionValues.account.type, 'input');
  assert.equal(
    task.optionValues.account.type === 'input' && task.optionValues.account.values.password,
    'hunter2',
  );

  const legacyText = await buildTaskSharingText([task], 'MAA');
  const {
    tasks: [legacyParsed],
  } = await importTasksFromText('MAA', legacyText);
  assert.deepEqual(legacyParsed.optionValues.account, {
    type: 'input',
    values: { user: '', password: '' },
  });
});
