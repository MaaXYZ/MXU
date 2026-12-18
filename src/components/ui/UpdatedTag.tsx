import type { MouseEvent } from 'react';
import { RefreshCw } from 'lucide-react';
import clsx from 'clsx';

interface UpdatedTagProps {
  label: string;
  title?: string;
  /** 提供后渲染为可点击按钮，点击消除该提醒 */
  onDismiss?: () => void;
  className?: string;
}

/** 「已更新」标记：提示任务 / 选项的配置定义发生了变更 */
export function UpdatedTag({ label, title, onDismiss, className }: UpdatedTagProps) {
  const classes = clsx(
    'inline-flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-0.5',
    'text-[10px] font-medium leading-none border border-warning/40 bg-warning/10 text-warning',
    onDismiss && 'cursor-pointer transition-colors hover:bg-warning/20',
    className,
  );

  const content = (
    <>
      <RefreshCw className="h-2.5 w-2.5" aria-hidden="true" />
      <span>{label}</span>
    </>
  );

  if (!onDismiss) {
    return (
      <span title={title} className={classes}>
        {content}
      </span>
    );
  }

  return (
    <button
      type="button"
      title={title}
      aria-label={title ?? label}
      className={classes}
      onClick={(event: MouseEvent<HTMLButtonElement>) => {
        event.stopPropagation();
        onDismiss();
      }}
    >
      {content}
    </button>
  );
}
