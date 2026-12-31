import {
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { ChevronDown } from 'lucide-react';
import clsx from 'clsx';
import { useDropdownPosition } from '../ui/useDropdownPosition';

type Field = 'device' | 'resource';

interface ConnectionPickerProps {
  field: Field;
  open: boolean;
  setOpen: (field: Field | null) => void;
  disabled: boolean;
  warning?: string;
  trigger: ReactNode;
  children: ReactNode;
}

// 连接项会发起搜索、连接或加载资源，Linux 还可同时选择两种目标。保留各项的按钮行为。
export function ConnectionPicker({
  field,
  open,
  setOpen,
  disabled,
  warning,
  trigger,
  children,
}: ConnectionPickerProps) {
  const id = useId();
  const { t } = useTranslation();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(null), [setOpen]);
  const position = useDropdownPosition({
    open,
    triggerRef,
    menuRef,
    onClose: close,
    minWidth: 240,
  });

  useLayoutEffect(() => {
    if (!position || !open) return;
    const menu = menuRef.current;
    if (!menu || menu.contains(document.activeElement)) return;
    const current = menu.querySelector<HTMLButtonElement>('button[aria-current="true"]:enabled');
    current?.scrollIntoView({ block: 'nearest' });
    // 扫描结束时让方向键和 Escape 可用，但不要抢走其他控件的焦点。
    if (document.activeElement === triggerRef.current) {
      (current ?? menu.querySelector<HTMLButtonElement>('button:enabled'))?.focus();
    } else if (document.activeElement === document.body) {
      triggerRef.current?.focus({ preventScroll: true });
    }
  }, [open, position]);

  const handleKeyDown = (event: KeyboardEvent) => {
    const { key } = event;
    if (!open) {
      if (key !== 'ArrowDown' && key !== 'ArrowUp') return;
      setOpen(field);
    } else if (key === 'Tab' || key === 'Escape') {
      close();
      triggerRef.current?.focus({ preventScroll: true });
      if (key === 'Tab') return;
    } else {
      const items = menuRef.current?.querySelectorAll<HTMLButtonElement>(':scope > button:enabled');
      if (!items?.length) return;
      const index = Array.from(items).findIndex((item) => item === event.target);
      const last = items.length - 1;
      if (key === 'ArrowDown') items[Math.min(last, index + 1)].focus();
      else if (key === 'ArrowUp') items[index < 0 ? last : Math.max(0, index - 1)].focus();
      else if (key === 'Home') items[0].focus();
      else if (key === 'End') items[last].focus();
      else return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div className="min-w-0 flex-1" onKeyDown={handleKeyDown}>
      <button
        ref={triggerRef}
        type="button"
        id={id}
        data-inspector-field={field}
        aria-expanded={open}
        aria-controls={open ? `${id}-choices` : undefined}
        disabled={disabled}
        title={warning}
        onClick={() => setOpen(open ? null : field)}
        className={clsx(
          'w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border bg-bg-tertiary text-sm transition-colors',
          warning ? 'border-warning/50' : 'border-border',
          open && 'ring-2 ring-accent/50',
          disabled ? 'opacity-60 cursor-not-allowed' : 'hover:bg-bg-hover cursor-pointer',
        )}
      >
        <span className="sr-only">
          {t(field === 'device' ? 'workspace.device' : 'resource.title')}
        </span>
        {trigger}
        <ChevronDown
          className={clsx(
            'size-4 shrink-0 text-text-muted transition-transform',
            open && 'rotate-180',
          )}
        />
      </button>
      {open &&
        position &&
        createPortal(
          <div
            id={`${id}-choices`}
            role="group"
            aria-labelledby={id}
            ref={menuRef}
            className="mxu-overlay-surface fixed z-[9999] overflow-y-auto overscroll-contain rounded-lg border border-border bg-bg-primary shadow-lg"
            style={position}
          >
            {children}
          </div>,
          document.body,
        )}
    </div>
  );
}
