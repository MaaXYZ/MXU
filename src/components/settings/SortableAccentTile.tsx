import { type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Pencil, Trash2 } from 'lucide-react';
import clsx from 'clsx';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';

import type { AccentInfo, CustomAccent } from '@/themes';

interface SortableAccentTileProps {
  accent: AccentInfo;
  customAccent: CustomAccent;
  isSelected: boolean;
  onSelect: () => void;
  onEdit: () => void;
  onDelete: () => void;
}

export function SortableAccentTile({
  accent,
  customAccent,
  isSelected,
  onSelect,
  onEdit,
  onDelete,
}: SortableAccentTileProps) {
  const { t } = useTranslation();
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: customAccent.id,
  });
  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.7 : 1,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={clsx(
        'relative group flex items-center rounded-lg text-sm font-medium transition-colors bg-bg-tertiary border',
        isSelected
          ? 'ring-2 ring-accent ring-offset-2 ring-offset-bg-secondary border-transparent'
          : 'border-border hover:bg-bg-hover',
        isDragging && 'cursor-grabbing',
      )}
    >
      <button
        ref={setActivatorNodeRef}
        type="button"
        onClick={onSelect}
        {...attributes}
        {...listeners}
        aria-pressed={isSelected}
        title={accent.label}
        className="flex w-full items-center gap-2 rounded-lg py-2 pl-3 pr-12"
      >
        <span
          className="grid place-items-center size-4 rounded-full shrink-0 border border-border-strong text-icon-on-accent"
          style={{ backgroundColor: accent.color }}
        >
          {isSelected && <Check className="size-3" strokeWidth={3} />}
        </span>
        <span className="truncate text-text-secondary">{accent.label}</span>
      </button>

      <div className="absolute right-1 top-1/2 -translate-y-1/2 flex items-center gap-1 row-action group-focus-within:opacity-100 transition-opacity">
        <button
          type="button"
          onClick={onEdit}
          className="p-1 rounded-md text-text-muted hover:text-text-secondary hover:bg-bg-hover"
          title={t('settings.editCustomAccent')}
        >
          <Pencil className="w-3 h-3" />
        </button>
        <button
          type="button"
          onClick={onDelete}
          className="p-1 rounded-md text-text-muted hover:text-error hover:bg-error/10"
          title={t('settings.deleteCustomAccent')}
        >
          <Trash2 className="w-3 h-3" />
        </button>
      </div>
    </div>
  );
}
