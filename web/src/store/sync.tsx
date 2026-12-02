import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type {
  RemoteCommandAction,
  RemoteCommandPayload,
  SyncDeviceState,
  TrackItem,
} from '../../../shared/types';
import {
  deleteSyncDevice,
  getSyncDevices,
  pushSyncState,
  sendRemoteCommand,
} from '../lib/api';
import { usePlayer } from './player';

const DEVICE_ID_KEY = 'ym_car_device_id_v1';
const DEVICE_NAME_KEY = 'ym_car_device_name_v1';

function detectDeviceProfile(): { defaultName: string; platform: string } {
  if (typeof navigator === 'undefined') {
    return { defaultName: '车机 / Linux 浏览器', platform: 'Linux' };
  }
  const ua = navigator.userAgent || '';
  const maxTouchPoints = navigator.maxTouchPoints || 0;

  if (/iPhone/i.test(ua)) {
    return { defaultName: 'iPhone', platform: 'iOS' };
  }
  if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && maxTouchPoints > 1)) {
    return { defaultName: 'iPad', platform: 'iPadOS' };
  }
  if (/Android/i.test(ua)) {
    if (/Car|Auto|LiAuto|BYD|NIO|Xpeng|Geely/i.test(ua)) {
      return { defaultName: 'Android 车机', platform: 'Android Auto' };
    }
    return { defaultName: 'Android 手机', platform: 'Android' };
  }
  if (/Macintosh|Mac OS X/i.test(ua)) {
    return { defaultName: 'macOS 浏览器', platform: 'macOS' };
  }
  if (/Windows/i.test(ua)) {
    return { defaultName: 'Windows 浏览器', platform: 'Windows' };
  }
  return { defaultName: '车机 / Linux 浏览器', platform: 'Linux' };
}

function getOrCreateDeviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_ID_KEY);
    if (existing && existing.trim()) {
      return existing.trim();
    }
  } catch {
    // Ignore storage read errors
  }

  const generated =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

  try {
    localStorage.setItem(DEVICE_ID_KEY, generated);
  } catch {
    // Ignore storage write errors
  }
  return generated;
}

function loadDeviceName(defaultName: string): string {
  try {
    const saved = localStorage.getItem(DEVICE_NAME_KEY);
    if (saved && saved.trim()) {
      return saved.trim();
    }
  } catch {
    // Ignore storage read errors
  }
  return defaultName;
}

function sortDevices(list: SyncDeviceState[]): SyncDeviceState[] {
  return [...list].sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1;
    if (a.isPlaying !== b.isPlaying) return a.isPlaying ? -1 : 1;
    return b.updatedAt - a.updatedAt;
  });
}

export interface SyncContextValue {
  deviceId: string;
  deviceName: string;
  platform: string;
  setDeviceName: (name: string) => void;
  devices: SyncDeviceState[];
  otherDevices: SyncDeviceState[];
  hasOtherPlayingDevice: boolean;
  connected: boolean;
  clockOffsetMs: number;
  getInterpolatedTime: (device: SyncDeviceState, nowMs?: number) => number;
  followingDeviceId: string | null;
  followingDevice: SyncDeviceState | null;
  lastLyricsUpdated: { videoId: string; ts: number } | null;
  openFollowMode: (deviceId: string) => void;
  closeFollowMode: () => void;
  sendCommand: (
    action: RemoteCommandAction,
    extra?: Partial<Omit<RemoteCommandPayload, 'targetDeviceId' | 'action'>>,
    targetDeviceIdOverride?: string
  ) => Promise<{ ok: boolean; delivered: boolean } | null>;
  refreshDevices: () => Promise<void>;
  removeDevice: (deviceId: string) => Promise<void>;
  takeOverDevice: (
    device: SyncDeviceState,
    options?: { openFullPlayer?: boolean }
  ) => void;
}

const SyncContext = createContext<SyncContextValue | null>(null);

interface SyncProviderProps {
  onUiScaleChange?: (scale: number) => void;
  onUiScaleFullscreenChange?: (scale: number) => void;
  onLyricsOffsetChange?: (offsetMs: number) => void;
  onFuriganaEnabledChange?: (enabled: boolean) => void;
  children: React.ReactNode;
}

export function SyncProvider({
  onUiScaleChange,
  onUiScaleFullscreenChange,
  onLyricsOffsetChange,
  onFuriganaEnabledChange,
  children,
}: SyncProviderProps) {
  const player = usePlayer();
  const profile = useMemo(() => detectDeviceProfile(), []);
  const deviceId = useMemo(() => getOrCreateDeviceId(), []);
  const [deviceName, setDeviceNameState] = useState<string>(() =>
    loadDeviceName(profile.defaultName)
  );
  const [devices, setDevices] = useState<SyncDeviceState[]>([]);
  const [connected, setConnected] = useState(false);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [followingDeviceId, setFollowingDeviceId] = useState<string | null>(null);
  const [lastLyricsUpdated, setLastLyricsUpdated] = useState<{
    videoId: string;
    ts: number;
  } | null>(null);

  const playerRef = useRef(player);
  playerRef.current = player;

  const deviceNameRef = useRef(deviceName);
  deviceNameRef.current = deviceName;

  const clockOffsetRef = useRef(clockOffsetMs);
  clockOffsetRef.current = clockOffsetMs;

  const onUiScaleChangeRef = useRef(onUiScaleChange);
  onUiScaleChangeRef.current = onUiScaleChange;

  const onUiScaleFullscreenChangeRef = useRef(onUiScaleFullscreenChange);
  onUiScaleFullscreenChangeRef.current = onUiScaleFullscreenChange;

  const onLyricsOffsetChangeRef = useRef(onLyricsOffsetChange);
  onLyricsOffsetChangeRef.current = onLyricsOffsetChange;

  const onFuriganaEnabledChangeRef = useRef(onFuriganaEnabledChange);
  onFuriganaEnabledChangeRef.current = onFuriganaEnabledChange;

  const followingDeviceIdRef = useRef(followingDeviceId);
  followingDeviceIdRef.current = followingDeviceId;

  const hasPushedOnceRef = useRef(false);
  const pushDebounceRef = useRef<number | null>(null);
  const commandPushTimerRef = useRef<number | null>(null);

  const setDeviceName = useCallback(
    (rawName: string) => {
      const cleaned = rawName.trim().slice(0, 60) || profile.defaultName;
      setDeviceNameState(cleaned);
      deviceNameRef.current = cleaned;
      try {
        localStorage.setItem(DEVICE_NAME_KEY, cleaned);
      } catch {
        // Ignore storage errors
      }
    },
    [profile.defaultName]
  );

  const pushCurrentStateRef = useRef<(force?: boolean) => Promise<void>>(async () => {});
  const executeRemoteCommandRef = useRef<(cmd: RemoteCommandPayload) => void>(() => {});

  const pushCurrentState = useCallback(
    async (force = false) => {
      const p = playerRef.current;
      const hasMedia = p.queue.length > 0 || p.currentTrack !== null;
      if (!force && !hasMedia && !hasPushedOnceRef.current) {
        return;
      }

      hasPushedOnceRef.current = true;
      try {
        const res = await pushSyncState({
          deviceId,
          deviceName: deviceNameRef.current,
          platform: profile.platform,
          queue: p.queue,
          currentIndex: p.currentIndex,
          currentTrack: p.currentTrack,
          isPlaying: p.isPlaying,
          currentTime: p.currentTime,
          duration: p.duration,
          shuffle: p.shuffle,
          repeat: p.repeat,
        });
        if (typeof res.serverTime === 'number' && Number.isFinite(res.serverTime)) {
          const offset = res.serverTime - Date.now();
          clockOffsetRef.current = offset;
          setClockOffsetMs(offset);
        }
        if (Array.isArray(res.commands) && res.commands.length > 0) {
          for (const cmd of res.commands) {
            executeRemoteCommandRef.current(cmd);
          }
        }
      } catch {
        // Silently ignore transient network blips during state sync
      }
    },
    [deviceId, profile.platform]
  );
  pushCurrentStateRef.current = pushCurrentState;

  const scheduleImmediatePush = useCallback(
    (delayMs = 150) => {
      if (commandPushTimerRef.current !== null) {
        window.clearTimeout(commandPushTimerRef.current);
      }
      commandPushTimerRef.current = window.setTimeout(() => {
        commandPushTimerRef.current = null;
        void pushCurrentState(true);
      }, delayMs);
    },
    [pushCurrentState]
  );

  const executeRemoteCommand = useCallback(
    (cmd: RemoteCommandPayload) => {
      if (!cmd || cmd.targetDeviceId !== deviceId) return;
      const p = playerRef.current;

      switch (cmd.action) {
        case 'play':
          if (!p.isPlaying) p.togglePlay();
          break;
        case 'pause':
          if (p.isPlaying) p.togglePlay();
          break;
        case 'togglePlay':
          p.togglePlay();
          break;
        case 'next':
          p.next();
          break;
        case 'prev':
          p.prev();
          break;
        case 'seek':
          if (typeof cmd.seekSec === 'number' && Number.isFinite(cmd.seekSec)) {
            p.seek(cmd.seekSec);
          }
          break;
        case 'jump':
          if (
            typeof cmd.queueIndex === 'number' &&
            Number.isFinite(cmd.queueIndex)
          ) {
            p.jumpToQueueIndex(Math.trunc(cmd.queueIndex));
          }
          break;
        case 'removeQueue':
          if (
            typeof cmd.queueIndex === 'number' &&
            Number.isFinite(cmd.queueIndex)
          ) {
            p.removeFromQueue(Math.trunc(cmd.queueIndex));
          }
          break;
        case 'cyclePlayMode':
          p.cyclePlayMode();
          break;
        case 'toggleLike': {
          const targetTrack: TrackItem | null =
            (cmd.videoId
              ? p.queue.find((t) => t.videoId === cmd.videoId)
              : undefined) ?? p.currentTrack;
          if (targetTrack) {
            void p
              .toggleLike(targetTrack)
              .catch(() => {})
              .finally(() => scheduleImmediatePush(120));
          }
          break;
        }
        case 'startRadio': {
          if (p.currentTrack) {
            void p
              .startRadio(p.currentTrack)
              .catch(() => {})
              .finally(() => scheduleImmediatePush(120));
          }
          break;
        }
        default:
          break;
      }

      scheduleImmediatePush(150);
    },
    [deviceId, scheduleImmediatePush]
  );
  executeRemoteCommandRef.current = executeRemoteCommand;

  // Connect to SSE stream with automatic self-healing reconnect (survives 502 restarts & tunnels)
  useEffect(() => {
    const url = `/api/sync/events?deviceId=${encodeURIComponent(deviceId)}`;
    let es: EventSource | null = null;
    let reconnectTimer: number | null = null;
    let retryAttempt = 0;
    let disposed = false;

    const handleParsedEvent = (raw: unknown) => {
      if (!raw || typeof raw !== 'object') return;
      const msg = raw as Record<string, unknown>;
      const type = typeof msg.type === 'string' ? msg.type : '';

      if (type === 'init') {
        if (Array.isArray(msg.devices)) {
          setDevices(sortDevices(msg.devices as SyncDeviceState[]));
        }
        if (typeof msg.serverTime === 'number' && Number.isFinite(msg.serverTime)) {
          const offset = msg.serverTime - Date.now();
          clockOffsetRef.current = offset;
          setClockOffsetMs(offset);
        }
        if (typeof msg.uiScale === 'number' && Number.isFinite(msg.uiScale)) {
          onUiScaleChangeRef.current?.(msg.uiScale);
        }
        if (
          typeof msg.uiScaleFullscreen === 'number' &&
          Number.isFinite(msg.uiScaleFullscreen)
        ) {
          onUiScaleFullscreenChangeRef.current?.(msg.uiScaleFullscreen);
        }
        if (
          typeof msg.lyricsOffsetMs === 'number' &&
          Number.isFinite(msg.lyricsOffsetMs)
        ) {
          onLyricsOffsetChangeRef.current?.(msg.lyricsOffsetMs);
        }
        if (typeof msg.furiganaEnabled === 'boolean') {
          onFuriganaEnabledChangeRef.current?.(msg.furiganaEnabled);
        }
        return;
      }

      if (type === 'device_update') {
        const updated = (msg.device ?? msg) as SyncDeviceState;
        if (!updated || typeof updated.deviceId !== 'string') return;
        setDevices((prev) => {
          const idx = prev.findIndex((d) => d.deviceId === updated.deviceId);
          const next =
            idx >= 0
              ? prev.map((d, i) => (i === idx ? updated : d))
              : [...prev, updated];
          return sortDevices(next);
        });
        return;
      }

      if (type === 'device_removed') {
        const removedId = typeof msg.deviceId === 'string' ? msg.deviceId : '';
        if (!removedId) return;
        setDevices((prev) => prev.filter((d) => d.deviceId !== removedId));
        if (followingDeviceIdRef.current === removedId) {
          setFollowingDeviceId(null);
        }
        return;
      }

      if (type === 'settings') {
        if (typeof msg.uiScale === 'number' && Number.isFinite(msg.uiScale)) {
          onUiScaleChangeRef.current?.(msg.uiScale);
        }
        if (
          typeof msg.uiScaleFullscreen === 'number' &&
          Number.isFinite(msg.uiScaleFullscreen)
        ) {
          onUiScaleFullscreenChangeRef.current?.(msg.uiScaleFullscreen);
        }
        if (
          typeof msg.lyricsOffsetMs === 'number' &&
          Number.isFinite(msg.lyricsOffsetMs)
        ) {
          onLyricsOffsetChangeRef.current?.(msg.lyricsOffsetMs);
        }
        if (typeof msg.furiganaEnabled === 'boolean') {
          onFuriganaEnabledChangeRef.current?.(msg.furiganaEnabled);
          if (msg.furiganaEnabled) {
            const activeVideoId = playerRef.current.currentTrack?.videoId;
            if (activeVideoId) {
              playerRef.current.refreshLyricsSilently(activeVideoId);
            }
          }
        }
        return;
      }

      if (type === 'lyrics_updated') {
        const updatedVideoId = typeof msg.videoId === 'string' ? msg.videoId.trim() : '';
        if (!updatedVideoId) return;
        playerRef.current.refreshLyricsSilently(updatedVideoId);
        setLastLyricsUpdated({ videoId: updatedVideoId, ts: Date.now() });
        return;
      }

      if (type === 'command') {
        const cmd = (msg.command ?? msg) as RemoteCommandPayload;
        if (cmd && typeof cmd.targetDeviceId === 'string') {
          executeRemoteCommand(cmd);
        }
      }
    };

    const scheduleReconnect = () => {
      if (disposed || reconnectTimer !== null) return;
      const delayMs = Math.min(10_000, 1500 * Math.pow(1.6, retryAttempt));
      retryAttempt = Math.min(retryAttempt + 1, 6);
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, delayMs);
    };

    const connect = () => {
      if (disposed) return;
      if (es) {
        try {
          es.close();
        } catch {
          // ignore
        }
        es = null;
      }

      const nextEs = new EventSource(url);
      es = nextEs;

      nextEs.onopen = () => {
        if (disposed || es !== nextEs) return;
        retryAttempt = 0;
        setConnected(true);
        // Push latest state so server immediately knows this device is online & ready
        void pushCurrentStateRef.current(false);
      };

      nextEs.onerror = () => {
        if (disposed || es !== nextEs) return;
        setConnected(false);
        // If browser permanently closed EventSource (e.g. HTTP 502 during restart), recreate it
        if (nextEs.readyState === EventSource.CLOSED) {
          try {
            nextEs.close();
          } catch {
            // ignore
          }
          es = null;
          scheduleReconnect();
        }
      };

      nextEs.onmessage = (event) => {
        try {
          const parsed = JSON.parse(event.data) as unknown;
          handleParsedEvent(parsed);
        } catch {
          // Ignore malformed SSE payload
        }
      };
    };

    const handleWakeup = () => {
      if (disposed) return;
      if (!es || es.readyState === EventSource.CLOSED) {
        retryAttempt = 0;
        if (reconnectTimer !== null) {
          window.clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        connect();
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        handleWakeup();
      }
    };

    connect();
    window.addEventListener('online', handleWakeup);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      disposed = true;
      setConnected(false);
      window.removeEventListener('online', handleWakeup);
      document.removeEventListener('visibilitychange', handleVisibility);
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (es) {
        es.close();
        es = null;
      }
      if (commandPushTimerRef.current !== null) {
        window.clearTimeout(commandPushTimerRef.current);
        commandPushTimerRef.current = null;
      }
    };
  }, [deviceId, executeRemoteCommand]);

  // Debounced immediate push whenever local player state or deviceName changes
  useEffect(() => {
    const hasMedia = player.queue.length > 0 || player.currentTrack !== null;
    if (!hasMedia && !hasPushedOnceRef.current) return;

    if (pushDebounceRef.current !== null) {
      window.clearTimeout(pushDebounceRef.current);
    }
    pushDebounceRef.current = window.setTimeout(() => {
      pushDebounceRef.current = null;
      void pushCurrentState(false);
    }, 180);

    return () => {
      if (pushDebounceRef.current !== null) {
        window.clearTimeout(pushDebounceRef.current);
        pushDebounceRef.current = null;
      }
    };
  }, [
    player.currentTrack?.videoId,
    player.currentTrack?.isLiked,
    player.isPlaying,
    player.currentIndex,
    player.queue,
    player.shuffle,
    player.repeat,
    player.lastSeekAt,
    deviceName,
    pushCurrentState,
  ]);

  // Periodic heartbeat: every 5s while playing, every 25s while idle with a loaded track
  useEffect(() => {
    if (!player.currentTrack) return;
    const intervalMs = player.isPlaying ? 5_000 : 25_000;
    const timer = window.setInterval(() => {
      void pushCurrentState(false);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [player.isPlaying, player.currentTrack?.videoId, pushCurrentState]);

  const getInterpolatedTime = useCallback(
    (device: SyncDeviceState, nowMs?: number): number => {
      const base = Number.isFinite(device.currentTime) ? device.currentTime : 0;
      const maxDur =
        device.duration > 0
          ? device.duration
          : device.currentTrack?.durationSec ?? 0;

      if (!device.isPlaying || !device.online) {
        return maxDur > 0 ? Math.min(maxDur, Math.max(0, base)) : Math.max(0, base);
      }

      const serverNow = (nowMs ?? Date.now()) + clockOffsetRef.current;
      const elapsedSec = Math.max(0, (serverNow - device.updatedAt) / 1000);
      const interpolated = base + elapsedSec;
      return maxDur > 0 ? Math.min(maxDur, interpolated) : interpolated;
    },
    []
  );

  const otherDevices = useMemo(
    () => devices.filter((d) => d.deviceId !== deviceId),
    [devices, deviceId]
  );

  const hasOtherPlayingDevice = useMemo(
    () => otherDevices.some((d) => d.online && d.isPlaying),
    [otherDevices]
  );

  const followingDevice = useMemo(
    () =>
      followingDeviceId
        ? otherDevices.find((d) => d.deviceId === followingDeviceId) ?? null
        : null,
    [followingDeviceId, otherDevices]
  );

  const openFollowMode = useCallback((targetId: string) => {
    setFollowingDeviceId(targetId);
  }, []);

  const closeFollowMode = useCallback(() => {
    setFollowingDeviceId(null);
  }, []);

  const sendCommand = useCallback(
    async (
      action: RemoteCommandAction,
      extra?: Partial<Omit<RemoteCommandPayload, 'targetDeviceId' | 'action'>>,
      targetDeviceIdOverride?: string
    ): Promise<{ ok: boolean; delivered: boolean } | null> => {
      const targetId = targetDeviceIdOverride ?? followingDeviceIdRef.current;
      if (!targetId) return null;
      return sendRemoteCommand({
        targetDeviceId: targetId,
        action,
        ...extra,
        fromDeviceId: deviceId,
      });
    },
    [deviceId]
  );

  const refreshDevices = useCallback(async () => {
    const res = await getSyncDevices();
    setDevices(sortDevices(res.devices));
    if (typeof res.serverTime === 'number' && Number.isFinite(res.serverTime)) {
      const offset = res.serverTime - Date.now();
      clockOffsetRef.current = offset;
      setClockOffsetMs(offset);
    }
  }, []);

  const removeDevice = useCallback(async (targetId: string) => {
    await deleteSyncDevice(targetId);
    setDevices((prev) => prev.filter((d) => d.deviceId !== targetId));
    if (followingDeviceIdRef.current === targetId) {
      setFollowingDeviceId(null);
    }
  }, []);

  const takeOverDevice = useCallback(
    (device: SyncDeviceState, options?: { openFullPlayer?: boolean }) => {
      const queue: TrackItem[] =
        device.queue && device.queue.length > 0
          ? device.queue
          : device.currentTrack
            ? [device.currentTrack]
            : [];
      if (queue.length === 0) return;

      const idx =
        device.currentIndex >= 0 && device.currentIndex < queue.length
          ? device.currentIndex
          : device.currentTrack
            ? Math.max(
                0,
                queue.findIndex((t) => t.videoId === device.currentTrack?.videoId)
              )
            : 0;

      const liveTime = getInterpolatedTime(device);

      // Pause remote source gently so both devices don't play overlapping audio
      if (device.online && device.isPlaying) {
        sendRemoteCommand({
          targetDeviceId: device.deviceId,
          action: 'pause',
          fromDeviceId: deviceId,
        }).catch(() => {});
      }

      playerRef.current.takeOverPlayback(queue, idx, liveTime, true);
      setFollowingDeviceId(null);
      if (options?.openFullPlayer) {
        playerRef.current.openFullPlayer();
      }
    },
    [deviceId, getInterpolatedTime]
  );

  const value = useMemo<SyncContextValue>(
    () => ({
      deviceId,
      deviceName,
      platform: profile.platform,
      setDeviceName,
      devices,
      otherDevices,
      hasOtherPlayingDevice,
      connected,
      clockOffsetMs,
      getInterpolatedTime,
      followingDeviceId,
      followingDevice,
      lastLyricsUpdated,
      openFollowMode,
      closeFollowMode,
      sendCommand,
      refreshDevices,
      removeDevice,
      takeOverDevice,
    }),
    [
      deviceId,
      deviceName,
      profile.platform,
      setDeviceName,
      devices,
      otherDevices,
      hasOtherPlayingDevice,
      connected,
      clockOffsetMs,
      getInterpolatedTime,
      followingDeviceId,
      followingDevice,
      lastLyricsUpdated,
      openFollowMode,
      closeFollowMode,
      sendCommand,
      refreshDevices,
      removeDevice,
      takeOverDevice,
    ]
  );

  return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
}

export function useSync(): SyncContextValue {
  const ctx = useContext(SyncContext);
  if (!ctx) {
    throw new Error('useSync must be used within SyncProvider');
  }
  return ctx;
}
