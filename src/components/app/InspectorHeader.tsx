import type { ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

interface InspectorHeaderProps {
  title: ReactNode;
  actions?: ReactNode;
  label: string;
  controls: string;
  expanded: boolean;
  onToggle?: () => void;
}

export function InspectorHeader({
  title,
  actions,
  label,
  controls,
  expanded,
  onToggle,
}: InspectorHeaderProps) {
  return (
    <div className="inspector-header">
      {onToggle && (
        <button
          type="button"
          className="inspector-disclosure"
          aria-label={label}
          aria-expanded={expanded}
          aria-controls={controls}
          onClick={onToggle}
        >
          <ChevronDown aria-hidden="true" className={expanded ? 'rotate-180' : ''} />
        </button>
      )}
      <div className="inspector-title">{title}</div>
      {actions && <div className="inspector-actions">{actions}</div>}
    </div>
  );
}
