export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  // Choose the next unit when one-decimal rounding would reach 1024.
  if (bytes < 1024 * (1024 - 0.05)) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * (1024 - 0.05)) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
