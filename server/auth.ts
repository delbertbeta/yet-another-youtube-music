import crypto from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { config } from './config.js';
import {
  deleteIpRateLimit,
  getIpRateLimit,
  getSessionVersion,
  pruneIpRateLimits,
  setIpRateLimit,
} from './db.js';

export type SessionRole = 'car' | 'admin';

const COOKIE_NAMES: Record<SessionRole, string> = {
  car: 'ym_car_session',
  admin: 'ym_admin_session',
};

const DEVICE_YTM_COOKIE_NAME = 'ym_device_ytm';
const DEVICE_YTM_COOKIE_TTL_SEC = 365 * 24 * 60 * 60; // 1 year

interface SessionPayload {
  role: SessionRole;
  iat: number;
  exp: number;
  ver: string;
}

function signData(data: string): string {
  return crypto.createHmac('sha256', config.secretKey).update(data).digest('base64url');
}

function createToken(role: SessionRole, ttlSeconds: number): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: SessionPayload = {
    role,
    iat: now,
    exp: now + ttlSeconds,
    ver: getSessionVersion(role),
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signData(encoded);
  return `${encoded}.${sig}`;
}

function verifyToken(token: string | undefined, expectedRole: SessionRole): boolean {
  if (!token) return false;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx === token.length - 1) return false;

  const encoded = token.slice(0, dotIdx);
  const providedSig = token.slice(dotIdx + 1);
  const expectedSig = signData(encoded);

  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return false;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Partial<SessionPayload>;
    const now = Math.floor(Date.now() / 1000);
    if (parsed.role !== expectedRole) return false;
    if (typeof parsed.exp !== 'number' || parsed.exp <= now) return false;
    if (typeof parsed.ver !== 'string' || parsed.ver !== getSessionVersion(expectedRole)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function isSecureRequest(c: Context): boolean {
  const forwardedProto = c.req.header('x-forwarded-proto');
  if (forwardedProto) {
    const first = forwardedProto.split(',')[0]?.trim().toLowerCase();
    if (first === 'https') return true;
  }
  return c.req.url.startsWith('https://');
}

export function issueSessionCookie(c: Context, role: SessionRole, ttlSeconds: number): void {
  const token = createToken(role, ttlSeconds);
  setCookie(c, COOKIE_NAMES[role], token, {
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
    secure: isSecureRequest(c),
    maxAge: ttlSeconds,
  });
}

export function clearSessionCookie(c: Context, role: SessionRole): void {
  deleteCookie(c, COOKIE_NAMES[role], {
    path: '/',
    secure: isSecureRequest(c),
    sameSite: 'Lax',
    httpOnly: true,
  });
}

export function isCarAuthenticated(c: Context): boolean {
  const token = getCookie(c, COOKIE_NAMES.car);
  return verifyToken(token, 'car');
}

export function isAdminAuthenticated(c: Context): boolean {
  const token = getCookie(c, COOKIE_NAMES.admin);
  return verifyToken(token, 'admin');
}

export function createDeviceYtmToken(): string {
  return crypto.randomBytes(24).toString('hex');
}

export function getDeviceYtmToken(c: Context): string | null {
  const token = getCookie(c, DEVICE_YTM_COOKIE_NAME)?.trim();
  if (!token || !/^[a-f0-9]{24,96}$/i.test(token)) {
    return null;
  }
  return token;
}

export function issueDeviceYtmCookie(c: Context, token: string): void {
  setCookie(c, DEVICE_YTM_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
    secure: isSecureRequest(c),
    maxAge: DEVICE_YTM_COOKIE_TTL_SEC,
  });
}

export function clearDeviceYtmCookie(c: Context): void {
  deleteCookie(c, DEVICE_YTM_COOKIE_NAME, {
    path: '/',
    secure: isSecureRequest(c),
    sameSite: 'Lax',
    httpOnly: true,
  });
}

// --- Persistent Per-IP Anti-Bruteforce & Progressive Cooldown ---

// Progressive cooldown schedule by consecutive failed attempts from an IP:
// 1-2 fails: no lock (still delayed 350ms on failure)
// 3 fails: 15s, 4 fails: 45s, 5 fails: 3m, 6 fails: 10m, 7 fails: 30m, 8+ fails: 60m
const COOLDOWN_SCHEDULE_SEC = [0, 0, 15, 45, 180, 600, 1800, 3600];
const QUIET_RESET_MS = 60 * 60 * 1000; // Reset failure counter after 60m of quiet
const BURST_WINDOW_MS = 60 * 1000;
const BURST_MAX_REQUESTS = 10; // Hard cap: max 10 login attempts per minute per IP

const burstTracker = new Map<string, { count: number; resetAt: number }>();
let lastPruneAt = 0;

export function getClientIp(c: Context): string {
  // Prefer X-Real-IP explicitly set by Caddy (`header_up X-Real-IP {remote_host}`) to prevent XFF spoofing
  const realIp = c.req.header('x-real-ip')?.trim();
  if (realIp) return realIp;

  const xff = c.req.header('x-forwarded-for');
  if (xff) {
    // Behind a single trusted reverse proxy, the rightmost address is the real peer IP
    const parts = xff
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length > 0) {
      return parts[parts.length - 1];
    }
  }
  return 'unknown';
}

export function formatCooldownDuration(seconds: number): string {
  const safe = Math.max(1, Math.ceil(seconds));
  if (safe < 60) return `${safe} 秒`;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return secs > 0 ? `${mins} 分 ${secs} 秒` : `${mins} 分钟`;
}

export function checkLoginRateLimit(c: Context): { allowed: boolean; retryAfterSec?: number } {
  const now = Date.now();
  const ip = getClientIp(c);

  // 1. Check per-minute burst limit (stops high-rate spraying immediately)
  const burst = burstTracker.get(ip);
  if (burst && burst.resetAt > now) {
    if (burst.count >= BURST_MAX_REQUESTS) {
      const retryAfterSec = Math.max(1, Math.ceil((burst.resetAt - now) / 1000));
      return { allowed: false, retryAfterSec };
    }
    burst.count += 1;
  } else {
    if (burstTracker.size > 2000) burstTracker.clear();
    burstTracker.set(ip, { count: 1, resetAt: now + BURST_WINDOW_MS });
  }

  // 2. Check persistent SQLite IP cooldown
  const record = getIpRateLimit(ip);
  if (!record) return { allowed: true };

  if (record.blockedUntil > now) {
    const retryAfterSec = Math.max(1, Math.ceil((record.blockedUntil - now) / 1000));
    return { allowed: false, retryAfterSec };
  }

  if (now - record.lastFailedAt > QUIET_RESET_MS) {
    deleteIpRateLimit(ip);
  }

  return { allowed: true };
}

export function recordLoginFailure(c: Context): { failures: number; cooldownSec: number } {
  const now = Date.now();
  if (now - lastPruneAt > 10 * 60 * 1000) {
    lastPruneAt = now;
    pruneIpRateLimits(now, QUIET_RESET_MS);
  }

  const ip = getClientIp(c);
  const existing = getIpRateLimit(ip);
  const previousFailures =
    existing && now - existing.lastFailedAt <= QUIET_RESET_MS ? existing.failures : 0;
  const failures = previousFailures + 1;

  const scheduleIdx = Math.min(failures - 1, COOLDOWN_SCHEDULE_SEC.length - 1);
  const cooldownSec = COOLDOWN_SCHEDULE_SEC[scheduleIdx] ?? 3600;
  const blockedUntil = cooldownSec > 0 ? now + cooldownSec * 1000 : 0;

  setIpRateLimit({
    ip,
    failures,
    blockedUntil,
    lastFailedAt: now,
  });

  return { failures, cooldownSec };
}

export function clearLoginFailures(c: Context): void {
  const ip = getClientIp(c);
  deleteIpRateLimit(ip);
  burstTracker.delete(ip);
}

// --- Hono Middlewares ---

export const requireAdmin: MiddlewareHandler = async (c, next) => {
  if (!isAdminAuthenticated(c)) {
    return c.json({ error: '需要管理员权限，请先登录后台' }, 401);
  }
  await next();
};

export const requireCarOrAdmin: MiddlewareHandler = async (c, next) => {
  if (!isCarAuthenticated(c) && !isAdminAuthenticated(c)) {
    return c.json({ error: '未登录，请先输入访问密码' }, 401);
  }
  await next();
};
