import { useLayoutEffect, useState, type RefObject } from 'react';

interface DropdownPositionOptions {
  open: boolean;
  triggerRef: RefObject<HTMLElement | null>;
  menuRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  minWidth: number;
  maxHeight?: number;
}

interface DropdownPosition {
  top?: number;
  bottom?: number;
  left: number;
  width: number;
  maxHeight: number;
}

const GAP = 4;
const MARGIN = 8;

/** Portal 菜单右对齐触发器，空间不足时翻转，并限制在视口内。 */
export function useDropdownPosition({
  open,
  triggerRef,
  menuRef,
  onClose,
  minWidth,
  maxHeight = 260,
}: DropdownPositionOptions) {
  const [position, setPosition] = useState<DropdownPosition | null>(null);

  useLayoutEffect(() => {
    const trigger = triggerRef.current;
    if (!open || !trigger) {
      setPosition(null);
      return;
    }

    let anchor: DOMRect;
    const updatePosition = () => {
      const rect = trigger.getBoundingClientRect();
      anchor = rect;
      const { innerWidth, innerHeight } = window;
      if (rect.bottom < 0 || rect.top > innerHeight) {
        onClose();
        return;
      }

      const width = Math.min(Math.max(rect.width, minWidth), innerWidth - 2 * MARGIN);
      const left = rect.right - width < MARGIN ? rect.left : rect.right - width;
      const below = innerHeight - rect.bottom - GAP - MARGIN;
      const above = rect.top - GAP - MARGIN;
      const flip = below < maxHeight && above > below;

      setPosition({
        ...(flip ? { bottom: innerHeight - rect.top + GAP } : { top: rect.bottom + GAP }),
        left: Math.max(MARGIN, Math.min(left, innerWidth - width - MARGIN)),
        width,
        maxHeight: Math.max(0, Math.min(maxHeight, flip ? above : below)),
      });
    };

    const handleOutside = (event: Event) => {
      const target = event.target;
      const menu = menuRef.current;
      if (menu && target instanceof Node && !trigger.contains(target) && !menu.contains(target)) {
        onClose();
      }
    };

    // 打开前发生的滚动也可能延后派发。仅在祖先滚动且触发器确实移位时收起。
    const handleScroll = (event: Event) => {
      if (!(event.target instanceof Node) || !event.target.contains(trigger)) return;
      const rect = trigger.getBoundingClientRect();
      if (rect.top !== anchor.top || rect.left !== anchor.left) onClose();
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', handleScroll, true);
    document.addEventListener('pointerdown', handleOutside);
    document.addEventListener('focusin', handleOutside);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', handleScroll, true);
      document.removeEventListener('pointerdown', handleOutside);
      document.removeEventListener('focusin', handleOutside);
    };
  }, [open, triggerRef, menuRef, onClose, minWidth, maxHeight]);

  return position;
}
