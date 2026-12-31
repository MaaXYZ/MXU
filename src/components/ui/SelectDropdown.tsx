import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Check, ChevronDown } from 'lucide-react';
import clsx from 'clsx';
import { useDropdownPosition } from './useDropdownPosition';

interface SelectOption<T extends string> {
  value: T;
  label: string;
  lang?: string;
  icon?: ReactNode;
}

interface SelectDropdownProps<T extends string> {
  id?: string;
  'aria-label'?: string;
  value: T;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  className?: string;
  disabled?: boolean;
  size?: 'default' | 'sm' | 'compact';
  minMenuWidth?: number;
  searchable?: boolean;
}

function OptionLabel({ option, wrap }: { option: SelectOption<string>; wrap?: boolean }) {
  const label = (
    <span className={wrap ? '[overflow-wrap:anywhere]' : 'truncate'} lang={option.lang}>
      {option.label}
    </span>
  );
  return option.icon ? (
    <span className="flex min-w-0 items-center gap-1.5">
      {option.icon}
      {label}
    </span>
  ) : (
    label
  );
}

export function SelectDropdown<T extends string>({
  id,
  'aria-label': ariaLabel,
  value,
  options,
  onChange,
  className,
  disabled,
  size = 'default',
  minMenuWidth = 160,
  searchable = false,
}: SelectDropdownProps<T>) {
  const { t } = useTranslation();
  const generatedId = useId();
  const triggerId = id ?? generatedId;
  const listboxId = `${triggerId}-options`;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLDivElement>(null);
  const selected = options.find((option) => option.value === value);
  const isDisabled = disabled || options.length === 0;

  // 按值跟踪高亮项，避免配置同步后因顺序变化选错。搜索词变化时从首个结果开始。
  // 普通菜单没有 query，搜索框未输入时则是空字符串。
  const [menu, setMenu] = useState<{ query?: string; activeValue?: T } | null>(null);
  const query = menu?.query?.trim().toLowerCase();
  const filtered = query
    ? options.filter(
        (option) =>
          option.label.toLowerCase().includes(query) || option.value.toLowerCase().includes(query),
      )
    : options;
  const activeIndex =
    menu?.activeValue === undefined
      ? 0
      : filtered.findIndex((option) => option.value === menu.activeValue);
  const active = filtered[activeIndex];
  const searchOpen = menu?.query !== undefined;
  const open = menu !== null && !isDisabled && activeIndex >= 0 && searchOpen === searchable;
  const close = useCallback(() => setMenu(null), []);
  const closeAndFocus = useCallback(() => {
    close();
    triggerRef.current?.focus({ preventScroll: true });
  }, [close]);
  const position = useDropdownPosition({
    open,
    triggerRef,
    menuRef,
    onClose: close,
    minWidth: minMenuWidth,
  });

  useEffect(() => {
    if (menu && !open) closeAndFocus();
  }, [open, menu, closeAndFocus]);

  useEffect(() => {
    if (position) activeRef.current?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, position, query]);

  const select = (next: T) => {
    onChange(next);
    closeAndFocus();
  };

  const expand = () => {
    triggerRef.current?.focus({ preventScroll: true });
    setMenu({
      query: searchable ? '' : undefined,
      activeValue: selected?.value ?? options[0]?.value,
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement | HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    const { key } = event;
    if (!open) {
      if (key !== 'ArrowDown' && key !== 'ArrowUp') return;
      expand();
    } else if (key === 'Tab') {
      // 搜索框位于 Portal 中，先回到触发器再按原页面顺序导航。
      closeAndFocus();
      return;
    } else if (key === 'Escape') {
      closeAndFocus();
    } else if (key === 'Enter' || (key === ' ' && !searchable)) {
      if (active) select(active.value);
    } else if (active) {
      const last = filtered.length - 1;
      let index: number;
      if (key === 'ArrowDown') index = Math.min(last, activeIndex + 1);
      else if (key === 'ArrowUp') index = Math.max(0, activeIndex - 1);
      else if (key === 'Home') index = 0;
      else if (key === 'End') index = last;
      else return;
      setMenu({ ...menu, activeValue: filtered[index].value });
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  const activeId = open && active ? `${listboxId}-${activeIndex}` : undefined;

  return (
    <div className={className}>
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={searchable ? undefined : activeId}
        disabled={isDisabled}
        onClick={open ? close : expand}
        onKeyDown={handleKeyDown}
        className={clsx(
          'w-full text-sm rounded-lg border flex items-center justify-between bg-bg-tertiary border-border text-text-primary transition-colors focus:outline-none focus:ring-2 focus:ring-accent/50',
          size === 'default' && 'px-3 py-2.5 gap-2',
          size === 'sm' && 'px-3 py-1.5 gap-2',
          size === 'compact' && 'px-2 py-1 gap-1',
          open && 'ring-2 ring-accent/50',
          isDisabled ? 'cursor-not-allowed opacity-60' : 'hover:bg-bg-hover',
        )}
      >
        {selected ? (
          <OptionLabel option={selected} />
        ) : (
          <span className="truncate text-text-muted">{t('option.select')}</span>
        )}
        <ChevronDown
          className={clsx(
            'w-4 h-4 text-text-muted shrink-0 transition-transform',
            open && 'rotate-180',
          )}
        />
      </button>
      {open &&
        position &&
        createPortal(
          <div
            ref={menuRef}
            className="mxu-overlay-surface fixed z-[9999] flex flex-col overflow-hidden rounded-lg border border-border bg-bg-primary shadow-lg"
            style={position}
          >
            {searchable && (
              <div className="shrink-0 p-2 border-b border-border">
                <input
                  autoFocus
                  type="text"
                  value={menu.query}
                  onChange={(event) => setMenu({ query: event.target.value })}
                  onKeyDown={handleKeyDown}
                  aria-label={t('optionEditor.searchPlaceholder')}
                  aria-controls={listboxId}
                  aria-activedescendant={activeId}
                  placeholder={t('optionEditor.searchPlaceholder')}
                  className="w-full px-2.5 py-1.5 text-sm rounded-md border bg-bg-secondary text-text-primary border-border focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent/20 placeholder:text-text-muted"
                />
              </div>
            )}
            <div
              id={listboxId}
              role="listbox"
              aria-labelledby={triggerId}
              className="overflow-y-auto overscroll-contain min-h-0"
              onMouseDown={(event) => event.preventDefault()}
            >
              {filtered.length === 0 && (
                <div className="px-3 py-2 text-sm text-text-muted text-center">
                  {t('optionEditor.noMatchingOptions')}
                </div>
              )}
              {filtered.map((option, index) => (
                <div
                  key={option.value}
                  ref={index === activeIndex ? activeRef : undefined}
                  id={`${listboxId}-${index}`}
                  role="option"
                  aria-selected={option === selected}
                  title={option.label}
                  onClick={() => select(option.value)}
                  onMouseMove={() => {
                    if (option !== active) setMenu({ ...menu, activeValue: option.value });
                  }}
                  className={clsx(
                    'w-full px-3 py-2 text-sm flex items-center gap-2 cursor-pointer transition-colors',
                    option === selected
                      ? 'bg-accent/10 text-accent font-medium'
                      : 'text-text-primary',
                    option === active && option !== selected && 'bg-bg-hover',
                  )}
                >
                  <Check className={clsx('w-4 h-4 shrink-0', option !== selected && 'invisible')} />
                  <OptionLabel option={option} wrap />
                </div>
              ))}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
