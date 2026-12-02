import { useEffect, useState } from 'react';

export type RGB = [number, number, number];

export const DEFAULT_AMBIENT_RGB: RGB = [76, 86, 102];

const MAX_CACHE_ENTRIES = 100;
const colorCache = new Map<string, RGB>();
const inflightRequests = new Map<string, Promise<RGB | null>>();

function cacheSet(url: string, rgb: RGB): void {
  if (colorCache.has(url)) {
    colorCache.delete(url);
  } else if (colorCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = colorCache.keys().next().value;
    if (oldestKey !== undefined) {
      colorCache.delete(oldestKey);
    }
  }
  colorCache.set(url, rgb);
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;

  if (max === min) {
    return [0, 0, l];
  }

  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) {
    h = (gn - bn) / d + (gn < bn ? 6 : 0);
  } else if (max === gn) {
    h = (bn - rn) / d + 2;
  } else {
    h = (rn - gn) / d + 4;
  }
  h /= 6;
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): RGB {
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const hue2rgb = (p: number, q: number, t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    Math.round(hue2rgb(p, q, h) * 255),
    Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return `#${clamp(r).toString(16).padStart(2, '0')}${clamp(g).toString(16).padStart(2, '0')}${clamp(b).toString(16).padStart(2, '0')}`;
}

function deriveFullPlayerPalette(rgb: RGB): { top: RGB; mid: RGB; bottom: RGB } {
  const [h, s, l] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
  const baseS = Math.min(0.46, Math.max(0.18, s * 0.82));
  const topL = Math.min(0.46, Math.max(0.32, l * 0.92 + 0.05));
  const midL = Math.max(0.24, topL - 0.07);
  const botL = Math.max(0.18, topL - 0.13);

  return {
    top: hslToRgb(h, Math.min(0.5, baseS * 1.05), topL),
    mid: hslToRgb((h + 0.015) % 1, baseS, midL),
    bottom: hslToRgb((h + 0.98) % 1, Math.max(0.15, baseS * 0.85), botL),
  };
}

/**
 * Derive a smooth, rich 3-stop full-bleed ambient gradient for the Li Auto
 * full-screen lyrics player, tuned so pure white lyrics always stay crisp
 * and readable without glare (similar to the golden-olive backdrop in ref_22).
 */
export function buildFullPlayerGradient(rgb: RGB): string {
  const { top, mid, bottom } = deriveFullPlayerPalette(rgb);
  const [r1, g1, b1] = top;
  const [r2, g2, b2] = mid;
  const [r3, g3, b3] = bottom;

  return `radial-gradient(1100px circle at 22% 14%, rgba(${r1}, ${g1}, ${b1}, 0.96), transparent 65%), linear-gradient(160deg, rgb(${r1}, ${g1}, ${b1}) 0%, rgb(${r2}, ${g2}, ${b2}) 54%, rgb(${r3}, ${g3}, ${b3}) 100%)`;
}

/**
 * Derive the hex color matching the synthesized top edge of the full-screen
 * player backdrop (base gradient + ~21% top-edge radial vignette) for Chrome's
 * `<meta name="theme-color">`.
 */
export function getPlayerTopThemeColor(rgb: RGB): string {
  const { top, mid } = deriveFullPlayerPalette(rgb);
  const vignetteFactor = 0.79;
  const r = (top[0] * 0.95 + mid[0] * 0.05) * vignetteFactor;
  const g = (top[1] * 0.95 + mid[1] * 0.05) * vignetteFactor;
  const b = (top[2] * 0.95 + mid[2] * 0.05) * vignetteFactor;
  return rgbToHex(r, g, b);
}

function sampleImageToRgb(img: HTMLImageElement): RGB {
  const size = 16;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return DEFAULT_AMBIENT_RGB;

  ctx.drawImage(img, 0, 0, size, size);
  const { data } = ctx.getImageData(0, 0, size, size);

  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let weightTotal = 0;

  let fallbackR = 0;
  let fallbackG = 0;
  let fallbackB = 0;
  let fallbackWeight = 0;

  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a < 180) continue;

    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];

    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);

    // Skip near-black and near-white extremes
    if (max < 28 || min > 232) continue;

    const [, s, l] = rgbToHsl(r, g, b);

    // Track muted pixels as secondary fallback
    const midWeight = 1 - Math.abs(l - 0.5) * 1.4;
    if (midWeight > 0.1) {
      fallbackR += r * midWeight;
      fallbackG += g * midWeight;
      fallbackB += b * midWeight;
      fallbackWeight += midWeight;
    }

    // Ignore near-gray pixels for primary ambient tint
    if (s < 0.14) continue;

    const weight = (0.35 + s * 1.65) * Math.max(0.2, 1 - Math.abs(l - 0.48) * 1.5);
    rSum += r * weight;
    gSum += g * weight;
    bSum += b * weight;
    weightTotal += weight;
  }

  let avgR: number;
  let avgG: number;
  let avgB: number;

  if (weightTotal > 0.01) {
    avgR = rSum / weightTotal;
    avgG = gSum / weightTotal;
    avgB = bSum / weightTotal;
  } else if (fallbackWeight > 0.01) {
    avgR = fallbackR / fallbackWeight;
    avgG = fallbackG / fallbackWeight;
    avgB = fallbackB / fallbackWeight;
  } else {
    return DEFAULT_AMBIENT_RGB;
  }

  // Refine into a calm, automotive-grade ambient hue
  const [h, s, l] = rgbToHsl(avgR, avgG, avgB);
  const refinedS = Math.min(0.62, Math.max(0.22, s));
  const refinedL = Math.min(0.48, Math.max(0.30, l));
  return hslToRgb(h, refinedS, refinedL);
}

/**
 * Lightweight album ambient color extractor using an offscreen 16x16 canvas.
 * Never throws; caches up to 100 entries in memory and falls back gracefully.
 */
export async function extractAmbientColor(imageUrl: string): Promise<RGB | null> {
  if (!imageUrl) return null;

  const cached = colorCache.get(imageUrl);
  if (cached) {
    cacheSet(imageUrl, cached);
    return cached;
  }

  const pending = inflightRequests.get(imageUrl);
  if (pending) return pending;

  const task = new Promise<RGB | null>((resolve) => {
    try {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.decoding = 'async';

      const finish = (rgb: RGB) => {
        cacheSet(imageUrl, rgb);
        resolve(rgb);
      };

      img.onload = () => {
        try {
          finish(sampleImageToRgb(img));
        } catch {
          finish(DEFAULT_AMBIENT_RGB);
        }
      };

      img.onerror = () => {
        resolve(DEFAULT_AMBIENT_RGB);
      };

      img.src = imageUrl;
    } catch {
      resolve(DEFAULT_AMBIENT_RGB);
    }
  }).finally(() => {
    inflightRequests.delete(imageUrl);
  });

  inflightRequests.set(imageUrl, task);
  return task;
}

/**
 * React hook returning a smooth ambient RGB color for the given album cover URL.
 */
export function useAmbientColor(imageUrl?: string): RGB {
  const [rgb, setRgb] = useState<RGB>(() =>
    imageUrl && colorCache.has(imageUrl)
      ? colorCache.get(imageUrl)!
      : DEFAULT_AMBIENT_RGB
  );

  useEffect(() => {
    if (!imageUrl) {
      setRgb(DEFAULT_AMBIENT_RGB);
      return;
    }
    let cancelled = false;
    void extractAmbientColor(imageUrl).then((res) => {
      if (!cancelled) {
        setRgb(res ?? DEFAULT_AMBIENT_RGB);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [imageUrl]);

  return rgb;
}
