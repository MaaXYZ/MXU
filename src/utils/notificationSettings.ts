import type { TFunction } from 'i18next';
import {
  defaultDelivery,
  defaultNotificationSettings,
  deliveryBounds,
  MAX_NOTIFICATION_FIELD_LENGTH,
  notificationFields,
  type DeliverySettings,
  type NotificationChannel,
  type NotificationSettings,
  type SavedNotificationSettings,
} from '@/types/notification';
import { decryptSecret, encryptSecret } from './secretCrypto';

/** 旧配置补默认值，忽略未知字段及无效类型。 */
function loadDelivery(saved?: Partial<DeliverySettings>): DeliverySettings {
  if (!saved || typeof saved !== 'object') return defaultDelivery;
  const result = { ...defaultDelivery };
  for (const key of Object.keys(result) as (keyof DeliverySettings)[]) {
    const value = saved[key];
    if (key === 'logTypes') {
      if (Array.isArray(value))
        result.logTypes = defaultDelivery.logTypes.filter((type) => value.includes(type));
      continue;
    }
    if (typeof value !== typeof result[key]) continue;
    if (typeof value === 'number') {
      const field = key as keyof typeof deliveryBounds;
      const { min, max } = deliveryBounds[field];
      if (Number.isInteger(value) && value >= min && value <= max) result[field] = value;
    } else if (typeof value === 'boolean' || typeof value === 'string') {
      Object.assign(result, { [key]: value });
    }
  }
  return result;
}

/** 同一服务可配置多个接收端，未命名或重名的渠道也能区分。 */
export function channelLabel(
  channel: NotificationChannel,
  channels: NotificationChannel[],
  t: TFunction,
) {
  const label = (item: NotificationChannel) =>
    item.name || t(`notifications.providers.${item.provider}`);
  const name = label(channel);
  const same = channels.filter((item) => label(item) === name);
  return same.length > 1
    ? `${name} (${same.findIndex((item) => item.id === channel.id) + 1})`
    : name;
}

export function selectedChannelIds(settings: NotificationSettings, instanceId: string): string[] {
  const ids = settings.channelIdsByInstance[instanceId];
  return Array.isArray(ids) ? ids : [];
}

export function matchingChannels(
  settings: NotificationSettings,
  instanceId: string,
): NotificationChannel[] {
  if (!settings.enabled) return [];
  const selected = selectedChannelIds(settings, instanceId);
  return settings.channels.filter((channel) => channel.enabled && selected.includes(channel.id));
}

export function toggleSelection<T>(selected: T[], value: T) {
  return selected.includes(value)
    ? selected.filter((item) => item !== value)
    : [...selected, value];
}

export function toggleChannel(
  settings: NotificationSettings,
  instanceId: string,
  channelId: string,
): NotificationSettings {
  const ids = selectedChannelIds(settings, instanceId);
  const next = toggleSelection(ids, channelId);
  return {
    ...settings,
    channelIdsByInstance: { ...settings.channelIdsByInstance, [instanceId]: next },
  };
}

export function removeChannel(
  settings: NotificationSettings,
  channelId: string,
): NotificationSettings {
  return {
    ...settings,
    channels: settings.channels.filter((channel) => channel.id !== channelId),
    channelIdsByInstance: Object.fromEntries(
      Object.entries(settings.channelIdsByInstance).map(([id, ids]) => [
        id,
        ids.filter((value) => value !== channelId),
      ]),
    ),
  };
}

// 与密码输入项一样仅防止配置文件中直接显示明文，不能替代系统凭据库。
export function saveNotificationSettings(
  settings: NotificationSettings,
  projectName?: string,
  profiles?: { id: string }[],
): SavedNotificationSettings {
  return {
    enabled: settings.enabled,
    delivery: settings.delivery,
    channelIdsByInstance: Object.fromEntries(
      Object.entries(settings.channelIdsByInstance).filter(
        ([id, ids]) => ids.length && (!profiles || profiles.some((profile) => profile.id === id)),
      ),
    ),
    channels: settings.channels.map(({ fields, ...channel }) => ({
      ...channel,
      credentials: encryptSecret(JSON.stringify(fields), `MXU-NOTIFY-${projectName ?? ''}`),
    })),
  };
}

export function loadNotificationSettings(
  saved?: SavedNotificationSettings,
  projectName?: string,
  profiles: { id: string }[] = [],
): NotificationSettings {
  if (!Array.isArray(saved?.channels)) return defaultNotificationSettings;
  const channels: NotificationChannel[] = [];
  const selections = new Map<string, string[]>();
  const byInstance = saved.channelIdsByInstance;
  for (const item of saved.channels) {
    // 损坏的渠道不影响其他有效渠道。
    if (
      !item ||
      typeof item.id !== 'string' ||
      !item.id ||
      channels.some((c) => c.id === item.id) ||
      typeof item.provider !== 'string' ||
      !Object.prototype.hasOwnProperty.call(notificationFields, item.provider)
    )
      continue;

    let values: unknown;
    try {
      values = JSON.parse(decryptSecret(item.credentials, `MXU-NOTIFY-${projectName ?? ''}`));
    } catch {
      continue;
    }
    if (!values || typeof values !== 'object' || Array.isArray(values)) continue;
    const entries = Object.entries(values);
    if (
      entries.some(
        ([key, value]) =>
          !notificationFields[item.provider].some((field) => field === key) ||
          typeof value !== 'string' ||
          value.length > MAX_NOTIFICATION_FIELD_LENGTH,
      )
    )
      continue;
    channels.push({
      id: item.id,
      name: typeof item.name === 'string' ? item.name : '',
      provider: item.provider,
      enabled: item.enabled === true,
      fields: values as NotificationChannel['fields'],
    });
    if (byInstance === undefined) {
      // 旧配置的“所有实例”只迁移现有实例，不让新建或导入的实例自动推送日志。
      for (const { id } of profiles) {
        if (
          item.instanceIds === null ||
          (Array.isArray(item.instanceIds) && item.instanceIds.includes(id))
        ) {
          selections.set(id, [...(selections.get(id) ?? []), item.id]);
        }
      }
    }
  }
  if (byInstance && typeof byInstance === 'object' && !Array.isArray(byInstance)) {
    const available = new Set(channels.map((channel) => channel.id));
    for (const [id, ids] of Object.entries(byInstance)) {
      if (!Array.isArray(ids)) continue;
      const selected = [...new Set(ids.filter((value) => available.has(value)))];
      if (selected.length) selections.set(id, selected);
    }
  }
  return {
    enabled: saved.enabled === true,
    delivery: loadDelivery(saved.delivery),
    channels,
    channelIdsByInstance: Object.fromEntries(selections),
  };
}
