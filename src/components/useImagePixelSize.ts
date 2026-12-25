import { useEffect, useState } from 'react';

export interface ImagePixelSize {
  width: number;
  height: number;
}

// Decoded once per picture: the Properties panel asks again each time the image is selected.
const decoded = new Map<string, ImagePixelSize | null>();
const DECODED_MAX = 32;

/** The pixel size of an image underlay (null while it decodes, or when it cannot be decoded). */
export function useImagePixelSize(dataUrl: string | null | undefined): ImagePixelSize | null {
  const [size, setSize] = useState<ImagePixelSize | null>(() => (dataUrl ? decoded.get(dataUrl) ?? null : null));
  useEffect(() => {
    if (!dataUrl || typeof Image === 'undefined') {
      setSize(null);
      return undefined;
    }
    if (decoded.has(dataUrl)) {
      setSize(decoded.get(dataUrl) ?? null);
      return undefined;
    }
    setSize(null);
    let cancelled = false;
    const img = new Image();
    const remember = (value: ImagePixelSize | null) => {
      decoded.set(dataUrl, value);
      while (decoded.size > DECODED_MAX) {
        const oldest = decoded.keys().next().value;
        if (oldest === undefined) break;
        decoded.delete(oldest);
      }
      if (!cancelled) setSize(value);
    };
    img.onload = () => remember(img.naturalWidth > 0 && img.naturalHeight > 0 ? { width: img.naturalWidth, height: img.naturalHeight } : null);
    img.onerror = () => remember(null);
    img.src = dataUrl;
    return () => {
      cancelled = true;
    };
  }, [dataUrl]);
  return size;
}
