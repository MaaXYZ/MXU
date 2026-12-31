import { useTranslation } from 'react-i18next';
import { Check } from 'lucide-react';
import { useAppStore } from '@/stores/appStore';
import {
  channelLabel,
  matchingChannels,
  selectedChannelIds,
  toggleChannel,
} from '@/utils/notificationSettings';
import { isTauri } from '@/utils/paths';
import { ChoiceButton } from './FormControls';

export function PushChannelPicker({
  instanceId,
  disabled,
}: {
  instanceId: string;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const settings = useAppStore((state) => state.notificationSettings);
  const update = useAppStore((state) => state.setNotificationSettings);

  if (!isTauri())
    return <p className="mb-3 text-xs text-text-muted">{t('notifications.desktop')}</p>;
  const { channels, enabled } = settings;
  const selected = selectedChannelIds(settings, instanceId);
  const count = matchingChannels(settings, instanceId).length;
  return (
    <fieldset className="min-w-0 space-y-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-text-secondary">{t('notifications.selectChannels')}</span>
        <button
          type="button"
          className="text-accent hover:underline"
          onClick={() => {
            const state = useAppStore.getState();
            state.setSettingsTargetSection('notifications');
            state.setCurrentPage('settings');
          }}
        >
          {t('notifications.manage')}
        </button>
      </div>
      {channels.length > 0 && (
        <div
          className="option-choice-grid"
          role="group"
          aria-label={t('notifications.selectChannels')}
        >
          {channels.map((channel) => {
            const checked = selected.includes(channel.id);
            const name = channelLabel(channel, channels, t);
            return (
              <ChoiceButton
                key={channel.id}
                label={channel.enabled ? name : t('notifications.inactive', { name })}
                checked={checked}
                disabled={disabled || (!channel.enabled && !checked)}
                icon={checked && <Check className="w-3.5 h-3.5 shrink-0" />}
                onClick={() => update(toggleChannel(settings, instanceId, channel.id))}
              />
            );
          })}
        </div>
      )}
      <p className={count ? 'text-text-muted' : 'text-warning'}>
        {!enabled
          ? t('notifications.disabled')
          : !channels.length
            ? t('notifications.empty')
            : count
              ? t('notifications.matched', { count })
              : t('notifications.noMatch')}
      </p>
    </fieldset>
  );
}
