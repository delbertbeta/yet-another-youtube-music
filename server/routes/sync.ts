import { Hono } from 'hono';
import type {
  RemoteCommandAction,
  RemoteCommandPayload,
  SyncDevicesResponse,
} from '../../shared/types.js';
import { requireCarOrAdmin } from '../auth.js';
import { getSettings } from '../db.js';
import {
  dispatchRemoteCommand,
  drainPendingCommands,
  listSyncDevices,
  removeSyncDevice,
  subscribeSyncEvents,
  upsertDeviceState,
} from '../services/sync.js';

const VALID_REMOTE_ACTIONS = new Set<RemoteCommandAction>([
  'play',
  'pause',
  'togglePlay',
  'next',
  'prev',
  'seek',
  'jump',
  'removeQueue',
  'cyclePlayMode',
  'toggleLike',
  'startRadio',
]);

const SSE_KEEPALIVE_MS = 20_000;

export const syncRoutes = new Hono();

syncRoutes.use('*', requireCarOrAdmin);

syncRoutes.get('/devices', (c) => {
  const response: SyncDevicesResponse = {
    devices: listSyncDevices(),
    serverTime: Date.now(),
  };
  return c.json(response);
});

syncRoutes.post('/state', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : '';
  if (!deviceId) {
    return c.json({ error: '缺少有效的 deviceId' }, 400);
  }

  upsertDeviceState({
    deviceId,
    deviceName: body.deviceName,
    platform: body.platform,
    queue: body.queue,
    currentIndex: body.currentIndex,
    currentTrack: body.currentTrack,
    isPlaying: body.isPlaying,
    currentTime: body.currentTime,
    duration: body.duration,
    shuffle: body.shuffle,
    repeat: body.repeat,
  });

  const commands = drainPendingCommands(deviceId).map((item) => item.command);
  return c.json({ ok: true, serverTime: Date.now(), commands });
});

syncRoutes.post('/command', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const targetDeviceId = typeof body.targetDeviceId === 'string' ? body.targetDeviceId.trim() : '';
  const action = typeof body.action === 'string' ? body.action.trim() : '';

  if (!targetDeviceId) {
    return c.json({ error: '缺少 targetDeviceId' }, 400);
  }
  if (!VALID_REMOTE_ACTIONS.has(action as RemoteCommandAction)) {
    return c.json({ error: '无效的远程控制指令 action' }, 400);
  }

  const payload: RemoteCommandPayload = {
    targetDeviceId,
    action: action as RemoteCommandAction,
  };

  if (typeof body.seekSec === 'number' && Number.isFinite(body.seekSec) && body.seekSec >= 0) {
    payload.seekSec = body.seekSec;
  }
  if (
    typeof body.queueIndex === 'number' &&
    Number.isFinite(body.queueIndex) &&
    body.queueIndex >= 0
  ) {
    payload.queueIndex = Math.trunc(body.queueIndex);
  }
  if (typeof body.videoId === 'string' && body.videoId.trim()) {
    payload.videoId = body.videoId.trim().slice(0, 64);
  }

  const fromDeviceId =
    typeof body.fromDeviceId === 'string' && body.fromDeviceId.trim()
      ? body.fromDeviceId.trim().slice(0, 128)
      : undefined;

  const { delivered } = dispatchRemoteCommand(payload, fromDeviceId);
  return c.json({ ok: true, delivered });
});

syncRoutes.delete('/devices/:deviceId', (c) => {
  const deviceId = c.req.param('deviceId')?.trim() || '';
  if (!deviceId) {
    return c.json({ error: '缺少 deviceId' }, 400);
  }
  removeSyncDevice(deviceId);
  return c.json({ ok: true });
});

syncRoutes.get('/events', (c) => {
  const deviceId = c.req.query('deviceId')?.trim() || undefined;
  const encoder = new TextEncoder();
  let cleanup: (() => void) | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let unsubscribe: (() => void) | null = null;
      let keepaliveTimer: ReturnType<typeof setInterval> | null = null;

      const onAbort = () => {
        closeAll();
      };

      const closeAll = () => {
        if (closed) return;
        closed = true;
        if (keepaliveTimer) {
          clearInterval(keepaliveTimer);
          keepaliveTimer = null;
        }
        if (unsubscribe) {
          unsubscribe();
          unsubscribe = null;
        }
        c.req.raw.signal.removeEventListener('abort', onAbort);
        try {
          controller.close();
        } catch {
          // Stream may already be closed or cancelled
        }
      };

      cleanup = closeAll;

      const enqueueText = (text: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          closeAll();
        }
      };

      const currentSettings = getSettings();
      const initEvent = {
        type: 'init',
        devices: listSyncDevices(),
        uiScale: currentSettings.uiScale,
        uiScaleFullscreen: currentSettings.uiScaleFullscreen,
        lyricsOffsetMs: currentSettings.lyricsOffsetMs,
        furiganaEnabled: currentSettings.furiganaEnabled,
        serverTime: Date.now(),
      };
      enqueueText(`data: ${JSON.stringify(initEvent)}\n\n`);

      unsubscribe = subscribeSyncEvents(deviceId, (chunk) => {
        enqueueText(chunk);
      });

      keepaliveTimer = setInterval(() => {
        enqueueText(': keepalive\n\n');
      }, SSE_KEEPALIVE_MS);
      keepaliveTimer.unref();

      if (c.req.raw.signal.aborted) {
        closeAll();
      } else {
        c.req.raw.signal.addEventListener('abort', onAbort, { once: true });
      }
    },
    cancel() {
      cleanup?.();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
});
