import { normalizeHex } from '../utils/color';

// The accent picker and the built-in palettes store opaque sRGB hex values.
function channels(hex: string) {
  const value = normalizeHex(hex) ?? '#000000';
  return [1, 3, 5].map((offset) => parseInt(value.slice(offset, offset + 2), 16));
}

function luminance(rgb: number[]) {
  const [r, g, b] = rgb.map((channel) => {
    const s = channel / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// Use white where possible, with a dark fallback for light fills.
// WCAG ratios understate white on saturated mid-tone fills (e.g. #008B45),
// so white is kept down to 3:1 instead of flipping to dark text.
export function textOnFill(fill: string) {
  const base = luminance(channels(fill)) + 0.05;
  if (1.05 / base >= 3) return '#ffffff';
  return base / (luminance(channels('#1b2532')) + 0.05) >= 4.5 ? '#1b2532' : '#000000';
}

// Keep the original hue where possible. Move towards the mode's foreground
// only when the original color would be illegible as small text.
export function readableTint(color: string, background: string, foreground: string) {
  const start = channels(color);
  const end = channels(foreground);
  const surface = luminance(channels(background)) + 0.05;
  for (let i = 0; i < 10; i++) {
    const rgb = start.map((v, j) => Math.round(v + ((end[j] - v) * i) / 10));
    const ink = luminance(rgb) + 0.05;
    if (Math.max(surface, ink) / Math.min(surface, ink) >= 4.5) {
      return '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');
    }
  }
  return foreground;
}
