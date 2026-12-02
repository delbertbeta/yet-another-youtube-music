import crypto from 'node:crypto';
import type {
  RemoteCommandPayload,
  SyncDeviceState,
  SyncRepeatMode,
  TrackItem,
} from '../../shared/types.js';
import { kvGet, kvSet } from '../db.js';

const SYNC_KV_KEY = 'sync_devices_v1';
const MAX_DEVICES = 10;
const DEVICE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_QUEUE_TRACKS = 100;
const ONLINE_GRACE_MS = 75_000;
const PERSIST_DEBOUNCE_MS = 5_000;

const VALID_REPEAT_MODES = new Set<SyncRepeatMode>(['off', 'all', 'one']);

interface SseClient {
  id: string;
  deviceId?: string;
  send: (chunk: string) => void;
}

const devices = new Map<string, SyncDeviceState>();
const restoredOfflineIds = new Set<string>();
const sseClients = new Set<SseClient>();

interface QueuedCommand {
  command: RemoteCommandPayload;
  fromDeviceId?: string;
  ts: number;
}

const COMMAND_TTL_MS = 30_000;
const MAX_QUEUED_COMMANDS = 10;
const pendingCommands = new Map<string, QueuedCommand[]>();

let persistTimer: ReturnType<typeof setTimeout> | null = null;

function sanitizeString(value: unknown, fallback: string, maxLen: number): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  return trimmed.slice(0, maxLen);
}

function sanitizeTrack(raw: unknown): TrackItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const videoId = typeof obj.videoId === 'string' ? obj.videoId.trim().slice(0, 64) : '';
  if (!videoId) return null;

  const title = sanitizeString(obj.title, 'Unknown Track', 240);
  const artists: TrackItem['artists'] = [];
  if (Array.isArray(obj.artists)) {
    for (const item of obj.artists.slice(0, 12)) {
      if (!item || typeof item !== 'object') continue;
      const artistObj = item as Record<string, unknown>;
      const name = typeof artistObj.name === 'string' ? artistObj.name.trim().slice(0, 120) : '';
      if (!name) continue;
      const id = typeof artistObj.id === 'string' ? artistObj.id.trim().slice(0, 80) : undefined;
      artists.push(id ? { name, id } : { name });
    }
  }

  const thumbnail = typeof obj.thumbnail === 'string' ? obj.thumbnail.trim().slice(0, 1024) : '';
  const track: TrackItem = {
    videoId,
    title,
    artists,
    thumbnail,
  };

  if (obj.album && typeof obj.album === 'object') {
    const albumObj = obj.album as Record<string, unknown>;
    const albumName = typeof albumObj.name === 'string' ? albumObj.name.trim().slice(0, 200) : '';
    if (albumName) {
      const albumId = typeof albumObj.id === 'string' ? albumObj.id.trim().slice(0, 80) : undefined;
      track.album = albumId ? { name: albumName, id: albumId } : { name: albumName };
    }
  }

  if (typeof obj.durationSec === 'number' && Number.isFinite(obj.durationSec) && obj.durationSec >= 0) {
    track.durationSec = Math.round(obj.durationSec);
  }
  if (typeof obj.durationText === 'string' && obj.durationText.trim()) {
    track.durationText = obj.durationText.trim().slice(0, 32);
  }
  if (typeof obj.playlistId === 'string' && obj.playlistId.trim()) {
    track.playlistId = obj.playlistId.trim().slice(0, 128);
  }
  if (typeof obj.isLiked === 'boolean') {
    track.isLiked = obj.isLiked;
  }
  if (typeof obj.isExplicit === 'boolean') {
    track.isExplicit = obj.isExplicit;
  }

  return track;
}

function sanitizeQueueWithIndex(
  rawQueue: unknown,
  rawCurrentIndex: unknown,
): { queue: TrackItem[]; currentIndex: number } {
  const fullQueue: TrackItem[] = [];
  if (Array.isArray(rawQueue)) {
    for (const entry of rawQueue) {
      const track = sanitizeTrack(entry);
      if (track) fullQueue.push(track);
    }
  }

  let idx =
    typeof rawCurrentIndex === 'number' && Number.isFinite(rawCurrentIndex)
      ? Math.trunc(rawCurrentIndex)
      : -1;

  if (fullQueue.length === 0) {
    return { queue: [], currentIndex: -1 };
  }

  if (idx < -1) idx = -1;
  if (idx >= fullQueue.length) idx = fullQueue.length - 1;

  if (fullQueue.length <= MAX_QUEUE_TRACKS) {
    return { queue: fullQueue, currentIndex: idx };
  }

  // Keep a 100-track window that preserves currentIndex if it falls beyond index 99
  const start =
    idx >= MAX_QUEUE_TRACKS
      ? Math.max(0, Math.min(fullQueue.length - MAX_QUEUE_TRACKS, idx - 20))
      : 0;
  const sliced = fullQueue.slice(start, start + MAX_QUEUE_TRACKS);
  const adjustedIdx = idx >= 0 ? Math.min(sliced.length - 1, Math.max(0, idx - start)) : -1;
  return { queue: sliced, currentIndex: adjustedIdx };
}

function hasActiveSse(deviceId: string): boolean {
  for (const client of sseClients) {
    if (client.deviceId === deviceId) return true;
  }
  return false;
}

function computeOnline(device: SyncDeviceState, now = Date.now()): boolean {
  if (hasActiveSse(device.deviceId)) return true;
  if (restoredOfflineIds.has(device.deviceId)) return false;
  return now - device.updatedAt < ONLINE_GRACE_MS;
}

function toPublicDevice(device: SyncDeviceState, now = Date.now()): SyncDeviceState {
  return {
    ...device,
    online: computeOnline(device, now),
  };
}

function sortDevices(list: SyncDeviceState[]): SyncDeviceState[] {
  return list.sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1;
    if (a.isPlaying !== b.isPlaying) return a.isPlaying ? -1 : 1;
    return b.updatedAt - a.updatedAt;
  });
}

function pruneDevices(now = Date.now()): boolean {
  let changed = false;

  for (const [id, device] of devices) {
    if (!hasActiveSse(id) && now - device.updatedAt > DEVICE_TTL_MS) {
      devices.delete(id);
      restoredOfflineIds.delete(id);
      changed = true;
    }
  }

  if (devices.size > MAX_DEVICES) {
    const ordered = Array.from(devices.values()).sort((a, b) => {
      const aOnline = computeOnline(a, now);
      const bOnline = computeOnline(b, now);
      if (aOnline !== bOnline) return aOnline ? -1 : 1;
      return b.updatedAt - a.updatedAt;
    });

    for (const stale of ordered.slice(MAX_DEVICES)) {
      devices.delete(stale.deviceId);
      restoredOfflineIds.delete(stale.deviceId);
      changed = true;
    }
  }

  return changed;
}

function persistNow(): void {
  try {
    const now = Date.now();
    pruneDevices(now);
    const snapshot = Array.from(devices.values())
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_DEVICES);
    kvSet(SYNC_KV_KEY, JSON.stringify(snapshot));
  } catch (err) {
    console.error('[sync] Failed to persist device snapshots:', err);
  }
}

function schedulePersist(): void {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    persistNow();
  }, PERSIST_DEBOUNCE_MS);
  persistTimer.unref();
}

export function flushSyncPersistence(): void {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
    persistNow();
  }
}

function formatSseData(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function broadcast(payload: unknown): void {
  if (sseClients.size === 0) return;
  const chunk = formatSseData(payload);
  for (const client of sseClients) {
    try {
      client.send(chunk);
    } catch {
      // Ignore broken client write; stream cancel/abort will clean up
    }
  }
}

function loadPersistedDevices(): void {
  const raw = kvGet(SYNC_KV_KEY);
  if (!raw) return;

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return;

    const now = Date.now();
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue;
      const obj = entry as Record<string, unknown>;
      const deviceId = typeof obj.deviceId === 'string' ? obj.deviceId.trim().slice(0, 128) : '';
      if (!deviceId) continue;

      const updatedAt =
        typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) && obj.updatedAt > 0
          ? Math.trunc(obj.updatedAt)
          : 0;
      if (updatedAt === 0 || now - updatedAt > DEVICE_TTL_MS) continue;

      const { queue, currentIndex } = sanitizeQueueWithIndex(obj.queue, obj.currentIndex);
      const currentTrack =
        obj.currentTrack === null
          ? null
          : (sanitizeTrack(obj.currentTrack) ??
            (currentIndex >= 0 ? (queue[currentIndex] ?? null) : null));
      const repeat: SyncRepeatMode =
        typeof obj.repeat === 'string' && VALID_REPEAT_MODES.has(obj.repeat as SyncRepeatMode)
          ? (obj.repeat as SyncRepeatMode)
          : 'off';

      devices.set(deviceId, {
        deviceId,
        deviceName: sanitizeString(obj.deviceName, '未知设备', 80),
        platform: sanitizeString(obj.platform, 'web', 40),
        queue,
        currentIndex,
        currentTrack,
        isPlaying: false,
        currentTime:
          typeof obj.currentTime === 'number' && Number.isFinite(obj.currentTime) && obj.currentTime >= 0
            ? obj.currentTime
            : 0,
        duration:
          typeof obj.duration === 'number' && Number.isFinite(obj.duration) && obj.duration >= 0
            ? obj.duration
            : 0,
        shuffle: typeof obj.shuffle === 'boolean' ? obj.shuffle : false,
        repeat,
        updatedAt,
        online: false,
      });
      restoredOfflineIds.add(deviceId);
    }

    pruneDevices(now);
  } catch (err) {
    console.error('[sync] Failed to load persisted sync devices:', err);
  }
}

loadPersistedDevices();

export interface UpsertDeviceStateInput {
  deviceId: string;
  deviceName?: unknown;
  platform?: unknown;
  queue?: unknown;
  currentIndex?: unknown;
  currentTrack?: unknown;
  isPlaying?: unknown;
  currentTime?: unknown;
  duration?: unknown;
  shuffle?: unknown;
  repeat?: unknown;
}

export function listSyncDevices(): SyncDeviceState[] {
  const now = Date.now();
  if (pruneDevices(now)) {
    schedulePersist();
  }
  const list = Array.from(devices.values()).map((device) => toPublicDevice(device, now));
  return sortDevices(list);
}

export function upsertDeviceState(input: UpsertDeviceStateInput): SyncDeviceState {
  const now = Date.now();
  const deviceId = input.deviceId.trim().slice(0, 128);
  const existing = devices.get(deviceId);

  let queue: TrackItem[];
  let currentIndex: number;
  if (input.queue !== undefined) {
    const sanitized = sanitizeQueueWithIndex(
      input.queue,
      input.currentIndex !== undefined ? input.currentIndex : (existing?.currentIndex ?? -1),
    );
    queue = sanitized.queue;
    currentIndex = sanitized.currentIndex;
  } else {
    queue = existing?.queue ?? [];
    if (typeof input.currentIndex === 'number' && Number.isFinite(input.currentIndex)) {
      const idx = Math.trunc(input.currentIndex);
      currentIndex = queue.length > 0 ? Math.min(queue.length - 1, Math.max(-1, idx)) : -1;
    } else {
      currentIndex = existing?.currentIndex ?? -1;
    }
  }

  let currentTrack: TrackItem | null;
  if (input.currentTrack === null) {
    currentTrack = null;
  } else if (input.currentTrack !== undefined) {
    currentTrack = sanitizeTrack(input.currentTrack);
  } else if (existing) {
    currentTrack = existing.currentTrack;
  } else {
    currentTrack = currentIndex >= 0 ? (queue[currentIndex] ?? null) : null;
  }

  const repeat: SyncRepeatMode =
    typeof input.repeat === 'string' && VALID_REPEAT_MODES.has(input.repeat as SyncRepeatMode)
      ? (input.repeat as SyncRepeatMode)
      : (existing?.repeat ?? 'off');

  const currentTime =
    typeof input.currentTime === 'number' && Number.isFinite(input.currentTime) && input.currentTime >= 0
      ? input.currentTime
      : (existing?.currentTime ?? 0);

  const duration =
    typeof input.duration === 'number' && Number.isFinite(input.duration) && input.duration >= 0
      ? input.duration
      : (existing?.duration ?? 0);

  const nextState: SyncDeviceState = {
    deviceId,
    deviceName: sanitizeString(input.deviceName, existing?.deviceName ?? '未知设备', 80),
    platform: sanitizeString(input.platform, existing?.platform ?? 'web', 40),
    queue,
    currentIndex,
    currentTrack,
    isPlaying: typeof input.isPlaying === 'boolean' ? input.isPlaying : (existing?.isPlaying ?? false),
    currentTime,
    duration,
    shuffle: typeof input.shuffle === 'boolean' ? input.shuffle : (existing?.shuffle ?? false),
    repeat,
    updatedAt: now,
    online: true,
  };

  restoredOfflineIds.delete(deviceId);
  devices.set(deviceId, nextState);
  pruneDevices(now);

  const publicDevice = toPublicDevice(nextState, now);
  broadcast({ type: 'device_update', device: publicDevice });
  schedulePersist();
  return publicDevice;
}

export function removeSyncDevice(deviceId: string): boolean {
  const id = deviceId.trim();
  if (!id) return false;

  const existed = devices.delete(id);
  restoredOfflineIds.delete(id);
  if (existed) {
    broadcast({ type: 'device_removed', deviceId: id });
    schedulePersist();
  }
  return existed;
}

export function drainPendingCommands(deviceId: string): QueuedCommand[] {
  const id = deviceId.trim();
  if (!id) return [];
  const queue = pendingCommands.get(id);
  if (!queue || queue.length === 0) return [];
  pendingCommands.delete(id);
  const now = Date.now();
  return queue.filter((item) => now - item.ts <= COMMAND_TTL_MS);
}

export function dispatchRemoteCommand(
  payload: RemoteCommandPayload,
  fromDeviceId?: string,
): { delivered: boolean; queued?: boolean } {
  const targetId = payload.targetDeviceId.trim();
  if (!targetId) return { delivered: false };

  const ts = Date.now();
  const cleanFrom = fromDeviceId?.trim() || undefined;
  const chunk = formatSseData({
    type: 'command',
    command: payload,
    fromDeviceId: cleanFrom,
    ts,
  });

  let deliveredCount = 0;
  for (const client of sseClients) {
    if (client.deviceId !== targetId) continue;
    try {
      client.send(chunk);
      deliveredCount += 1;
    } catch {
      // Ignore failed write; disconnect handler will remove stale client
    }
  }

  if (deliveredCount > 0) {
    return { delivered: true, queued: false };
  }

  // Fallback: if the target device is still actively heartbeating via POST /state,
  // enqueue the command so it gets delivered on the next heartbeat or SSE reconnect.
  const targetDevice = devices.get(targetId);
  if (targetDevice && computeOnline(targetDevice, ts)) {
    const existing = (pendingCommands.get(targetId) ?? []).filter(
      (item) => ts - item.ts <= COMMAND_TTL_MS,
    );
    existing.push({ command: payload, fromDeviceId: cleanFrom, ts });
    if (existing.length > MAX_QUEUED_COMMANDS) {
      existing.splice(0, existing.length - MAX_QUEUED_COMMANDS);
    }
    pendingCommands.set(targetId, existing);
    return { delivered: true, queued: true };
  }

  return { delivered: false };
}

export function broadcastSettings(patch: {
  uiScale?: number;
  uiScaleFullscreen?: number;
  lyricsOffsetMs?: number;
  furiganaEnabled?: boolean;
}): void {
  const payload: Record<string, unknown> = { type: 'settings' };
  if (typeof patch.uiScale === 'number') {
    payload.uiScale = patch.uiScale;
  }
  if (typeof patch.uiScaleFullscreen === 'number') {
    payload.uiScaleFullscreen = patch.uiScaleFullscreen;
  }
  if (typeof patch.lyricsOffsetMs === 'number') {
    payload.lyricsOffsetMs = patch.lyricsOffsetMs;
  }
  if (typeof patch.furiganaEnabled === 'boolean') {
    payload.furiganaEnabled = patch.furiganaEnabled;
  }
  broadcast(payload);
}

export function broadcastUiScale(uiScale: number, uiScaleFullscreen?: number): void {
  broadcastSettings({ uiScale, uiScaleFullscreen });
}

export function broadcastLyricsUpdated(videoId: string): void {
  const id = videoId.trim();
  if (!id) return;
  broadcast({
    type: 'lyrics_updated',
    videoId: id,
  });
}

export function subscribeSyncEvents(
  deviceId: string | undefined,
  onChunk: (chunk: string) => void,
): () => void {
  const normalizedId = deviceId?.trim() || undefined;
  const existingBefore = normalizedId ? devices.get(normalizedId) : undefined;
  const wasOnline = existingBefore ? computeOnline(existingBefore) : false;

  const client: SseClient = {
    id: crypto.randomUUID(),
    deviceId: normalizedId,
    send: onChunk,
  };
  sseClients.add(client);

  if (normalizedId) {
    restoredOfflineIds.delete(normalizedId);
    const existing = devices.get(normalizedId);
    if (existing) {
      existing.online = true;
      if (!wasOnline) {
        broadcast({ type: 'device_update', device: toPublicDevice(existing) });
      }
    }

    // Flush any queued commands immediately upon SSE reconnect
    const queued = drainPendingCommands(normalizedId);
    for (const item of queued) {
      try {
        onChunk(
          formatSseData({
            type: 'command',
            command: item.command,
            fromDeviceId: item.fromDeviceId,
            ts: item.ts,
          }),
        );
      } catch {
        break;
      }
    }
  }

  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    sseClients.delete(client);

    if (normalizedId && !hasActiveSse(normalizedId)) {
      const current = devices.get(normalizedId);
      if (current) {
        const nextOnline = computeOnline(current);
        current.online = nextOnline;
        broadcast({ type: 'device_update', device: toPublicDevice(current) });
      }
    }
  };
}
