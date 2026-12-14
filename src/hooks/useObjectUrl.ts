import { useEffect, useState } from 'react';

/** 把 Blob 暴露为 object URL，并在替换或卸载时撤销，因为逐帧换 data URL 会让 Chromium 留住每一帧。 */
export function useObjectUrl(blob: Blob | null): string | null {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!blob) {
      setUrl(null);
      return;
    }
    const objectUrl = URL.createObjectURL(blob);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [blob]);

  return url;
}
