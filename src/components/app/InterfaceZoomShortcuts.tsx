import { useInterfaceZoomShortcuts } from '@/hooks/useInterfaceZoomShortcuts';
import { InterfaceZoomIndicator } from '@/components/ui/InterfaceZoomIndicator';

export function InterfaceZoomShortcuts() {
  const { indicatorPercent } = useInterfaceZoomShortcuts();
  return <InterfaceZoomIndicator percent={indicatorPercent} />;
}
