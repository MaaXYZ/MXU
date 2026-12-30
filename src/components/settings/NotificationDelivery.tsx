import { useTranslation } from 'react-i18next';
import { ChoiceButton, NumberField, SwitchField, TextInput } from '@/components/FormControls';
import { useAppStore } from '@/stores/appStore';
import {
  defaultDelivery,
  deliveryBounds,
  notificationLogLabels,
  type DeliverySettings,
} from '@/types/notification';
import { notificationProjectName } from '@/utils/notificationMessage';
import { toggleSelection } from '@/utils/notificationSettings';

export function NotificationDelivery({
  value,
  onChange,
}: {
  value: DeliverySettings;
  onChange: (delivery: DeliverySettings) => void;
}) {
  const { t } = useTranslation();
  const project = useAppStore((s) => notificationProjectName(s.projectInterface?.name));
  const update = (patch: Partial<DeliverySettings>) => onChange({ ...value, ...patch });
  const number = (key: keyof typeof deliveryBounds) => (
    <NumberField
      label={t(`notifications.${key}`)}
      value={value[key]}
      {...deliveryBounds[key]}
      onChange={(next) => update({ [key]: Math.trunc(next) })}
    />
  );
  const toggle = (key: 'customTitle' | 'customContent' | 'filterLogs', hint?: string) => (
    <SwitchField
      label={t(`notifications.${key}`)}
      hint={hint}
      value={value[key]}
      onChange={(next) => update({ [key]: next })}
    />
  );
  const textarea = (key: 'content' | 'excludeKeywords') => (
    <textarea
      value={value[key]}
      aria-label={t(
        key === 'content' ? 'notifications.customContent' : 'notifications.excludeKeywords',
      )}
      rows={key === 'content' ? 4 : 2}
      placeholder={t(`notifications.${key}Placeholder`)}
      onChange={(e) => update({ [key]: e.target.value })}
      className="block w-full bg-bg-primary border border-border rounded-md px-3 py-2 text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent"
    />
  );

  return (
    <>
      <div className="border-t border-border pt-3 space-y-3">
        <div>
          <h3 className="text-xs font-medium text-text-primary">{t('notifications.runLogs')}</h3>
          <p className="mt-1 text-[10px] text-text-muted">{t('notifications.positionHint')}</p>
        </div>
        <div className="grid gap-2 sm:grid-cols-2 items-end">
          {number('logLimit')}
          {number('logMinutes')}
        </div>
        {toggle('filterLogs')}
        {value.filterLogs && (
          <>
            <div
              className="option-choice-grid"
              role="group"
              aria-label={t('notifications.filterLogs')}
            >
              {defaultDelivery.logTypes.map((type) => (
                <ChoiceButton
                  key={type}
                  label={t(notificationLogLabels[type])}
                  checked={value.logTypes.includes(type)}
                  onClick={() => update({ logTypes: toggleSelection(value.logTypes, type) })}
                />
              ))}
            </div>
            <label className="block space-y-1 text-xs text-text-secondary">
              <span>{t('notifications.excludeKeywords')}</span>
              {textarea('excludeKeywords')}
            </label>
          </>
        )}
      </div>
      <div className="border-t border-border pt-3 space-y-3">
        {toggle(
          'customTitle',
          value.customTitle ? undefined : t('notifications.defaultTitle', { project }),
        )}
        {value.customTitle && (
          <label className="block text-xs">
            <span className="sr-only">{t('notifications.customTitle')}</span>
            <TextInput
              value={value.title}
              placeholder={t('notifications.titlePlaceholder')}
              onChange={(title) => update({ title })}
              className="w-full"
            />
          </label>
        )}
        {toggle('customContent')}
        {value.customContent && textarea('content')}
        {(value.customTitle || value.customContent) && (
          <p className="text-xs leading-relaxed text-text-muted break-words">
            {t('notifications.variables')}
          </p>
        )}
      </div>
    </>
  );
}
