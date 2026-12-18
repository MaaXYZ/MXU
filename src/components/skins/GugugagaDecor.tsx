import sit from '@/assets/skins/gugugaga-sit.webp';
import type { SkinDecorSlot } from '@/skins/types';

export function GugugagaDecor({ slot }: { slot: SkinDecorSlot }) {
  if (slot === 'logs') {
    return (
      <svg
        className="skin-decor--logs gugugaga-log-flake"
        viewBox="0 0 20 20"
        aria-hidden="true"
        focusable="false"
      >
        <path d="M10 2v16M3 6l14 8M3 14l14-8" />
        <path d="M8 3.5l2 1.5 2-1.5M8 16.5l2-1.5 2 1.5" />
      </svg>
    );
  }

  if (slot === 'screenshot') return null;

  return (
    <div className="skin-decor--tasks gugugaga-perch" aria-hidden="true">
      <img className="gugugaga-perch__art" src={sit} alt="" draggable={false} />
    </div>
  );
}
