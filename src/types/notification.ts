import type { LogType } from '@/stores/types';

// 渠道配置表同时约束编辑器和请求校验。地址、令牌等字段仅在桌面端使用。
export const notificationFields = {
  webhook: ['url', 'body'],
  bark: ['server', 'deviceKey'],
  gotify: ['server', 'token'],
  serverChan: ['sendKey'],
  qmsg: ['server', 'qmsgKey', 'qq', 'bot'],
  telegram: ['botToken', 'chatId'],
  discord: ['url'],
  dingTalk: ['url'],
  weCom: ['url'],
  feishu: ['url'],
} as const;

export type NotificationProvider = keyof typeof notificationFields;
export type NotificationField = (typeof notificationFields)[NotificationProvider][number];
export const MAX_NOTIFICATION_FIELD_LENGTH = 4096;

export interface NotificationChannel {
  id: string;
  name: string;
  provider: NotificationProvider;
  enabled: boolean;
  fields: Partial<Record<NotificationField, string>>;
}

export const notificationLogLabels: Record<LogType, string> = {
  info: 'common.info',
  success: 'common.success',
  warning: 'common.warning',
  error: 'common.error',
  focus: 'focus.title',
  agent: 'notifications.agentOutput',
};

// 模板和内容选项属于项目。推送的位置由任务队列决定，渠道选择按实例保存。
export const defaultDelivery = {
  logLimit: 20,
  logMinutes: 0,
  filterLogs: false,
  logTypes: Object.keys(notificationLogLabels) as LogType[],
  excludeKeywords: '',
  customTitle: false,
  title: '',
  customContent: false,
  content: '',
};

export type DeliverySettings = typeof defaultDelivery;

export const deliveryBounds = {
  logLimit: { min: 1, max: 3000 },
  logMinutes: { min: 0, max: 1440 },
};

export interface NotificationSettings {
  enabled: boolean;
  delivery: DeliverySettings;
  channels: NotificationChannel[];
  /** 同一实例的所有推送任务共享选择。未配置的实例不发送。 */
  channelIdsByInstance: Record<string, string[]>;
}

export interface SavedNotificationSettings {
  enabled: boolean;
  delivery?: Partial<DeliverySettings>;
  channels: (Omit<NotificationChannel, 'fields'> & {
    credentials: string;
    /** 兼容旧版按渠道勾选实例的配置，仅在读取时使用。 */
    instanceIds?: string[] | null;
  })[];
  channelIdsByInstance?: Record<string, string[]>;
}

export function defaultNotificationFields(
  provider: NotificationProvider,
): NotificationChannel['fields'] {
  return provider === 'bark' ? { server: 'https://api.day.app' } : {};
}

export function createNotificationChannel(
  id: string,
  provider: NotificationProvider,
): NotificationChannel {
  return {
    id,
    name: '',
    provider,
    enabled: true,
    fields: defaultNotificationFields(provider),
  };
}

export const defaultNotificationSettings: NotificationSettings = {
  enabled: true,
  delivery: defaultDelivery,
  channels: [],
  channelIdsByInstance: {},
};
