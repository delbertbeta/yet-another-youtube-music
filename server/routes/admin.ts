import { Hono } from 'hono';
import type { AdminOverviewResponse, AppSettings } from '../../shared/types.js';
import { issueSessionCookie, requireAdmin } from '../auth.js';
import {
  clearGoogleAuth,
  clearJevApiKey,
  clearLlmApiKey,
  clearLyricsCache,
  getGoogleAccount,
  getLyricsCacheCount,
  getPlayHistoryCount,
  getSettings,
  isGoogleConfigured,
  isJevApiKeyConfigured,
  isLlmApiKeyConfigured,
  setAdminPassword,
  setCarPassword,
  setGoogleAccount,
  setGoogleCookie,
  setJevApiKey,
  setLlmApiKey,
  updateSettings,
} from '../db.js';
import { clearFuriganaFailureCache, testFuriganaAnnotation } from '../services/furigana.js';
import { testJevConnection } from '../services/jev.js';
import { clearLyricsMetaCache } from '../services/lyrics.js';
import { clearStreamCache, getStreamCacheSize, testStream } from '../services/stream.js';
import { broadcastSettings } from '../services/sync.js';
import { extractCookieString, resetInnertube, verifyAndGetAccount } from '../services/ytm.js';

const ADMIN_SESSION_TTL_SEC = 7 * 24 * 60 * 60;
const DEFAULT_TEST_VIDEO_ID = 'dQw4w9WgXcQ';

export const adminRoutes = new Hono();

adminRoutes.use('*', requireAdmin);

adminRoutes.get('/overview', (c) => {
  const mem = process.memoryUsage();
  const llmKeyConfigured = isLlmApiKeyConfigured();
  const response: AdminOverviewResponse = {
    googleAccount: getGoogleAccount(),
    googleConfigured: isGoogleConfigured(),
    llmApiKeyConfigured: llmKeyConfigured,
    jevApiKeyConfigured: isJevApiKeyConfigured(),
    furiganaApiKeyConfigured: llmKeyConfigured,
    settings: getSettings(),
    stats: {
      uptimeSec: Math.floor(process.uptime()),
      memoryRssMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
      heapUsedMb: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
      lyricsCacheCount: getLyricsCacheCount(),
      historyCount: getPlayHistoryCount(),
      streamCacheCount: getStreamCacheSize(),
    },
  };
  return c.json(response);
});

adminRoutes.post('/google-auth', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { rawInput?: unknown; cookie?: unknown };
  const rawInput =
    typeof body.rawInput === 'string'
      ? body.rawInput
      : typeof body.cookie === 'string'
        ? body.cookie
        : '';

  if (!rawInput.trim()) {
    return c.json({ error: '请粘贴 Google Cookie、请求头或 cURL 命令' }, 400);
  }

  let parsedCookie: string;
  try {
    parsedCookie = extractCookieString(rawInput);
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'Cookie 解析失败' }, 400);
  }

  try {
    const account = await verifyAndGetAccount(parsedCookie);
    setGoogleCookie(parsedCookie);
    setGoogleAccount(account);
    resetInnertube();
    clearStreamCache();
    return c.json({ ok: true, account });
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : 'Google Cookie 验证失败' },
      400,
    );
  }
});

adminRoutes.post('/google-auth/verify', async (c) => {
  if (!isGoogleConfigured()) {
    return c.json({ ok: false, error: '尚未配置 Google 账号 Cookie' }, 400);
  }

  try {
    const existing = getGoogleAccount();
    const account = await verifyAndGetAccount();
    if (existing?.updatedAt) {
      account.updatedAt = existing.updatedAt;
    }
    setGoogleAccount(account);
    return c.json({ ok: true, account });
  } catch (err) {
    const existing = getGoogleAccount();
    if (existing) {
      const invalidated = {
        ...existing,
        valid: false,
        lastVerifiedAt: new Date().toISOString(),
      };
      setGoogleAccount(invalidated);
      return c.json(
        {
          ok: false,
          error: err instanceof Error ? err.message : 'Cookie 已失效',
          account: invalidated,
        },
        400,
      );
    }
    return c.json(
      { ok: false, error: err instanceof Error ? err.message : 'Cookie 验证失败' },
      400,
    );
  }
});

adminRoutes.delete('/google-auth', (c) => {
  clearGoogleAuth();
  resetInnertube();
  clearStreamCache();
  return c.json({ ok: true });
});

adminRoutes.put('/settings', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Partial<AppSettings> & {
    newAdminPassword?: unknown;
    adminPassword?: unknown;
    newCarPassword?: unknown;
    carPassword?: unknown;
    llmApiKey?: unknown;
    clearLlmApiKey?: unknown;
    furiganaApiKey?: unknown;
    clearFuriganaApiKey?: unknown;
    furiganaApiBaseUrl?: unknown;
    furiganaModel?: unknown;
    furiganaUseProxy?: unknown;
    jevApiKey?: unknown;
    clearJevApiKey?: unknown;
  };

  const prevSettings = getSettings();

  // Optional password updates
  const nextAdminPw =
    typeof body.newAdminPassword === 'string'
      ? body.newAdminPassword.trim()
      : typeof body.adminPassword === 'string'
        ? body.adminPassword.trim()
        : '';
  const nextCarPw =
    typeof body.newCarPassword === 'string'
      ? body.newCarPassword.trim()
      : typeof body.carPassword === 'string'
        ? body.carPassword.trim()
        : '';

  if (nextAdminPw) {
    if (nextAdminPw.length < 6) {
      return c.json({ error: '新管理员密码长度至少为 6 位' }, 400);
    }
    setAdminPassword(nextAdminPw);
    // Re-issue cookie for the current admin session so the caller stays logged in
    issueSessionCookie(c, 'admin', ADMIN_SESSION_TTL_SEC);
  }

  if (nextCarPw) {
    if (nextCarPw.length < 4) {
      return c.json({ error: '新访问密码长度至少为 4 位' }, 400);
    }
    setCarPassword(nextCarPw);
  }

  const shouldClearLlmKey = body.clearLlmApiKey === true || body.clearFuriganaApiKey === true;
  const nextLlmKey =
    typeof body.llmApiKey === 'string' && body.llmApiKey.trim()
      ? body.llmApiKey.trim()
      : typeof body.furiganaApiKey === 'string' && body.furiganaApiKey.trim()
        ? body.furiganaApiKey.trim()
        : '';

  if (shouldClearLlmKey) {
    clearLlmApiKey();
    clearFuriganaFailureCache();
    clearLyricsMetaCache();
  } else if (nextLlmKey) {
    setLlmApiKey(nextLlmKey);
    clearFuriganaFailureCache();
    clearLyricsMetaCache();
  }

  if (body.clearJevApiKey === true) {
    clearJevApiKey();
  } else if (typeof body.jevApiKey === 'string' && body.jevApiKey.trim()) {
    setJevApiKey(body.jevApiKey.trim());
  }

  const settingsPatch: Partial<AppSettings> = {};
  if (body.audioCodec !== undefined) settingsPatch.audioCodec = body.audioCodec;
  if (body.audioQuality !== undefined) settingsPatch.audioQuality = body.audioQuality;
  if (body.lyricsPriority !== undefined) settingsPatch.lyricsPriority = body.lyricsPriority;
  if (body.lyricsOffsetMs !== undefined) settingsPatch.lyricsOffsetMs = body.lyricsOffsetMs;

  if (body.llmApiBaseUrl !== undefined) {
    settingsPatch.llmApiBaseUrl = body.llmApiBaseUrl;
  } else if (typeof body.furiganaApiBaseUrl === 'string') {
    settingsPatch.llmApiBaseUrl = body.furiganaApiBaseUrl;
  }
  if (body.llmModel !== undefined) {
    settingsPatch.llmModel = body.llmModel;
  } else if (typeof body.furiganaModel === 'string') {
    settingsPatch.llmModel = body.furiganaModel;
  }
  if (body.llmUseProxy !== undefined) {
    settingsPatch.llmUseProxy = body.llmUseProxy;
  } else if (typeof body.furiganaUseProxy === 'boolean') {
    settingsPatch.llmUseProxy = body.furiganaUseProxy;
  }

  if (body.lyricsLlmNormalizeEnabled !== undefined) {
    settingsPatch.lyricsLlmNormalizeEnabled = body.lyricsLlmNormalizeEnabled;
  }
  if (body.furiganaEnabled !== undefined) settingsPatch.furiganaEnabled = body.furiganaEnabled;

  if (body.jevEnabled !== undefined) settingsPatch.jevEnabled = body.jevEnabled;
  if (body.jevApiBaseUrl !== undefined) settingsPatch.jevApiBaseUrl = body.jevApiBaseUrl;
  if (body.jevModel !== undefined) settingsPatch.jevModel = body.jevModel;
  if (body.jevUseProxy !== undefined) settingsPatch.jevUseProxy = body.jevUseProxy;

  if (body.outboundProxy !== undefined) settingsPatch.outboundProxy = body.outboundProxy;
  if (body.carSessionDays !== undefined) settingsPatch.carSessionDays = body.carSessionDays;
  if (body.carPinMode !== undefined) settingsPatch.carPinMode = body.carPinMode;
  if (body.uiScale !== undefined) settingsPatch.uiScale = body.uiScale;
  if (body.uiScaleFullscreen !== undefined) settingsPatch.uiScaleFullscreen = body.uiScaleFullscreen;

  const updated = updateSettings(settingsPatch);

  if (
    updated.furiganaEnabled !== prevSettings.furiganaEnabled ||
    updated.llmApiBaseUrl !== prevSettings.llmApiBaseUrl ||
    updated.llmModel !== prevSettings.llmModel ||
    updated.llmUseProxy !== prevSettings.llmUseProxy
  ) {
    clearFuriganaFailureCache();
    clearLyricsMetaCache();
  }

  if (updated.outboundProxy !== prevSettings.outboundProxy) {
    resetInnertube();
    clearStreamCache();
  } else if (
    updated.audioCodec !== prevSettings.audioCodec ||
    updated.audioQuality !== prevSettings.audioQuality
  ) {
    clearStreamCache();
  }

  if (
    JSON.stringify(updated.lyricsPriority) !== JSON.stringify(prevSettings.lyricsPriority)
  ) {
    clearLyricsCache();
  }

  if (
    updated.uiScale !== prevSettings.uiScale ||
    updated.uiScaleFullscreen !== prevSettings.uiScaleFullscreen ||
    updated.lyricsOffsetMs !== prevSettings.lyricsOffsetMs ||
    updated.furiganaEnabled !== prevSettings.furiganaEnabled
  ) {
    broadcastSettings({
      uiScale: updated.uiScale,
      uiScaleFullscreen: updated.uiScaleFullscreen,
      lyricsOffsetMs: updated.lyricsOffsetMs,
      furiganaEnabled: updated.furiganaEnabled,
    });
  }

  return c.json({ ok: true, settings: updated });
});

adminRoutes.post('/test-stream', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { videoId?: unknown };
  let videoId = typeof body.videoId === 'string' ? body.videoId.trim() : '';
  if (!videoId) {
    videoId = DEFAULT_TEST_VIDEO_ID;
  } else if (videoId.includes('youtube.com') || videoId.includes('youtu.be')) {
    // Allow admin to paste a full YouTube/YTM URL in the test box
    try {
      const parsed = new URL(videoId);
      videoId = parsed.searchParams.get('v') || parsed.pathname.split('/').filter(Boolean).pop() || videoId;
    } catch {
      // Keep as-is
    }
  }

  const result = await testStream(videoId);
  return c.json(result);
});

adminRoutes.post('/test-furigana', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    text?: unknown;
    title?: unknown;
    artist?: unknown;
    apiBaseUrl?: unknown;
    apiKey?: unknown;
    model?: unknown;
    useProxy?: unknown;
  };

  const result = await testFuriganaAnnotation({
    text: typeof body.text === 'string' ? body.text : undefined,
    title: typeof body.title === 'string' ? body.title : undefined,
    artist: typeof body.artist === 'string' ? body.artist : undefined,
    apiBaseUrl: typeof body.apiBaseUrl === 'string' ? body.apiBaseUrl : undefined,
    apiKey: typeof body.apiKey === 'string' ? body.apiKey : undefined,
    model: typeof body.model === 'string' ? body.model : undefined,
    useProxy: typeof body.useProxy === 'boolean' ? body.useProxy : undefined,
  });

  return c.json(result);
});

adminRoutes.post('/test-jev', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    apiBaseUrl?: unknown;
    apiKey?: unknown;
    model?: unknown;
    useProxy?: unknown;
  };

  const result = await testJevConnection({
    apiBaseUrl: typeof body.apiBaseUrl === 'string' ? body.apiBaseUrl : undefined,
    apiKey: typeof body.apiKey === 'string' ? body.apiKey : undefined,
    model: typeof body.model === 'string' ? body.model : undefined,
    useProxy: typeof body.useProxy === 'boolean' ? body.useProxy : undefined,
  });

  return c.json(result);
});

adminRoutes.delete('/cache/lyrics', (c) => {
  const cleared = clearLyricsCache();
  clearFuriganaFailureCache();
  clearLyricsMetaCache();
  return c.json({ ok: true, cleared });
});
