import { createColdStartToken } from 'bgutils-js/webpo';
import type { Context } from 'hono';
import type { Types } from 'youtubei.js';
import type { AppSettings, StreamTestResponse } from '../../shared/types.js';
import { getSettings } from '../db.js';
import { proxiedFetch } from './http.js';
import { getInnertube } from './ytm.js';
import { getActiveAccountKey } from './ytmContext.js';

export interface ResolvedStream {
  videoId: string;
  url: string;
  mimeType: string;
  contentLength?: number;
  bitrate: number;
  title: string;
  client: string;
  userAgent: string;
  expiresAt: number;
}

const STREAM_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const MAX_STREAM_CACHE = 200;

const streamCache = new Map<string, ResolvedStream>();
const inFlightResolutions = new Map<string, Promise<ResolvedStream>>();

interface CandidateClient {
  client: Types.InnerTubeClient;
  userAgent: string;
  useColdStartPoToken?: boolean;
}

// Multi-client fallback order prioritizing direct audio streams with high success rate on VPS IPs
const CANDIDATE_CLIENTS: CandidateClient[] = [
  {
    client: 'ANDROID_VR',
    userAgent:
      'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
  },
  {
    client: 'IOS',
    userAgent: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
  },
  {
    client: 'TV_EMBEDDED',
    userAgent: 'Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version',
  },
  {
    client: 'TV',
    userAgent: 'Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version',
  },
  {
    client: 'YTMUSIC',
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    useColdStartPoToken: true,
  },
  {
    client: 'WEB',
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    useColdStartPoToken: true,
  },
];

function streamCacheKey(videoId: string, accountKey = getActiveAccountKey()): string {
  return `${accountKey}:${videoId}`;
}

function getCachedStream(videoId: string): ResolvedStream | null {
  const key = streamCacheKey(videoId);
  const entry = streamCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    streamCache.delete(key);
    return null;
  }
  // Refresh LRU order
  streamCache.delete(key);
  streamCache.set(key, entry);
  return entry;
}

function setCachedStream(videoId: string, entry: ResolvedStream): void {
  const key = streamCacheKey(videoId);
  if (streamCache.has(key)) {
    streamCache.delete(key);
  }
  while (streamCache.size >= MAX_STREAM_CACHE) {
    const oldestKey = streamCache.keys().next().value;
    if (!oldestKey) break;
    streamCache.delete(oldestKey);
  }
  streamCache.set(key, entry);
}

export function clearStreamCache(videoId?: string, accountKey?: string): void {
  if (videoId) {
    streamCache.delete(streamCacheKey(videoId, accountKey));
  } else if (accountKey) {
    const prefix = `${accountKey}:`;
    for (const key of streamCache.keys()) {
      if (key.startsWith(prefix)) {
        streamCache.delete(key);
      }
    }
  } else {
    streamCache.clear();
  }
}

export function getStreamCacheSize(): number {
  const now = Date.now();
  for (const [k, v] of streamCache) {
    if (v.expiresAt <= now) streamCache.delete(k);
  }
  return streamCache.size;
}

interface RawFormatLike {
  itag: number;
  url?: string;
  mime_type: string;
  bitrate: number;
  average_bitrate?: number;
  content_length?: number;
  has_audio: boolean;
  has_video: boolean;
  signature_cipher?: string;
  cipher?: string;
  audio_track?: { audio_is_default?: boolean };
  is_dubbed?: boolean;
  is_auto_dubbed?: boolean;
  is_descriptive?: boolean;
  decipher: (player?: any) => Promise<string>;
}

function isAacFormat(mime: string): boolean {
  const m = mime.toLowerCase();
  return m.includes('audio/mp4') || m.includes('mp4a');
}

function isOpusFormat(mime: string): boolean {
  const m = mime.toLowerCase();
  return m.includes('audio/webm') || m.includes('opus');
}

function selectBestAudioFormat(formats: RawFormatLike[], settings: AppSettings): RawFormatLike | null {
  // Audio-only streams only
  let audioOnly = formats.filter((f) => f.has_audio && !f.has_video && (f.url || f.signature_cipher || f.cipher));
  if (audioOnly.length === 0) return null;

  // Prefer original / default audio track over dubbed/descriptive tracks when multiple tracks exist
  const nonDubbed = audioOnly.filter((f) => !f.is_dubbed && !f.is_auto_dubbed && !f.is_descriptive);
  if (nonDubbed.length > 0) {
    const defaults = nonDubbed.filter((f) => !f.audio_track || f.audio_track.audio_is_default);
    audioOnly = defaults.length > 0 ? defaults : nonDubbed;
  }

  // Filter by preferred codec if available
  let pool = audioOnly;
  if (settings.audioCodec === 'aac') {
    const aac = audioOnly.filter((f) => isAacFormat(f.mime_type));
    if (aac.length > 0) pool = aac;
  } else if (settings.audioCodec === 'opus') {
    const opus = audioOnly.filter((f) => isOpusFormat(f.mime_type));
    if (opus.length > 0) pool = opus;
  }

  // Sort by bitrate descending
  const sorted = [...pool].sort((a, b) => (b.average_bitrate || b.bitrate || 0) - (a.average_bitrate || a.bitrate || 0));

  if (settings.audioQuality === 'high') {
    return sorted[0];
  }

  const targetBps = settings.audioQuality === 'low' ? 64_000 : 128_000;
  let best = sorted[0];
  let bestDiff = Math.abs((best.average_bitrate || best.bitrate || 0) - targetBps);
  for (const candidate of sorted) {
    const bps = candidate.average_bitrate || candidate.bitrate || 0;
    const diff = Math.abs(bps - targetBps);
    if (diff < bestDiff) {
      best = candidate;
      bestDiff = diff;
    }
  }
  return best;
}

function parseUrlExpiryMs(streamUrl: string): number {
  try {
    const parsed = new URL(streamUrl);
    const expireSec = Number.parseInt(parsed.searchParams.get('expire') || '', 10);
    if (Number.isFinite(expireSec) && expireSec > 0) {
      // Leave a 2-minute buffer before upstream URL expires
      return Math.min(Date.now() + STREAM_CACHE_TTL_MS, expireSec * 1000 - 120_000);
    }
  } catch {
    // Ignore parse error
  }
  return Date.now() + STREAM_CACHE_TTL_MS;
}

async function resolveStreamUncached(videoId: string): Promise<ResolvedStream> {
  const yt = await getInnertube();
  const settings = getSettings();
  const errors: string[] = [];

  for (const candidate of CANDIDATE_CLIENTS) {
    try {
      let poToken: string | undefined;
      if (candidate.useColdStartPoToken) {
        try {
          const binding = yt.session.context.client.visitorData || videoId;
          poToken = createColdStartToken(binding);
        } catch {
          // Optional cold-start token; continue without it if generation fails
        }
      }

      const info = await yt.getBasicInfo(videoId, {
        client: candidate.client,
        po_token: poToken,
      });

      const playability = info.playability_status?.status;
      if (playability && playability !== 'OK' && !info.streaming_data) {
        errors.push(`${candidate.client}: ${playability} (${info.playability_status?.reason || 'unplayable'})`);
        continue;
      }

      const adaptive = (info.streaming_data?.adaptive_formats ?? []) as unknown as RawFormatLike[];
      const combined = (info.streaming_data?.formats ?? []) as unknown as RawFormatLike[];
      const chosen = selectBestAudioFormat(adaptive, settings) ?? selectBestAudioFormat(combined, settings);

      if (!chosen) {
        errors.push(`${candidate.client}: 未找到可用音频流`);
        continue;
      }

      let finalUrl = '';
      if (chosen.url && !chosen.signature_cipher && !chosen.cipher) {
        // Still run through decipher when player is available so `n` parameter gets transformed to avoid throttling
        try {
          finalUrl = await chosen.decipher(yt.session.player);
        } catch {
          finalUrl = chosen.url;
        }
      } else {
        finalUrl = await chosen.decipher(yt.session.player);
      }

      if (!finalUrl || !finalUrl.startsWith('http')) {
        errors.push(`${candidate.client}: 解析后的流地址无效`);
        continue;
      }

      const cleanMime = chosen.mime_type.split(';')[0]?.trim() || 'audio/mp4';
      const resolved: ResolvedStream = {
        videoId,
        url: finalUrl,
        mimeType: cleanMime,
        contentLength: typeof chosen.content_length === 'number' && chosen.content_length > 0 ? chosen.content_length : undefined,
        bitrate: chosen.average_bitrate || chosen.bitrate || 0,
        title: info.basic_info?.title || videoId,
        client: candidate.client,
        userAgent: candidate.userAgent,
        expiresAt: parseUrlExpiryMs(finalUrl),
      };

      setCachedStream(videoId, resolved);
      return resolved;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`${candidate.client}: ${msg}`);
    }
  }

  throw new Error(`无法解析音频流 (${videoId}): ${errors.slice(0, 3).join(' | ')}`);
}

export async function resolveAudioStream(videoId: string, forceRefresh = false): Promise<ResolvedStream> {
  const key = streamCacheKey(videoId);
  if (!forceRefresh) {
    const cached = getCachedStream(videoId);
    if (cached) return cached;
  } else {
    streamCache.delete(key);
  }

  const existing = inFlightResolutions.get(key);
  if (existing && !forceRefresh) {
    return existing;
  }

  const task = resolveStreamUncached(videoId).finally(() => {
    if (inFlightResolutions.get(key) === task) {
      inFlightResolutions.delete(key);
    }
  });
  inFlightResolutions.set(key, task);
  return task;
}

export async function preheatStream(videoId: string): Promise<{ ok: boolean; cached: boolean; client?: string }> {
  const alreadyCached = getCachedStream(videoId);
  if (alreadyCached) {
    return { ok: true, cached: true, client: alreadyCached.client };
  }
  const resolved = await resolveAudioStream(videoId);
  return { ok: true, cached: false, client: resolved.client };
}

export async function testStream(videoId: string): Promise<StreamTestResponse> {
  const start = Date.now();
  try {
    const resolved = await resolveAudioStream(videoId, true);
    // Perform a tiny Range probe (bytes=0-1023) to confirm the URL is actually downloadable (not 403)
    const probe = await proxiedFetch(resolved.url, {
      method: 'GET',
      headers: {
        Range: 'bytes=0-1023',
        'User-Agent': resolved.userAgent,
      },
      signal: AbortSignal.timeout(15_000),
    });

    // Cancel body quickly without downloading
    if (probe.body) {
      void probe.body.cancel().catch(() => {});
    }

    if (!probe.ok && probe.status !== 206) {
      return {
        ok: false,
        videoId,
        title: resolved.title,
        mimeType: resolved.mimeType,
        bitrate: resolved.bitrate,
        client: resolved.client,
        latencyMs: Date.now() - start,
        error: `上游流探测返回 HTTP ${probe.status}`,
      };
    }

    return {
      ok: true,
      videoId,
      title: resolved.title,
      mimeType: resolved.mimeType,
      bitrate: resolved.bitrate,
      client: resolved.client,
      latencyMs: Date.now() - start,
    };
  } catch (err) {
    return {
      ok: false,
      videoId,
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function handleStreamProxy(c: Context, videoId: string): Promise<Response> {
  if (!/^[a-zA-Z0-9_-]{6,20}$/.test(videoId)) {
    return c.json({ error: '无效的 videoId' }, 400);
  }

  const rangeHeader = c.req.header('range');
  const signal = c.req.raw.signal;

  const fetchUpstream = async (stream: ResolvedStream) => {
    const headers: Record<string, string> = {
      'User-Agent': stream.userAgent,
      Accept: '*/*',
    };
    if (rangeHeader) {
      headers.Range = rangeHeader;
    }
    return proxiedFetch(stream.url, {
      method: 'GET',
      headers,
      signal,
    });
  };

  try {
    let resolved = await resolveAudioStream(videoId);
    let upstream = await fetchUpstream(resolved);

    // If cached URL expired or was rejected (403/410), clear cache, re-resolve once, and retry
    if (upstream.status === 403 || upstream.status === 410) {
      if (upstream.body) {
        void upstream.body.cancel().catch(() => {});
      }
      clearStreamCache(videoId);
      resolved = await resolveAudioStream(videoId, true);
      upstream = await fetchUpstream(resolved);
    }

    if (!upstream.ok && upstream.status !== 206) {
      if (upstream.body) {
        void upstream.body.cancel().catch(() => {});
      }
      return c.json({ error: `音频流代理失败 (HTTP ${upstream.status})` }, 502);
    }

    const respHeaders = new Headers();
    respHeaders.set('Content-Type', upstream.headers.get('content-type') || resolved.mimeType);
    respHeaders.set('Accept-Ranges', 'bytes');
    respHeaders.set('Cache-Control', 'private, max-age=1800');

    const contentLength = upstream.headers.get('content-length');
    if (contentLength) {
      respHeaders.set('Content-Length', contentLength);
    } else if (!rangeHeader && resolved.contentLength) {
      respHeaders.set('Content-Length', String(resolved.contentLength));
    }

    const contentRange = upstream.headers.get('content-range');
    if (contentRange) {
      respHeaders.set('Content-Range', contentRange);
    }

    return new Response(upstream.body, {
      status: upstream.status === 206 ? 206 : 200,
      headers: respHeaders,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return new Response(null, { status: 499 });
    }
    const message = err instanceof Error ? err.message : '音频流解析失败';
    return c.json({ error: message }, 502);
  }
}
