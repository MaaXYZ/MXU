import { useCallback, useEffect, useId, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { HexColorPicker } from 'react-colorful';
import clsx from 'clsx';
import { normalizeHex } from '@/utils/color';
import { useDropdownPosition } from './ui/useDropdownPosition';

function clampChannel(value: number) {
  if (Number.isNaN(value)) return 0;
  return Math.max(0, Math.min(255, value));
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return { r: 0, g: 0, b: 0 };
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return { r, g, b };
}

function rgbToHex(r: number, g: number, b: number): string {
  const nr = clampChannel(r);
  const ng = clampChannel(g);
  const nb = clampChannel(b);
  return `#${nr.toString(16).padStart(2, '0')}${ng
    .toString(16)
    .padStart(2, '0')}${nb.toString(16).padStart(2, '0')}`.toUpperCase();
}

export function ColorPickerPopover({
  value,
  onChange,
  label,
  className,
}: {
  value: string;
  onChange: (next: string) => void;
  label?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const position = useDropdownPosition({
    open,
    triggerRef,
    menuRef,
    onClose: close,
    minWidth: 256,
    maxHeight: 340,
  });

  const color = useMemo(() => normalizeHex(value) ?? '#000000', [value]);

  const [rgbInput, setRgbInput] = useState(() => {
    const { r, g, b } = hexToRgb(color);
    return { r: String(r), g: String(g), b: String(b) };
  });

  // 面板关闭时输入框可能直接卸载，不让未完成的空值留到下次打开。
  useEffect(() => {
    const { r, g, b } = hexToRgb(color);
    setRgbInput({ r: String(r), g: String(g), b: String(b) });
  }, [color, open]);

  const handleRgbChange = (channel: 'r' | 'g' | 'b') => (e: ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;

    // allow empty string while typing
    if (raw === '') {
      setRgbInput((prev) => ({ ...prev, [channel]: '' }));
      return;
    }

    // only allow digits
    if (!/^\d+$/.test(raw)) return;

    const numeric = parseInt(raw, 10);
    if (Number.isNaN(numeric)) return;

    // keep input within 0-255
    const clamped = clampChannel(numeric);
    setRgbInput((prev) => ({ ...prev, [channel]: String(clamped) }));

    const current = hexToRgb(color);
    const merged = {
      ...current,
      [channel]: clamped,
    };
    const nextHex = rgbToHex(merged.r, merged.g, merged.b);
    onChange(nextHex);
  };

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div className={className}>
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-controls={open ? `color-popover-${id}` : undefined}
        onClick={() => setOpen((v) => !v)}
        className={clsx(
          'w-14 h-14 rounded-lg border-2 border-border overflow-hidden shadow-sm',
          'focus:outline-none focus:ring-2 focus:ring-accent/50 focus:border-accent/50',
        )}
        style={{ backgroundColor: color }}
        title={label}
      />

      {/* 取色器留在模态框的焦点范围内，按视口定位以避开滚动容器裁切。 */}
      {open && position && (
        <div
          ref={menuRef}
          id={`color-popover-${id}`}
          style={position}
          className="mxu-overlay-surface fixed z-50 overflow-y-auto overscroll-contain rounded-xl border border-border bg-bg-secondary shadow-2xl p-3"
        >
          {label && <div className="text-xs font-medium text-text-secondary mb-2">{label}</div>}
          <div className="space-y-3">
            <div className="rounded-lg overflow-hidden border border-border bg-bg-tertiary">
              <HexColorPicker
                style={{ width: '100%' }}
                color={color}
                onChange={(c: string) => {
                  const next = normalizeHex(c);
                  if (next) onChange(next);
                }}
              />
            </div>

            <div className="flex items-center gap-2">
              <div
                className="w-8 h-8 rounded-md border border-border-strong shadow-sm flex-shrink-0"
                style={{ backgroundColor: color }}
              />
              <div className="grid grid-cols-3 gap-1 min-w-0 flex-1">
                {(['r', 'g', 'b'] as const).map((channel) => (
                  <label
                    key={channel}
                    className="flex flex-col gap-1 text-xs font-medium text-text-secondary"
                  >
                    {channel.toUpperCase()}
                    <input
                      type="number"
                      inputMode="numeric"
                      min={0}
                      max={255}
                      value={rgbInput[channel]}
                      onChange={handleRgbChange(channel)}
                      onBlur={() => {
                        if (!rgbInput[channel]) {
                          setRgbInput((prev) => ({
                            ...prev,
                            [channel]: String(hexToRgb(color)[channel]),
                          }));
                        }
                      }}
                      className="no-spinner w-full px-1 py-1 text-center rounded-md bg-bg-tertiary border border-border font-mono text-text-primary focus:border-accent"
                    />
                  </label>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
