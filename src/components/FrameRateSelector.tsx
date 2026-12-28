import { useTranslation } from 'react-i18next';
import { Camera } from 'lucide-react';
import clsx from 'clsx';
import { useAppStore } from '@/stores/appStore';
import type { ScreenshotFrameRate } from '@/types/config';
import { SelectDropdown } from './ui/SelectDropdown';

interface FrameRateSelectorProps {
  /** 紧凑模式：用于中控台工具栏 */
  compact?: boolean;
  /** 额外的 className */
  className?: string;
}

// 帧率选项配置
const FRAME_RATE_OPTIONS: { value: ScreenshotFrameRate; labelKey: string }[] = [
  { value: 'unlimited', labelKey: 'screenshot.frameRate.unlimited' },
  { value: '5', labelKey: 'screenshot.frameRate.fps5' },
  { value: '1', labelKey: 'screenshot.frameRate.fps1' },
  { value: '0.2', labelKey: 'screenshot.frameRate.every5s' },
  { value: '0.033', labelKey: 'screenshot.frameRate.every30s' },
];

/** 根据帧率设置计算帧间隔（毫秒） */
export function getFrameInterval(frameRate: ScreenshotFrameRate): number {
  switch (frameRate) {
    case 'unlimited':
      return 0; // 尽可能快
    case '5':
      return 200; // 每秒 5 帧
    case '1':
      return 1000; // 每秒 1 帧
    case '0.2':
      return 5000; // 5 秒一帧
    case '0.033':
      return 30000; // 30 秒一帧
    default:
      return 200;
  }
}

export function FrameRateSelector({ compact = false, className }: FrameRateSelectorProps) {
  const { t } = useTranslation();
  const screenshotFrameRate = useAppStore((state) => state.screenshotFrameRate);
  const setScreenshotFrameRate = useAppStore((state) => state.setScreenshotFrameRate);
  const title = t('screenshot.frameRate.title');
  const dropdown = (
    <SelectDropdown
      aria-label={title}
      size={compact ? 'compact' : 'sm'}
      className={compact ? 'w-28 min-w-0' : 'w-40 max-w-full'}
      value={screenshotFrameRate}
      options={FRAME_RATE_OPTIONS.map(({ value, labelKey }) => ({ value, label: t(labelKey) }))}
      onChange={setScreenshotFrameRate}
    />
  );

  if (compact) {
    return (
      <div className={clsx('flex min-w-0 items-center gap-2', className)}>
        <Camera className="w-4 h-4 shrink-0 text-text-secondary" />
        {dropdown}
      </div>
    );
  }

  return (
    <div
      className={clsx(
        'flex flex-wrap items-center justify-between gap-3 bg-bg-secondary rounded-xl p-4 border border-border',
        className,
      )}
    >
      <div className="flex min-w-0 grow basis-56 items-center gap-3">
        <Camera className="w-5 h-5 shrink-0 text-accent" />
        <div>
          <span className="font-medium text-text-primary">{title}</span>
          <p className="text-xs text-text-muted mt-0.5">{t('screenshot.frameRate.hint')}</p>
        </div>
      </div>
      {dropdown}
    </div>
  );
}
