import crypto from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  AppSettings,
  AudioCodecPreference,
  AudioQualityPreference,
  GoogleAccountInfo,
  LyricSource,
  LyricsResponse,
  TrackItem,
} from '../shared/types.js';
import { config } from './config.js';

const dbPath = path.join(config.dataDir, 'app.db');
const db = new DatabaseSync(dbPath);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;

  CREATE TABLE IF NOT EXISTS kv_store (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS lyrics_cache (
    video_id TEXT PRIMARY KEY,
    payload TEXT NOT NULL,
    source TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS play_history (
    video_id TEXT PRIMARY KEY,
    payload TEXT NOT NULL,
    played_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS ip_rate_limits (
    ip TEXT PRIMARY KEY,
    failures INTEGER NOT NULL,
    blocked_until INTEGER NOT NULL,
    last_failed_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS device_google_auth (
    device_token TEXT PRIMARY KEY,
    cookie_enc TEXT NOT NULL,
    account_info TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS device_play_history (
    account_key TEXT NOT NULL,
    video_id TEXT NOT NULL,
    payload TEXT NOT NULL,
    played_at INTEGER NOT NULL,
    PRIMARY KEY (account_key, video_id)
  );

  CREATE INDEX IF NOT EXISTS idx_play_history_played_at ON play_history (played_at DESC);
  CREATE INDEX IF NOT EXISTS idx_device_play_history_played_at ON device_play_history (account_key, played_at DESC);
  CREATE INDEX IF NOT EXISTS idx_lyrics_cache_expires_at ON lyrics_cache (expires_at);
`);

const KV_KEYS = {
  ADMIN_PASSWORD_HASH: 'admin_password_hash',
  ADMIN_SESSION_VER: 'admin_session_ver',
  CAR_PASSWORD_HASH: 'car_password_hash',
  CAR_SESSION_VER: 'car_session_ver',
  GOOGLE_COOKIE_ENC: 'google_cookie_enc',
  GOOGLE_ACCOUNT_INFO: 'google_account_info',
  LLM_API_KEY_ENC: 'llm_api_key_enc',
  FURIGANA_API_KEY_ENC: 'furigana_api_key_enc', // legacy fallback key
  JEV_API_KEY_ENC: 'jev_api_key_enc',
  APP_SETTINGS: 'app_settings',
} as const;

export const DEFAULT_SETTINGS: AppSettings = {
  audioCodec: 'aac',
  audioQuality: 'high',
  lyricsPriority: ['netease', 'kugou', 'lrclib', 'ytm'],
  lyricsOffsetMs: 0,
  llmApiBaseUrl: 'https://api.openai.com/v1',
  llmModel: 'gpt-4.1-mini',
  llmUseProxy: false,
  lyricsLlmNormalizeEnabled: true,
  furiganaEnabled: false,
  jevEnabled: true,
  jevApiBaseUrl: 'https://api.typesafe.ai/v1/systemone',
  jevModel: 'jev-latest',
  jevUseProxy: false,
  outboundProxy: config.httpProxy || '',
  carSessionDays: 90,
  carPinMode: true,
  uiScale: 1,
  uiScaleFullscreen: 1,
};

// --- AES-256-GCM Encryption Helpers ---

export function encryptSecret(plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', config.secretKey, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptSecret(encoded: string): string {
  const parts = encoded.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Invalid encrypted payload format');
  }
  const iv = Buffer.from(parts[1], 'base64');
  const authTag = Buffer.from(parts[2], 'base64');
  const ciphertext = Buffer.from(parts[3], 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', config.secretKey, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}

// --- Password Hashing (scrypt + constant-time compare) ---

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, 64);
  return `scrypt:${salt.toString('hex')}:${derived.toString('hex')}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const salt = Buffer.from(parts[1], 'hex');
  const expected = Buffer.from(parts[2], 'hex');
  if (salt.length === 0 || expected.length === 0) {
    return false;
  }
  const actual = crypto.scryptSync(password, salt, expected.length);
  if (actual.length !== expected.length) {
    return false;
  }
  return crypto.timingSafeEqual(actual, expected);
}

// --- KV Store Primitives ---

const stmtKvGet = db.prepare('SELECT value FROM kv_store WHERE key = ?');
const stmtKvSet = db.prepare(`
  INSERT INTO kv_store (key, value, updated_at)
  VALUES (?, ?, ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
`);
const stmtKvDelete = db.prepare('DELETE FROM kv_store WHERE key = ?');

export function kvGet(key: string): string | null {
  const row = stmtKvGet.get(key) as { value?: string } | undefined;
  return typeof row?.value === 'string' ? row.value : null;
}

export function kvSet(key: string, value: string): void {
  stmtKvSet.run(key, value, Date.now());
}

export function kvDelete(key: string): void {
  stmtKvDelete.run(key);
}

function randomVersion(): string {
  return crypto.randomBytes(8).toString('hex');
}

// --- Passwords & Session Versions ---

function ensureEnvPasswordsInitialized(): void {
  if (config.adminPasswordEnv && !kvGet(KV_KEYS.ADMIN_PASSWORD_HASH)) {
    kvSet(KV_KEYS.ADMIN_PASSWORD_HASH, hashPassword(config.adminPasswordEnv));
    if (!kvGet(KV_KEYS.ADMIN_SESSION_VER)) {
      kvSet(KV_KEYS.ADMIN_SESSION_VER, randomVersion());
    }
  }
  if (config.carPasswordEnv && !kvGet(KV_KEYS.CAR_PASSWORD_HASH)) {
    kvSet(KV_KEYS.CAR_PASSWORD_HASH, hashPassword(config.carPasswordEnv));
    if (!kvGet(KV_KEYS.CAR_SESSION_VER)) {
      kvSet(KV_KEYS.CAR_SESSION_VER, randomVersion());
    }
  }
}

ensureEnvPasswordsInitialized();

export function hasAdminPassword(): boolean {
  return kvGet(KV_KEYS.ADMIN_PASSWORD_HASH) !== null;
}

export function needsAdminSetup(): boolean {
  return !hasAdminPassword();
}

export function setAdminPassword(newPassword: string): void {
  kvSet(KV_KEYS.ADMIN_PASSWORD_HASH, hashPassword(newPassword));
  kvSet(KV_KEYS.ADMIN_SESSION_VER, randomVersion());
}

export function verifyAdminPassword(password: string): boolean {
  const stored = kvGet(KV_KEYS.ADMIN_PASSWORD_HASH);
  if (!stored) return false;
  return verifyPassword(password, stored);
}

export function hasCarPassword(): boolean {
  return kvGet(KV_KEYS.CAR_PASSWORD_HASH) !== null;
}

export function setCarPassword(newPassword: string): void {
  kvSet(KV_KEYS.CAR_PASSWORD_HASH, hashPassword(newPassword));
  kvSet(KV_KEYS.CAR_SESSION_VER, randomVersion());
}

export function verifyCarPassword(password: string): boolean {
  const stored = kvGet(KV_KEYS.CAR_PASSWORD_HASH);
  if (!stored) return false;
  return verifyPassword(password, stored);
}

export function getSessionVersion(role: 'car' | 'admin'): string {
  const key = role === 'admin' ? KV_KEYS.ADMIN_SESSION_VER : KV_KEYS.CAR_SESSION_VER;
  let ver = kvGet(key);
  if (!ver) {
    ver = randomVersion();
    kvSet(key, ver);
  }
  return ver;
}

// --- Google Auth & Account Info ---

export function getGoogleCookie(): string | null {
  const enc = kvGet(KV_KEYS.GOOGLE_COOKIE_ENC);
  if (!enc) return null;
  try {
    return decryptSecret(enc);
  } catch (err) {
    console.error('[db] Failed to decrypt stored Google cookie:', err);
    return null;
  }
}

export function setGoogleCookie(cookie: string): void {
  kvSet(KV_KEYS.GOOGLE_COOKIE_ENC, encryptSecret(cookie));
}

export function getGoogleAccount(): GoogleAccountInfo | null {
  const raw = kvGet(KV_KEYS.GOOGLE_ACCOUNT_INFO);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as GoogleAccountInfo;
  } catch {
    return null;
  }
}

export function setGoogleAccount(info: GoogleAccountInfo | null): void {
  if (!info) {
    kvDelete(KV_KEYS.GOOGLE_ACCOUNT_INFO);
    return;
  }
  kvSet(KV_KEYS.GOOGLE_ACCOUNT_INFO, JSON.stringify(info));
}

export function clearGoogleAuth(): void {
  kvDelete(KV_KEYS.GOOGLE_COOKIE_ENC);
  kvDelete(KV_KEYS.GOOGLE_ACCOUNT_INFO);
}

export function isGoogleConfigured(): boolean {
  return kvGet(KV_KEYS.GOOGLE_COOKIE_ENC) !== null;
}

// --- Per-Device Google Auth Override ---

export interface DeviceGoogleAuthRecord {
  deviceToken: string;
  cookie: string;
  account: GoogleAccountInfo | null;
  updatedAt: number;
}

const stmtDeviceAuthGet = db.prepare(
  'SELECT cookie_enc, account_info, updated_at FROM device_google_auth WHERE device_token = ?',
);
const stmtDeviceAuthUpsert = db.prepare(`
  INSERT INTO device_google_auth (device_token, cookie_enc, account_info, updated_at)
  VALUES (?, ?, ?, ?)
  ON CONFLICT(device_token) DO UPDATE SET
    cookie_enc = excluded.cookie_enc,
    account_info = excluded.account_info,
    updated_at = excluded.updated_at
`);
const stmtDeviceAuthUpdateAccount = db.prepare(
  'UPDATE device_google_auth SET account_info = ?, updated_at = ? WHERE device_token = ?',
);
const stmtDeviceAuthDelete = db.prepare('DELETE FROM device_google_auth WHERE device_token = ?');

export function getDeviceGoogleAuth(deviceToken: string): DeviceGoogleAuthRecord | null {
  const row = stmtDeviceAuthGet.get(deviceToken) as
    | { cookie_enc?: string; account_info?: string; updated_at?: number }
    | undefined;
  if (!row || typeof row.cookie_enc !== 'string') return null;
  try {
    const cookie = decryptSecret(row.cookie_enc);
    let account: GoogleAccountInfo | null = null;
    if (typeof row.account_info === 'string' && row.account_info) {
      try {
        account = JSON.parse(row.account_info) as GoogleAccountInfo;
      } catch {
        account = null;
      }
    }
    return {
      deviceToken,
      cookie,
      account,
      updatedAt: Number(row.updated_at ?? 0),
    };
  } catch (err) {
    console.error('[db] Failed to decrypt device Google cookie:', err);
    return null;
  }
}

export function setDeviceGoogleAuth(
  deviceToken: string,
  cookie: string,
  account: GoogleAccountInfo,
): void {
  stmtDeviceAuthUpsert.run(
    deviceToken,
    encryptSecret(cookie),
    JSON.stringify(account),
    Date.now(),
  );
}

export function updateDeviceGoogleAccount(deviceToken: string, account: GoogleAccountInfo): void {
  stmtDeviceAuthUpdateAccount.run(JSON.stringify(account), Date.now(), deviceToken);
}

export function deleteDeviceGoogleAuth(deviceToken: string): void {
  stmtDeviceAuthDelete.run(deviceToken);
}

// --- General LLM API Key (Encrypted, backward-compatible with legacy furigana key) ---

export function getLlmApiKey(): string | null {
  const enc = kvGet(KV_KEYS.LLM_API_KEY_ENC) ?? kvGet(KV_KEYS.FURIGANA_API_KEY_ENC);
  if (!enc) return null;
  try {
    return decryptSecret(enc);
  } catch (err) {
    console.error('[db] Failed to decrypt stored LLM API key:', err);
    return null;
  }
}

export function setLlmApiKey(apiKey: string): void {
  kvSet(KV_KEYS.LLM_API_KEY_ENC, encryptSecret(apiKey.trim()));
  kvDelete(KV_KEYS.FURIGANA_API_KEY_ENC);
}

export function clearLlmApiKey(): void {
  kvDelete(KV_KEYS.LLM_API_KEY_ENC);
  kvDelete(KV_KEYS.FURIGANA_API_KEY_ENC);
}

export function isLlmApiKeyConfigured(): boolean {
  return kvGet(KV_KEYS.LLM_API_KEY_ENC) !== null || kvGet(KV_KEYS.FURIGANA_API_KEY_ENC) !== null;
}

// Legacy aliases kept for compatibility
export const getFuriganaApiKey = getLlmApiKey;
export const setFuriganaApiKey = setLlmApiKey;
export const clearFuriganaApiKey = clearLlmApiKey;
export const isFuriganaApiKeyConfigured = isLlmApiKeyConfigured;

// --- Jev Scoring Model API Key (Encrypted) ---

export function getJevApiKey(): string | null {
  const enc = kvGet(KV_KEYS.JEV_API_KEY_ENC);
  if (!enc) return null;
  try {
    return decryptSecret(enc);
  } catch (err) {
    console.error('[db] Failed to decrypt stored Jev API key:', err);
    return null;
  }
}

export function setJevApiKey(apiKey: string): void {
  kvSet(KV_KEYS.JEV_API_KEY_ENC, encryptSecret(apiKey.trim()));
}

export function clearJevApiKey(): void {
  kvDelete(KV_KEYS.JEV_API_KEY_ENC);
}

export function isJevApiKeyConfigured(): boolean {
  return kvGet(KV_KEYS.JEV_API_KEY_ENC) !== null;
}

// --- App Settings ---

const VALID_CODECS = new Set<AudioCodecPreference>(['aac', 'opus', 'auto']);
const VALID_QUALITIES = new Set<AudioQualityPreference>(['high', 'medium', 'low']);
const VALID_LYRIC_SOURCES = new Set<LyricSource>(['netease', 'kugou', 'lrclib', 'ytm']);

type RawSettingsInput = Partial<AppSettings> & {
  furiganaApiBaseUrl?: string;
  furiganaModel?: string;
  furiganaUseProxy?: boolean;
};

function sanitizeSettings(raw: RawSettingsInput | null | undefined): AppSettings {
  const base = { ...DEFAULT_SETTINGS };
  if (!raw || typeof raw !== 'object') {
    return base;
  }
  if (raw.audioCodec && VALID_CODECS.has(raw.audioCodec)) {
    base.audioCodec = raw.audioCodec;
  }
  if (raw.audioQuality && VALID_QUALITIES.has(raw.audioQuality)) {
    base.audioQuality = raw.audioQuality;
  }
  if (Array.isArray(raw.lyricsPriority)) {
    const filtered = raw.lyricsPriority.filter(
      (s): s is LyricSource => typeof s === 'string' && VALID_LYRIC_SOURCES.has(s as LyricSource),
    );
    const deduped = Array.from(new Set(filtered));
    if (deduped.length > 0) {
      base.lyricsPriority = deduped;
    }
  }
  if (typeof raw.lyricsOffsetMs === 'number' && Number.isFinite(raw.lyricsOffsetMs)) {
    base.lyricsOffsetMs = Math.min(500, Math.max(-500, Math.round(raw.lyricsOffsetMs)));
  } else {
    base.lyricsOffsetMs = 0;
  }
  const rawLlmBaseUrl =
    typeof raw.llmApiBaseUrl === 'string'
      ? raw.llmApiBaseUrl
      : typeof raw.furiganaApiBaseUrl === 'string'
        ? raw.furiganaApiBaseUrl
        : undefined;
  if (typeof rawLlmBaseUrl === 'string') {
    const trimmedUrl = rawLlmBaseUrl.trim().replace(/\/+$/, '');
    if (trimmedUrl && /^https?:\/\/.+/i.test(trimmedUrl)) {
      base.llmApiBaseUrl = trimmedUrl;
    } else if (!trimmedUrl) {
      base.llmApiBaseUrl = DEFAULT_SETTINGS.llmApiBaseUrl;
    }
  }
  const rawLlmModel =
    typeof raw.llmModel === 'string'
      ? raw.llmModel
      : typeof raw.furiganaModel === 'string'
        ? raw.furiganaModel
        : undefined;
  if (typeof rawLlmModel === 'string') {
    const trimmedModel = rawLlmModel.trim();
    base.llmModel = trimmedModel || DEFAULT_SETTINGS.llmModel;
  }
  if (typeof raw.llmUseProxy === 'boolean') {
    base.llmUseProxy = raw.llmUseProxy;
  } else if (typeof raw.furiganaUseProxy === 'boolean') {
    base.llmUseProxy = raw.furiganaUseProxy;
  }
  if (typeof raw.lyricsLlmNormalizeEnabled === 'boolean') {
    base.lyricsLlmNormalizeEnabled = raw.lyricsLlmNormalizeEnabled;
  }
  if (typeof raw.furiganaEnabled === 'boolean') {
    base.furiganaEnabled = raw.furiganaEnabled;
  }
  if (typeof raw.jevEnabled === 'boolean') {
    base.jevEnabled = raw.jevEnabled;
  }
  if (typeof raw.jevApiBaseUrl === 'string') {
    const trimmedJevUrl = raw.jevApiBaseUrl.trim().replace(/\/+$/, '');
    if (trimmedJevUrl && /^https?:\/\/.+/i.test(trimmedJevUrl)) {
      base.jevApiBaseUrl = trimmedJevUrl;
    } else if (!trimmedJevUrl) {
      base.jevApiBaseUrl = DEFAULT_SETTINGS.jevApiBaseUrl;
    }
  }
  if (typeof raw.jevModel === 'string') {
    const trimmedJevModel = raw.jevModel.trim();
    base.jevModel = trimmedJevModel || DEFAULT_SETTINGS.jevModel;
  }
  if (typeof raw.jevUseProxy === 'boolean') {
    base.jevUseProxy = raw.jevUseProxy;
  }
  if (typeof raw.outboundProxy === 'string') {
    base.outboundProxy = raw.outboundProxy.trim();
  }
  if (typeof raw.carSessionDays === 'number' && Number.isFinite(raw.carSessionDays)) {
    base.carSessionDays = Math.min(365, Math.max(1, Math.round(raw.carSessionDays)));
  }
  if (typeof raw.carPinMode === 'boolean') {
    base.carPinMode = raw.carPinMode;
  }
  if (typeof raw.uiScale === 'number' && Number.isFinite(raw.uiScale)) {
    const clamped = Math.min(4.0, Math.max(0.5, raw.uiScale));
    base.uiScale = Math.round(clamped * 100) / 100;
  } else {
    base.uiScale = 1;
  }
  if (typeof raw.uiScaleFullscreen === 'number' && Number.isFinite(raw.uiScaleFullscreen)) {
    const clampedFs = Math.min(4.0, Math.max(0.5, raw.uiScaleFullscreen));
    base.uiScaleFullscreen = Math.round(clampedFs * 100) / 100;
  } else {
    base.uiScaleFullscreen = base.uiScale;
  }
  return base;
}

export function getSettings(): AppSettings {
  const raw = kvGet(KV_KEYS.APP_SETTINGS);
  if (!raw) return { ...DEFAULT_SETTINGS };
  try {
    return sanitizeSettings(JSON.parse(raw) as Partial<AppSettings>);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function updateSettings(patch: Partial<AppSettings>): AppSettings {
  const current = getSettings();
  const merged = sanitizeSettings({ ...current, ...patch });
  kvSet(KV_KEYS.APP_SETTINGS, JSON.stringify(merged));
  return merged;
}

// --- Lyrics Cache ---

const stmtLyricsGet = db.prepare(
  'SELECT payload, expires_at FROM lyrics_cache WHERE video_id = ?',
);
const stmtLyricsSet = db.prepare(`
  INSERT INTO lyrics_cache (video_id, payload, source, expires_at, updated_at)
  VALUES (?, ?, ?, ?, ?)
  ON CONFLICT(video_id) DO UPDATE SET
    payload = excluded.payload,
    source = excluded.source,
    expires_at = excluded.expires_at,
    updated_at = excluded.updated_at
`);
const stmtLyricsDeleteOne = db.prepare('DELETE FROM lyrics_cache WHERE video_id = ?');
const stmtLyricsClear = db.prepare('DELETE FROM lyrics_cache');
const stmtLyricsCount = db.prepare('SELECT COUNT(*) AS count FROM lyrics_cache WHERE expires_at > ?');

export function getCachedLyrics(videoId: string): LyricsResponse | null {
  const row = stmtLyricsGet.get(videoId) as { payload?: string; expires_at?: number } | undefined;
  if (!row || typeof row.payload !== 'string' || typeof row.expires_at !== 'number') {
    return null;
  }
  if (row.expires_at <= Date.now()) {
    stmtLyricsDeleteOne.run(videoId);
    return null;
  }
  try {
    const parsed = JSON.parse(row.payload) as LyricsResponse;
    return { ...parsed, cached: true };
  } catch {
    stmtLyricsDeleteOne.run(videoId);
    return null;
  }
}

export function setCachedLyrics(videoId: string, data: LyricsResponse, ttlMs: number): void {
  const now = Date.now();
  const payload = JSON.stringify({ ...data, cached: false });
  stmtLyricsSet.run(videoId, payload, data.source, now + ttlMs, now);
}

export function clearLyricsCache(): number {
  const result = stmtLyricsClear.run();
  return Number(result.changes ?? 0);
}

export function getLyricsCacheCount(): number {
  const row = stmtLyricsCount.get(Date.now()) as { count?: number } | undefined;
  return Number(row?.count ?? 0);
}

// --- Play History (max 100 latest tracks) ---

const stmtHistoryUpsert = db.prepare(`
  INSERT INTO play_history (video_id, payload, played_at)
  VALUES (?, ?, ?)
  ON CONFLICT(video_id) DO UPDATE SET
    payload = excluded.payload,
    played_at = excluded.played_at
`);
const stmtHistoryPrune = db.prepare(`
  DELETE FROM play_history
  WHERE video_id NOT IN (
    SELECT video_id FROM play_history ORDER BY played_at DESC LIMIT 100
  )
`);
const stmtHistoryList = db.prepare('SELECT payload, played_at FROM play_history ORDER BY played_at DESC LIMIT ?');
const stmtHistoryCount = db.prepare('SELECT COUNT(*) AS count FROM play_history');

const stmtDeviceHistoryUpsert = db.prepare(`
  INSERT INTO device_play_history (account_key, video_id, payload, played_at)
  VALUES (?, ?, ?, ?)
  ON CONFLICT(account_key, video_id) DO UPDATE SET
    payload = excluded.payload,
    played_at = excluded.played_at
`);
const stmtDeviceHistoryPrune = db.prepare(`
  DELETE FROM device_play_history
  WHERE account_key = ? AND video_id NOT IN (
    SELECT video_id FROM device_play_history WHERE account_key = ? ORDER BY played_at DESC LIMIT 100
  )
`);
const stmtDeviceHistoryList = db.prepare(
  'SELECT payload, played_at FROM device_play_history WHERE account_key = ? ORDER BY played_at DESC LIMIT ?',
);

export function recordPlayHistory(track: TrackItem, accountKey = 'default'): void {
  if (!track?.videoId) return;
  if (!accountKey || accountKey === 'default') {
    stmtHistoryUpsert.run(track.videoId, JSON.stringify(track), Date.now());
    stmtHistoryPrune.run();
    return;
  }
  stmtDeviceHistoryUpsert.run(accountKey, track.videoId, JSON.stringify(track), Date.now());
  stmtDeviceHistoryPrune.run(accountKey, accountKey);
}

export function getPlayHistoryWithMeta(
  limit = 50,
  accountKey = 'default',
): Array<{ track: TrackItem; playedAt: number }> {
  const safeLimit = Math.min(100, Math.max(1, limit));
  const rows = (
    !accountKey || accountKey === 'default'
      ? stmtHistoryList.all(safeLimit)
      : stmtDeviceHistoryList.all(accountKey, safeLimit)
  ) as Array<{ payload?: string; played_at?: number }>;
  const results: Array<{ track: TrackItem; playedAt: number }> = [];
  for (const row of rows) {
    if (typeof row.payload !== 'string') continue;
    try {
      const parsed = JSON.parse(row.payload) as TrackItem;
      if (parsed && parsed.videoId) {
        results.push({ track: parsed, playedAt: Number(row.played_at ?? 0) });
      }
    } catch {
      // Skip malformed row
    }
  }
  return results;
}

export function getPlayHistory(limit = 50, accountKey = 'default'): TrackItem[] {
  return getPlayHistoryWithMeta(limit, accountKey).map((r) => r.track);
}

export function getPlayHistoryCount(): number {
  const row = stmtHistoryCount.get() as { count?: number } | undefined;
  return Number(row?.count ?? 0);
}

// --- Persistent Per-IP Login Cooldown ---

export interface IpRateLimitRecord {
  ip: string;
  failures: number;
  blockedUntil: number;
  lastFailedAt: number;
}

const stmtIpLimitGet = db.prepare(
  'SELECT ip, failures, blocked_until, last_failed_at FROM ip_rate_limits WHERE ip = ?',
);
const stmtIpLimitUpsert = db.prepare(`
  INSERT INTO ip_rate_limits (ip, failures, blocked_until, last_failed_at)
  VALUES (?, ?, ?, ?)
  ON CONFLICT(ip) DO UPDATE SET
    failures = excluded.failures,
    blocked_until = excluded.blocked_until,
    last_failed_at = excluded.last_failed_at
`);
const stmtIpLimitDelete = db.prepare('DELETE FROM ip_rate_limits WHERE ip = ?');
const stmtIpLimitPrune = db.prepare(
  'DELETE FROM ip_rate_limits WHERE blocked_until <= ? AND last_failed_at <= ?',
);

export function getIpRateLimit(ip: string): IpRateLimitRecord | null {
  const row = stmtIpLimitGet.get(ip) as
    | { ip?: string; failures?: number; blocked_until?: number; last_failed_at?: number }
    | undefined;
  if (!row || typeof row.ip !== 'string') return null;
  return {
    ip: row.ip,
    failures: Number(row.failures ?? 0),
    blockedUntil: Number(row.blocked_until ?? 0),
    lastFailedAt: Number(row.last_failed_at ?? 0),
  };
}

export function setIpRateLimit(record: IpRateLimitRecord): void {
  stmtIpLimitUpsert.run(record.ip, record.failures, record.blockedUntil, record.lastFailedAt);
}

export function deleteIpRateLimit(ip: string): void {
  stmtIpLimitDelete.run(ip);
}

export function pruneIpRateLimits(now: number, quietResetMs: number): void {
  stmtIpLimitPrune.run(now, now - quietResetMs);
}

export function closeDatabase(): void {
  try {
    db.close();
  } catch {
    // Ignore close errors during shutdown
  }
}
