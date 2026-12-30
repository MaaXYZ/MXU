import {
  MAX_NOTIFICATION_FIELD_LENGTH,
  notificationFields,
  type NotificationChannel,
  type NotificationProvider,
} from '@/types/notification';

export interface NotificationMessage {
  title: string;
  content: string;
  instance: string;
  instanceId: string;
  event: 'push' | 'test';
  runId: string;
  project: string;
}

interface NotificationRequest {
  url: string;
  body: unknown;
  headers?: Record<string, string>;
}

/** 只替换一遍，保留未知占位符和日志中原样包含的花括号。 */
export function formatNotificationTemplate<T extends object>(template: string, values: T) {
  return template.replace(/\{(\w+)\}/g, (token, key) =>
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key as keyof T]) : token,
  );
}

function webhookBody(template: string, message: NotificationMessage): unknown {
  if (!template.trim()) return message;
  // 只替换解析后的字符串值，避免引号、换行或用户输入中的占位符改变 JSON 结构。
  return JSON.parse(template, (_, value) =>
    typeof value === 'string' ? formatNotificationTemplate(value, message) : value,
  );
}

function limitCodePoints(text: string, limit: number, suffix: '' | '…' = '') {
  if (text.length <= limit) return text;
  // 每个码点最多占两个 UTF-16 码元。只读到足以判断超长的位置。
  const chars = Array.from(text.slice(0, limit * 2 + 1));
  if (chars.length <= limit) return text;
  return chars.slice(0, limit - suffix.length).join('') + suffix;
}

function discordContent(text: string) {
  const limit = 2000;
  if (text.length <= limit) return text;
  // 标题、换行和正文共用额度。为省略号留一位，不保留被截断的 UTF-16 高代理项。
  return text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '') + '…';
}

function weComContent(text: string) {
  const encoder = new TextEncoder();
  const buffer = new Uint8Array(2048);
  if (encoder.encodeInto(text, buffer).read === text.length) return text;
  // 企业微信按 UTF-8 字节计数。为省略号留出 3 字节，encodeInto 只写入完整字符。
  const { read } = encoder.encodeInto(text, buffer.subarray(3));
  return text.slice(0, read) + '…';
}

function validUrl(value: string) {
  try {
    const url = new URL(value);
    return (
      ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && !url.hash
    );
  } catch {
    return false;
  }
}

export function channelError(channel: NotificationChannel) {
  const { fields, provider } = channel;
  for (const field of notificationFields[provider]) {
    if ((fields[field]?.length ?? 0) > MAX_NOTIFICATION_FIELD_LENGTH)
      return 'notifications.tooLong';
    const value = fields[field]?.trim() ?? '';
    if (field === 'body') {
      if (!value) continue;
      try {
        const parsed = JSON.parse(value);
        if (!parsed || typeof parsed !== 'object') return 'notifications.invalidBody';
      } catch {
        return 'notifications.invalidBody';
      }
    } else if (!value && field !== 'bot') {
      return 'notifications.required';
    } else if (field === 'sendKey' && value.startsWith('sctp') && !/^sctp\d+t.+/.test(value)) {
      return 'notifications.invalidKey';
    } else if (field === 'url' || field === 'server') {
      if (!validUrl(value) || (field === 'server' && value.includes('?'))) {
        return 'notifications.invalidUrl';
      }
    }
  }
  return null;
}

/** 只负责协议转换，网络发送与凭据持久化由调用方处理。 */
export function buildNotificationRequest(
  channel: NotificationChannel,
  message: NotificationMessage,
): NotificationRequest | null {
  const { fields, provider } = channel;
  if (channelError(channel)) return null;
  const { title, content } = message;
  const text = [title, content].filter(Boolean).join('\n');
  const url = fields.url?.trim() ?? '';
  const server = fields.server?.trim().replace(/\/+$/, '');
  switch (provider) {
    case 'webhook':
      return { url, body: webhookBody(fields.body ?? '', message) };
    case 'bark':
      return {
        url: `${server}/push`,
        body: {
          title,
          body: content,
          device_key: fields.deviceKey?.trim(),
          group: `${message.project}/${message.instanceId}`,
        },
      };
    case 'gotify':
      return {
        url: `${server}/message`,
        headers: { 'X-Gotify-Key': fields.token!.trim() },
        body: { title, message: content },
      };
    case 'serverChan': {
      const key = fields.sendKey!.trim();
      const region = /^sctp(\d+)t/.exec(key)?.[1];
      const base = region ? `https://${region}.push.ft07.com/send` : 'https://sctapi.ftqq.com';
      return {
        url: `${base}/${encodeURIComponent(key)}.send`,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          text: limitCodePoints(title.replace(/[\r\n]/g, ''), 32),
          desp: content,
        }).toString(),
      };
    }
    case 'qmsg':
      return {
        url: `${server}/jsend/${encodeURIComponent(fields.qmsgKey!.trim())}`,
        body: { msg: text, qq: fields.qq?.trim(), bot: fields.bot?.trim() || '' },
      };
    case 'telegram':
      return {
        url: `https://api.telegram.org/bot${fields.botToken?.trim()}/sendMessage`,
        body: { chat_id: fields.chatId?.trim(), text: limitCodePoints(text, 4096, '…') },
      };
    case 'discord':
      return { url, body: { content: discordContent(text), allowed_mentions: { parse: [] } } };
    case 'dingTalk':
    case 'weCom': {
      const content = provider === 'weCom' ? weComContent(text) : text;
      return { url, body: { msgtype: 'text', text: { content } } };
    }
    case 'feishu':
      return { url, body: { msg_type: 'text', content: { text } } };
  }
}

/** 机器人接口可能返回 HTTP 200 和业务错误码。 */
export async function notificationAccepted(provider: NotificationProvider, response: Response) {
  if (!response.ok || provider === 'webhook' || provider === 'discord') {
    // Tauri HTTP 插件在读到流末尾后释放响应资源。无需保留或记录返回的正文。
    await response.body?.pipeTo(new WritableStream());
    return response.ok;
  }
  const result = await response.json().catch(() => null);
  switch (provider) {
    case 'bark':
      return result?.code === 200;
    case 'gotify':
      return typeof result?.id === 'number';
    case 'serverChan':
      return result?.code === 0;
    case 'qmsg':
      return result?.success === true;
    case 'telegram':
      return result?.ok === true;
    case 'dingTalk':
    case 'weCom':
      return result?.errcode === 0;
    case 'feishu':
      return result?.code === 0 || result?.StatusCode === 0;
    default:
      return false;
  }
}
