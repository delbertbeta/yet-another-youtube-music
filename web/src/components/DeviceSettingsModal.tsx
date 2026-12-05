import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  HardDrive,
  KeyRound,
  Loader2,
  Lock,
  Monitor,
  Moon,
  RefreshCw,
  RotateCcw,
  Settings,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import type { GoogleAccountInfo, GoogleAuthSource } from '../../../shared/types';
import {
  deleteDeviceGoogleAuth,
  invalidateClientLyricsCache,
  saveDeviceGoogleAuth,
  verifyDeviceGoogleAuth,
} from '../lib/api';
import {
  clearLocalCache,
  formatBytes,
  getLocalCacheLimitMb,
  getLocalCacheStats,
  MAX_LOCAL_CACHE_LIMIT_MB,
  MIN_LOCAL_CACHE_LIMIT_MB,
  setLocalCacheLimitMb,
  type LocalCacheStats,
} from '../lib/localCache';
import { useTheme, type ThemePreference } from '../store/theme';

const UI_SCALE_PRESETS = [1.0, 1.25, 1.5, 2.0, 2.5, 3.0];
const CACHE_LIMIT_PRESETS_MB = [0, 200, 500, 1024, 2048];

interface DeviceSettingsModalProps {
  open: boolean;
  onClose: () => void;
  uiScale: number;
  uiScaleFullscreen: number;
  isFullscreen: boolean;
  onUiScaleChange: (nextScale: number) => void;
  onUiScaleFullscreenChange: (nextScale: number) => void;
  googleAccount?: GoogleAccountInfo | null;
  googleAuthSource: GoogleAuthSource;
  serverGoogleConfigured: boolean;
  serverGoogleAccount?: GoogleAccountInfo | null;
  onGoogleAuthChanged: () => Promise<void> | void;
  onLogout: () => void;
}

const THEME_OPTIONS: Array<{
  id: ThemePreference;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'system', label: '跟随设备', icon: Monitor },
  { id: 'light', label: '日间', icon: Sun },
  { id: 'dark', label: '夜间', icon: Moon },
];

export function DeviceSettingsModal({
  open,
  onClose,
  uiScale,
  uiScaleFullscreen,
  isFullscreen,
  onUiScaleChange,
  onUiScaleFullscreenChange,
  googleAccount,
  googleAuthSource,
  serverGoogleConfigured,
  serverGoogleAccount,
  onGoogleAuthChanged,
  onLogout,
}: DeviceSettingsModalProps) {
  const {
    isDark,
    themePreference,
    systemTheme,
    hasSessionOverride,
    setThemePreference,
    clearSessionOverride,
  } = useTheme();

  const [cookieInput, setCookieInput] = useState('');
  const [editingCookie, setEditingCookie] = useState(false);
  const [savingCookie, setSavingCookie] = useState(false);
  const [verifyingCookie, setVerifyingCookie] = useState(false);
  const [clearingCookie, setClearingCookie] = useState(false);
  const [cookieError, setCookieError] = useState<string | null>(null);
  const [cookieNotice, setCookieNotice] = useState<string | null>(null);

  // Local LRU Cache state
  const [cacheStats, setCacheStats] = useState<LocalCacheStats>(() => {
    const limitMb = getLocalCacheLimitMb();
    return {
      supported: true,
      limitMb,
      limitBytes: limitMb * 1024 * 1024,
      usedBytes: 0,
      audioCount: 0,
      lyricsCount: 0,
    };
  });
  const [cacheLimitInput, setCacheLimitInput] = useState<string>(() =>
    String(getLocalCacheLimitMb())
  );
  const [cacheBusy, setCacheBusy] = useState(false);

  const refreshCacheStats = useCallback(async () => {
    const stats = await getLocalCacheStats();
    setCacheStats(stats);
    setCacheLimitInput(String(stats.limitMb));
  }, []);

  useEffect(() => {
    if (!open) {
      setEditingCookie(false);
      setCookieInput('');
      setCookieError(null);
      setCookieNotice(null);
      return;
    }
    void refreshCacheStats();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose, refreshCacheStats]);

  if (!open) return null;

  const handleApplyCacheLimit = async (nextMb: number) => {
    if (cacheBusy) return;
    setCacheBusy(true);
    try {
      const updated = await setLocalCacheLimitMb(nextMb);
      setCacheStats(updated);
      setCacheLimitInput(String(updated.limitMb));
      if (updated.limitMb === 0) {
        invalidateClientLyricsCache();
      }
    } finally {
      setCacheBusy(false);
    }
  };

  const handleClearLocalCache = async () => {
    if (cacheBusy) return;
    setCacheBusy(true);
    try {
      invalidateClientLyricsCache();
      const updated = await clearLocalCache();
      setCacheStats(updated);
    } finally {
      setCacheBusy(false);
    }
  };

  const cacheUsagePct =
    cacheStats.limitBytes > 0
      ? Math.min(100, Math.round((cacheStats.usedBytes / cacheStats.limitBytes) * 100))
      : 0;

  const isDefaultScale =
    Math.abs(uiScale - 1) < 0.01 && Math.abs(uiScaleFullscreen - 1) < 0.01;
  const isDeviceOverride = googleAuthSource === 'device';
  const showCookieEditor = !isDeviceOverride || editingCookie;
  const googleAccountName = googleAccount?.name;

  const handleSaveCookie = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = cookieInput.trim();
    if (!trimmed || savingCookie) return;
    setSavingCookie(true);
    setCookieError(null);
    setCookieNotice(null);
    try {
      const res = await saveDeviceGoogleAuth(trimmed);
      setCookieInput('');
      setEditingCookie(false);
      setCookieNotice(res.account?.name ? `已切换为 ${res.account.name}` : '已生效');
      await onGoogleAuthChanged();
    } catch (err) {
      setCookieError(err instanceof Error ? err.message : 'Cookie 验证失败');
    } finally {
      setSavingCookie(false);
    }
  };

  const handleVerifyCookie = async () => {
    if (verifyingCookie) return;
    setVerifyingCookie(true);
    setCookieError(null);
    setCookieNotice(null);
    try {
      const res = await verifyDeviceGoogleAuth();
      setCookieNotice(res.account?.name ? `有效 · ${res.account.name}` : 'Cookie 有效');
      await onGoogleAuthChanged();
    } catch (err) {
      setCookieError(err instanceof Error ? err.message : 'Cookie 已失效');
      await onGoogleAuthChanged();
    } finally {
      setVerifyingCookie(false);
    }
  };

  const handleRestoreServerDefault = async () => {
    if (clearingCookie) return;
    setClearingCookie(true);
    setCookieError(null);
    setCookieNotice(null);
    try {
      await deleteDeviceGoogleAuth();
      setEditingCookie(false);
      setCookieInput('');
      setCookieNotice(
        serverGoogleConfigured
          ? `已恢复服务器默认${serverGoogleAccount?.name ? `（${serverGoogleAccount.name}）` : ''}`
          : '已清除本机 Cookie'
      );
      await onGoogleAuthChanged();
    } catch (err) {
      setCookieError(err instanceof Error ? err.message : '恢复失败');
    } finally {
      setClearingCookie(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 h-full w-full flex items-center justify-center p-2.5 sm:p-6 bg-black/50 backdrop-blur-sm overflow-hidden"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="device-settings-title"
    >
      <div
        className="w-full max-w-xl max-h-full min-h-0 rounded-[24px] sm:rounded-[26px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] flex flex-col overflow-hidden"
        style={{ boxShadow: 'var(--float-shadow)' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="shrink-0 px-4 sm:px-6 py-3 sm:py-4 border-b border-[var(--border-hairline)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0"
              style={{
                backgroundColor: 'var(--accent-brand-soft)',
                color: 'var(--accent-brand)',
              }}
            >
              <Settings className="w-4.5 h-4.5" />
            </div>
            <div className="min-w-0">
              <h2
                id="device-settings-title"
                className="text-base sm:text-lg font-bold text-[var(--text-primary)] tracking-tight truncate"
              >
                本机设置
              </h2>
              <p className="text-xs text-[var(--text-muted)] truncate">
                以下外观、缩放与缓存配置仅保存在当前设备
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="关闭设置"
            className="w-9 h-9 rounded-xl bg-[var(--bg-input)] hover:bg-[var(--bg-surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4.5 h-4.5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div
          className="flex-auto min-h-0 overflow-y-auto overscroll-contain touch-pan-y px-4 sm:px-6 py-4 sm:py-5 space-y-5 sm:space-y-6"
          style={{ WebkitOverflowScrolling: 'touch' }}
        >
          {/* Section 1: Theme Preference */}
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  外观主题
                </h3>
                <p className="text-xs text-[var(--text-muted)] mt-0.5">
                  固定保存于本机；外部日夜切换图标仅作本次临时覆盖，重开后恢复此处设置。
                </p>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              {THEME_OPTIONS.map((opt) => {
                const Icon = opt.icon;
                const selected = themePreference === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setThemePreference(opt.id)}
                    className={`h-11 px-3 rounded-xl text-xs sm:text-sm font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                      selected
                        ? 'bg-[var(--accent-primary)] text-[var(--accent-primary-fg)]'
                        : 'bg-[var(--bg-input)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-[var(--border-hairline)]'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>

            {themePreference === 'system' && !hasSessionOverride && (
              <p className="text-xs text-[var(--text-muted)]">
                当前设备系统为「{systemTheme === 'dark' ? '深色' : '浅色'}」模式，将随系统自动切换。
              </p>
            )}

            {hasSessionOverride && (
              <div
                className="rounded-xl px-3.5 py-2.5 text-xs flex items-center justify-between gap-3"
                style={{
                  backgroundColor: 'var(--accent-brand-soft)',
                  color: 'var(--accent-brand)',
                }}
              >
                <span>
                  当前由外部入口临时切换为「{isDark ? '夜间' : '日间'}」模式（仅本次有效）
                </span>
                <button
                  type="button"
                  onClick={clearSessionOverride}
                  className="shrink-0 font-semibold underline cursor-pointer"
                >
                  立即恢复
                </button>
              </div>
            )}
          </section>

          {/* Section 2: Per-device DPI Scale (Windowed + Fullscreen) */}
          <section className="space-y-3.5 pt-5 border-t border-[var(--border-hairline)]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                    画面缩放（DPI 校准）
                  </h3>
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--bg-input)] text-[var(--text-secondary)] border border-[var(--border-hairline)]">
                    当前：{isFullscreen ? '全屏模式' : '普通窗口'}
                  </span>
                </div>
                <p className="text-xs text-[var(--text-muted)] mt-0.5">
                  调整后立即生效并自动保存到本机，各设备互不干扰。
                </p>
              </div>

              <button
                type="button"
                disabled={isDefaultScale}
                onClick={() => {
                  onUiScaleChange(1);
                  onUiScaleFullscreenChange(1);
                }}
                className="h-8 px-3 rounded-lg bg-[var(--bg-input)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-35"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>恢复 100%</span>
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3.5">
              {/* Windowed Scale */}
              <div className="rounded-2xl bg-[var(--bg-input)] border border-[var(--border-hairline)] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--text-primary)]">
                    普通窗口模式缩放
                  </span>
                  <span
                    className="px-2.5 py-0.5 rounded-full text-xs font-bold tabular-nums"
                    style={{
                      backgroundColor: 'var(--accent-brand-soft)',
                      color: 'var(--accent-brand)',
                    }}
                  >
                    {Math.round(uiScale * 100)}%
                  </span>
                </div>

                <div className="flex items-center gap-3">
                  <span className="text-xs font-medium text-[var(--text-muted)] tabular-nums w-8">
                    50%
                  </span>
                  <input
                    type="range"
                    min={0.5}
                    max={4.0}
                    step={0.05}
                    value={uiScale}
                    onChange={(e) => onUiScaleChange(Number(e.target.value))}
                    aria-label="普通窗口模式缩放"
                    className="flex-1 h-2 rounded-full accent-[var(--accent-brand)] cursor-pointer"
                  />
                  <span className="text-xs font-medium text-[var(--text-muted)] tabular-nums w-10 text-right">
                    400%
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {UI_SCALE_PRESETS.map((preset) => {
                    const isSelected = Math.abs(uiScale - preset) < 0.01;
                    return (
                      <button
                        key={`win-${preset}`}
                        type="button"
                        onClick={() => onUiScaleChange(preset)}
                        className={`h-7 px-2.5 rounded-lg text-xs font-semibold tabular-nums transition-all cursor-pointer ${
                          isSelected
                            ? 'bg-[var(--accent-primary)] text-[var(--accent-primary-fg)]'
                            : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-[var(--border-hairline)]'
                        }`}
                      >
                        {Math.round(preset * 100)}%
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Fullscreen Scale */}
              <div className="rounded-2xl bg-[var(--bg-input)] border border-[var(--border-hairline)] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--text-primary)]">
                    全屏模式缩放
                  </span>
                  <span
                    className="px-2.5 py-0.5 rounded-full text-xs font-bold tabular-nums"
                    style={{
                      backgroundColor: 'var(--accent-brand-soft)',
                      color: 'var(--accent-brand)',
                    }}
                  >
                    {Math.round(uiScaleFullscreen * 100)}%
                  </span>
                </div>

                <div className="flex items-center gap-3">
                  <span className="text-xs font-medium text-[var(--text-muted)] tabular-nums w-8">
                    50%
                  </span>
                  <input
                    type="range"
                    min={0.5}
                    max={4.0}
                    step={0.05}
                    value={uiScaleFullscreen}
                    onChange={(e) => onUiScaleFullscreenChange(Number(e.target.value))}
                    aria-label="全屏模式缩放"
                    className="flex-1 h-2 rounded-full accent-[var(--accent-brand)] cursor-pointer"
                  />
                  <span className="text-xs font-medium text-[var(--text-muted)] tabular-nums w-10 text-right">
                    400%
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {UI_SCALE_PRESETS.map((preset) => {
                    const isSelected = Math.abs(uiScaleFullscreen - preset) < 0.01;
                    return (
                      <button
                        key={`fs-${preset}`}
                        type="button"
                        onClick={() => onUiScaleFullscreenChange(preset)}
                        className={`h-7 px-2.5 rounded-lg text-xs font-semibold tabular-nums transition-all cursor-pointer ${
                          isSelected
                            ? 'bg-[var(--accent-primary)] text-[var(--accent-primary-fg)]'
                            : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-[var(--border-hairline)]'
                        }`}
                      >
                        {Math.round(preset * 100)}%
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </section>

          {/* Section 3: Local LRU Cache */}
          <section className="space-y-3 pt-5 border-t border-[var(--border-hairline)]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <HardDrive className="w-4 h-4 text-[var(--accent-brand)] shrink-0" />
                  <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                    本地缓存（LRU）
                  </h3>
                  <span
                    className="px-2 py-0.5 rounded-full text-[11px] font-semibold tabular-nums"
                    style={
                      cacheStats.limitMb > 0
                        ? {
                            backgroundColor: 'var(--accent-brand-soft)',
                            color: 'var(--accent-brand)',
                          }
                        : {
                            backgroundColor: 'var(--bg-input)',
                            color: 'var(--text-muted)',
                          }
                    }
                  >
                    {cacheStats.limitMb > 0
                      ? `${formatBytes(cacheStats.usedBytes)} / ${
                          cacheStats.limitMb >= 1024
                            ? `${(cacheStats.limitMb / 1024).toFixed(cacheStats.limitMb % 1024 === 0 ? 0 : 1)} GB`
                            : `${cacheStats.limitMb} MB`
                        }`
                      : '已关闭'}
                  </span>
                </div>
                <p className="text-xs text-[var(--text-muted)] mt-0.5">
                  在当前设备本地缓存播放过的音频与歌词，超出上限时按最近最少使用（LRU）自动清理。
                </p>
              </div>

              <button
                type="button"
                disabled={cacheBusy || cacheStats.usedBytes === 0}
                onClick={() => void handleClearLocalCache()}
                className="h-8 px-2.5 rounded-lg bg-[var(--bg-input)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--accent-danger-text)] inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-35 shrink-0"
              >
                {cacheBusy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Trash2 className="w-3.5 h-3.5" />
                )}
                <span>清空缓存</span>
              </button>
            </div>

            {!cacheStats.supported ? (
              <p className="text-xs text-[var(--text-muted)] rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)] px-3.5 py-2.5">
                当前浏览器环境不支持 IndexedDB（可能处于无痕模式），本地缓存不可用。
              </p>
            ) : (
              <div className="rounded-2xl bg-[var(--bg-input)] border border-[var(--border-hairline)] p-4 space-y-3.5">
                {/* Usage progress bar */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
                    <span className="tabular-nums">
                      已缓存 {cacheStats.audioCount} 首音频 · {cacheStats.lyricsCount} 首歌词
                    </span>
                    {cacheStats.limitMb > 0 && (
                      <span className="tabular-nums font-semibold">{cacheUsagePct}%</span>
                    )}
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-[var(--bg-surface)] overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{
                        width: `${cacheUsagePct}%`,
                        backgroundColor: 'var(--accent-brand)',
                      }}
                    />
                  </div>
                </div>

                {/* Preset limit buttons */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {CACHE_LIMIT_PRESETS_MB.map((presetMb) => {
                    const isSelected = cacheStats.limitMb === presetMb;
                    const label =
                      presetMb === 0
                        ? '关闭'
                        : presetMb >= 1024
                          ? `${presetMb / 1024} GB`
                          : `${presetMb} MB`;
                    return (
                      <button
                        key={`cache-${presetMb}`}
                        type="button"
                        disabled={cacheBusy}
                        onClick={() => void handleApplyCacheLimit(presetMb)}
                        className={`h-7 px-2.5 rounded-lg text-xs font-semibold tabular-nums transition-all cursor-pointer disabled:opacity-45 ${
                          isSelected
                            ? 'bg-[var(--accent-primary)] text-[var(--accent-primary-fg)]'
                            : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-[var(--border-hairline)]'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>

                {/* Custom MB input */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const parsed = Number(cacheLimitInput);
                    if (Number.isFinite(parsed)) {
                      void handleApplyCacheLimit(parsed);
                    }
                  }}
                  className="flex items-center gap-2"
                >
                  <label
                    htmlFor="local-cache-limit-input"
                    className="text-xs text-[var(--text-secondary)] shrink-0"
                  >
                    自定义上限 (MB)
                  </label>
                  <input
                    id="local-cache-limit-input"
                    type="number"
                    min={MIN_LOCAL_CACHE_LIMIT_MB}
                    max={MAX_LOCAL_CACHE_LIMIT_MB}
                    step={50}
                    value={cacheLimitInput}
                    onChange={(e) => setCacheLimitInput(e.target.value)}
                    className="w-24 h-8 px-2.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-hairline)] focus:border-[var(--accent-brand)] focus:outline-none text-xs font-semibold tabular-nums text-[var(--text-primary)]"
                  />
                  <button
                    type="submit"
                    disabled={
                      cacheBusy ||
                      !cacheLimitInput.trim() ||
                      Number(cacheLimitInput) === cacheStats.limitMb
                    }
                    className="h-8 px-3 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-primary-fg)] hover:opacity-90 text-xs font-semibold transition-all cursor-pointer disabled:opacity-35"
                  >
                    应用
                  </button>
                </form>
              </div>
            )}
          </section>

          {/* Section 4: Per-Device YouTube Music Cookie Override */}
          <section className="space-y-3 pt-5 border-t border-[var(--border-hairline)]">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <h3 className="text-sm font-semibold text-[var(--text-primary)] truncate">
                  本机账号 Cookie
                </h3>
                <span
                  className="px-2 py-0.5 rounded-full text-[11px] font-semibold shrink-0"
                  style={
                    isDeviceOverride
                      ? {
                          backgroundColor: 'var(--accent-success-bg)',
                          color: 'var(--accent-success-text)',
                        }
                      : {
                          backgroundColor: 'var(--bg-input)',
                          color: 'var(--text-secondary)',
                        }
                  }
                >
                  {isDeviceOverride
                    ? '本机覆盖'
                    : googleAuthSource === 'server'
                      ? '服务器默认'
                      : '访客模式'}
                </span>
              </div>

              {isDeviceOverride && (
                <button
                  type="button"
                  disabled={clearingCookie}
                  onClick={() => void handleRestoreServerDefault()}
                  className="h-8 px-2.5 rounded-lg bg-[var(--bg-input)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-45 shrink-0"
                >
                  {clearingCookie ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RotateCcw className="w-3.5 h-3.5" />
                  )}
                  <span>恢复默认</span>
                </button>
              )}
            </div>

            <div className="rounded-2xl bg-[var(--bg-input)] border border-[var(--border-hairline)] p-3.5 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  {googleAccount?.avatar ? (
                    <img
                      src={googleAccount.avatar}
                      alt={googleAccount.name}
                      className="w-9 h-9 rounded-full object-cover shrink-0 bg-[var(--bg-surface)]"
                    />
                  ) : (
                    <div className="w-9 h-9 rounded-full bg-[var(--bg-surface)] text-[var(--text-secondary)] flex items-center justify-center shrink-0">
                      <KeyRound className="w-4 h-4" />
                    </div>
                  )}
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-[var(--text-primary)] truncate">
                      {googleAccount?.name ||
                        (googleAuthSource === 'none' ? '未登录 YouTube Music' : '已配置账号')}
                    </p>
                    {(googleAccount?.email || googleAccount?.handle) && (
                      <p className="text-xs text-[var(--text-muted)] truncate">
                        {googleAccount.email || googleAccount.handle}
                      </p>
                    )}
                  </div>
                </div>

                {isDeviceOverride && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={verifyingCookie}
                      onClick={() => void handleVerifyCookie()}
                      className="h-8 px-2.5 rounded-lg bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-45"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${verifyingCookie ? 'animate-spin' : ''}`} />
                      <span>验证</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingCookie((v) => !v);
                        setCookieError(null);
                      }}
                      className="h-8 px-2.5 rounded-lg bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-xs font-medium text-[var(--text-primary)] transition-colors cursor-pointer"
                    >
                      {editingCookie ? '收起' : '更换'}
                    </button>
                  </div>
                )}
              </div>

              {showCookieEditor && (
                <form onSubmit={(e) => void handleSaveCookie(e)} className="space-y-2.5">
                  <textarea
                    rows={3}
                    value={cookieInput}
                    onChange={(e) => setCookieInput(e.target.value)}
                    placeholder="粘贴 YouTube Music Cookie、请求头或 cURL 命令"
                    className="w-full rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--border-strong)] resize-none font-mono"
                  />
                  <div className="flex items-center justify-end gap-2">
                    {isDeviceOverride && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingCookie(false);
                          setCookieInput('');
                          setCookieError(null);
                        }}
                        className="h-9 px-3 rounded-xl text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        取消
                      </button>
                    )}
                    <button
                      type="submit"
                      disabled={savingCookie || !cookieInput.trim()}
                      className="h-9 px-4 rounded-xl bg-[var(--accent-primary)] text-[var(--accent-primary-fg)] hover:opacity-90 active:scale-[0.98] text-xs font-semibold inline-flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-40"
                    >
                      {savingCookie && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>{isDeviceOverride ? '更新并验证' : '保存并覆盖'}</span>
                    </button>
                  </div>
                </form>
              )}

              {cookieError && (
                <p
                  className="text-xs rounded-xl px-3 py-2"
                  style={{
                    backgroundColor: 'var(--accent-danger-bg)',
                    color: 'var(--accent-danger-text)',
                  }}
                >
                  {cookieError}
                </p>
              )}

              {cookieNotice && !cookieError && (
                <p
                  className="text-xs rounded-xl px-3 py-2 flex items-center gap-1.5"
                  style={{
                    backgroundColor: 'var(--accent-success-bg)',
                    color: 'var(--accent-success-text)',
                  }}
                >
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>{cookieNotice}</span>
                </p>
              )}
            </div>
          </section>

          {/* Section 5: Lock Access */}
          <section className="pt-5 border-t border-[var(--border-hairline)]">
            <div className="rounded-2xl bg-[var(--bg-input)] border border-[var(--border-hairline)] p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  锁定访问
                </h3>
                <p className="text-xs text-[var(--text-muted)] mt-0.5 truncate">
                  {googleAccountName
                    ? `当前账号：${googleAccountName}，锁定后需重新输入访问密码`
                    : '退出当前访问状态，返回锁屏解锁页'}
                </p>
              </div>

              <button
                type="button"
                onClick={() => {
                  onClose();
                  onLogout();
                }}
                className="h-10 px-4 rounded-xl border text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 transition-opacity hover:opacity-90 active:scale-[0.98] cursor-pointer shrink-0"
                style={{
                  backgroundColor: 'var(--accent-danger-bg)',
                  borderColor: 'var(--accent-danger-border)',
                  color: 'var(--accent-danger-text)',
                }}
              >
                <Lock className="w-4 h-4" />
                <span>锁定</span>
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
