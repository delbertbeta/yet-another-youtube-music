import crypto from 'node:crypto';
import path from 'node:path';
import vm from 'node:vm';
import { Innertube, Parser, Platform, UniversalCache } from 'youtubei.js';
import type { Types } from 'youtubei.js';
import type {
  AlbumRef,
  ArtistDetailResponse,
  ArtistRef,
  CollectionItem,
  CollectionType,
  GoogleAccountInfo,
  HistoryResponse,
  HomeResponse,
  LibraryResponse,
  MusicShelf,
  NextQueueResponse,
  PlaylistDetailResponse,
  SearchFilter,
  SearchResponse,
  ShelfItem,
  TrackItem,
} from '../../shared/types.js';
import { config } from '../config.js';
import { getPlayHistoryWithMeta, getSettings } from '../db.js';
import { createProxiedFetch } from './http.js';
import { proxyImgUrl } from './image.js';
import { getActiveAccountKey, getActiveGoogleCookie } from './ytmContext.js';

// Register a sandboxed JS evaluator for youtubei.js v18 player n/sig deciphering.
let evalRegistered = false;
export function ensureYoutubeJsEvaluator(): void {
  if (evalRegistered) return;
  Platform.shim.eval = async (data) => {
    const wrapped = `(function() {\n${data.output}\n})()`;
    const sandbox = {
      URL,
      URLSearchParams,
      Date,
      Math,
      RegExp,
      Array,
      Object,
      String,
      Number,
      Boolean,
      JSON,
      Map,
      Set,
      Error,
      TypeError,
      RangeError,
      SyntaxError,
      Uint8Array,
      Int8Array,
      Uint16Array,
      Int32Array,
      Uint32Array,
      Float64Array,
      ArrayBuffer,
      DataView,
      TextEncoder,
      TextDecoder,
      encodeURIComponent,
      decodeURIComponent,
      encodeURI,
      decodeURI,
      parseInt,
      parseFloat,
      isNaN,
      isFinite,
      atob,
      btoa,
      console: { log() {}, warn() {}, error() {} },
    };
    return vm.runInNewContext(wrapped, sandbox, { timeout: 2500 });
  };
  evalRegistered = true;
}

ensureYoutubeJsEvaluator();

// --- Cookie Extraction & Validation ---

const REQUIRED_COOKIE_KEYS = ['SAPISID', '__Secure-3PAPISID', '__Secure-1PAPISID', 'SID'];

export function extractCookieString(rawInput: string): string {
  if (!rawInput || typeof rawInput !== 'string') {
    throw new Error('请输入有效的 Cookie、请求头或 cURL 命令');
  }

  let candidate = rawInput.trim();
  if (!candidate) {
    throw new Error('请输入有效的 Cookie、请求头或 cURL 命令');
  }

  // Case 1: cURL command
  if (/^curl\s+/i.test(candidate)) {
    // Unwrap line continuations (\ + newline)
    const flattened = candidate.replace(/\\\r?\n/g, ' ');
    let extracted: string | null = null;

    // Match -H 'cookie: ...' or --header "Cookie: ..."
    const headerRegex = /(?:-H|--header)\s+(?:'([^']*)'|"([^"]*)")/gi;
    let m: RegExpExecArray | null;
    while ((m = headerRegex.exec(flattened)) !== null) {
      const headerVal = m[1] ?? m[2] ?? '';
      const cookieMatch = /^\s*cookie\s*:\s*(.+)$/i.exec(headerVal);
      if (cookieMatch?.[1]) {
        extracted = cookieMatch[1].trim();
        break;
      }
    }

    // Match -b '...' or --cookie "..."
    if (!extracted) {
      const bMatch = /(?:-b|--cookie)\s+(?:'([^']*)'|"([^"]*)")/i.exec(flattened);
      if (bMatch) {
        extracted = (bMatch[1] ?? bMatch[2] ?? '').trim();
      }
    }

    if (!extracted) {
      throw new Error('未在 cURL 命令中找到 Cookie 请求头（-H "cookie: ..." 或 -b "..."）');
    }
    candidate = extracted;
  } else if (candidate.includes('\n')) {
    // Case 2: DevTools copied HTTP Request Headers
    const lines = candidate.split(/\r?\n/);
    let foundCookieLine: string | null = null;
    for (const line of lines) {
      const match = /^\s*cookie\s*:\s*(.+)$/i.exec(line);
      if (match?.[1]) {
        foundCookieLine = match[1].trim();
        break;
      }
    }
    if (foundCookieLine) {
      candidate = foundCookieLine;
    } else {
      // Could be a multiline raw cookie string
      candidate = lines
        .map((l) => l.trim())
        .filter(Boolean)
        .join('; ');
    }
  } else {
    // Strip leading "cookie:" prefix if pasted directly
    const prefixMatch = /^\s*cookie\s*:\s*(.+)$/i.exec(candidate);
    if (prefixMatch?.[1]) {
      candidate = prefixMatch[1].trim();
    }
  }

  // Parse and deduplicate cookie pairs
  const pairs = new Map<string, string>();
  for (const part of candidate.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    if (!key) continue;
    pairs.set(key, val);
  }

  const hasAuthKey = REQUIRED_COOKIE_KEYS.some((k) => {
    const v = pairs.get(k);
    return typeof v === 'string' && v.length > 0;
  });

  if (!hasAuthKey) {
    throw new Error(
      'Cookie 缺少关键登录字段（需要包含 SAPISID、__Secure-3PAPISID 或 SID）。请确保已在浏览器登录 music.youtube.com 后复制完整的请求 Cookie。',
    );
  }

  return Array.from(pairs.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

// --- Innertube Pool Management (Per-Account LRU) ---

const ytCacheDir = path.join(config.dataDir, 'yt-cache');
const MAX_INNERTUBE_POOL = 16;
const innertubePool = new Map<string, Promise<Innertube>>();

function hashCookieKey(cookie: string): string {
  if (!cookie) return 'anon';
  return crypto.createHash('sha256').update(cookie).digest('hex').slice(0, 16);
}

export function resetInnertube(cookieOverride?: string): void {
  if (cookieOverride !== undefined) {
    const prefix = `${hashCookieKey(cookieOverride)}|`;
    for (const key of innertubePool.keys()) {
      if (key.startsWith(prefix)) {
        innertubePool.delete(key);
      }
    }
    return;
  }
  innertubePool.clear();
}

export async function createEphemeralInnertube(
  cookieStr?: string | null,
  overrideProxy?: string,
): Promise<Innertube> {
  ensureYoutubeJsEvaluator();
  const proxy = overrideProxy ?? getSettings().outboundProxy;
  return Innertube.create({
    cookie: cookieStr || undefined,
    lang: 'zh-CN',
    location: 'JP',
    cache: new UniversalCache(true, ytCacheDir),
    fetch: createProxiedFetch(proxy),
  });
}

export async function getInnertube(): Promise<Innertube> {
  const cookie = getActiveGoogleCookie() || '';
  const proxy = getSettings().outboundProxy || '';
  const key = `${hashCookieKey(cookie)}|${proxy}`;

  const existing = innertubePool.get(key);
  if (existing) {
    // Refresh LRU order
    innertubePool.delete(key);
    innertubePool.set(key, existing);
    return existing;
  }

  while (innertubePool.size >= MAX_INNERTUBE_POOL) {
    const oldestKey = innertubePool.keys().next().value;
    if (!oldestKey) break;
    innertubePool.delete(oldestKey);
  }

  const promise = createEphemeralInnertube(cookie || undefined, proxy).catch((err) => {
    if (innertubePool.get(key) === promise) {
      innertubePool.delete(key);
    }
    throw err;
  });
  innertubePool.set(key, promise);
  return promise;
}

// --- Continuation Handle Cache (HomeFeed / Playlist) ---

interface ContinuationEntry {
  target: { getContinuation: () => Promise<any>; has_continuation: boolean };
  accountKey: string;
  createdAt: number;
}

const continuationCache = new Map<string, ContinuationEntry>();
const CONTINUATION_TTL_MS = 20 * 60 * 1000;

function storeContinuation(target: { getContinuation: () => Promise<any>; has_continuation: boolean }): string | undefined {
  if (!target.has_continuation) return undefined;
  const now = Date.now();
  for (const [k, v] of continuationCache) {
    if (now - v.createdAt > CONTINUATION_TTL_MS) {
      continuationCache.delete(k);
    }
  }
  while (continuationCache.size >= 40) {
    const oldest = continuationCache.keys().next().value;
    if (!oldest) break;
    continuationCache.delete(oldest);
  }
  const token = crypto.randomBytes(8).toString('hex');
  continuationCache.set(token, { target, accountKey: getActiveAccountKey(), createdAt: now });
  return token;
}

function getContinuationEntry(token: string): ContinuationEntry['target'] | null {
  const entry = continuationCache.get(token);
  if (!entry) return null;
  if (Date.now() - entry.createdAt > CONTINUATION_TTL_MS) {
    continuationCache.delete(token);
    return null;
  }
  if (entry.accountKey !== getActiveAccountKey()) {
    return null;
  }
  return entry.target;
}

// --- Defensive Node Parsing Helpers ---

type AnyNode = Record<string, any>;

function textOf(val: unknown): string {
  if (val == null) return '';
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed === 'N/A' ? '' : trimmed;
  }
  if (typeof val === 'number') return String(val);
  if (typeof val === 'object') {
    const obj = val as AnyNode;
    if (typeof obj.text === 'string') {
      const trimmed = obj.text.trim();
      return trimmed === 'N/A' ? '' : trimmed;
    }
    if (typeof obj.toString === 'function') {
      const s = obj.toString().trim();
      if (s && s !== '[object Object]' && s !== 'N/A') return s;
    }
  }
  return '';
}

function pickThumbnailUrl(input: unknown): string {
  if (!input) return '';
  let list: AnyNode[] = [];
  if (Array.isArray(input)) {
    list = input;
  } else if (typeof input === 'object') {
    const obj = input as AnyNode;
    if (Array.isArray(obj.contents)) list = obj.contents;
    else if (Array.isArray(obj.thumbnails)) list = obj.thumbnails;
    else if (obj.thumbnail && Array.isArray(obj.thumbnail)) list = obj.thumbnail;
    else if (obj.thumbnail?.contents && Array.isArray(obj.thumbnail.contents)) list = obj.thumbnail.contents;
    else if (typeof obj.url === 'string') return proxyImgUrl(obj.url);
  }

  let bestUrl = '';
  let bestArea = -1;
  for (const t of list) {
    if (!t || typeof t.url !== 'string') continue;
    const area = (Number(t.width) || 0) * (Number(t.height) || 0);
    if (area >= bestArea) {
      bestArea = area;
      bestUrl = t.url;
    }
  }
  return proxyImgUrl(bestUrl);
}

function parseDurationToSec(durationText?: string): number | undefined {
  if (!durationText) return undefined;
  const parts = durationText.trim().split(':').map((p) => Number.parseInt(p, 10));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return undefined;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return undefined;
}

function formatDuration(sec?: number): string | undefined {
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec <= 0) return undefined;
  const total = Math.round(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

function isExplicitBadges(badges: unknown): boolean {
  if (!Array.isArray(badges)) return false;
  for (const b of badges) {
    const iconType = b?.icon_type ?? b?.icon?.icon_type ?? '';
    const label = textOf(b?.label ?? b?.tooltip);
    if (String(iconType).includes('EXPLICIT') || /explicit/i.test(label)) {
      return true;
    }
  }
  return false;
}

function normalizeCollectionType(rawType: string | undefined, id: string): CollectionType {
  if (rawType === 'album' || id.startsWith('MPRE') || id.startsWith('FEmusic_library_privately_owned_release')) {
    return 'album';
  }
  if (rawType === 'artist' || rawType === 'library_artist' || id.startsWith('UC')) {
    return 'artist';
  }
  return 'playlist';
}

function extractArtistsAndAlbumFromRuns(node: AnyNode): { artists: ArtistRef[]; album?: AlbumRef; durationText?: string } {
  const artists: ArtistRef[] = [];
  let album: AlbumRef | undefined;
  let durationText: string | undefined;

  if (Array.isArray(node.artists) && node.artists.length > 0) {
    for (const a of node.artists) {
      const name = textOf(a?.name);
      if (name) {
        artists.push({ name, id: a?.channel_id || a?.endpoint?.payload?.browseId || undefined });
      }
    }
  } else if (Array.isArray(node.authors) && node.authors.length > 0) {
    for (const a of node.authors) {
      const name = textOf(a?.name);
      if (name) {
        artists.push({ name, id: a?.channel_id || a?.endpoint?.payload?.browseId || undefined });
      }
    }
  } else if (node.author) {
    const name = typeof node.author === 'string' ? node.author.trim() : textOf(node.author?.name ?? node.author);
    if (name) {
      artists.push({ name, id: node.author?.channel_id || undefined });
    }
  }

  if (node.album?.name) {
    album = {
      name: textOf(node.album.name),
      id: node.album.id || node.album.endpoint?.payload?.browseId || undefined,
    };
  }

  // Fallback inspection of flex_columns[1] runs
  if (artists.length === 0 && Array.isArray(node.flex_columns) && node.flex_columns.length > 1) {
    const runs: AnyNode[] = node.flex_columns[1]?.title?.runs ?? [];
    for (const run of runs) {
      const txt = textOf(run?.text);
      if (!txt || txt === '•' || txt === ' • ' || txt === ',' || txt === '&' || txt === '、') continue;
      if (/^\d+:\d{2}(:\d{2})?$/.test(txt)) {
        durationText = txt;
        continue;
      }
      const browseId: string = run?.endpoint?.payload?.browseId || '';
      if (browseId.startsWith('MPRE')) {
        if (!album) album = { name: txt, id: browseId };
        continue;
      }
      if (browseId.startsWith('UC') || browseId.startsWith('MPAD')) {
        artists.push({ name: txt, id: browseId });
        continue;
      }
    }
    if (artists.length === 0) {
      const subText = textOf(node.flex_columns[1]?.title);
      if (subText) {
        const segments = subText
          .split('•')
          .map((s) => s.trim())
          .filter(Boolean);
        // Filter out generic type labels like "Song", "歌曲", "Video", "视频"
        const filtered = segments.filter(
          (s) =>
            !/^(song|video|歌曲|视频|已播放|played|single|ep|album|专辑|\d+:\d{2}(:\d{2})?|\d+(\.\d+)?[万亿KMB]?\s*(次播放|plays?|views?))$/i.test(
              s,
            ),
        );
        if (filtered[0]) {
          artists.push({ name: filtered[0] });
        }
      }
    }
  }

  return { artists, album, durationText };
}

function extractMenuArtistId(item: AnyNode): string | undefined {
  const menuItems: AnyNode[] = Array.isArray(item.menu?.items) ? item.menu.items : [];
  for (const m of menuItems) {
    const ep = m?.endpoint?.payload;
    const browseId: string = ep?.browseId || '';
    const pageType = String(
      ep?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType || '',
    );
    if (browseId && (pageType === 'MUSIC_PAGE_TYPE_ARTIST' || browseId.startsWith('UC'))) {
      return browseId;
    }
  }
  return undefined;
}

function extractHiddenTrackVideoId(item: AnyNode, browseId: string, endpoint?: AnyNode): string {
  const pageType = String(
    endpoint?.payload?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType || '',
  );
  const mpedMatch = /^MPED([A-Za-z0-9_-]{11})$/.exec(browseId);
  const isNonMusicTrackPage =
    pageType === 'MUSIC_PAGE_TYPE_NON_MUSIC_AUDIO_TRACK_PAGE' || Boolean(mpedMatch);

  if (!isNonMusicTrackPage) return '';

  const menuItems: AnyNode[] = Array.isArray(item.menu?.items) ? item.menu.items : [];
  for (const m of menuItems) {
    const payload = m?.endpoint?.payload;
    const candidate: string =
      payload?.videoId ||
      payload?.queueTarget?.videoId ||
      payload?.queueTarget?.onEmptyQueue?.watchEndpoint?.videoId ||
      '';
    if (candidate) return candidate;
  }

  return mpedMatch?.[1] || '';
}

function parseResponsiveListItem(
  item: AnyNode,
  fallback?: { playlistId?: string; thumbnail?: string; album?: AlbumRef; artists?: ArtistRef[] },
): ShelfItem | null {
  if (!item || typeof item !== 'object') return null;

  const itemType = String(item.item_type || '');
  const overlayEndpoint = item.overlay?.content?.endpoint;
  const firstColEndpoint = item.flex_columns?.[0]?.title?.endpoint ?? item.flex_columns?.[0]?.title?.runs?.[0]?.endpoint;
  const endpoint = overlayEndpoint ?? item.endpoint ?? firstColEndpoint;

  const browseId: string =
    item.endpoint?.payload?.browseId ||
    firstColEndpoint?.payload?.browseId ||
    (itemType === 'album' || itemType === 'playlist' || itemType === 'artist' || itemType === 'library_artist'
      ? item.id
      : '') ||
    '';

  const hiddenVideoId = extractHiddenTrackVideoId(item, browseId, item.endpoint ?? firstColEndpoint);
  const rawItemId =
    (itemType === 'song' || itemType === 'video') && typeof item.id === 'string' && !item.id.startsWith('MPED')
      ? item.id
      : '';

  const videoId: string =
    endpoint?.payload?.videoId ||
    item.endpoint?.payload?.videoId ||
    firstColEndpoint?.payload?.videoId ||
    hiddenVideoId ||
    rawItemId ||
    '';

  const title =
    textOf(item.title) ||
    textOf(item.name) ||
    textOf(item.flex_columns?.[0]?.title) ||
    '';

  if (!title) return null;

  const thumbnail =
    pickThumbnailUrl(item.thumbnails ?? item.thumbnail) ||
    fallback?.thumbnail ||
    '';

  // Track item
  if (videoId && itemType !== 'album' && itemType !== 'playlist' && itemType !== 'artist') {
    const { artists, album, durationText: runDuration } = extractArtistsAndAlbumFromRuns(item);
    const fixedDuration =
      item.duration?.text ||
      textOf(item.fixed_columns?.[0]?.title) ||
      runDuration ||
      undefined;
    const durationSec =
      typeof item.duration?.seconds === 'number' && item.duration.seconds > 0
        ? item.duration.seconds
        : parseDurationToSec(fixedDuration);

    const track: TrackItem = {
      videoId,
      title,
      artists: artists.length > 0 ? artists : fallback?.artists ?? [],
      album: album ?? fallback?.album,
      durationSec,
      durationText: fixedDuration || formatDuration(durationSec),
      thumbnail,
      playlistId: endpoint?.payload?.playlistId || fallback?.playlistId || undefined,
      isExplicit: isExplicitBadges(item.badges),
    };
    return { kind: 'track', track };
  }

  // Collection item (playlist / album / artist)
  const playlistId = endpoint?.payload?.playlistId || item.id || '';
  const rawId = browseId || playlistId;
  if (!rawId) return null;

  const colType = normalizeCollectionType(itemType, rawId);
  const subtitle = textOf(item.subtitle) || textOf(item.flex_columns?.[1]?.title) || undefined;
  const trackCountText = item.item_count || item.song_count || undefined;

  const collection: CollectionItem = {
    id: rawId,
    type: colType,
    title,
    subtitle,
    thumbnail,
    trackCountText: trackCountText ? String(trackCountText) : undefined,
  };
  return { kind: 'collection', collection };
}

function parseTwoRowItem(item: AnyNode): ShelfItem | null {
  if (!item || typeof item !== 'object') return null;

  const title = textOf(item.title);
  if (!title) return null;

  const itemType = String(item.item_type || '');
  const overlayEndpoint = item.thumbnail_overlay?.content?.endpoint;
  const endpoint = item.endpoint ?? overlayEndpoint;
  const browseId: string =
    item.endpoint?.payload?.browseId || overlayEndpoint?.payload?.browseId || '';
  const playlistId: string =
    item.endpoint?.payload?.playlistId || overlayEndpoint?.payload?.playlistId || '';
  const isCollectionBrowseId =
    browseId.startsWith('MPRE') ||
    browseId.startsWith('UC') ||
    browseId.startsWith('VL') ||
    browseId.startsWith('FEmusic_');
  const isExplicitCollectionType =
    itemType === 'playlist' || itemType === 'album' || itemType === 'artist';

  const hiddenVideoId =
    !isExplicitCollectionType && !isCollectionBrowseId
      ? extractHiddenTrackVideoId(item, browseId, endpoint)
      : '';
  const videoId: string =
    item.endpoint?.payload?.videoId ||
    (!isExplicitCollectionType && !isCollectionBrowseId ? overlayEndpoint?.payload?.videoId : '') ||
    hiddenVideoId ||
    '';

  const thumbnail = pickThumbnailUrl(item.thumbnail);
  const subtitle = textOf(item.subtitle);

  if (videoId && !isExplicitCollectionType && !isCollectionBrowseId) {
    const artists: ArtistRef[] = [];
    if (Array.isArray(item.artists) && item.artists.length > 0) {
      for (const a of item.artists) {
        const name = textOf(a?.name);
        if (name) artists.push({ name, id: a?.channel_id || undefined });
      }
    } else if (item.author?.name) {
      artists.push({ name: textOf(item.author.name), id: item.author.channel_id || undefined });
    } else if (subtitle) {
      const parts = subtitle
        .split('•')
        .map((s) => s.trim())
        .filter((s) => s && !/^(song|video|歌曲|视频|已播放|played|single|ep)$/i.test(s));
      if (parts[0]) {
        artists.push({ name: parts[0], id: extractMenuArtistId(item) });
      }
    }

    const track: TrackItem = {
      videoId,
      title,
      artists,
      thumbnail,
      playlistId: playlistId || undefined,
      isExplicit: isExplicitBadges(item.badges),
    };
    return { kind: 'track', track };
  }

  const colId = browseId || playlistId || item.id || '';
  if (!colId) return null;

  const colType = normalizeCollectionType(itemType, colId);
  const collection: CollectionItem = {
    id: colId,
    type: colType,
    title,
    subtitle: subtitle || undefined,
    thumbnail,
    trackCountText: item.item_count ? String(item.item_count) : undefined,
  };
  return { kind: 'collection', collection };
}

function getNodeType(node: AnyNode): string {
  if (typeof node.type === 'string' && node.type) return node.type;
  const ctor = node.constructor as { type?: unknown } | undefined;
  return typeof ctor?.type === 'string' ? ctor.type : '';
}

function parseShelfNode(
  node: AnyNode,
  fallback?: { playlistId?: string; thumbnail?: string; album?: AlbumRef; artists?: ArtistRef[] },
): ShelfItem | null {
  if (!node || typeof node !== 'object') return null;
  const nodeType = getNodeType(node);
  if (nodeType === 'MusicTwoRowItem') {
    return parseTwoRowItem(node);
  }
  if (nodeType === 'MusicResponsiveListItem' || nodeType === 'MusicMultiRowListItem') {
    return parseResponsiveListItem(node, fallback);
  }
  // Best-effort duck typing
  if ('flex_columns' in node) return parseResponsiveListItem(node, fallback);
  if ('thumbnail_overlay' in node || 'endpoint' in node) return parseTwoRowItem(node);
  return null;
}

function parseMusicShelfSection(section: AnyNode): MusicShelf | null {
  if (!section || typeof section !== 'object') return null;
  const secType = getNodeType(section);
  if (secType === 'MusicTastebuilderShelf') return null;

  // Handle MusicCardShelf (Search Top Result)
  if (secType === 'MusicCardShelf') {
    const items: ShelfItem[] = [];
    const topTitle = textOf(section.title);
    const topEndpoint = section.on_tap ?? section.endpoint ?? section.title?.endpoint;
    const topThumb = pickThumbnailUrl(section.thumbnail);
    const topSubtitle = textOf(section.subtitle);
    let inheritedArtists: ArtistRef[] | undefined;

    if (topTitle && topEndpoint?.payload?.videoId) {
      const artists = topSubtitle
        ? topSubtitle
            .split('•')
            .map((s) => s.trim())
            .filter((s) => s && !/^(song|video|歌曲|视频|\d+:\d{2})$/i.test(s))
            .slice(0, 1)
            .map((name) => ({ name }))
        : [];
      items.push({
        kind: 'track',
        track: {
          videoId: topEndpoint.payload.videoId,
          title: topTitle,
          artists,
          thumbnail: topThumb,
          playlistId: topEndpoint.payload.playlistId || undefined,
        },
      });
    } else if (topTitle && (topEndpoint?.payload?.browseId || topEndpoint?.payload?.playlistId)) {
      const colId = topEndpoint.payload.browseId || topEndpoint.payload.playlistId;
      const pageType = String(
        topEndpoint.payload?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType || '',
      );
      const rawType = pageType.includes('ARTIST')
        ? 'artist'
        : pageType.includes('ALBUM')
          ? 'album'
          : undefined;
      const colType = normalizeCollectionType(rawType, colId);
      if (colType === 'artist') {
        inheritedArtists = [{ name: topTitle, id: colId }];
      }
      items.push({
        kind: 'collection',
        collection: {
          id: colId,
          type: colType,
          title: topTitle,
          subtitle: topSubtitle || undefined,
          thumbnail: topThumb,
        },
      });
    }
    if (Array.isArray(section.contents)) {
      for (const child of section.contents) {
        const parsed = parseShelfNode(
          child,
          inheritedArtists ? { artists: inheritedArtists } : undefined,
        );
        if (parsed) items.push(parsed);
      }
    }
    if (items.length === 0) return null;
    return {
      title: textOf(section.header?.title) || '最佳结果',
      layout: 'list',
      items,
    };
  }

  const rawContents: AnyNode[] = Array.isArray(section.contents) ? section.contents : [];
  const items: ShelfItem[] = [];
  let listLikeCount = 0;
  let cardLikeCount = 0;

  for (const rawItem of rawContents) {
    const parsed = parseShelfNode(rawItem);
    if (!parsed) continue;
    items.push(parsed);
    const itemNodeType = getNodeType(rawItem);
    if (itemNodeType === 'MusicResponsiveListItem') listLikeCount += 1;
    else cardLikeCount += 1;
  }

  if (items.length === 0) return null;

  const title =
    textOf(section.header?.title) ||
    textOf(section.title) ||
    '推荐';
  const subtitle = textOf(section.header?.strapline) || undefined;
  const layout: 'grid' | 'list' = listLikeCount > cardLikeCount ? 'list' : 'grid';

  return { title, subtitle, layout, items };
}

function parsePlaylistPanelVideo(node: AnyNode, playlistId?: string): TrackItem | null {
  if (!node || typeof node !== 'object') return null;
  const target: AnyNode = node.primary ?? node;
  const videoId: string = target.video_id || target.endpoint?.payload?.videoId || '';
  const title = textOf(target.title);
  if (!videoId || !title) return null;

  const artists: ArtistRef[] = [];
  if (Array.isArray(target.artists) && target.artists.length > 0) {
    for (const a of target.artists) {
      const name = textOf(a?.name);
      if (name) artists.push({ name, id: a?.channel_id || undefined });
    }
  } else if (typeof target.author === 'string' && target.author.trim()) {
    artists.push({ name: target.author.trim() });
  }

  const album: AlbumRef | undefined = target.album?.name
    ? { name: textOf(target.album.name), id: target.album.id || undefined }
    : undefined;

  const durationSec =
    typeof target.duration?.seconds === 'number' && target.duration.seconds > 0
      ? target.duration.seconds
      : parseDurationToSec(target.duration?.text);

  return {
    videoId,
    title,
    artists,
    album,
    durationSec,
    durationText: target.duration?.text || formatDuration(durationSec),
    thumbnail: pickThumbnailUrl(target.thumbnail),
    playlistId: target.endpoint?.payload?.playlistId || playlistId || undefined,
    isExplicit: isExplicitBadges(target.badges),
  };
}

// --- Public Service Methods ---

export async function verifyAndGetAccount(cookieOverride?: string): Promise<GoogleAccountInfo> {
  const cookie = cookieOverride ?? getActiveGoogleCookie();
  if (!cookie) {
    throw new Error('尚未配置 Google Cookie');
  }

  const yt = await createEphemeralInnertube(cookie);
  const nowIso = new Date().toISOString();

  let name = '';
  let handle: string | undefined;
  let email: string | undefined;
  let avatar: string | undefined;
  let verified = false;

  try {
    const info = await yt.account.getInfo();
    const items = info.contents?.contents ?? [];
    const selected =
      items.find((it: AnyNode) => it?.is_selected) ??
      items.find((it: AnyNode) => it?.account_name);

    if (selected) {
      const sel = selected as AnyNode;
      name = textOf(sel.account_name);
      handle = textOf(sel.channel_handle) || undefined;
      avatar = pickThumbnailUrl(sel.account_photo) || undefined;
      const byline = textOf(sel.account_byline);
      if (byline && byline.includes('@')) {
        email = byline;
      }
      if (name) verified = true;
    }
    const headerEmail = textOf((info.contents?.header as AnyNode)?.email);
    if (headerEmail) {
      email = headerEmail;
      verified = true;
    }
  } catch (err) {
    console.warn('[ytm] account.getInfo() failed during verification:', err instanceof Error ? err.message : err);
  }

  // Also test YouTube Music access (home feed & library)
  let musicOk = false;
  try {
    const lib = await yt.music.getLibrary();
    if (lib && (lib.contents?.length || lib.header)) {
      musicOk = true;
    }
  } catch {
    // Try home feed if library endpoint rejects
    try {
      const home = await yt.music.getHomeFeed();
      if (home?.sections && home.sections.length > 0 && yt.session.logged_in) {
        musicOk = true;
      }
    } catch {
      // Ignore
    }
  }

  if (!verified && !musicOk) {
    throw new Error('Cookie 验证失败或已过期，请重新从 music.youtube.com 获取最新 Cookie');
  }

  return {
    name: name || handle || email || 'YouTube Music 用户',
    handle,
    email,
    avatar,
    updatedAt: nowIso,
    lastVerifiedAt: nowIso,
    valid: true,
  };
}

interface ParsedHomeBrowse {
  sections: AnyNode[];
  continuation?: string;
}

async function fetchHomeBrowse(
  yt: Innertube,
  continuation?: string,
): Promise<ParsedHomeBrowse> {
  const response = await yt.actions.execute(
    '/browse',
    continuation
      ? { client: 'YTMUSIC', continuation }
      : { client: 'YTMUSIC', browseId: 'FEmusic_home' },
  );
  const page = Parser.parseResponse(response.data) as AnyNode;

  if (page?.continuation_contents) {
    const cont = page.continuation_contents as AnyNode;
    const rawSections: AnyNode[] = Array.isArray(cont?.contents) ? cont.contents : [];
    const nextCont =
      typeof cont?.continuation === 'string' && cont.continuation ? cont.continuation : undefined;
    return { sections: rawSections, continuation: nextCont };
  }

  const root = typeof page?.contents?.item === 'function' ? page.contents.item() : page?.contents;
  const tabs: AnyNode[] = Array.isArray(root?.tabs) ? root.tabs : [];
  const selectedTab = tabs.find((t) => t?.selected) ?? tabs[0];
  const sectionList = selectedTab?.content as AnyNode | undefined;
  const rawSections: AnyNode[] = Array.isArray(sectionList?.contents) ? sectionList.contents : [];
  const nextCont =
    typeof sectionList?.continuation === 'string' && sectionList.continuation
      ? sectionList.continuation
      : undefined;

  return { sections: rawSections, continuation: nextCont };
}

function createHomeContinuationHandle(
  yt: Innertube,
  continuation: string,
): { has_continuation: boolean; getContinuation: () => Promise<ParsedHomeBrowse> } {
  return {
    has_continuation: true,
    getContinuation: () => fetchHomeBrowse(yt, continuation),
  };
}

export async function getHome(continuationToken?: string): Promise<HomeResponse> {
  const yt = await getInnertube();
  let feed: ParsedHomeBrowse;

  if (continuationToken) {
    const cached = getContinuationEntry(continuationToken);
    if (!cached) {
      return {
        sections: [],
        authenticated: Boolean(getActiveGoogleCookie()),
      };
    }
    feed = (await cached.getContinuation()) as ParsedHomeBrowse;
  } else {
    feed = await fetchHomeBrowse(yt);
  }

  const sections: MusicShelf[] = [];
  for (const sec of feed.sections) {
    if (sec?.type === 'ItemSection' && Array.isArray(sec.contents)) {
      for (const inner of sec.contents) {
        const parsed = parseMusicShelfSection(inner);
        if (parsed) sections.push(parsed);
      }
      continue;
    }
    const parsed = parseMusicShelfSection(sec);
    if (parsed) sections.push(parsed);
  }

  const nextContinuation = feed.continuation
    ? storeContinuation(createHomeContinuationHandle(yt, feed.continuation))
    : undefined;

  return {
    sections,
    continuation: nextContinuation,
    authenticated: Boolean(getActiveGoogleCookie()),
  };
}

export async function getSearchSuggestions(query: string): Promise<string[]> {
  const q = query.trim();
  if (!q) return [];
  const yt = await getInnertube();
  const sections = await yt.music.getSearchSuggestions(q);
  const results: string[] = [];
  const seen = new Set<string>();

  for (const sec of sections ?? []) {
    for (const item of (sec as AnyNode).contents ?? []) {
      const candidate =
        textOf((item as AnyNode).suggestion) ||
        textOf((item as AnyNode).title) ||
        textOf((item as AnyNode).query);
      if (candidate && !seen.has(candidate.toLowerCase())) {
        seen.add(candidate.toLowerCase());
        results.push(candidate);
        if (results.length >= 10) return results;
      }
    }
  }
  return results;
}

const FILTER_MAP: Record<SearchFilter, Types.MusicSearchType> = {
  all: 'all',
  songs: 'song',
  playlists: 'playlist',
  albums: 'album',
  artists: 'artist',
};

export async function searchMusic(query: string, filter: SearchFilter = 'all'): Promise<SearchResponse> {
  const q = query.trim();
  if (!q) {
    return { query: '', filter, tracks: [], collections: [], sections: [] };
  }

  const yt = await getInnertube();
  const mappedType = FILTER_MAP[filter] ?? 'all';
  const res = await yt.music.search(q, mappedType === 'all' ? undefined : { type: mappedType });

  const sections: MusicShelf[] = [];
  const tracks: TrackItem[] = [];
  const collections: CollectionItem[] = [];
  const seenTracks = new Set<string>();
  const seenCollections = new Set<string>();

  for (const content of (res.contents ?? []) as AnyNode[]) {
    const parsed = parseMusicShelfSection(content);
    if (!parsed) continue;
    sections.push(parsed);

    for (const item of parsed.items) {
      if (item.kind === 'track') {
        if (!seenTracks.has(item.track.videoId)) {
          seenTracks.add(item.track.videoId);
          tracks.push(item.track);
        }
      } else {
        const key = `${item.collection.type}:${item.collection.id}`;
        if (!seenCollections.has(key)) {
          seenCollections.add(key);
          collections.push(item.collection);
        }
      }
    }
  }

  return {
    query: q,
    filter,
    tracks,
    collections,
    sections,
  };
}

function collectCollectionsFromLibraryPage(page: AnyNode, playlists: CollectionItem[], albums: CollectionItem[], seen: Set<string>): void {
  const contents: AnyNode[] = Array.isArray(page?.contents) ? page.contents : [];
  for (const container of contents) {
    const items: AnyNode[] = Array.isArray(container?.items)
      ? container.items
      : Array.isArray(container?.contents)
        ? container.contents
        : [];
    for (const raw of items) {
      const parsed = parseShelfNode(raw);
      if (!parsed || parsed.kind !== 'collection') continue;
      const col = parsed.collection;
      const key = `${col.type}:${col.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (col.type === 'album') {
        albums.push(col);
      } else if (col.type === 'playlist') {
        playlists.push(col);
      }
    }
  }
}

function collectTracksFromParsedHistory(node: AnyNode, out: TrackItem[], seen: Set<string>, limit: number): void {
  if (!node || typeof node !== 'object' || out.length >= limit) return;

  if (Array.isArray(node)) {
    for (const item of node) {
      collectTracksFromParsedHistory(item, out, seen, limit);
      if (out.length >= limit) return;
    }
    return;
  }

  const nodeType = String(node.type || '');
  if (nodeType === 'MusicResponsiveListItem') {
    const parsed = parseResponsiveListItem(node);
    if (parsed?.kind === 'track' && !seen.has(parsed.track.videoId)) {
      seen.add(parsed.track.videoId);
      out.push(parsed.track);
    }
    return;
  }

  // Walk common parsed container branches in order
  const childKeys = ['contents', 'tabs', 'content', 'sections', 'items', 'shelves'];
  for (const key of childKeys) {
    if (node[key]) {
      collectTracksFromParsedHistory(node[key], out, seen, limit);
      if (out.length >= limit) return;
    }
  }
}

function collectTracksFromRawHistoryJson(node: AnyNode, out: TrackItem[], seen: Set<string>, limit: number): void {
  if (!node || typeof node !== 'object' || out.length >= limit) return;

  if (Array.isArray(node)) {
    for (const item of node) {
      collectTracksFromRawHistoryJson(item, out, seen, limit);
      if (out.length >= limit) return;
    }
    return;
  }

  const renderer = node.musicResponsiveListItemRenderer;
  if (renderer && typeof renderer === 'object') {
    const videoId: string =
      renderer.playlistItemData?.videoId ||
      renderer.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint?.videoId ||
      renderer.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.[0]?.navigationEndpoint?.watchEndpoint?.videoId ||
      '';
    const titleRuns: AnyNode[] =
      renderer.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs ?? [];
    const title = titleRuns.map((r) => String(r?.text || '')).join('').trim();

    if (videoId && title && !seen.has(videoId)) {
      seen.add(videoId);
      const subRuns: AnyNode[] =
        renderer.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs ?? [];
      const artists: ArtistRef[] = [];
      let album: AlbumRef | undefined;
      let durationText: string | undefined;

      for (const run of subRuns) {
        const txt = String(run?.text || '').trim();
        if (!txt || txt === '•' || txt === ',' || txt === '&' || txt === '、') continue;
        if (/^\d+:\d{2}(:\d{2})?$/.test(txt)) {
          durationText = txt;
          continue;
        }
        const browseId: string = run?.navigationEndpoint?.browseEndpoint?.browseId || '';
        if (browseId.startsWith('MPRE')) {
          if (!album) album = { name: txt, id: browseId };
          continue;
        }
        if (browseId.startsWith('UC') || browseId.startsWith('MPAD')) {
          artists.push({ name: txt, id: browseId });
        }
      }
      if (artists.length === 0) {
        const fallbackArtist = subRuns
          .map((r) => String(r?.text || '').trim())
          .find((s) => s && s !== '•' && !/^\d+:\d{2}(:\d{2})?$/.test(s));
        if (fallbackArtist) artists.push({ name: fallbackArtist });
      }

      const fixedRuns: AnyNode[] =
        renderer.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer?.text?.runs ?? [];
      const fixedDur = fixedRuns.map((r) => String(r?.text || '')).join('').trim();
      const finalDurText = fixedDur || durationText;
      const durationSec = parseDurationToSec(finalDurText);

      const thumbs: AnyNode[] =
        renderer.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails ?? [];
      const rawThumb = thumbs[thumbs.length - 1]?.url;

      out.push({
        videoId,
        title,
        artists,
        album,
        durationSec,
        durationText: finalDurText || formatDuration(durationSec),
        thumbnail: rawThumb ? proxyImgUrl(rawThumb) : '',
      });
    }
    return;
  }

  for (const val of Object.values(node)) {
    if (val && typeof val === 'object') {
      collectTracksFromRawHistoryJson(val, out, seen, limit);
      if (out.length >= limit) return;
    }
  }
}

export async function getCloudHistory(limit = 50): Promise<TrackItem[]> {
  if (!getActiveGoogleCookie()) return [];

  try {
    const yt = await getInnertube();
    const response = await yt.actions.execute('/browse', {
      browseId: 'FEmusic_history',
      client: 'YTMUSIC',
    });

    const tracks: TrackItem[] = [];
    const seen = new Set<string>();

    try {
      const parsed = Parser.parseResponse(response.data);
      collectTracksFromParsedHistory(parsed, tracks, seen, limit);
    } catch {
      // Fallback to raw JSON traversal below
    }

    if (tracks.length === 0 && response?.data) {
      collectTracksFromRawHistoryJson(response.data, tracks, seen, limit);
    }

    return tracks;
  } catch (err) {
    console.warn('[ytm] getCloudHistory failed:', err instanceof Error ? err.message : err);
    return [];
  }
}

const RECENT_LOCAL_PRIORITY_MS = 15 * 60 * 1000; // 15 minutes
const HISTORY_CACHE_TTL_MS = 45 * 1000;

interface CachedHistorySnapshot {
  cloudHistory: TrackItem[];
  localHistory: TrackItem[];
  merged: TrackItem[];
  authenticated: boolean;
  expiresAt: number;
}

const historySnapshotCache = new Map<string, CachedHistorySnapshot>();
const MAX_HISTORY_SNAPSHOTS = 32;

export function invalidateHistoryCache(accountKey?: string): void {
  if (accountKey) {
    historySnapshotCache.delete(accountKey);
    return;
  }
  historySnapshotCache.clear();
}

export async function reportPlaybackToYtm(videoId: string): Promise<void> {
  if (!videoId || !getActiveGoogleCookie()) return;
  try {
    const yt = await getInnertube();
    const info = await yt.music.getInfo(videoId);
    await info.addToWatchHistory();
  } catch (err) {
    console.warn('[ytm] reportPlaybackToYtm failed:', err instanceof Error ? err.message : err);
  }
}

function mergeHistories(
  cloudHistory: TrackItem[],
  localWithMeta: Array<{ track: TrackItem; playedAt: number }>,
  limit = 150,
): TrackItem[] {
  const now = Date.now();
  const recentLocal: TrackItem[] = [];
  const olderLocal: TrackItem[] = [];

  for (const entry of localWithMeta) {
    if (now - entry.playedAt <= RECENT_LOCAL_PRIORITY_MS) {
      recentLocal.push(entry.track);
    } else {
      olderLocal.push(entry.track);
    }
  }

  const merged: TrackItem[] = [];
  const seen = new Set<string>();

  // Priority: tracks just played on this car (<15m) -> cloud history (phone/all devices) -> older car history
  for (const track of [...recentLocal, ...cloudHistory, ...olderLocal]) {
    if (!track.videoId || seen.has(track.videoId)) continue;
    seen.add(track.videoId);
    merged.push(track);
    if (merged.length >= limit) break;
  }

  return merged;
}

export async function getMergedHistory(options?: {
  offset?: number;
  limit?: number;
  refresh?: boolean;
}): Promise<HistoryResponse> {
  const offset = Math.max(0, Math.floor(options?.offset ?? 0));
  const limit = Math.min(100, Math.max(1, Math.floor(options?.limit ?? 20)));
  const shouldRefresh = Boolean(options?.refresh);

  const now = Date.now();
  const accountKey = getActiveAccountKey();
  let snapshot = historySnapshotCache.get(accountKey);

  if (!snapshot || shouldRefresh || snapshot.expiresAt <= now) {
    const localWithMeta = getPlayHistoryWithMeta(100, accountKey);
    const localHistory = localWithMeta.map((e) => e.track);
    const authenticated = Boolean(getActiveGoogleCookie());
    const cloudHistory = authenticated ? await getCloudHistory(100) : [];
    const merged = mergeHistories(cloudHistory, localWithMeta, 150);

    snapshot = {
      cloudHistory,
      localHistory,
      merged,
      authenticated,
      expiresAt: now + HISTORY_CACHE_TTL_MS,
    };
    if (historySnapshotCache.has(accountKey)) {
      historySnapshotCache.delete(accountKey);
    } else if (historySnapshotCache.size >= MAX_HISTORY_SNAPSHOTS) {
      const oldest = historySnapshotCache.keys().next().value;
      if (oldest) historySnapshotCache.delete(oldest);
    }
    historySnapshotCache.set(accountKey, snapshot);
  }

  const pageSlice = snapshot.merged.slice(offset, offset + limit);
  const total = snapshot.merged.length;

  return {
    cloudHistory: offset === 0 ? snapshot.cloudHistory.slice(0, 20) : [],
    localHistory: offset === 0 ? snapshot.localHistory.slice(0, 20) : [],
    history: pageSlice,
    total,
    offset,
    limit,
    hasMore: offset + pageSlice.length < total,
    authenticated: snapshot.authenticated,
  };
}

export async function getLibrary(): Promise<LibraryResponse> {
  const accountKey = getActiveAccountKey();
  const localWithMeta = getPlayHistoryWithMeta(50, accountKey);
  const localHistory = localWithMeta.map((e) => e.track);
  const hasCookie = Boolean(getActiveGoogleCookie());
  if (!hasCookie) {
    return {
      likedPlaylistId: 'LM',
      playlists: [],
      albums: [],
      history: localHistory,
      cloudHistory: [],
      authenticated: false,
    };
  }

  const playlists: CollectionItem[] = [];
  const albums: CollectionItem[] = [];
  const seen = new Set<string>();

  const cloudHistoryPromise = getCloudHistory(50);

  try {
    const yt = await getInnertube();
    const lib = await yt.music.getLibrary();
    collectCollectionsFromLibraryPage(lib, playlists, albums, seen);

    // Try fetching dedicated playlists and albums tabs via library filters if available
    const filterNames = lib.filters ?? [];
    const playlistFilter = filterNames.find((f) => /playlist|播放列表|歌单/i.test(f));
    const albumFilter = filterNames.find((f) => /album|专辑/i.test(f));

    const extraCalls: Promise<void>[] = [];
    if (playlistFilter) {
      extraCalls.push(
        lib
          .applyFilter(playlistFilter)
          .then((filtered) => collectCollectionsFromLibraryPage(filtered, playlists, albums, seen))
          .catch(() => {}),
      );
    }
    if (albumFilter) {
      extraCalls.push(
        lib
          .applyFilter(albumFilter)
          .then((filtered) => collectCollectionsFromLibraryPage(filtered, playlists, albums, seen))
          .catch(() => {}),
      );
    }
    if (extraCalls.length > 0) {
      await Promise.all(extraCalls);
    }
  } catch (err) {
    console.warn('[ytm] getLibrary failed:', err instanceof Error ? err.message : err);
  }

  const cloudHistory = await cloudHistoryPromise;
  const history = mergeHistories(cloudHistory, localWithMeta, 50);

  return {
    likedPlaylistId: 'LM',
    playlists,
    albums,
    history,
    cloudHistory,
    authenticated: true,
  };
}

function extractHeaderMetadata(header: AnyNode | undefined, background: AnyNode | undefined) {
  if (!header) {
    return {
      title: '播放列表',
      subtitle: undefined,
      description: undefined,
      trackCountText: undefined,
      thumbnail: pickThumbnailUrl(background),
    };
  }
  // MusicEditablePlaylistDetailHeader wraps an inner `header`
  const h: AnyNode = header.header ?? header;
  const title = textOf(h.title) || '播放列表';
  const subtitle = textOf(h.subtitle) || textOf(h.strapline_text_one) || undefined;
  const description = textOf(h.description) || undefined;
  const trackCountText = textOf(h.second_subtitle) || textOf(h.song_count) || undefined;
  const thumbnail =
    pickThumbnailUrl(h.thumbnail) ||
    pickThumbnailUrl(background) ||
    '';

  return { title, subtitle, description, trackCountText, thumbnail };
}

export async function getPlaylist(id: string, continuationToken?: string): Promise<PlaylistDetailResponse> {
  const yt = await getInnertube();

  if (continuationToken) {
    const cached = getContinuationEntry(continuationToken);
    if (!cached) {
      return {
        id,
        type: 'playlist',
        title: '',
        thumbnail: '',
        tracks: [],
      };
    }
    const nextPage = await cached.getContinuation();
    const tracks: TrackItem[] = [];
    for (const item of (nextPage.items ?? nextPage.contents ?? []) as AnyNode[]) {
      const parsed = parseResponsiveListItem(item, { playlistId: id });
      if (parsed?.kind === 'track') tracks.push(parsed.track);
    }
    return {
      id,
      type: 'playlist',
      title: '',
      thumbnail: '',
      tracks,
      continuation: storeContinuation(nextPage),
    };
  }

  const playlist = await yt.music.getPlaylist(id);
  const meta = extractHeaderMetadata(playlist.header as AnyNode, playlist.background as AnyNode);
  const tracks: TrackItem[] = [];

  for (const item of (playlist.items ?? []) as AnyNode[]) {
    const parsed = parseResponsiveListItem(item, {
      playlistId: id.startsWith('VL') ? id.slice(2) : id,
      thumbnail: meta.thumbnail,
    });
    if (parsed?.kind === 'track') {
      tracks.push(parsed.track);
    }
  }

  return {
    id,
    type: 'playlist',
    title: meta.title,
    subtitle: meta.subtitle,
    description: meta.description,
    thumbnail: meta.thumbnail || tracks[0]?.thumbnail || '',
    trackCountText: meta.trackCountText || `${tracks.length} 首歌曲`,
    tracks,
    continuation: storeContinuation(playlist as any),
  };
}

export async function getAlbum(id: string): Promise<PlaylistDetailResponse> {
  const yt = await getInnertube();

  // If caller passed a playlist-style album ID (e.g., OLAK...), route through getPlaylist
  if (!id.startsWith('MPR') && !id.startsWith('FEmusic_library_privately_owned_release')) {
    const pl = await getPlaylist(id);
    return { ...pl, type: 'album' };
  }

  const album = await yt.music.getAlbum(id);
  const meta = extractHeaderMetadata(album.header as AnyNode, album.background as AnyNode);
  const albumRef: AlbumRef = { name: meta.title, id };

  const headerArtists: ArtistRef[] = [];
  const headerObj = album.header as AnyNode;
  if (Array.isArray(headerObj?.strapline_text_one?.runs) && headerObj.strapline_text_one.runs.length > 0) {
    for (const run of headerObj.strapline_text_one.runs) {
      const name = textOf(run?.text);
      if (!name || name === '•' || name === ',' || name === '&' || name === '、') continue;
      const browseId = run?.endpoint?.payload?.browseId || headerObj.strapline_text_one?.endpoint?.payload?.browseId || undefined;
      headerArtists.push({ name, id: browseId });
    }
  } else if (headerObj?.strapline_text_one) {
    const artistName = textOf(headerObj.strapline_text_one);
    if (artistName) {
      headerArtists.push({
        name: artistName,
        id: headerObj.strapline_text_one?.endpoint?.payload?.browseId || undefined,
      });
    }
  } else if (meta.subtitle) {
    const parts = meta.subtitle
      .split('•')
      .map((s) => s.trim())
      .filter((s) => s && !/^(album|ep|single|专辑|单曲|\d{4}年?)$/i.test(s));
    if (parts[0]) headerArtists.push({ name: parts[0] });
  }

  const tracks: TrackItem[] = [];
  for (const item of (album.contents ?? []) as AnyNode[]) {
    const parsed = parseResponsiveListItem(item, {
      thumbnail: meta.thumbnail,
      album: albumRef,
      artists: headerArtists,
    });
    if (parsed?.kind === 'track') {
      tracks.push(parsed.track);
    }
  }

  return {
    id,
    type: 'album',
    title: meta.title,
    subtitle: meta.subtitle,
    description: meta.description,
    thumbnail: meta.thumbnail || tracks[0]?.thumbnail || '',
    trackCountText: meta.trackCountText || `${tracks.length} 首歌曲`,
    artists: headerArtists.length > 0 ? headerArtists : undefined,
    tracks,
  };
}

export async function getArtist(id: string): Promise<ArtistDetailResponse> {
  const yt = await getInnertube();
  const artist = await yt.music.getArtist(id);
  const header = artist.header as AnyNode | undefined;

  const name = textOf(header?.title) || '未知歌手';
  const description = textOf(header?.description) || undefined;
  const thumbnail = pickThumbnailUrl(header?.thumbnail);
  const subtitle =
    textOf(header?.subscription_button?.subscriber_count_text) ||
    textOf(header?.subscription_button?.short_subscriber_count_text) ||
    textOf(header?.monthly_listener_count) ||
    undefined;

  const radioPayload = header?.start_radio_button?.endpoint?.payload ?? header?.play_button?.endpoint?.payload;
  const radioVideoId: string | undefined = radioPayload?.videoId || undefined;
  const radioPlaylistId: string | undefined = radioPayload?.playlistId || undefined;

  const artistRef: ArtistRef = { name, id };

  const topSongs: TrackItem[] = [];
  let topSongsPlaylistId: string | undefined;
  const albums: CollectionItem[] = [];
  const singles: CollectionItem[] = [];
  const playlists: CollectionItem[] = [];
  const relatedArtists: CollectionItem[] = [];

  const seenTracks = new Set<string>();
  const seenCols = new Set<string>();

  for (const sec of (artist.sections ?? []) as AnyNode[]) {
    const secTitle = textOf(sec?.header?.title) || textOf(sec?.title) || '';
    const secContents: AnyNode[] = Array.isArray(sec?.contents) ? sec.contents : [];
    const lowerTitle = secTitle.toLowerCase();

    // Capture "See all top songs" playlist/browse endpoint if available
    if (
      !topSongsPlaylistId &&
      (/热门|songs|歌曲|top/i.test(lowerTitle) || getNodeType(sec) === 'MusicShelf')
    ) {
      const morePayload =
        sec?.bottom_endpoint?.payload ??
        sec?.endpoint?.payload ??
        sec?.header?.more_content?.endpoint?.payload;
      const moreBrowseId: string | undefined = morePayload?.browseId || morePayload?.playlistId;
      if (moreBrowseId && (moreBrowseId.startsWith('VL') || moreBrowseId.startsWith('OLAK') || moreBrowseId.startsWith('PL'))) {
        topSongsPlaylistId = moreBrowseId;
      }
    }

    for (const rawItem of secContents) {
      const parsed = parseShelfNode(rawItem, { artists: [artistRef] });
      if (!parsed) continue;

      if (parsed.kind === 'track') {
        if (!seenTracks.has(parsed.track.videoId)) {
          seenTracks.add(parsed.track.videoId);
          // Only collect into topSongs if it's from the songs shelf or we don't have songs yet
          if (!/视频|videos?/i.test(lowerTitle)) {
            topSongs.push(parsed.track);
          }
        }
      } else {
        const col = parsed.collection;
        const key = `${col.type}:${col.id}`;
        if (seenCols.has(key)) continue;
        seenCols.add(key);

        if (col.type === 'artist' || /粉丝可能还会喜欢|fans might also like|similar|相似/i.test(lowerTitle)) {
          relatedArtists.push({ ...col, type: 'artist' });
        } else if (/单曲|singles?|ep/i.test(lowerTitle)) {
          singles.push({ ...col, type: 'album' });
        } else if (col.type === 'album' || /专辑|albums?/i.test(lowerTitle)) {
          albums.push({ ...col, type: 'album' });
        } else {
          playlists.push(col);
        }
      }
    }
  }

  return {
    id,
    name,
    subtitle,
    description,
    thumbnail: thumbnail || topSongs[0]?.thumbnail || albums[0]?.thumbnail || '',
    topSongs,
    topSongsPlaylistId,
    radioVideoId,
    radioPlaylistId,
    albums,
    singles,
    playlists,
    relatedArtists,
  };
}

export async function getNextQueue(videoId: string, playlistId?: string): Promise<NextQueueResponse> {
  const yt = await getInnertube();
  let panel: AnyNode | null = null;

  // If a playlistId is explicitly provided, query /next with playlistId first
  if (playlistId) {
    try {
      const response = await yt.actions.execute('/next', {
        videoId,
        playlistId,
        isAudioOnly: true,
        enablePersistentPlaylistPanel: true,
        client: 'YTMUSIC',
        parse: true,
      });
      const panels = (response as AnyNode).contents_memo?.get?.('PlaylistPanel');
      if (Array.isArray(panels) && panels.length > 0) {
        panel = panels[0];
      }
    } catch {
      // Fallback to getUpNext
    }
  }

  if (!panel) {
    try {
      panel = (await yt.music.getUpNext(videoId, true)) as AnyNode;
    } catch (err) {
      // Retry without automix if automix lookup fails
      try {
        panel = (await yt.music.getUpNext(videoId, false)) as AnyNode;
      } catch {
        console.warn('[ytm] getNextQueue failed:', err instanceof Error ? err.message : err);
        return { tracks: [], playlistId };
      }
    }
  }

  const resolvedPlaylistId: string | undefined = panel?.playlist_id || playlistId || undefined;
  const tracks: TrackItem[] = [];
  const seen = new Set<string>();

  for (const node of (panel?.contents ?? []) as AnyNode[]) {
    const track = parsePlaylistPanelVideo(node, resolvedPlaylistId);
    if (!track) continue;
    if (seen.has(track.videoId)) continue;
    seen.add(track.videoId);
    tracks.push(track);
  }

  return {
    tracks,
    playlistId: resolvedPlaylistId,
  };
}

export async function setLikeStatus(
  videoId: string,
  status: 'like' | 'indifferent' | 'dislike',
): Promise<void> {
  if (!getActiveGoogleCookie()) {
    throw new Error('需要配置 Google 账号后才能收藏/点赞歌曲');
  }
  const yt = await getInnertube();
  // Call InnerTube like endpoints directly with target: { videoId }
  // (youtubei.js v18.3.0 InteractionManager passes target as a raw string which triggers HTTP 400).
  const endpoint =
    status === 'like'
      ? '/like/like'
      : status === 'dislike'
        ? '/like/dislike'
        : '/like/removelike';
  await yt.actions.execute(endpoint, {
    target: { videoId },
    client: 'YTMUSIC',
  });
}

export async function getNativeLyrics(videoId: string): Promise<string | null> {
  try {
    const yt = await getInnertube();
    const shelf = await yt.music.getLyrics(videoId);
    const text = textOf(shelf?.description);
    return text || null;
  } catch {
    return null;
  }
}
