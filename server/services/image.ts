import crypto from 'node:crypto';
import type { Context } from 'hono';
import { config } from '../config.js';
import { proxiedFetch } from './http.js';

const ALLOWED_EXACT_HOSTS = new Set([
  'i.ytimg.com',
  'music.youtube.com',
  'p1.music.126.net',
  'p2.music.126.net',
]);

const ALLOWED_SUFFIX_HOSTS = [
  'googleusercontent.com',
  'ggpht.com',
  'ytimg.com',
  'gstatic.com',
  'youtube.com',
];

function isHostAllowed(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (ALLOWED_EXACT_HOSTS.has(lower)) return true;
  for (const suffix of ALLOWED_SUFFIX_HOSTS) {
    if (lower === suffix || lower.endsWith(`.${suffix}`)) {
      return true;
    }
  }
  return false;
}

function normalizeImageUrl(rawUrl: string): string {
  let url = rawUrl.trim();
  if (url.startsWith('//')) {
    url = `https:${url}`;
  } else if (url.startsWith('http://')) {
    url = `https://${url.slice('http://'.length)}`;
  }

  // Upgrade tiny Google/YouTube Music square thumbnails (e.g., =w60-h60 or =w120-h120)
  // to crisp 544x544 artwork for the car dashboard UI.
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (host.endsWith('googleusercontent.com') || host.endsWith('ggpht.com')) {
      url = url.replace(/=w(\d+)-h(\d+)([^&]*)$/, (_match, wStr: string, hStr: string, rest: string) => {
        const w = Number.parseInt(wStr, 10);
        const h = Number.parseInt(hStr, 10);
        if (Number.isFinite(w) && Number.isFinite(h) && Math.max(w, h) < 300) {
          return `=w544-h544${rest}`;
        }
        return _match;
      });
      url = url.replace(/=s(\d+)(-c)?([^&]*)$/, (_match, sStr: string, crop: string | undefined, rest: string) => {
        const s = Number.parseInt(sStr, 10);
        if (Number.isFinite(s) && s < 300) {
          return `=s544${crop ?? ''}${rest}`;
        }
        return _match;
      });
    }
  } catch {
    // Keep original string if URL parsing fails
  }

  return url;
}

export function signImageUrl(normalizedUrl: string): string {
  return crypto
    .createHmac('sha256', config.secretKey)
    .update(`img:${normalizedUrl}`)
    .digest('hex')
    .slice(0, 24);
}

export function verifyImageSignature(rawUrl: string, sig: string | undefined): boolean {
  if (!rawUrl || !sig || typeof sig !== 'string') return false;
  const trimmedSig = sig.trim().toLowerCase();
  if (!/^[0-9a-f]{24}$/.test(trimmedSig)) return false;

  const providedBuf = Buffer.from(trimmedSig, 'utf8');
  const matches = (candidateUrl: string): boolean => {
    const expectedBuf = Buffer.from(signImageUrl(candidateUrl), 'utf8');
    if (providedBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(providedBuf, expectedBuf);
  };

  if (matches(rawUrl)) return true;

  const normalized = normalizeImageUrl(rawUrl);
  if (normalized !== rawUrl && matches(normalized)) return true;

  return false;
}

export function proxyImgUrl(rawUrl?: string | null): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/api/img')) {
    try {
      const parsed = new URL(trimmed, 'http://localhost');
      if (parsed.searchParams.get('sig')) return trimmed;
      const innerUrl = parsed.searchParams.get('url');
      if (innerUrl) {
        const normalized = normalizeImageUrl(innerUrl);
        return `/api/img?url=${encodeURIComponent(normalized)}&sig=${signImageUrl(normalized)}`;
      }
    } catch {
      // Keep as-is if unparseable
    }
    return trimmed;
  }
  const normalized = normalizeImageUrl(trimmed);
  return `/api/img?url=${encodeURIComponent(normalized)}&sig=${signImageUrl(normalized)}`;
}

// --- In-memory LRU Cache (max 80 entries, max 12MB total) ---

interface CachedImage {
  bytes: Uint8Array;
  contentType: string;
  size: number;
}

const MAX_CACHE_ENTRIES = 80;
const MAX_CACHE_BYTES = 12 * 1024 * 1024;
const MAX_SINGLE_IMAGE_BYTES = 5 * 1024 * 1024;

const imgCache = new Map<string, CachedImage>();
let currentCacheBytes = 0;

function getFromCache(key: string): CachedImage | null {
  const hit = imgCache.get(key);
  if (!hit) return null;
  // Refresh LRU recency
  imgCache.delete(key);
  imgCache.set(key, hit);
  return hit;
}

function setInCache(key: string, entry: CachedImage): void {
  if (entry.size > MAX_SINGLE_IMAGE_BYTES || entry.size > MAX_CACHE_BYTES) {
    return;
  }
  const existing = imgCache.get(key);
  if (existing) {
    currentCacheBytes -= existing.size;
    imgCache.delete(key);
  }
  while (imgCache.size >= MAX_CACHE_ENTRIES || currentCacheBytes + entry.size > MAX_CACHE_BYTES) {
    const oldestKey = imgCache.keys().next().value;
    if (!oldestKey) break;
    const oldest = imgCache.get(oldestKey);
    if (oldest) {
      currentCacheBytes -= oldest.size;
    }
    imgCache.delete(oldestKey);
  }
  imgCache.set(key, entry);
  currentCacheBytes += entry.size;
}

export async function handleImageProxy(c: Context): Promise<Response> {
  const rawUrl = c.req.query('url')?.trim();
  if (!rawUrl) {
    return c.json({ error: 'Missing url parameter' }, 400);
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return c.json({ error: 'Invalid image URL' }, 400);
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return c.json({ error: 'Unsupported URL protocol' }, 400);
  }

  if (!isHostAllowed(parsed.hostname)) {
    return c.json({ error: 'Image host is not allowed' }, 403);
  }

  const cacheKey = parsed.toString();
  const cached = getFromCache(cacheKey);
  if (cached) {
    return new Response(new Uint8Array(cached.bytes), {
      status: 200,
      headers: {
        'Content-Type': cached.contentType,
        'Content-Length': String(cached.size),
        'Cache-Control': 'public, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const upstream = await proxiedFetch(cacheKey, {
      method: 'GET',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      },
      redirect: 'follow',
      signal: controller.signal,
    });

    if (!upstream.ok) {
      return c.json({ error: `Upstream image error (${upstream.status})` }, 502);
    }

    // Re-check final redirected host against allowlist
    if (upstream.url) {
      try {
        const finalUrl = new URL(upstream.url);
        if (!isHostAllowed(finalUrl.hostname)) {
          return c.json({ error: 'Redirected image host is not allowed' }, 403);
        }
      } catch {
        // Ignore unparseable response URL
      }
    }

    const contentType = upstream.headers.get('content-type')?.split(';')[0]?.trim() || 'image/jpeg';
    if (!contentType.startsWith('image/') && contentType !== 'application/octet-stream') {
      return c.json({ error: 'Upstream response is not an image' }, 502);
    }

    const arrayBuffer = await upstream.arrayBuffer();
    const bytes = new Uint8Array(arrayBuffer);
    if (bytes.byteLength === 0) {
      return c.json({ error: 'Empty image response' }, 502);
    }
    if (bytes.byteLength > MAX_SINGLE_IMAGE_BYTES) {
      return c.json({ error: 'Image too large' }, 413);
    }

    setInCache(cacheKey, { bytes, contentType, size: bytes.byteLength });

    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Content-Length': String(bytes.byteLength),
        'Cache-Control': 'public, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Image fetch failed';
    return c.json({ error: message }, 502);
  } finally {
    clearTimeout(timer);
  }
}
