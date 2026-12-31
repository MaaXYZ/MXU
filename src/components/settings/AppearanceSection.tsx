import { type CSSProperties, useMemo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, ChevronRight, Globe, Palette, Image } from 'lucide-react';
import clsx from 'clsx';
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import { SortableContext, rectSortingStrategy } from '@dnd-kit/sortable';

import { getSupportedLanguages, type SupportedLanguage } from '@/i18n';
import { useAppStore } from '@/stores/appStore';
import { getAccentInfoList, type AccentColor, type CustomAccent } from '@/themes';
import { SortableAccentTile } from './SortableAccentTile';
import { isTauri } from '@/utils/windowUtils';
import { BuiltinSkinCompanion } from '@/components/skins/BuiltinSkinCompanion';
import { SelectDropdown } from '@/components/ui/SelectDropdown';
import { TriStateCheckbox } from '@/components/ui/TriStateCheckbox';
import deepseekThumbnail from '@/assets/skins/deepseek.png';
import naiwaThumbnail from '@/assets/skins/naiwa-idle.webp';
import gugugagaThumbnail from '@/assets/skins/gugugaga-idle.webp';
import deepseekLicense from '@/assets/skins/LICENSE.deepseek.txt?raw';
import '@/components/skins/choices.css';
import { BUILTIN_SKIN_IDS } from '@/skins/types';

const languageNames: Record<SupportedLanguage, string> = {
  'zh-CN': '简体中文',
  'zh-TW': '繁體中文',
  'en-US': 'English',
  'ja-JP': '日本語',
  'ko-KR': '한국어',
};

const SKIN_CHOICE_LABEL_KEYS = {
  default: 'settings.skinDefault',
  deepseek: 'settings.skinDeepseek',
  naiwa: 'settings.skinNaiwa',
  gugugaga: 'settings.skinGugugaga',
} as const;

const SKIN_THUMBNAILS = {
  deepseek: deepseekThumbnail,
  naiwa: naiwaThumbnail,
  gugugaga: gugugagaThumbnail,
} as const;

interface AppearanceSectionProps {
  onOpenCreateAccentModal: () => void;
  onOpenEditAccentModal: (accent: CustomAccent) => void;
  onDeleteAccent: (id: string) => void;
}

export function AppearanceSection({
  onOpenCreateAccentModal,
  onOpenEditAccentModal,
  onDeleteAccent,
}: AppearanceSectionProps) {
  const { t } = useTranslation();
  const {
    theme,
    setTheme,
    skinId,
    setSkinId,
    skinReducedMotion,
    setSkinReducedMotion,
    accentColor,
    setAccentColor,
    customAccents,
    reorderCustomAccents,
    language,
    setLanguage,
    backgroundImage,
    setBackgroundImage,
    backgroundOpacity,
    setBackgroundOpacity,
  } = useAppStore();

  // 获取强调色列表（包含自定义强调色）
  const accentColors = useMemo(
    () => getAccentInfoList(language, customAccents),
    [language, customAccents],
  );

  const customAccentIds = useMemo(() => customAccents.map((a) => a.id), [customAccents]);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const handleAccentDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      if (!over || active.id === over.id) return;
      const oldIndex = customAccentIds.indexOf(String(active.id));
      const newIndex = customAccentIds.indexOf(String(over.id));
      if (oldIndex === -1 || newIndex === -1) return;
      reorderCustomAccents(oldIndex, newIndex);
    },
    [customAccentIds, reorderCustomAccents],
  );

  return (
    <section id="section-appearance" className="space-y-4 scroll-mt-4">
      <h2 className="text-sm font-semibold text-text-primary uppercase tracking-wider flex items-center gap-2">
        <Palette className="w-4 h-4" />
        {t('settings.appearance')}
      </h2>

      <div className="divide-y divide-border rounded-xl border border-border bg-bg-secondary">
        <div className="appearance-row">
          <span>
            <Globe />
            <label htmlFor="settings-language">{t('settings.language')}</label>
          </span>
          <SelectDropdown
            id="settings-language"
            className="w-40 max-w-full"
            value={language}
            options={[
              { value: 'system', label: t('settings.languageSystem') },
              ...getSupportedLanguages().map((lang) => ({
                value: lang,
                label: languageNames[lang],
                lang,
              })),
            ]}
            onChange={setLanguage}
          />
        </div>
        <div className="appearance-row">
          <span id="theme-label">
            <Palette />
            {t('settings.theme')}
          </span>
          <div
            role="group"
            aria-labelledby="theme-label"
            className="inline-flex gap-0.5 rounded-lg bg-bg-tertiary p-0.5"
          >
            {(['system', 'light', 'dark'] as const).map((mode) => (
              <button
                key={mode}
                onClick={() => setTheme(mode)}
                aria-pressed={theme === mode}
                className={clsx(
                  'rounded-md px-2.5 py-1.5 text-sm transition-colors',
                  theme === mode
                    ? 'bg-bg-secondary text-text-primary font-semibold shadow-sm'
                    : 'text-text-secondary hover:bg-bg-hover',
                )}
              >
                {t(`settings.theme${mode.charAt(0).toUpperCase() + mode.slice(1)}`)}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 内置皮肤 */}
      <div className="bg-bg-secondary rounded-xl p-4 border border-border space-y-3">
        <div className="flex items-center gap-3">
          <Palette className="w-5 h-5 text-accent" aria-hidden="true" />
          <span id="settings-skin-label" className="font-medium text-text-primary">
            {t('settings.skin')}
          </span>
        </div>
        <p id="settings-skin-hint" className="text-sm text-text-secondary">
          {t('settings.skinHint')}
        </p>
        <div
          role="group"
          aria-labelledby="settings-skin-label"
          aria-describedby="settings-skin-hint"
          className="grid grid-cols-2 sm:grid-cols-4 gap-2"
        >
          {BUILTIN_SKIN_IDS.map((id) => (
            <button
              key={id}
              type="button"
              data-skin-choice={id}
              aria-pressed={skinId === id}
              onClick={() => setSkinId(id)}
              className={clsx(
                'flex min-w-0 flex-col items-center gap-2 rounded-lg border px-2 py-3 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
                skinId === id
                  ? 'border-accent bg-accent/10 text-text-primary'
                  : 'border-border bg-bg-tertiary text-text-secondary hover:bg-bg-hover',
              )}
            >
              <span className="skin-choice-preview" aria-hidden="true">
                <span className="skin-choice-preview__title">
                  <i />
                  <i />
                  <i />
                </span>
                <span className="skin-choice-preview__tabs">
                  {id === 'gugugaga' && <img src={SKIN_THUMBNAILS[id]} alt="" draggable={false} />}
                  <i />
                  <i />
                </span>
                <span className="skin-choice-preview__workspace">
                  <span className="skin-choice-preview__tasks">
                    <span className="skin-choice-preview__row" />
                    <span className="skin-choice-preview__row" />
                    <span className="skin-choice-preview__row" />
                    {(id === 'deepseek' || id === 'naiwa') && (
                      <img
                        className="skin-choice-preview__sticker"
                        src={SKIN_THUMBNAILS[id]}
                        alt=""
                        draggable={false}
                      />
                    )}
                    <span className="skin-choice-preview__toolbar">
                      <i />
                    </span>
                  </span>
                  <span className="skin-choice-preview__sidebar">
                    <i />
                    <i />
                    <i />
                  </span>
                </span>
              </span>
              <span className="text-center">{t(SKIN_CHOICE_LABEL_KEYS[id])}</span>
            </button>
          ))}
        </div>
        {skinId === 'deepseek' && (
          <details className="group text-xs text-text-secondary">
            <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-md px-1 py-1.5 hover:bg-bg-hover [&::-webkit-details-marker]:hidden">
              <ChevronRight className="size-4 transition-transform group-open:rotate-90" />
              {t('settings.skinAssetLicense')}
            </summary>
            <pre className="mt-2 whitespace-pre-wrap break-all rounded-lg bg-bg-tertiary p-3 font-sans">
              {deepseekLicense}
            </pre>
          </details>
        )}
        <div className="border-t border-border pt-3">
          <label className="flex cursor-pointer items-center gap-2 text-sm text-text-primary">
            <TriStateCheckbox
              state={skinReducedMotion ? 'on' : 'off'}
              onClick={() => setSkinReducedMotion(!skinReducedMotion)}
              aria-describedby="settings-skin-motion-hint"
            />
            {t('settings.skinReducedMotion')}
          </label>
          <p id="settings-skin-motion-hint" className="mt-1 text-xs text-text-muted">
            {t('settings.skinReducedMotionHint')}
          </p>
        </div>
        {skinId !== 'default' && (
          <div className="rounded-lg bg-bg-tertiary p-3">
            <p className="mb-2 text-xs font-medium text-text-secondary">
              {t('settings.skinPreview')}
            </p>
            <BuiltinSkinCompanion preview />
          </div>
        )}
      </div>

      {/* 强调色 */}
      <div className="bg-bg-secondary rounded-xl p-4 border border-border space-y-4">
        <div className="flex items-center gap-3 mb-3">
          <Palette className="w-5 h-5 text-accent" />
          <span className="font-medium text-text-primary">{t('settings.accentColor')}</span>
        </div>
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleAccentDragEnd}
        >
          <SortableContext items={customAccentIds} strategy={rectSortingStrategy}>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {accentColors.map((accent) => {
                const isSelected = accentColor === accent.name;
                if (accent.isCustom) {
                  const customAccent = customAccents.find((a) => a.name === accent.name);
                  if (!customAccent) return null;
                  return (
                    <SortableAccentTile
                      key={customAccent.id}
                      accent={accent}
                      customAccent={customAccent}
                      isSelected={isSelected}
                      onSelect={() => setAccentColor(accent.name as AccentColor)}
                      onEdit={() => onOpenEditAccentModal(customAccent)}
                      onDelete={() => onDeleteAccent(customAccent.id)}
                    />
                  );
                }

                return (
                  <button
                    key={accent.name}
                    aria-pressed={isSelected}
                    onClick={() => setAccentColor(accent.name as AccentColor)}
                    className={clsx(
                      'relative flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-colors bg-bg-tertiary border',
                      isSelected
                        ? 'ring-2 ring-accent ring-offset-2 ring-offset-bg-secondary border-transparent'
                        : 'border-border hover:bg-bg-hover',
                    )}
                  >
                    <span
                      className="grid place-items-center size-4 rounded-full shrink-0 border border-border-strong text-icon-on-accent"
                      style={{ backgroundColor: accent.color }}
                    >
                      {isSelected && <Check className="size-3" strokeWidth={3} />}
                    </span>
                    <span className="truncate text-text-secondary">{accent.label}</span>
                  </button>
                );
              })}

              {/* + 新增自定义强调色 */}
              <button
                type="button"
                onClick={onOpenCreateAccentModal}
                className="flex items-center justify-center px-3 py-2 rounded-lg text-sm font-medium bg-bg-tertiary border-2 border-dashed border-border hover:bg-bg-hover text-text-muted transition-colors"
                title={t('settings.addCustomAccent')}
              >
                <span className="text-sm">+</span>
              </button>
            </div>
          </SortableContext>
        </DndContext>
      </div>

      {/* 背景图片 */}
      <div className="bg-bg-secondary rounded-xl p-4 border border-border space-y-4">
        <div className="flex items-center gap-3 mb-3">
          <Image className="w-5 h-5 text-accent" />
          <span className="font-medium text-text-primary">{t('settings.backgroundImage')}</span>
        </div>
        <div className="space-y-3">
          <div className="flex gap-2">
            <button
              onClick={async () => {
                if (!isTauri()) return;
                try {
                  const { open } = await import('@tauri-apps/plugin-dialog');
                  const file = await open({
                    multiple: false,
                    filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
                  });
                  if (Array.isArray(file)) {
                    if (file[0]) setBackgroundImage(file[0]);
                  } else if (file) {
                    setBackgroundImage(file);
                  }
                } catch (err) {
                  console.error('Failed to select background image:', err);
                }
              }}
              disabled={!isTauri()}
              className="flex-1 px-4 py-2.5 rounded-lg text-sm font-medium bg-bg-tertiary text-text-secondary hover:bg-bg-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {t('settings.selectBackgroundImage')}
            </button>
            {backgroundImage && (
              <button
                onClick={() => setBackgroundImage(undefined)}
                className="px-4 py-2.5 rounded-lg text-sm font-medium bg-bg-tertiary text-text-secondary hover:bg-bg-hover transition-colors"
              >
                {t('settings.removeBackgroundImage')}
              </button>
            )}
          </div>
          {backgroundImage && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label
                  className="text-sm text-text-secondary"
                  htmlFor="settings-background-opacity"
                >
                  {t('settings.backgroundOpacity')}
                </label>
                <span className="text-sm text-text-primary font-medium tabular-nums">
                  {backgroundOpacity}%
                </span>
              </div>
              <input
                id="settings-background-opacity"
                type="range"
                min="0"
                max="100"
                value={backgroundOpacity}
                onChange={(e) => setBackgroundOpacity(Number(e.target.value))}
                aria-valuetext={`${backgroundOpacity}%`}
                className="opacity-slider"
                style={{ '--progress': `${backgroundOpacity}%` } as CSSProperties}
              />
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
