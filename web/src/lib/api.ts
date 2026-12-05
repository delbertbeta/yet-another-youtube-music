import type {
  AdminOverviewResponse,
  AppSettings,
  ArtistDetailResponse,
  AuthStatusResponse,
  FuriganaTestResponse,
  GoogleAccountInfo,
  HistoryResponse,
  HomeResponse,
  JevTestResponse,
  LibraryResponse,
  LyricsResponse,
  NextQueueResponse,
  PlaylistDetailResponse,
  RemoteCommandPayload,
  SearchFilter,
  SearchResponse,
  StreamTestResponse,
  SyncDevicesResponse,
  SyncDeviceState,
  TrackItem,
} from '../../../shared/types';
import { formatArtists } from './format';
import {
  deleteCachedLyricsIdb,
  getCachedLyricsIdb,
  setCachedLyricsIdb,
} from './localCache';

export class ApiError extends Error {
  status: number;
  data?: unknown;

  constructor(message: string, status: number, data?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(path, {
    ...init,
    headers,
    credentials: 'same-origin',
  });

  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (!res.ok) {
    const errObj = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    const msg =
      (typeof errObj.error === 'string' && errObj.error) ||
      (typeof errObj.message === 'string' && errObj.message) ||
      `请求失败 (${res.status})`;
    throw new ApiError(msg, res.status, data);
  }

  return data as T;
}

// ============================================================================
// Auth
// ============================================================================

export function getAuthStatus(): Promise<AuthStatusResponse> {
  return request<AuthStatusResponse>('/api/auth/status');
}

export function carLogin(password: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>('/api/auth/car/login', {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
}

export function carLogout(): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>('/api/auth/car/logout', {
    method: 'POST',
  });
}

export function adminSetup(
  adminPassword: string,
  carPassword: string,
  carPinMode = true
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>('/api/auth/admin/setup', {
    method: 'POST',
    body: JSON.stringify({ adminPassword, carPassword, carPinMode }),
  });
}

export function adminLogin(password: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>('/api/auth/admin/login', {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
}

export function adminLogout(): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>('/api/auth/admin/logout', {
    method: 'POST',
  });
}

export function saveDeviceGoogleAuth(
  cookie: string
): Promise<{ ok: boolean; account?: GoogleAccountInfo | null; error?: string }> {
  return request('/api/auth/device-google-auth', {
    method: 'POST',
    body: JSON.stringify({ cookie }),
  });
}

export function verifyDeviceGoogleAuth(): Promise<{
  ok: boolean;
  account?: GoogleAccountInfo | null;
  error?: string;
}> {
  return request('/api/auth/device-google-auth/verify', {
    method: 'POST',
  });
}

export function deleteDeviceGoogleAuth(): Promise<{ ok: boolean }> {
  return request('/api/auth/device-google-auth', {
    method: 'DELETE',
  });
}

// ============================================================================
// Music
// ============================================================================

export function getHome(continuation?: string): Promise<HomeResponse> {
  const params = new URLSearchParams();
  if (continuation) params.set('continuation', continuation);
  const qs = params.toString();
  return request<HomeResponse>(`/api/music/home${qs ? `?${qs}` : ''}`);
}

export function searchMusic(
  q: string,
  filter: SearchFilter = 'all'
): Promise<SearchResponse> {
  const params = new URLSearchParams({ q, filter });
  return request<SearchResponse>(`/api/music/search?${params.toString()}`);
}

export async function getSuggestions(q: string): Promise<string[]> {
  const params = new URLSearchParams({ q });
  const data = await request<string[] | { suggestions: string[] }>(
    `/api/music/suggestions?${params.toString()}`
  );
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.suggestions)) return data.suggestions;
  return [];
}

export function getLibrary(): Promise<LibraryResponse> {
  return request<LibraryResponse>('/api/music/library');
}

export function getHistory(options?: {
  offset?: number;
  limit?: number;
  refresh?: boolean;
}): Promise<HistoryResponse> {
  const params = new URLSearchParams();
  if (options?.offset !== undefined) params.set('offset', String(options.offset));
  if (options?.limit !== undefined) params.set('limit', String(options.limit));
  if (options?.refresh) params.set('refresh', '1');
  const qs = params.toString();
  return request<HistoryResponse>(`/api/music/history${qs ? `?${qs}` : ''}`);
}

const COLLECTION_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const COLLECTION_CACHE_MAX = 30;
const LYRICS_CACHE_MAX = 80;

const collectionCache = new Map<string, { data: PlaylistDetailResponse; ts: number }>();
const collectionInFlight = new Map<string, Promise<PlaylistDetailResponse>>();
const lyricsCache = new Map<string, LyricsResponse>();
const lyricsInFlight = new Map<string, Promise<LyricsResponse>>();

function collectionCacheKey(type: 'playlist' | 'album', id: string): string {
  return `${type}:${id}`;
}

export function getCachedCollection(
  type: 'playlist' | 'album',
  id: string
): PlaylistDetailResponse | undefined {
  const key = collectionCacheKey(type, id);
  const entry = collectionCache.get(key);
  if (!entry) return undefined;
  if (Date.now() - entry.ts > COLLECTION_CACHE_TTL_MS) {
    collectionCache.delete(key);
    return undefined;
  }
  return entry.data;
}

function setCachedCollection(
  type: 'playlist' | 'album',
  id: string,
  data: PlaylistDetailResponse
): void {
  const key = collectionCacheKey(type, id);
  if (collectionCache.has(key)) {
    collectionCache.delete(key);
  } else if (collectionCache.size >= COLLECTION_CACHE_MAX) {
    const oldest = collectionCache.keys().next().value;
    if (oldest !== undefined) collectionCache.delete(oldest);
  }
  collectionCache.set(key, { data, ts: Date.now() });
}

export function updateCachedCollection(
  type: 'playlist' | 'album',
  id: string,
  data: PlaylistDetailResponse
): void {
  setCachedCollection(type, id, data);
}

export function getPlaylist(
  id: string,
  continuation?: string,
  options?: { forceRefresh?: boolean }
): Promise<PlaylistDetailResponse> {
  if (!continuation) {
    if (!options?.forceRefresh) {
      const cached = getCachedCollection('playlist', id);
      if (cached) return Promise.resolve(cached);
      const pending = collectionInFlight.get(collectionCacheKey('playlist', id));
      if (pending) return pending;
    }

    const key = collectionCacheKey('playlist', id);
    const req = request<PlaylistDetailResponse>(
      `/api/music/playlist/${encodeURIComponent(id)}`
    ).then((data) => {
      setCachedCollection('playlist', id, data);
      return data;
    });
    collectionInFlight.set(key, req);
    req.finally(() => {
      if (collectionInFlight.get(key) === req) {
        collectionInFlight.delete(key);
      }
    });
    return req;
  }

  const params = new URLSearchParams();
  params.set('continuation', continuation);
  return request<PlaylistDetailResponse>(
    `/api/music/playlist/${encodeURIComponent(id)}?${params.toString()}`
  );
}

export function getAlbum(
  id: string,
  options?: { forceRefresh?: boolean }
): Promise<PlaylistDetailResponse> {
  if (!options?.forceRefresh) {
    const cached = getCachedCollection('album', id);
    if (cached) return Promise.resolve(cached);
    const pending = collectionInFlight.get(collectionCacheKey('album', id));
    if (pending) return pending;
  }

  const key = collectionCacheKey('album', id);
  const req = request<PlaylistDetailResponse>(
    `/api/music/album/${encodeURIComponent(id)}`
  ).then((data) => {
    setCachedCollection('album', id, data);
    return data;
  });
  collectionInFlight.set(key, req);
  req.finally(() => {
    if (collectionInFlight.get(key) === req) {
      collectionInFlight.delete(key);
    }
  });
  return req;
}

export function preloadCollection(
  type: 'playlist' | 'album',
  id: string
): Promise<PlaylistDetailResponse | null> {
  if (!id) return Promise.resolve(null);
  const cached = getCachedCollection(type, id);
  if (cached) return Promise.resolve(cached);
  const task = type === 'album' ? getAlbum(id) : getPlaylist(id);
  return task.catch(() => null);
}

export function getArtist(id: string): Promise<ArtistDetailResponse> {
  return request<ArtistDetailResponse>(
    `/api/music/artist/${encodeURIComponent(id)}`
  );
}

export function getNextQueue(
  videoId: string,
  playlistId?: string
): Promise<NextQueueResponse> {
  const params = new URLSearchParams({ videoId });
  if (playlistId) params.set('playlistId', playlistId);
  return request<NextQueueResponse>(`/api/music/next?${params.toString()}`);
}

export type LikeStatus = 'like' | 'indifferent' | 'dislike';

export function setLike(
  videoId: string,
  status: LikeStatus
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>('/api/music/like', {
    method: 'POST',
    body: JSON.stringify({ videoId, status }),
  });
}

export function recordHistory(track: TrackItem): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>('/api/music/history', {
    method: 'POST',
    body: JSON.stringify({ track }),
  });
}

export function preheatStream(videoId: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    `/api/music/preheat/${encodeURIComponent(videoId)}`
  );
}

export function getStreamUrl(videoId: string, retryAttempt = 0): string {
  const base = `/api/stream/${encodeURIComponent(videoId)}`;
  if (retryAttempt > 0) {
    return `${base}?_retry=${retryAttempt}&_ts=${Date.now()}`;
  }
  return base;
}

export function getCachedLyricsClient(videoId: string): LyricsResponse | undefined {
  return lyricsCache.get(videoId);
}

export function invalidateClientLyricsCache(videoId?: string): void {
  if (videoId) {
    lyricsCache.delete(videoId);
    void deleteCachedLyricsIdb(videoId);
  } else {
    lyricsCache.clear();
    void deleteCachedLyricsIdb();
  }
}

function setCachedLyricsClient(videoId: string, data: LyricsResponse): void {
  if (lyricsCache.has(videoId)) {
    lyricsCache.delete(videoId);
  } else if (lyricsCache.size >= LYRICS_CACHE_MAX) {
    const oldest = lyricsCache.keys().next().value;
    if (oldest !== undefined) lyricsCache.delete(oldest);
  }
  lyricsCache.set(videoId, data);
}

export function getLyrics(
  track: TrackItem,
  options?: { bypassCache?: boolean }
): Promise<LyricsResponse> {
  const videoId = track.videoId;
  if (!options?.bypassCache) {
    const cached = lyricsCache.get(videoId);
    if (cached) return Promise.resolve(cached);
    const pending = lyricsInFlight.get(videoId);
    if (pending) return pending;
  }

  const req = (async (): Promise<LyricsResponse> => {
    if (!options?.bypassCache) {
      const idbCached = await getCachedLyricsIdb(videoId);
      if (idbCached && idbCached.furiganaStatus !== 'pending') {
        setCachedLyricsClient(videoId, idbCached);
        return idbCached;
      }
    }

    const params = new URLSearchParams();
    if (track.title) params.set('title', track.title);
    const artist = formatArtists(track.artists);
    if (artist && artist !== '未知歌手') params.set('artist', artist);
    if (track.album?.name) params.set('album', track.album.name);
    if (track.durationSec && track.durationSec > 0) {
      params.set('duration', String(Math.round(track.durationSec)));
    }
    const qs = params.toString();
    const res = await request<LyricsResponse>(
      `/api/lyrics/${encodeURIComponent(videoId)}${qs ? `?${qs}` : ''}`
    );
    setCachedLyricsClient(videoId, res);
    void setCachedLyricsIdb(videoId, res);
    return res;
  })();

  lyricsInFlight.set(videoId, req);
  req.finally(() => {
    if (lyricsInFlight.get(videoId) === req) {
      lyricsInFlight.delete(videoId);
    }
  });
  return req;
}

export function preloadLyrics(track: TrackItem | null | undefined): Promise<LyricsResponse | null> {
  if (!track?.videoId) return Promise.resolve(null);
  const cached = lyricsCache.get(track.videoId);
  if (cached) return Promise.resolve(cached);
  return getLyrics(track).catch(() => null);
}

// ============================================================================
// Admin
// ============================================================================

export function getAdminOverview(): Promise<AdminOverviewResponse> {
  return request<AdminOverviewResponse>('/api/admin/overview');
}

export function saveGoogleAuth(
  cookie: string
): Promise<{ ok: boolean; account?: GoogleAccountInfo | null; error?: string }> {
  return request('/api/admin/google-auth', {
    method: 'POST',
    body: JSON.stringify({ cookie }),
  });
}

export function verifyGoogleAuth(): Promise<{
  ok: boolean;
  valid?: boolean;
  account?: GoogleAccountInfo | null;
  error?: string;
}> {
  return request('/api/admin/google-auth/verify', {
    method: 'POST',
  });
}

export function deleteGoogleAuth(): Promise<{ ok: boolean }> {
  return request('/api/admin/google-auth', {
    method: 'DELETE',
  });
}

export interface AdminSettingsUpdatePayload extends Partial<AppSettings> {
  adminPassword?: string;
  carPassword?: string;
  newAdminPassword?: string;
  newCarPassword?: string;
  llmApiKey?: string;
  clearLlmApiKey?: boolean;
  jevApiKey?: string;
  clearJevApiKey?: boolean;
}

export function updateAdminSettings(
  payload: AdminSettingsUpdatePayload
): Promise<{ ok: boolean; settings?: AppSettings }> {
  return request('/api/admin/settings', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function testStream(videoId: string): Promise<StreamTestResponse> {
  return request<StreamTestResponse>('/api/admin/test-stream', {
    method: 'POST',
    body: JSON.stringify({ videoId }),
  });
}

export function testFurigana(payload: {
  text?: string;
  title?: string;
  artist?: string;
  apiBaseUrl?: string;
  apiKey?: string;
  model?: string;
  useProxy?: boolean;
}): Promise<FuriganaTestResponse> {
  return request<FuriganaTestResponse>('/api/admin/test-furigana', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function testJev(payload: {
  apiBaseUrl?: string;
  apiKey?: string;
  model?: string;
  useProxy?: boolean;
}): Promise<JevTestResponse> {
  return request<JevTestResponse>('/api/admin/test-jev', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function clearLyricsCache(): Promise<{ ok: boolean; cleared?: number }> {
  invalidateClientLyricsCache();
  return request('/api/admin/cache/lyrics', {
    method: 'DELETE',
  });
}

// ============================================================================
// Multi-Device Sync & Follow Mode
// ============================================================================

export function getSyncDevices(): Promise<SyncDevicesResponse> {
  return request<SyncDevicesResponse>('/api/sync/devices');
}

export function pushSyncState(
  state: Omit<SyncDeviceState, 'updatedAt' | 'online'>
): Promise<{ ok: boolean; serverTime: number; commands?: RemoteCommandPayload[] }> {
  return request<{ ok: boolean; serverTime: number; commands?: RemoteCommandPayload[] }>(
    '/api/sync/state',
    {
      method: 'POST',
      body: JSON.stringify(state),
    }
  );
}

export function sendRemoteCommand(
  payload: RemoteCommandPayload & { fromDeviceId?: string }
): Promise<{ ok: boolean; delivered: boolean }> {
  return request<{ ok: boolean; delivered: boolean }>('/api/sync/command', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function deleteSyncDevice(deviceId: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    `/api/sync/devices/${encodeURIComponent(deviceId)}`,
    {
      method: 'DELETE',
    }
  );
}
