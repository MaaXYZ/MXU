import clsx from 'clsx';
import type { LogType } from '@/stores/types';

export function formatLogTime(date: Date, locale?: string) {
  return date.toLocaleTimeString(locale || undefined, {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function getLogColor(type: LogType) {
  switch (type) {
    case 'success':
      return 'text-success'; // 跟随主题强调色
    case 'warning':
      return 'text-warning';
    case 'error':
      return 'text-error';
    case 'agent':
      return 'text-text-muted';
    case 'focus':
      return 'text-accent'; // 跟随主题强调色
    case 'info':
      return 'text-info'; // 跟随主题强调色
    default:
      return 'text-text-secondary';
  }
}

interface LogLineProps {
  type: LogType;
  timestamp: Date;
  message: string;
  /** 富文本内容（focus 消息支持 Markdown/HTML） */
  html?: string;
  locale?: string;
}

/** 运行日志中的一行，运行日志面板和历史记录共用 */
export function LogLine({ type, timestamp, message, html, locale }: LogLineProps) {
  return (
    <div
      data-log-type={type}
      className={clsx('py-1.5 px-2 rounded-md flex items-start gap-3', getLogColor(type))}
    >
      <span className="text-text-secondary w-[64px] flex-shrink-0 tabular-nums text-[11px] leading-4">
        {formatLogTime(timestamp, locale)}
      </span>
      {html ? (
        <span
          className="min-w-0 flex-1 break-words leading-4 focus-content"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      ) : (
        <span className="min-w-0 flex-1 break-words whitespace-pre-wrap leading-4">{message}</span>
      )}
    </div>
  );
}

export function LogDivider() {
  return <div className="mx-4 my-1 h-px bg-border/50" aria-hidden="true" />;
}
