import assert from 'node:assert/strict';
import { test } from 'node:test';
import i18next from 'i18next';
import zhCN from '../src/i18n/locales/zh-CN.ts';
import {
  createNotificationChannel,
  defaultDelivery,
  notificationFields,
  type NotificationChannel,
  type NotificationProvider,
} from '../src/types/notification.ts';
import { buildPushMessage } from '../src/utils/notificationMessage.ts';
import {
  buildNotificationRequest,
  channelError,
  notificationAccepted,
} from '../src/utils/notificationRequest.ts';
import {
  channelLabel,
  loadNotificationSettings,
  removeChannel,
  toggleChannel,
  matchingChannels,
  saveNotificationSettings,
} from '../src/utils/notificationSettings.ts';
import { setLogSecretProvider } from '../src/utils/logSecrets.ts';
import type { RunHistoryLog, RunProgress } from '../src/services/runHistoryService.ts';

const endpoint = 'https://example.invalid/path?key=private';
function channel(
  provider: NotificationProvider,
  fields: NotificationChannel['fields'],
): NotificationChannel {
  return { ...createNotificationChannel(provider, provider), fields };
}

const webhook = channel('webhook', { url: endpoint });
const profiles = [
  { id: 'a', name: '同名' },
  { id: 'b', name: '同名' },
];
const defaultTask = { event: 'push', instanceId: 'b' } as const;
const progress: RunProgress = {
  id: 'run-B',
  startedAt: '2026-01-01T00:00:00.000Z',
  endedAt: '2026-01-01T00:01:05.000Z',
  logs: [
    { id: 'log', timestamp: '2026-01-01T00:00:01.000Z', type: 'info', message: '仅出现在日志中' },
  ],
  tasks: [
    { maaTaskId: 1, name: '完成', status: 'succeeded' },
    { maaTaskId: 2, name: '出错', status: 'failed' },
  ],
};
const i18n = i18next.createInstance();
await i18n.init({
  lng: 'zh-CN',
  resources: { 'zh-CN': { translation: zhCN } },
  interpolation: { escapeValue: false },
});
const message = buildPushMessage(defaultTask, profiles, 'Test', progress, i18n.t)!;

test('实例只向自己多选的渠道推送，空选、新实例、停用和总开关互不混用', () => {
  const shared = { ...webhook, id: 'shared' };
  const disabled = { ...webhook, id: 'off', enabled: false };
  const initial = {
    enabled: true,
    delivery: defaultDelivery,
    channels: [webhook, shared, disabled],
    channelIdsByInstance: {},
  };
  const a = toggleChannel(toggleChannel(initial, 'a', webhook.id), 'a', shared.id);
  const both = toggleChannel(toggleChannel(a, 'b', shared.id), 'b', disabled.id);
  assert.deepEqual(matchingChannels(initial, 'a'), []);
  assert.deepEqual(matchingChannels(a, 'b'), []);
  assert.deepEqual(matchingChannels(both, 'a'), [webhook, shared]);
  assert.deepEqual(matchingChannels(both, 'b'), [shared]);
  assert.deepEqual(matchingChannels(both, 'new'), []);
  assert.deepEqual(matchingChannels({ ...both, enabled: false }, 'a'), []);
  assert.deepEqual(matchingChannels(toggleChannel(both, 'b', shared.id), 'b'), []);
  const removed = removeChannel(both, shared.id);
  assert.deepEqual(removed.channelIdsByInstance, { a: [webhook.id], b: [disabled.id] });
  assert.deepEqual(matchingChannels(removed, 'b'), []);
  assert.equal(channelLabel(webhook, initial.channels, i18n.t), 'Webhook (1)');
  assert.equal(channelLabel(shared, initial.channels, i18n.t), 'Webhook (2)');
});

test('渠道配置往返不显示明文，损坏或删除的渠道不会被投递', () => {
  const settings = {
    enabled: true,
    delivery: defaultDelivery,
    channels: [
      webhook,
      channel('gotify', { server: 'https://example.invalid', token: '仅用于测试' }),
    ],
    channelIdsByInstance: { a: ['webhook', 'gotify'], b: ['gotify'] },
  };
  const saved = saveNotificationSettings(settings, 'project');
  assert.ok(!JSON.stringify(saved).includes('private'));
  assert.ok(!JSON.stringify(saved).includes('仅用于测试'));
  assert.deepEqual(loadNotificationSettings(saved, 'project'), settings);
  assert.deepEqual(matchingChannels(loadNotificationSettings(undefined), 'a'), []);
  assert.deepEqual(
    saveNotificationSettings(settings, 'project', [profiles[0]]).channelIdsByInstance,
    {
      a: ['webhook', 'gotify'],
    },
  );
  const [good] = saved.channels;
  const restored = loadNotificationSettings(
    {
      enabled: true,
      channels: [
        good,
        { ...good, id: 'bad', credentials: 'broken' },
        { ...good, id: 'unsupported', provider: 'constructor' } as unknown as typeof good,
        good,
      ],
      channelIdsByInstance: { a: ['bad', 'webhook', 'unsupported', 'webhook'], b: ['unknown'] },
    },
    'project',
  );
  assert.deepEqual(restored.channels, [webhook]);
  assert.deepEqual(restored.channelIdsByInstance, { a: ['webhook'] });
  assert.deepEqual(matchingChannels(restored, 'b'), []);
});

test('通知标题自动读取项目名，缺失或为空时使用 MXU', () => {
  for (const [name, expected] of [
    [undefined, 'MXU'],
    ['', 'MXU'],
    ['   ', 'MXU'],
    ['  示例项目  ', '示例项目'],
  ] as const) {
    const push = buildPushMessage(defaultTask, profiles, name, progress, i18n.t)!;
    assert.equal(push.project, expected);
    assert.equal(push.title, `${expected} 通知推送`);
  }
});

test('项目级模板独立开关，支持参数、关闭恢复默认、留空回退和一次替换', () => {
  const settings = {
    ...defaultDelivery,
    title: '{project} / {instance}',
    content: '{summary}\n{task} {succeeded}/{total} {duration}\n{logs}',
  };
  const send = (patch: Partial<typeof settings> = {}) =>
    buildPushMessage(defaultTask, profiles, 'Test', progress, i18n.t, { ...settings, ...patch })!;
  assert.deepEqual(send(), message);
  assert.equal(message.instanceId, 'b');
  assert.equal(message.runId, 'run-B');
  assert.equal(send({ customTitle: true }).title, 'Test / 同名 (b)');
  assert.equal(send({ customTitle: true }).content, message.content);
  const custom = send({ customContent: true });
  assert.equal(custom.title, 'Test 通知推送');
  assert.match(custom.content, /同名 \(b\) · 成功 1\/2 · 用时 1分05秒\n出错 1\/2 1分05秒/);
  assert.match(custom.content, /仅出现在日志中/);
  assert.equal(send({ customContent: true, content: '正文' }).content, '正文');
  assert.equal(send({ customContent: true, content: '{content}' }).content, message.content);
  assert.deepEqual(
    send({ customContent: true, content: ' ', customTitle: true, title: '' }),
    message,
  );
  const renamed = profiles.map((p) => (p.id === 'b' ? { ...p, name: '乙{project}' } : p));
  const result = buildPushMessage(defaultTask, renamed, 'Test', progress, i18n.t, {
    ...settings,
    customTitle: true,
  })!;
  assert.equal(result.title, 'Test / 乙{project}');
  assert.equal(buildPushMessage(defaultTask, profiles.slice(0, 1), 'Test', progress, i18n.t), null);
});

const entry = (message: string, type: RunHistoryLog['type'] = 'info'): RunHistoryLog => ({
  id: message,
  timestamp: progress.startedAt,
  message,
  type,
});

test('默认标题取项目名，正文按时间输出可读日志，隐藏调试项和已登记的密码', () => {
  setLogSecretProvider(() => ['TEST-SECRET']);
  try {
    const logs = [
      entry('任务开始: 市场'),
      entry('[DEBUG] 识别细节', 'agent'),
      entry('[DEBUG] 开始识别\r\n[ERROR] 领取失败\n  [trace] 细节\n[INFO] [市场] 已购买', 'agent'),
      entry('余额不足\n明日再试', 'warning'),
      entry('登录失败 TEST-SECRET', 'error'),
    ];
    const result = buildPushMessage(defaultTask, profiles, 'MXU', { ...progress, logs }, i18n.t)!;
    assert.equal(result.title, 'MXU 通知推送');
    assert.match(result.content, /^同名 \(b\) · 成功 1\/2 · 用时 1分05秒\n失败任务：出错\n\n/);
    assert.match(result.content, /\[\d\d:\d\d:\d\d\] › 任务开始: 市场/);
    assert.match(result.content, /· \[ERROR\] 领取失败\n    \[INFO\] \[市场\] 已购买/);
    assert.match(result.content, /已购买[\s\S]*⚠ 余额不足\n    明日再试[\s\S]*✗ 登录失败 \*{6}/);
    assert.doesNotMatch(JSON.stringify(result), /TEST-SECRET|DEBUG|TRACE|识别细节/i);
    const custom = buildPushMessage(defaultTask, profiles, 'App', progress, i18n.t, {
      ...defaultDelivery,
      customTitle: true,
      title: 'TEST-SECRET',
      customContent: true,
      content: 'TEST-SECRET',
    })!;
    assert.doesNotMatch(JSON.stringify(custom), /TEST-SECRET/);
    const empty = buildPushMessage(defaultTask, profiles, 'Other', null, i18n.t)!;
    assert.equal(empty.title, 'Other 通知推送');
    assert.match(empty.content, /同名 \(b\)/);
  } finally {
    setLogSecretProvider(() => []);
  }
});

test('用户设置独立持久化，旧配置和无效范围回到默认值', () => {
  const delivery = {
    ...defaultDelivery,
    customTitle: true,
    title: '{project}',
    logLimit: 4,
    content: '保留草稿',
  };
  const saved = saveNotificationSettings({
    enabled: true,
    delivery,
    channels: [],
    channelIdsByInstance: {},
  });
  assert.deepEqual(loadNotificationSettings(saved).delivery, delivery);
  assert.deepEqual(
    loadNotificationSettings({ ...saved, delivery: undefined }).delivery,
    defaultDelivery,
  );
  assert.deepEqual(
    loadNotificationSettings({
      ...saved,
      delivery: { logMinutes: 1.2, logLimit: -1 },
    }).delivery,
    defaultDelivery,
  );
});

test('同一条队列按当前位置取日志，空记录也能生成通知，测试不带运行日志', () => {
  const first = buildPushMessage(
    defaultTask,
    profiles,
    'MXU',
    {
      ...progress,
      tasks: [],
      logs: [],
    },
    i18n.t,
  )!;
  assert.equal(first.title, 'MXU 通知推送');
  assert.equal(first.content, '同名 (b) · 暂无日志');
  const probe = buildPushMessage(
    { instanceId: 'b', event: 'test' },
    profiles,
    'MXU',
    null,
    i18n.t,
    {
      ...defaultDelivery,
      customContent: true,
      content: '{logs}',
    },
  )!;
  assert.equal(probe.content, i18n.t('notifications.testBody'));
  assert.equal(probe.runId, '');
});

test('只过滤要附带的日志，数量、时间、类型和普通关键词互相独立', () => {
  const recent = (s: string, type: RunHistoryLog['type'] = 'info') => ({
    ...entry(s, type),
    timestamp: progress.endedAt,
  });
  const logs = [
    entry('过期'),
    recent('上一项'),
    recent('保留'),
    recent('过滤：历史'),
    recent('失败原因', 'error'),
  ];
  const render = (patch: Partial<typeof defaultDelivery>) =>
    buildPushMessage(defaultTask, profiles, 'App', { ...progress, logs }, i18n.t, {
      ...defaultDelivery,
      filterLogs: true,
      logMinutes: 1,
      excludeKeywords: '过滤\n.*',
      ...patch,
    })!.content;
  assert.match(render({ logLimit: 2 }), /保留[\s\S]*失败原因/);
  assert.doesNotMatch(render({ logLimit: 2 }), /过期|上一项|过滤：历史/);
  assert.doesNotMatch(render({}), /过期/);
  assert.match(render({ logMinutes: 0 }), /过期/);
  assert.match(render({ filterLogs: false }), /过滤：历史/);
  assert.doesNotMatch(render({ logTypes: ['error'] }), /保留|上一项/);
  assert.match(render({ logTypes: ['error'] }), /失败原因/);
  assert.match(render({ logTypes: [] }), /成功 1\/2/);
});

test('超长日志保留最新条目、摘要和失败任务，不拆分多字节字符', () => {
  const logs = Array.from({ length: 28 }, (_, i) => entry(`第${i}条`));
  const result = buildPushMessage(defaultTask, profiles, 'MXU', { ...progress, logs }, i18n.t)!;
  assert.match(result.content, /已省略较早的日志/);
  assert.match(result.content, /第8条[\s\S]*第27条/);
  assert.doesNotMatch(result.content, /第7条/);
  assert.equal(result.content.split('条').length - 1, 20);
  const long = buildPushMessage(
    defaultTask,
    profiles,
    'MXU',
    {
      ...progress,
      logs: [entry('旧消息'), entry('🐾'.repeat(1200))],
    },
    i18n.t,
  )!;
  assert.ok(long.content.isWellFormed());
  assert.ok(Buffer.byteLength(long.content) < 2048);
  assert.match(long.content, /失败任务：出错/);
  assert.match(long.content, /🐾…$/);
  assert.doesNotMatch(long.content, /旧消息/);
});

test('Webhook 模板仅替换 JSON 字符串值一次，保留引号、换行和用户输入中的占位符', () => {
  assert.deepEqual(buildNotificationRequest(webhook, message), { url: endpoint, body: message });
  const template = JSON.stringify({
    text: '{title}: {content}',
    info: ['{instance}', '{instanceId}', '{runId}', '{project}', '{event}'],
    flag: true,
  });
  const content = '"\n{instanceId} $$$&';
  const result = buildNotificationRequest(channel('webhook', { url: endpoint, body: template }), {
    ...message,
    content,
  });
  assert.deepEqual(result?.body, {
    text: message.title + ': ' + content,
    info: ['同名 (b)', 'b', 'run-B', 'Test', 'push'],
    flag: true,
  });
  for (const url of [
    '',
    'file:///tmp/test',
    'https://user:pass@example.invalid/',
    'javascript:1',
    'not a URL',
  ]) {
    assert.equal(buildNotificationRequest(channel('webhook', { url }), message), null);
  }
  for (const body of ['{', '[]]', 'true', 'null', '"text"', 'x'.repeat(4097)]) {
    assert.equal(channelError(channel('webhook', { url: endpoint, body })) !== null, true);
  }
});

test('Telegram 按码点限制合并后的消息，达到上限时保留完整表情', () => {
  const telegram = channel('telegram', { botToken: 'TG', chatId: '-10' });
  const title = 'MXU 通知推送';
  const prefix = '失败任务：'.padEnd(4094 - title.length - 1, '错') + '🐾';
  const exact = { ...message, title, content: prefix + '尾' };
  const text = title + '\n' + exact.content;
  assert.equal(Array.from(text).length, 4096);
  assert.deepEqual(buildNotificationRequest(telegram, exact)?.body, { chat_id: '-10', text });

  const long = { ...exact, content: exact.content + '后续日志'.repeat(500) };
  assert.deepEqual(buildNotificationRequest(telegram, long)?.body, {
    chat_id: '-10',
    text: title + '\n' + prefix + '…',
  });
  assert.deepEqual(buildNotificationRequest(webhook, long)?.body, long);
});

test('Discord 对标题和正文合并后的消息限长，保留摘要且不截断表情字符', () => {
  const discord = channel('discord', { url: endpoint });
  const title = 'MXU 通知推送';
  const summary = '日常 · 成功 0/20\n失败任务：' + '任务名称、'.repeat(20) + '\n';
  const content = summary.padEnd(1998 - title.length - 1, '错') + '🐾';
  const exact = { ...message, title, content };
  const expected = { content: title + '\n' + content, allowed_mentions: { parse: [] } };
  assert.equal(expected.content.length, 2000);
  assert.deepEqual(buildNotificationRequest(discord, exact)?.body, expected);

  const long = { ...exact, content: content + '后续日志'.repeat(100) };
  const body = buildNotificationRequest(discord, long)?.body as typeof expected;
  assert.ok(body.content.length <= 2000);
  assert.ok(body.content.isWellFormed());
  assert.deepEqual(body, { ...expected, content: expected.content.slice(0, -2) + '…' });
  assert.deepEqual(buildNotificationRequest(webhook, long)?.body, long);
});

test('企业微信按 UTF-8 字节限制最终文本，保留完整字符且不影响其他渠道', () => {
  const weCom = channel('weCom', { url: endpoint });
  const title = 'MXU 通知推送';
  const summary = '日常 · 成功 0/20\n失败任务：' + '任务名称、'.repeat(20) + '\n';
  const prefix = summary + 'x'.repeat(2044 - Buffer.byteLength(title + '\n' + summary));
  const exact = { ...message, title, content: prefix + '🐾' };
  const text = title + '\n' + exact.content;
  assert.equal(Buffer.byteLength(text), 2048);
  const body = (content: string) => ({ msgtype: 'text', text: { content } });
  assert.deepEqual(buildNotificationRequest(weCom, exact)?.body, body(text));

  const long = { ...exact, content: exact.content + '后续日志'.repeat(100) };
  assert.deepEqual(buildNotificationRequest(weCom, long)?.body, body(title + '\n' + prefix + '…'));
  const dingTalk = channel('dingTalk', { url: endpoint });
  assert.deepEqual(
    buildNotificationRequest(dingTalk, long)?.body,
    body(title + '\n' + long.content),
  );
});

test('各渠道构造对应协议，HTTP 成功但业务失败仍判失败', async () => {
  const expectedText = message.title + '\n' + message.content;
  const requests: Record<NotificationProvider, [NotificationChannel['fields'], unknown, unknown]> =
    {
      webhook: [{ url: endpoint }, message, null],
      bark: [
        { server: 'https://example.invalid/base/', deviceKey: 'dev' },
        { title: message.title, body: message.content, device_key: 'dev', group: 'Test/b' },
        { code: 200 },
      ],
      gotify: [
        { server: 'https://example.invalid/base', token: 'gotify' },
        { title: message.title, message: message.content },
        { id: 2 },
      ],
      serverChan: [
        { sendKey: 'sctp12texample' },
        new URLSearchParams({ text: message.title, desp: message.content }).toString(),
        { code: 0 },
      ],
      qmsg: [
        { server: 'https://example.invalid', qmsgKey: 'KEY', qq: '1234' },
        { msg: expectedText, qq: '1234', bot: '' },
        { success: true },
      ],
      telegram: [
        { botToken: 'TG', chatId: '-10' },
        { chat_id: '-10', text: expectedText },
        { ok: true },
      ],
      discord: [
        { url: endpoint },
        { content: expectedText, allowed_mentions: { parse: [] } },
        null,
      ],
      dingTalk: [
        { url: endpoint },
        { msgtype: 'text', text: { content: expectedText } },
        { errcode: 0 },
      ],
      weCom: [
        { url: endpoint },
        { msgtype: 'text', text: { content: expectedText } },
        { errcode: 0 },
      ],
      feishu: [
        { url: endpoint },
        { msg_type: 'text', content: { text: expectedText } },
        { code: 0 },
      ],
    };
  for (const provider of Object.keys(notificationFields) as NotificationProvider[]) {
    const [fields, body, success] = requests[provider];
    const request = buildNotificationRequest(channel(provider, fields), message)!;
    assert.deepEqual(request.body, body, provider);
    const malformed = new Response('not JSON');
    assert.equal(await notificationAccepted(provider, malformed), !success);
    assert.equal(malformed.bodyUsed, true);
    if (provider === 'qmsg') assert.equal(request.url, 'https://example.invalid/jsend/KEY');
    if (provider === 'serverChan') {
      assert.equal(request.url, 'https://12.push.ft07.com/send/sctp12texample.send');
      assert.equal(request.headers?.['Content-Type'], 'application/x-www-form-urlencoded');
      const title = '🐾'.repeat(32);
      const long = buildNotificationRequest(channel(provider, fields), {
        ...message,
        title: '\r\n' + title + '尾',
      });
      assert.equal(new URLSearchParams(String(long?.body)).get('text'), title);
      assert.equal(
        buildNotificationRequest(channel('serverChan', { sendKey: 'SCT1' }), message)?.url,
        'https://sctapi.ftqq.com/SCT1.send',
      );
      assert.equal(
        channelError(channel('serverChan', { sendKey: 'sctp' })),
        'notifications.invalidKey',
      );
    }
    if (provider === 'bark') assert.equal(request.url, 'https://example.invalid/base/push');
    if (provider === 'telegram')
      assert.equal(request.url, 'https://api.telegram.org/botTG/sendMessage');
    if (provider === 'gotify') {
      assert.equal(request.url, 'https://example.invalid/base/message');
      assert.equal(request.headers?.['X-Gotify-Key'], 'gotify');
    }
    assert.equal(
      await notificationAccepted(
        provider,
        success ? Response.json(success) : new Response(null, { status: 204 }),
      ),
      true,
      provider,
    );
    assert.equal(
      await notificationAccepted(provider, new Response(null, { status: 500 })),
      false,
      provider,
    );
    if (success)
      assert.equal(
        await notificationAccepted(provider, Response.json({ errcode: 1, code: 1, ok: false })),
        false,
        provider,
      );
  }
});
