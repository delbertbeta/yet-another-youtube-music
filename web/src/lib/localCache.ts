import type { LyricsResponse, TrackItem } from '../../../shared/types';
import { formatArtists } from './format';

const DB_NAME = 'ym_local_lru_cache_v1';
const DB_VERSION = 1;
const STORE_NAME = 'entries';

const LIMIT_STORAGE_KEY = 'ym_local_cache_limit_mb_v1';
export const DEFAULT_LOCAL_CACHE_LIMIT_MB = 500;
export const MIN_LOCAL_CACHE_LIMIT_MB = 0;
export const MAX_LOCAL_CACHE_LIMIT_MB = 4096;

const MAX_SINGLE_AUDIO_BYTES = 60 * 1024 * 1024; // 60 MB cap per single track (avoid giant mixes/streams)
const MIN_VALID_AUDIO_BYTES = 16 * 1024; // 16 KB minimum to avoid caching error payloads

export type LocalCacheEntryKind = 'audio' | 'lyrics';

interface LocalCacheEntry {
  key: string; // "audio:<videoId>" | "lyrics:<videoId>"
  kind: LocalCacheEntryKind;
  videoId: string;
  size: number;
  mimeType?: string;
  blob?: Blob;
  json?: string;
  title?: string;
  artist?: string;
  createdAt: number;
  lastAccessedAt: number;
}

export interface LocalCacheStats {
  supported: boolean;
  limitMb: number;
  limitBytes: number;
  usedBytes: number;
  audioCount: number;
  lyricsCount: number;
}

export function clampCacheLimitMb(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_LOCAL_CACHE_LIMIT_MB;
  return Math.min(
    MAX_LOCAL_CACHE_LIMIT_MB,
    Math.max(MIN_LOCAL_CACHE_LIMIT_MB, Math.round(value))
  );
}

export function getLocalCacheLimitMb(): number {
  try {
    const raw = localStorage.getItem(LIMIT_STORAGE_KEY);
    if (raw === null) return DEFAULT_LOCAL_CACHE_LIMIT_MB;
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) {
      return clampCacheLimitMb(parsed);
    }
  } catch {
    // Ignore storage read errors
  }
  return DEFAULT_LOCAL_CACHE_LIMIT_MB;
}

export function getLocalCacheLimitBytes(): number {
  return getLocalCacheLimitMb() * 1024 * 1024;
}

export function isIndexedDbAvailable(): boolean {
  return typeof window !== 'undefined' && typeof window.indexedDB !== 'undefined';
}

let dbPromise: Promise<IDBDatabase | null> | null = null;
const audioDownloadInFlight = new Map<string, Promise<boolean>>();

function openCacheDb(): Promise<IDBDatabase | null> {
  if (!isIndexedDbAvailable()) return Promise.resolve(null);
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'key' });
          store.createIndex('by_lastAccessedAt', 'lastAccessedAt', { unique: false });
          store.createIndex('by_kind', 'kind', { unique: false });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        dbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        resolve(null);
      };
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });

  return dbPromise;
}

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function idbTxDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

interface EntryMeta {
  key: string;
  kind: LocalCacheEntryKind;
  size: number;
  lastAccessedAt: number;
}

async function listAllEntryMeta(db: IDBDatabase): Promise<EntryMeta[]> {
  const tx = db.transaction(STORE_NAME, 'readonly');
  const store = tx.objectStore(STORE_NAME);
  const index = store.index('by_lastAccessedAt');
  const items: EntryMeta[] = [];

  await new Promise<void>((resolve, reject) => {
    const cursorReq = index.openCursor(); // ascending by lastAccessedAt (oldest first)
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (!cursor) {
        resolve();
        return;
      }
      const val = cursor.value as LocalCacheEntry;
      items.push({
        key: val.key,
        kind: val.kind,
        size: typeof val.size === 'number' && Number.isFinite(val.size) ? val.size : 0,
        lastAccessedAt:
          typeof val.lastAccessedAt === 'number' ? val.lastAccessedAt : 0,
      });
      cursor.continue();
    };
    cursorReq.onerror = () => reject(cursorReq.error ?? new Error('Cursor failed'));
  });

  return items;
}

/**
 * Pure LRU eviction planner (oldest lastAccessedAt first) so total bytes <= maxBytes.
 * Exported for unit testing.
 */
export function selectLruEvictions(
  entriesOldestFirst: ReadonlyArray<{ key: string; size: number }>,
  maxBytes: number,
  protectedKey?: string
): string[] {
  let total = 0;
  for (const e of entriesOldestFirst) {
    total += Math.max(0, e.size);
  }
  if (total <= maxBytes) return [];

  const toDelete: string[] = [];
  for (const e of entriesOldestFirst) {
    if (total <= maxBytes) break;
    if (protectedKey && e.key === protectedKey) continue;
    toDelete.push(e.key);
    total -= Math.max(0, e.size);
  }
  return toDelete;
}

async function evictToBudget(
  db: IDBDatabase,
  maxBytes: number,
  protectedKey?: string
): Promise<void> {
  if (maxBytes <= 0) {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).clear();
    await idbTxDone(tx);
    return;
  }

  const metas = await listAllEntryMeta(db);
  const toDelete = selectLruEvictions(metas, maxBytes, protectedKey);
  if (toDelete.length === 0) return;

  const tx = db.transaction(STORE_NAME, 'readwrite');
  const store = tx.objectStore(STORE_NAME);
  for (const key of toDelete) {
    store.delete(key);
  }
  await idbTxDone(tx);
}

async function putEntryWithEviction(entry: LocalCacheEntry): Promise<boolean> {
  const limitBytes = getLocalCacheLimitBytes();
  if (limitBytes <= 0 || entry.size > limitBytes) return false;

  const db = await openCacheDb();
  if (!db) return false;

  // Pre-evict so total + entry.size fits within limitBytes
  try {
    const metas = await listAllEntryMeta(db);
    const filtered = metas.filter((m) => m.key !== entry.key);
    const targetRoom = Math.max(0, limitBytes - entry.size);
    const toDelete = selectLruEvictions(filtered, targetRoom);
    if (toDelete.length > 0) {
      const evictTx = db.transaction(STORE_NAME, 'readwrite');
      const store = evictTx.objectStore(STORE_NAME);
      for (const k of toDelete) store.delete(k);
      await idbTxDone(evictTx);
    }

    const writeTx = db.transaction(STORE_NAME, 'readwrite');
    writeTx.objectStore(STORE_NAME).put(entry);
    await idbTxDone(writeTx);
    return true;
  } catch (err) {
    // Handle browser storage quota exhaustion gracefully by freeing oldest 35% and retrying once
    if (err && typeof err === 'object' && (err as DOMException).name === 'QuotaExceededError') {
      try {
        const metas = await listAllEntryMeta(db);
        const dropCount = Math.max(1, Math.ceil(metas.length * 0.35));
        const evictTx = db.transaction(STORE_NAME, 'readwrite');
        const store = evictTx.objectStore(STORE_NAME);
        for (const m of metas.slice(0, dropCount)) {
          store.delete(m.key);
        }
        await idbTxDone(evictTx);

        const retryTx = db.transaction(STORE_NAME, 'readwrite');
        retryTx.objectStore(STORE_NAME).put(entry);
        await idbTxDone(retryTx);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }
}

async function getAndTouchEntry(key: string): Promise<LocalCacheEntry | null> {
  const db = await openCacheDb();
  if (!db) return null;

  try {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const entry = (await idbReq(store.get(key))) as LocalCacheEntry | undefined;
    if (!entry) return null;

    const now = Date.now();
    // Avoid excessive write churn if touched within the last 5 seconds
    if (now - entry.lastAccessedAt > 5_000) {
      entry.lastAccessedAt = now;
      store.put(entry);
    }
    await idbTxDone(tx);
    return entry;
  } catch {
    return null;
  }
}

async function deleteEntry(key: string): Promise<void> {
  const db = await openCacheDb();
  if (!db) return;
  try {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(key);
    await idbTxDone(tx);
  } catch {
    // Ignore delete failures
  }
}

// ============================================================================
// Public Settings & Stats API
// ============================================================================

export async function setLocalCacheLimitMb(nextMb: number): Promise<LocalCacheStats> {
  const clamped = clampCacheLimitMb(nextMb);
  try {
    localStorage.setItem(LIMIT_STORAGE_KEY, String(clamped));
  } catch {
    // Ignore storage write errors
  }

  const db = await openCacheDb();
  if (db) {
    try {
      await evictToBudget(db, clamped * 1024 * 1024);
    } catch {
      // Ignore eviction error
    }
  }
  return getLocalCacheStats();
}

export async function getLocalCacheStats(): Promise<LocalCacheStats> {
  const limitMb = getLocalCacheLimitMb();
  const limitBytes = limitMb * 1024 * 1024;
  const db = await openCacheDb();
  if (!db) {
    return {
      supported: false,
      limitMb,
      limitBytes,
      usedBytes: 0,
      audioCount: 0,
      lyricsCount: 0,
    };
  }

  try {
    const metas = await listAllEntryMeta(db);
    let usedBytes = 0;
    let audioCount = 0;
    let lyricsCount = 0;
    for (const m of metas) {
      usedBytes += m.size;
      if (m.kind === 'audio') audioCount += 1;
      else if (m.kind === 'lyrics') lyricsCount += 1;
    }
    return {
      supported: true,
      limitMb,
      limitBytes,
      usedBytes,
      audioCount,
      lyricsCount,
    };
  } catch {
    return {
      supported: true,
      limitMb,
      limitBytes,
      usedBytes: 0,
      audioCount: 0,
      lyricsCount: 0,
    };
  }
}

export async function clearLocalCache(): Promise<LocalCacheStats> {
  const db = await openCacheDb();
  if (db) {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      await idbTxDone(tx);
    } catch {
      // Ignore clear error
    }
  }
  return getLocalCacheStats();
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(0)} KB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

// ============================================================================
// Audio Blob LRU Cache
// ============================================================================

function audioKey(videoId: string): string {
  return `audio:${videoId}`;
}

export async function getCachedAudioBlob(videoId: string): Promise<Blob | null> {
  if (!videoId || getLocalCacheLimitBytes() <= 0) return null;
  const entry = await getAndTouchEntry(audioKey(videoId));
  if (!entry?.blob || entry.blob.size < MIN_VALID_AUDIO_BYTES) {
    return null;
  }
  return entry.blob;
}

export async function hasCachedAudio(videoId: string): Promise<boolean> {
  if (!videoId || getLocalCacheLimitBytes() <= 0) return false;
  const db = await openCacheDb();
  if (!db) return false;
  try {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const count = await idbReq(tx.objectStore(STORE_NAME).count(audioKey(videoId)));
    return count > 0;
  } catch {
    return false;
  }
}

export async function deleteCachedAudioBlob(videoId: string): Promise<void> {
  if (!videoId) return;
  await deleteEntry(audioKey(videoId));
}

export function cacheAudioFromStream(
  track: TrackItem,
  streamUrl: string,
  externalSignal?: AbortSignal
): Promise<boolean> {
  const videoId = track.videoId;
  const limitBytes = getLocalCacheLimitBytes();
  if (!videoId || limitBytes <= 0 || !isIndexedDbAvailable()) {
    return Promise.resolve(false);
  }

  // Skip ultra-long mixes / streams (> 25 minutes) so they don't bloat cache
  if (track.durationSec && track.durationSec > 25 * 60) {
    return Promise.resolve(false);
  }

  const existing = audioDownloadInFlight.get(videoId);
  if (existing) return existing;

  const task = (async (): Promise<boolean> => {
    try {
      if (await hasCachedAudio(videoId)) {
        return true;
      }

      const maxAllowed = Math.min(MAX_SINGLE_AUDIO_BYTES, limitBytes);
      const controller = new AbortController();
      const onExternalAbort = () => controller.abort();
      if (externalSignal) {
        if (externalSignal.aborted) return false;
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }

      try {
        const res = await fetch(streamUrl, {
          credentials: 'same-origin',
          signal: controller.signal,
        });
        if (!res.ok) return false;

        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        if (
          contentType &&
          !contentType.startsWith('audio/') &&
          !contentType.startsWith('video/mp4') &&
          !contentType.startsWith('video/webm') &&
          !contentType.startsWith('application/octet-stream')
        ) {
          controller.abort();
          return false;
        }

        const clHeader = res.headers.get('content-length');
        const declaredLength = clHeader ? Number.parseInt(clHeader, 10) : 0;
        if (declaredLength > maxAllowed) {
          controller.abort();
          return false;
        }

        const blob = await res.blob();
        if (blob.size < MIN_VALID_AUDIO_BYTES || blob.size > maxAllowed) {
          return false;
        }

        const now = Date.now();
        return await putEntryWithEviction({
          key: audioKey(videoId),
          kind: 'audio',
          videoId,
          size: blob.size,
          mimeType: blob.type || contentType || 'audio/mp4',
          blob,
          title: track.title,
          artist: formatArtists(track.artists),
          createdAt: now,
          lastAccessedAt: now,
        });
      } finally {
        if (externalSignal) {
          externalSignal.removeEventListener('abort', onExternalAbort);
        }
      }
    } catch {
      return false;
    }
  })();

  audioDownloadInFlight.set(videoId, task);
  void task.finally(() => {
    if (audioDownloadInFlight.get(videoId) === task) {
      audioDownloadInFlight.delete(videoId);
    }
  });
  return task;
}

// ============================================================================
// Lyrics Persistent LRU Cache
// ============================================================================

function lyricsKey(videoId: string): string {
  return `lyrics:${videoId}`;
}

export async function getCachedLyricsIdb(videoId: string): Promise<LyricsResponse | null> {
  if (!videoId || getLocalCacheLimitBytes() <= 0) return null;
  const entry = await getAndTouchEntry(lyricsKey(videoId));
  if (!entry?.json) return null;
  try {
    return JSON.parse(entry.json) as LyricsResponse;
  } catch {
    await deleteEntry(lyricsKey(videoId));
    return null;
  }
}

export async function setCachedLyricsIdb(
  videoId: string,
  data: LyricsResponse
): Promise<void> {
  if (!videoId || getLocalCacheLimitBytes() <= 0) return;
  // Don't persist transient "none" misses or still-pending furigana state permanently
  if (data.source === 'none') return;
  try {
    const json = JSON.stringify(data);
    const size = new Blob([json]).size;
    const now = Date.now();
    await putEntryWithEviction({
      key: lyricsKey(videoId),
      kind: 'lyrics',
      videoId,
      size,
      json,
      createdAt: now,
      lastAccessedAt: now,
    });
  } catch {
    // Ignore serialization/storage errors
  }
}

export async function deleteCachedLyricsIdb(videoId?: string): Promise<void> {
  if (videoId) {
    await deleteEntry(lyricsKey(videoId));
    return;
  }
  const db = await openCacheDb();
  if (!db) return;
  try {
    const metas = await listAllEntryMeta(db);
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    for (const m of metas) {
      if (m.kind === 'lyrics') store.delete(m.key);
    }
    await idbTxDone(tx);
  } catch {
    // Ignore errors
  }
}
