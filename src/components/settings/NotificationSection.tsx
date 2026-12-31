import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Bell, Plus, Send } from 'lucide-react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { SwitchButton, SwitchField, TextInput } from '@/components/FormControls';
import { SelectDropdown } from '@/components/ui/SelectDropdown';
import { sendNotification } from '@/services/notificationService';
import { useAppStore } from '@/stores/appStore';
import { generateId } from '@/stores/helpers';
import {
  createNotificationChannel,
  defaultNotificationFields,
  notificationFields,
  type NotificationChannel,
  type NotificationProvider,
} from '@/types/notification';
import { channelError } from '@/utils/notificationRequest';
import { buildPushMessage } from '@/utils/notificationMessage';
import { channelLabel, removeChannel } from '@/utils/notificationSettings';
import { isTauri } from '@/utils/paths';
import { NotificationDelivery } from './NotificationDelivery';

function TestChannelButton({ channel }: { channel: NotificationChannel }) {
  const { t } = useTranslation();
  const [testing, setTesting] = useState(false);
  const test = async () => {
    setTesting(true);
    const { projectInterface, notificationSettings } = useAppStore.getState();
    const message = buildPushMessage(
      { event: 'test', instanceId: 'test' },
      [{ id: 'test', name: t('notifications.test') }],
      projectInterface?.name,
      null,
      t,
      notificationSettings.delivery,
    );
    const success = message && (await sendNotification(channel, message));
    setTesting(false);
    if (success) toast.success(t('notifications.testSuccess'));
    else toast.error(t('notifications.testFailure'));
  };

  return (
    <button
      disabled={!!channelError(channel) || testing}
      onClick={test}
      className="inline-flex items-center gap-1 text-accent hover:underline disabled:opacity-50"
    >
      <Send className="w-3.5 h-3.5" />
      {testing ? t('common.loading') : t('notifications.test')}
    </button>
  );
}

function ChannelEditor({
  initial,
  onSave,
  onCancel,
}: {
  initial: NotificationChannel;
  onSave: (channel: NotificationChannel) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(initial);
  const error = channelError(draft);
  const providers = Object.keys(notificationFields) as NotificationProvider[];

  return (
    <div className="space-y-3 p-3 bg-bg-tertiary rounded-lg">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1 text-xs text-text-secondary">
          <span>{t('notifications.provider')}</span>
          <SelectDropdown
            aria-label={t('notifications.provider')}
            size="sm"
            value={draft.provider}
            options={providers.map((value) => ({
              value,
              label: t(`notifications.providers.${value}`),
            }))}
            onChange={(provider) => {
              if (provider === draft.provider) return;
              setDraft({ ...draft, provider, fields: defaultNotificationFields(provider) });
            }}
            className="w-full"
          />
        </div>
        <label className="block space-y-1 text-xs text-text-secondary">
          <span>{t('notifications.name')}</span>
          <TextInput
            value={draft.name}
            placeholder={t(`notifications.providers.${draft.provider}`)}
            onChange={(name) => setDraft({ ...draft, name })}
            className="w-full"
          />
        </label>
      </div>
      {notificationFields[draft.provider].map((field) => {
        const value = draft.fields[field] ?? '';
        const update = (next: string) =>
          setDraft({ ...draft, fields: { ...draft.fields, [field]: next } });
        return (
          <label key={field} className="block space-y-1 text-xs text-text-secondary">
            <span>{t(`notifications.fields.${field}`)}</span>
            {field === 'body' ? (
              <>
                <textarea
                  value={value}
                  spellCheck={false}
                  rows={3}
                  placeholder={t('notifications.webhookPlaceholder')}
                  onChange={(e) => update(e.target.value)}
                  className="w-full bg-bg-secondary border border-border rounded-md px-3 py-2 font-mono text-text-primary focus:outline-none focus:border-accent"
                />
                <span className="block text-text-muted">{t('notifications.templateHint')}</span>
              </>
            ) : (
              <TextInput
                value={value}
                type={field === 'server' || field === 'chatId' ? 'text' : 'password'}
                onChange={update}
                className="w-full"
              />
            )}
          </label>
        );
      })}
      {error && <p className="text-xs text-warning">{t(error)}</p>}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <div className="mr-auto">
          <TestChannelButton channel={draft} />
        </div>
        <button
          onClick={onCancel}
          className="px-3 py-1.5 text-text-secondary hover:text-text-primary"
        >
          {t('common.cancel')}
        </button>
        <button
          disabled={!!error}
          onClick={() => onSave({ ...draft, name: draft.name.trim() })}
          className="px-3 py-1.5 accent-action rounded-md disabled:opacity-50"
        >
          {t('common.save')}
        </button>
      </div>
    </div>
  );
}

export function NotificationSection() {
  const { t } = useTranslation();
  const settings = useAppStore((s) => s.notificationSettings);
  const update = useAppStore((s) => s.setNotificationSettings);
  const [editing, setEditing] = useState<NotificationChannel | null>(null);
  const [deleting, setDeleting] = useState<NotificationChannel | null>(null);
  const { channels } = settings;

  function save(channel: NotificationChannel) {
    const exists = channels.some((c) => c.id === channel.id);
    update({
      ...settings,
      channels: exists
        ? channels.map((c) => (c.id === channel.id ? channel : c))
        : [...channels, channel],
    });
    setEditing(null);
  }

  return (
    <section id="section-notifications" className="space-y-4 scroll-mt-4">
      <h2 className="text-sm font-semibold text-text-primary uppercase tracking-wider flex items-center gap-2">
        <Bell className="w-4 h-4" />
        {t('notifications.title')}
      </h2>
      {!isTauri() ? (
        <p className="text-sm text-text-muted">{t('notifications.desktop')}</p>
      ) : (
        <div className="bg-bg-secondary rounded-xl p-4 border border-border space-y-4">
          <SwitchField
            label={t('notifications.enable')}
            hint={t('notifications.hint')}
            value={settings.enabled}
            onChange={(enabled) => update({ ...settings, enabled })}
          />
          <h3 className="border-t border-border pt-3 text-xs font-medium text-text-primary">
            {t('notifications.channels')}
          </h3>
          {editing ? (
            <ChannelEditor initial={editing} onSave={save} onCancel={() => setEditing(null)} />
          ) : (
            <>
              {channels.map((channel) => {
                const label = channelLabel(channel, channels, t);
                return (
                  <div key={channel.id} className="flex flex-wrap items-center gap-3 text-xs">
                    <div className="flex-1 min-w-24">
                      <p className="font-medium text-text-primary truncate">{label}</p>
                      {channel.name && (
                        <p className="text-text-muted">
                          {t(`notifications.providers.${channel.provider}`)}
                        </p>
                      )}
                    </div>
                    <TestChannelButton channel={channel} />
                    <button
                      onClick={() => setEditing(channel)}
                      className="text-accent hover:underline"
                    >
                      {t('common.edit')}
                    </button>
                    <button
                      onClick={() => setDeleting(channel)}
                      className="text-error hover:underline"
                    >
                      {t('common.delete')}
                    </button>
                    <SwitchButton
                      label={label}
                      value={channel.enabled}
                      onChange={(enabled) => save({ ...channel, enabled })}
                    />
                  </div>
                );
              })}
              <button
                className="inline-flex items-center gap-1 text-xs text-accent hover:underline"
                onClick={() => setEditing(createNotificationChannel(generateId(), 'webhook'))}
              >
                <Plus className="w-4 h-4" />
                {t('notifications.add')}
              </button>
            </>
          )}
          <p className="text-[10px] text-text-muted">{t('notifications.storage')}</p>
          <NotificationDelivery
            value={settings.delivery}
            onChange={(delivery) => update({ ...settings, delivery })}
          />
          <ConfirmDialog
            open={!!deleting}
            title={t('notifications.delete')}
            message={deleting ? channelLabel(deleting, channels, t) : ''}
            confirmText={t('common.delete')}
            cancelText={t('common.cancel')}
            destructive
            onConfirm={() => {
              if (deleting) update(removeChannel(settings, deleting.id));
              setDeleting(null);
            }}
            onCancel={() => setDeleting(null)}
          />
        </div>
      )}
    </section>
  );
}
