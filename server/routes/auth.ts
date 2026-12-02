import { Hono } from 'hono';
import type { AuthStatusResponse } from '../../shared/types.js';
import {
  checkLoginRateLimit,
  clearDeviceYtmCookie,
  clearLoginFailures,
  clearSessionCookie,
  createDeviceYtmToken,
  formatCooldownDuration,
  getDeviceYtmToken,
  isAdminAuthenticated,
  isCarAuthenticated,
  issueDeviceYtmCookie,
  issueSessionCookie,
  recordLoginFailure,
  requireCarOrAdmin,
} from '../auth.js';
import {
  deleteDeviceGoogleAuth,
  getDeviceGoogleAuth,
  getGoogleAccount,
  getSettings,
  hasCarPassword,
  isGoogleConfigured,
  needsAdminSetup,
  setAdminPassword,
  setCarPassword,
  setDeviceGoogleAuth,
  updateDeviceGoogleAccount,
  updateSettings,
  verifyAdminPassword,
  verifyCarPassword,
} from '../db.js';
import { clearStreamCache } from '../services/stream.js';
import {
  extractCookieString,
  invalidateHistoryCache,
  resetInnertube,
  verifyAndGetAccount,
} from '../services/ytm.js';

const ADMIN_SESSION_TTL_SEC = 7 * 24 * 60 * 60; // 7 days
const FAIL_DELAY_MS = 350;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export const authRoutes = new Hono();

authRoutes.get('/status', (c) => {
  const settings = getSettings();
  const carAuthenticated = isCarAuthenticated(c);
  const adminAuthenticated = isAdminAuthenticated(c);
  const authenticated = carAuthenticated || adminAuthenticated;

  const serverConfigured = authenticated ? isGoogleConfigured() : false;
  const serverAccount = authenticated ? getGoogleAccount() : null;
  const deviceToken = authenticated ? getDeviceYtmToken(c) : null;
  const deviceAuth = deviceToken ? getDeviceGoogleAuth(deviceToken) : null;
  const usingDevice = Boolean(deviceAuth?.cookie);

  const response: AuthStatusResponse = {
    carAuthenticated,
    adminAuthenticated,
    needsAdminSetup: needsAdminSetup(),
    googleConfigured: usingDevice || serverConfigured,
    googleAccount: usingDevice ? deviceAuth?.account ?? null : serverAccount,
    googleAuthSource: usingDevice ? 'device' : serverConfigured ? 'server' : 'none',
    serverGoogleConfigured: serverConfigured,
    serverGoogleAccount: serverAccount,
    carPinMode: settings.carPinMode,
    uiScale: settings.uiScale,
    uiScaleFullscreen: settings.uiScaleFullscreen,
    lyricsOffsetMs: settings.lyricsOffsetMs,
    furiganaEnabled: settings.furiganaEnabled,
  };
  return c.json(response);
});

authRoutes.post('/car/login', async (c) => {
  const rate = checkLoginRateLimit(c);
  if (!rate.allowed) {
    const waitSec = rate.retryAfterSec ?? 60;
    c.header('Retry-After', String(waitSec));
    return c.json(
      { error: `请求过于频繁，请 ${formatCooldownDuration(waitSec)} 后再试`, retryAfterSec: waitSec },
      429,
    );
  }

  if (!hasCarPassword()) {
    return c.json({ error: '尚未设置车机访问密码，请先前往 /admin 完成初始化配置' }, 400);
  }

  const body = (await c.req.json().catch(() => ({}))) as { password?: unknown };
  const password = typeof body.password === 'string' ? body.password : '';
  if (!password) {
    return c.json({ error: '请输入访问密码' }, 400);
  }

  if (!verifyCarPassword(password)) {
    await sleep(FAIL_DELAY_MS);
    const { cooldownSec } = recordLoginFailure(c);
    if (cooldownSec > 0) {
      c.header('Retry-After', String(cooldownSec));
      return c.json(
        {
          error: `访问密码错误次数过多，已触发冷静期，请 ${formatCooldownDuration(cooldownSec)} 后再试`,
          retryAfterSec: cooldownSec,
        },
        429,
      );
    }
    return c.json({ error: '访问密码错误' }, 401);
  }

  clearLoginFailures(c);
  const settings = getSettings();
  issueSessionCookie(c, 'car', settings.carSessionDays * 24 * 60 * 60);
  return c.json({ ok: true });
});

authRoutes.post('/car/logout', (c) => {
  clearSessionCookie(c, 'car');
  return c.json({ ok: true });
});

authRoutes.post('/admin/setup', async (c) => {
  if (!needsAdminSetup()) {
    return c.json({ error: '管理员密码已初始化，无法重复设置' }, 403);
  }

  const body = (await c.req.json().catch(() => ({}))) as {
    adminPassword?: unknown;
    password?: unknown;
    carPassword?: unknown;
    carPinMode?: unknown;
  };

  const adminPassword =
    typeof body.adminPassword === 'string'
      ? body.adminPassword.trim()
      : typeof body.password === 'string'
        ? body.password.trim()
        : '';
  const carPassword = typeof body.carPassword === 'string' ? body.carPassword.trim() : '';

  if (adminPassword.length < 6) {
    return c.json({ error: '管理员密码长度至少为 6 位' }, 400);
  }
  if (carPassword.length < 4) {
    return c.json({ error: '车机访问密码长度至少为 4 位' }, 400);
  }

  setAdminPassword(adminPassword);
  setCarPassword(carPassword);

  if (typeof body.carPinMode === 'boolean') {
    updateSettings({ carPinMode: body.carPinMode });
  } else if (/^\d{4,8}$/.test(carPassword)) {
    updateSettings({ carPinMode: true });
  }

  const settings = getSettings();
  issueSessionCookie(c, 'admin', ADMIN_SESSION_TTL_SEC);
  issueSessionCookie(c, 'car', settings.carSessionDays * 24 * 60 * 60);

  return c.json({ ok: true });
});

authRoutes.post('/admin/login', async (c) => {
  const rate = checkLoginRateLimit(c);
  if (!rate.allowed) {
    const waitSec = rate.retryAfterSec ?? 60;
    c.header('Retry-After', String(waitSec));
    return c.json(
      { error: `请求过于频繁，请 ${formatCooldownDuration(waitSec)} 后再试`, retryAfterSec: waitSec },
      429,
    );
  }

  if (needsAdminSetup()) {
    return c.json({ error: '尚未初始化管理员密码，请先完成首次设置' }, 400);
  }

  const body = (await c.req.json().catch(() => ({}))) as { password?: unknown };
  const password = typeof body.password === 'string' ? body.password : '';
  if (!password) {
    return c.json({ error: '请输入管理员密码' }, 400);
  }

  if (!verifyAdminPassword(password)) {
    await sleep(FAIL_DELAY_MS);
    const { cooldownSec } = recordLoginFailure(c);
    if (cooldownSec > 0) {
      c.header('Retry-After', String(cooldownSec));
      return c.json(
        {
          error: `管理员密码错误次数过多，已触发冷静期，请 ${formatCooldownDuration(cooldownSec)} 后再试`,
          retryAfterSec: cooldownSec,
        },
        429,
      );
    }
    return c.json({ error: '管理员密码错误' }, 401);
  }

  clearLoginFailures(c);
  const settings = getSettings();
  issueSessionCookie(c, 'admin', ADMIN_SESSION_TTL_SEC);
  issueSessionCookie(c, 'car', settings.carSessionDays * 24 * 60 * 60);
  return c.json({ ok: true });
});

authRoutes.post('/admin/logout', (c) => {
  clearSessionCookie(c, 'admin');
  return c.json({ ok: true });
});

// --- Per-Device Custom Google Cookie Override (Client Self-Service) ---

authRoutes.post('/device-google-auth', requireCarOrAdmin, async (c) => {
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
    const existingToken = getDeviceYtmToken(c);
    const existingAuth = existingToken ? getDeviceGoogleAuth(existingToken) : null;
    const token = existingToken ?? createDeviceYtmToken();

    if (existingAuth?.cookie) {
      resetInnertube(existingAuth.cookie);
    }
    setDeviceGoogleAuth(token, parsedCookie, account);
    resetInnertube(parsedCookie);
    const accountKey = `device:${token}`;
    clearStreamCache(undefined, accountKey);
    invalidateHistoryCache(accountKey);
    issueDeviceYtmCookie(c, token);

    return c.json({ ok: true, account });
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : 'Google Cookie 验证失败' },
      400,
    );
  }
});

authRoutes.post('/device-google-auth/verify', requireCarOrAdmin, async (c) => {
  const token = getDeviceYtmToken(c);
  const existing = token ? getDeviceGoogleAuth(token) : null;
  if (!token || !existing?.cookie) {
    return c.json({ ok: false, error: '当前设备未配置自定义 Cookie' }, 400);
  }

  try {
    const account = await verifyAndGetAccount(existing.cookie);
    if (existing.account?.updatedAt) {
      account.updatedAt = existing.account.updatedAt;
    }
    updateDeviceGoogleAccount(token, account);
    return c.json({ ok: true, account });
  } catch (err) {
    if (existing.account) {
      const invalidated = {
        ...existing.account,
        valid: false,
        lastVerifiedAt: new Date().toISOString(),
      };
      updateDeviceGoogleAccount(token, invalidated);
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

authRoutes.delete('/device-google-auth', requireCarOrAdmin, (c) => {
  const token = getDeviceYtmToken(c);
  if (token) {
    const existing = getDeviceGoogleAuth(token);
    if (existing?.cookie) {
      resetInnertube(existing.cookie);
    }
    deleteDeviceGoogleAuth(token);
    const accountKey = `device:${token}`;
    clearStreamCache(undefined, accountKey);
    invalidateHistoryCache(accountKey);
  }
  clearDeviceYtmCookie(c);
  return c.json({ ok: true });
});
