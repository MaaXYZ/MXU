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

/** 缺失项补默认值，忽略未知字段及无效类型。 */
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
  const key = channelKey(projectName);
  const profileIds = profiles && new Set(profiles.map(({ id }) => id));
  return {
    enabled: settings.enabled,
    delivery: settings.delivery,
    channelIdsByInstance: Object.fromEntries(
      Object.entries(settings.channelIdsByInstance).filter(
        ([id, ids]) => ids.length && (!profileIds || profileIds.has(id)),
      ),
    ),
    channels: settings.channels.map(({ fields, ...channel }) => ({
      ...channel,
      credentials: encryptSecret(JSON.stringify(fields), key),
    })),
  };
}

function channelKey(projectName?: string) {
  return `MXU-NOTIFY-${projectName ?? ''}`;
}

// 损坏的渠道不影响其他有效渠道。
function loadChannel(
  { id, name, provider, enabled, credentials }: SavedNotificationSettings['channels'][number],
  key: string,
): NotificationChannel | null {
  if (
    typeof id !== 'string' ||
    !id ||
    typeof provider !== 'string' ||
    !Object.prototype.hasOwnProperty.call(notificationFields, provider)
  )
    return null;

  let fields: unknown;
  try {
    fields = JSON.parse(decryptSecret(credentials, key));
  } catch {
    return null;
  }
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return null;
  const allowed: readonly string[] = notificationFields[provider];
  for (const [field, value] of Object.entries(fields)) {
    if (
      !allowed.includes(field) ||
      typeof value !== 'string' ||
      value.length > MAX_NOTIFICATION_FIELD_LENGTH
    )
      return null;
  }
  return {
    id,
    name: typeof name === 'string' ? name : '',
    provider,
    enabled: enabled === true,
    fields: fields as NotificationChannel['fields'],
  };
}

export function loadNotificationSettings(
  saved?: SavedNotificationSettings,
  projectName?: string,
): NotificationSettings {
  if (!Array.isArray(saved?.channels)) return defaultNotificationSettings;
  const key = channelKey(projectName);
  const channels = new Map<string, NotificationChannel>();
  for (const item of saved.channels) {
    if (!item || channels.has(item.id)) continue;
    const channel = loadChannel(item, key);
    if (channel) channels.set(channel.id, channel);
  }

  const selections = new Map<string, string[]>();
  const byInstance = saved.channelIdsByInstance;
  if (byInstance && typeof byInstance === 'object' && !Array.isArray(byInstance)) {
    for (const [id, ids] of Object.entries(byInstance)) {
      if (!Array.isArray(ids)) continue;
      const selected = [...new Set(ids.filter((value) => channels.has(value)))];
      if (selected.length) selections.set(id, selected);
    }
  }
  return {
    enabled: saved.enabled === true,
    delivery: loadDelivery(saved.delivery),
    channels: [...channels.values()],
    channelIdsByInstance: Object.fromEntries(selections),
  };
}
