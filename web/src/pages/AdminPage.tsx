import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  HelpCircle,
  KeyRound,
  Loader2,
  LogOut,
  Moon,
  Play,
  RefreshCw,
  Save,
  Settings,
  ShieldCheck,
  Sun,
  Trash2,
  UserCheck,
  UserX,
  XCircle,
} from 'lucide-react';
import type {
  AdminOverviewResponse,
  AudioCodecPreference,
  AudioQualityPreference,
  AuthStatusResponse,
  FuriganaTestResponse,
  JevTestResponse,
  LyricSource,
  StreamTestResponse,
} from '../../../shared/types';
import {
  adminLogin,
  adminLogout,
  adminSetup,
  clearLyricsCache,
  deleteGoogleAuth,
  getAdminOverview,
  getStreamUrl,
  saveGoogleAuth,
  testFurigana,
  testJev,
  testStream,
  updateAdminSettings,
  verifyGoogleAuth,
} from '../lib/api';
import { formatDateTime, formatUptime, lyricSourceLabel } from '../lib/format';
import { useTheme } from '../store/theme';

interface AdminPageProps {
  authStatus: AuthStatusResponse;
  onRefreshAuth: () => Promise<void>;
  onGoCar: () => void;
}

const DEFAULT_LYRICS_ORDER: LyricSource[] = ['netease', 'kugou', 'lrclib', 'ytm'];
const LYRICS_OFFSET_MIN_MS = -500;
const LYRICS_OFFSET_MAX_MS = 500;
const LYRICS_OFFSET_PRESETS = [-500, -300, -200, -100, 0, 100, 200, 300, 500];

function clampLyricsOffsetMs(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(LYRICS_OFFSET_MAX_MS, Math.max(LYRICS_OFFSET_MIN_MS, Math.round(value)));
}

function formatLyricsOffsetLabel(offsetMs: number): string {
  if (offsetMs === 0) return '0 ms（默认）';
  return offsetMs > 0 ? `+${offsetMs} ms（提前）` : `${offsetMs} ms（延后）`;
}

export function AdminPage({
  authStatus,
  onRefreshAuth,
  onGoCar,
}: AdminPageProps) {
  const { isDark, toggleTheme } = useTheme();

  // Setup state
  const [setupAdminPwd, setSetupAdminPwd] = useState('');
  const [setupCarPwd, setSetupCarPwd] = useState('');
  const [setupPinMode, setSetupPinMode] = useState(true);
  const [setupLoading, setSetupLoading] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);

  // Login state
  const [loginPwd, setLoginPwd] = useState('');
  const [loginLoading, setLoginLoading] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  // Dashboard state
  const [overview, setOverview] = useState<AdminOverviewResponse | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [banner, setBanner] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Google Auth form
  const [showGuide, setShowGuide] = useState(false);
  const [cookieInput, setCookieInput] = useState('');
  const [googleBusy, setGoogleBusy] = useState(false);

  // Settings form
  const [newCarPassword, setNewCarPassword] = useState('');
  const [newAdminPassword, setNewAdminPassword] = useState('');
  const [carPinMode, setCarPinMode] = useState(true);
  const [carSessionDays, setCarSessionDays] = useState(90);
  const [audioCodec, setAudioCodec] = useState<AudioCodecPreference>('aac');
  const [audioQuality, setAudioQuality] = useState<AudioQualityPreference>('high');
  const [lyricsPriority, setLyricsPriority] =
    useState<LyricSource[]>(DEFAULT_LYRICS_ORDER);
  const [lyricsOffsetMs, setLyricsOffsetMs] = useState(0);
  // General LLM Service
  const [llmApiBaseUrl, setLlmApiBaseUrl] = useState('https://api.openai.com/v1');
  const [llmModel, setLlmModel] = useState('gpt-4.1-mini');
  const [llmUseProxy, setLlmUseProxy] = useState(false);
  const [llmApiKey, setLlmApiKey] = useState('');
  const [llmApiKeyConfigured, setLlmApiKeyConfigured] = useState(false);
  const [clearLlmKeyPending, setClearLlmKeyPending] = useState(false);
  const [lyricsLlmNormalizeEnabled, setLyricsLlmNormalizeEnabled] = useState(true);
  const [furiganaEnabled, setFuriganaEnabled] = useState(false);
  const [furiganaTestText, setFuriganaTestText] = useState(
    '夢ならばどれほどよかったでしょう\n未だにあなたのことを夢にみる'
  );
  const [furiganaTestBusy, setFuriganaTestBusy] = useState(false);
  const [furiganaTestResult, setFuriganaTestResult] =
    useState<FuriganaTestResponse | null>(null);
  // Jev Lyrics Scoring Model
  const [jevEnabled, setJevEnabled] = useState(true);
  const [jevApiBaseUrl, setJevApiBaseUrl] = useState('https://api.typesafe.ai/v1/systemone');
  const [jevModel, setJevModel] = useState('jev-latest');
  const [jevUseProxy, setJevUseProxy] = useState(false);
  const [jevApiKey, setJevApiKey] = useState('');
  const [jevApiKeyConfigured, setJevApiKeyConfigured] = useState(false);
  const [clearJevKeyPending, setClearJevKeyPending] = useState(false);
  const [jevTestBusy, setJevTestBusy] = useState(false);
  const [jevTestResult, setJevTestResult] = useState<JevTestResponse | null>(null);
  const [outboundProxy, setOutboundProxy] = useState('');
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [clearingCache, setClearingCache] = useState(false);

  // Stream test
  const [testVideoId, setTestVideoId] = useState('jfKfPfyJRdk');
  const [testBusy, setTestBusy] = useState(false);
  const [testResult, setTestResult] = useState<StreamTestResponse | null>(null);
  const [testAudioKey, setTestAudioKey] = useState(0);

  const loadOverview = useCallback(async () => {
    setOverviewLoading(true);
    try {
      const data = await getAdminOverview();
      setOverview(data);
      setCarPinMode(data.settings.carPinMode);
      setCarSessionDays(data.settings.carSessionDays);
      setAudioCodec(data.settings.audioCodec);
      setAudioQuality(data.settings.audioQuality);
      setLyricsPriority(
        data.settings.lyricsPriority && data.settings.lyricsPriority.length > 0
          ? data.settings.lyricsPriority
          : DEFAULT_LYRICS_ORDER
      );
      setLyricsOffsetMs(
        typeof data.settings.lyricsOffsetMs === 'number'
          ? clampLyricsOffsetMs(data.settings.lyricsOffsetMs)
          : 0
      );
      setLlmApiBaseUrl(
        data.settings.llmApiBaseUrl || 'https://api.openai.com/v1'
      );
      setLlmModel(data.settings.llmModel || 'gpt-4.1-mini');
      setLlmUseProxy(Boolean(data.settings.llmUseProxy));
      setLlmApiKeyConfigured(
        Boolean(data.llmApiKeyConfigured ?? data.furiganaApiKeyConfigured)
      );
      setClearLlmKeyPending(false);
      setLyricsLlmNormalizeEnabled(
        typeof data.settings.lyricsLlmNormalizeEnabled === 'boolean'
          ? data.settings.lyricsLlmNormalizeEnabled
          : true
      );
      setFuriganaEnabled(Boolean(data.settings.furiganaEnabled));
      setJevEnabled(
        typeof data.settings.jevEnabled === 'boolean' ? data.settings.jevEnabled : true
      );
      setJevApiBaseUrl(
        data.settings.jevApiBaseUrl || 'https://api.typesafe.ai/v1/systemone'
      );
      setJevModel(data.settings.jevModel || 'jev-latest');
      setJevUseProxy(Boolean(data.settings.jevUseProxy));
      setJevApiKeyConfigured(Boolean(data.jevApiKeyConfigured));
      setClearJevKeyPending(false);
      setOutboundProxy(data.settings.outboundProxy || '');
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : '加载后台状态失败',
      });
    } finally {
      setOverviewLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authStatus.adminAuthenticated && !authStatus.needsAdminSetup) {
      void loadOverview();
    }
  }, [authStatus.adminAuthenticated, authStatus.needsAdminSetup, loadOverview]);

  const showToast = (type: 'success' | 'error', text: string) => {
    setBanner({ type, text });
  };

  const inputCls =
    'w-full h-11 px-3.5 rounded-xl bg-[var(--bg-input)] border border-[var(--border-strong)] focus:border-[var(--accent-brand)] focus:outline-none text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors';

  const secondaryBtnCls =
    'h-10 px-3.5 rounded-xl bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] active:scale-[0.97] border border-[var(--border-hairline)] text-[var(--text-primary)] text-sm font-medium flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50';

  // ============================================================================
  // State 1: Initial Setup
  // ============================================================================
  if (authStatus.needsAdminSetup) {
    const handleSetup = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!setupAdminPwd.trim() || !setupCarPwd.trim()) {
        setSetupError('请填写管理员密码和访问解锁密码');
        return;
      }
      setSetupLoading(true);
      setSetupError(null);
      try {
        await adminSetup(setupAdminPwd.trim(), setupCarPwd.trim(), setupPinMode);
        await onRefreshAuth();
      } catch (err) {
        setSetupError(err instanceof Error ? err.message : '初始化失败');
      } finally {
        setSetupLoading(false);
      }
    };

    return (
      <div className="min-h-screen cockpit-canvas text-[var(--text-primary)] flex items-center justify-center p-4 sm:p-6 relative">
        <button
          type="button"
          onClick={toggleTheme}
          aria-label="切换主题"
          className="fixed top-5 right-5 h-10 px-3.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] text-xs font-medium flex items-center gap-1.5 cursor-pointer"
          style={{ boxShadow: 'var(--card-shadow)' }}
        >
          {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          <span>{isDark ? '日间' : '夜间'}</span>
        </button>

        <div
          className="w-full max-w-lg bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-[28px] p-6 sm:p-8 space-y-6"
          style={{ boxShadow: 'var(--float-shadow)' }}
        >
          <div className="flex items-center gap-3.5">
            <div
              className="w-12 h-12 rounded-2xl border flex items-center justify-center shrink-0"
              style={{
                backgroundColor: 'var(--accent-brand-soft)',
                borderColor: 'var(--accent-brand-border)',
                color: 'var(--accent-brand)',
              }}
            >
              <ShieldCheck className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-2xl font-bold text-[var(--text-primary)] tracking-tight">
                首次初始化向导
              </h1>
              <p className="text-sm text-[var(--text-secondary)]">
                配置 Yet Another YouTube Music 管理后台与访问解锁凭证
              </p>
            </div>
          </div>

          {setupError && (
            <div
              className="rounded-2xl border px-4 py-3 text-sm font-medium"
              style={{
                backgroundColor: 'var(--accent-danger-bg)',
                borderColor: 'var(--accent-danger-border)',
                color: 'var(--accent-danger-text)',
              }}
            >
              {setupError}
            </div>
          )}

          <form onSubmit={(e) => void handleSetup(e)} className="space-y-4">
            <div className="space-y-1.5">
              <label className="block text-sm font-medium text-[var(--text-secondary)]">
                管理员后台密码
              </label>
              <input
                type="password"
                value={setupAdminPwd}
                onChange={(e) => setSetupAdminPwd(e.target.value)}
                placeholder="用于登录 /admin 管理后台（建议 8 位以上）"
                className={`${inputCls} h-12 px-4`}
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-sm font-medium text-[var(--text-secondary)]">
                播放器访问 PIN / 密码
              </label>
              <input
                type="text"
                value={setupCarPwd}
                onChange={(e) => setSetupCarPwd(e.target.value)}
                placeholder="例如：1234 或 6 位纯数字（方便触摸屏快速输入）"
                className={`${inputCls} h-12 px-4`}
              />
              <p className="text-xs text-[var(--text-muted)]">
                若设置为纯数字并开启 PIN 模式，登录页将直接显示大号 3×4 数字按键。
              </p>
            </div>

            <label className="flex items-center justify-between gap-3 rounded-2xl bg-[var(--bg-input)] border border-[var(--border-hairline)] px-4 py-3 cursor-pointer">
              <div>
                <p className="text-sm font-medium text-[var(--text-primary)]">
                  启用数字 PIN 键盘模式
                </p>
                <p className="text-xs text-[var(--text-muted)]">
                  推荐在纯数字密码时开启，触屏点击更轻松
                </p>
              </div>
              <input
                type="checkbox"
                checked={setupPinMode}
                onChange={(e) => setSetupPinMode(e.target.checked)}
                className="w-5 h-5 accent-[var(--accent-brand)]"
              />
            </label>

            <button
              type="submit"
              disabled={setupLoading}
              className="w-full h-13 rounded-2xl bg-[var(--accent-primary)] text-[var(--accent-primary-fg)] hover:opacity-90 active:scale-[0.985] font-semibold text-base flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-50"
            >
              {setupLoading && <Loader2 className="w-5 h-5 animate-spin" />}
              <span>{setupLoading ? '正在初始化...' : '完成初始化并进入后台'}</span>
            </button>
          </form>
        </div>
      </div>
    );
  }

  // ============================================================================
  // State 2: Admin Login
  // ============================================================================
  if (!authStatus.adminAuthenticated) {
    const handleAdminLogin = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!loginPwd.trim() || loginLoading) return;
      setLoginLoading(true);
      setLoginError(null);
      try {
        await adminLogin(loginPwd.trim());
        setLoginPwd('');
        await onRefreshAuth();
      } catch (err) {
        setLoginError(err instanceof Error ? err.message : '管理员密码错误');
      } finally {
        setLoginLoading(false);
      }
    };

    return (
      <div className="min-h-screen cockpit-canvas text-[var(--text-primary)] flex items-center justify-center p-4 sm:p-6 relative">
        <button
          type="button"
          onClick={toggleTheme}
          aria-label="切换主题"
          className="fixed top-5 right-5 h-10 px-3.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] text-xs font-medium flex items-center gap-1.5 cursor-pointer"
          style={{ boxShadow: 'var(--card-shadow)' }}
        >
          {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          <span>{isDark ? '日间' : '夜间'}</span>
        </button>

        <div
          className="w-full max-w-md bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-[28px] p-6 sm:p-8 space-y-6"
          style={{ boxShadow: 'var(--float-shadow)' }}
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div
                className="w-11 h-11 rounded-2xl border flex items-center justify-center"
                style={{
                  backgroundColor: 'var(--accent-brand-soft)',
                  borderColor: 'var(--accent-brand-border)',
                  color: 'var(--accent-brand)',
                }}
              >
                <KeyRound className="w-5 h-5" />
              </div>
              <div>
                <h1 className="text-xl font-bold text-[var(--text-primary)] tracking-tight">
                  Yet Another YouTube Music 管理后台
                </h1>
                <p className="text-xs text-[var(--text-secondary)]">
                  请输入管理员密码
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onGoCar}
              className="text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center gap-1 cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              返回播放器
            </button>
          </div>

          {loginError && (
            <div
              className="rounded-2xl border px-4 py-3 text-sm font-medium"
              style={{
                backgroundColor: 'var(--accent-danger-bg)',
                borderColor: 'var(--accent-danger-border)',
                color: 'var(--accent-danger-text)',
              }}
            >
              {loginError}
            </div>
          )}

          <form onSubmit={(e) => void handleAdminLogin(e)} className="space-y-4">
            <input
              type="password"
              value={loginPwd}
              onChange={(e) => setLoginPwd(e.target.value)}
              placeholder="输入管理员密码..."
              autoFocus
              className={`${inputCls} h-12 px-4`}
            />
            <button
              type="submit"
              disabled={loginLoading || !loginPwd.trim()}
              className="w-full h-12 rounded-2xl bg-[var(--accent-primary)] text-[var(--accent-primary-fg)] hover:opacity-90 active:scale-[0.985] font-semibold flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-40"
            >
              {loginLoading && <Loader2 className="w-5 h-5 animate-spin" />}
              <span>{loginLoading ? '正在登录...' : '登录后台'}</span>
            </button>
          </form>
        </div>
      </div>
    );
  }

  // ============================================================================
  // State 3: Authenticated Admin Dashboard
  // ============================================================================
  const handleSaveGoogle = async () => {
    const raw = cookieInput.trim();
    if (!raw || googleBusy) return;
    setGoogleBusy(true);
    setBanner(null);
    try {
      const res = await saveGoogleAuth(raw);
      if (res.ok) {
        setCookieInput('');
        showToast('success', 'Google 账号凭证已保存并验证通过！');
        await Promise.all([loadOverview(), onRefreshAuth()]);
      } else {
        showToast('error', res.error || '凭证验证未通过，请检查复制内容');
      }
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : '保存 Google 凭证失败');
    } finally {
      setGoogleBusy(false);
    }
  };

  const handleVerifyGoogle = async () => {
    if (googleBusy) return;
    setGoogleBusy(true);
    setBanner(null);
    try {
      const res = await verifyGoogleAuth();
      if (res.ok && res.valid !== false) {
        showToast('success', '当前 Google 登录状态有效');
      } else {
        showToast('error', res.error || 'Google 凭证已失效，请重新粘贴 Cookie');
      }
      await Promise.all([loadOverview(), onRefreshAuth()]);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : '验证失败');
    } finally {
      setGoogleBusy(false);
    }
  };

  const handleDeleteGoogle = async () => {
    if (googleBusy) return;
    if (!window.confirm('确定清除已绑定的 Google 账号凭证吗？')) return;
    setGoogleBusy(true);
    setBanner(null);
    try {
      await deleteGoogleAuth();
      showToast('success', '已清除 Google 账号凭证');
      await Promise.all([loadOverview(), onRefreshAuth()]);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : '清除失败');
    } finally {
      setGoogleBusy(false);
    }
  };

  const moveLyricSource = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= lyricsPriority.length) return;
    const copy = [...lyricsPriority];
    const tmp = copy[index];
    copy[index] = copy[target];
    copy[target] = tmp;
    setLyricsPriority(copy);
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (settingsSaving) return;
    setSettingsSaving(true);
    setBanner(null);
    try {
      const payload: Parameters<typeof updateAdminSettings>[0] = {
        carPinMode,
        carSessionDays: Number(carSessionDays) || 90,
        audioCodec,
        audioQuality,
        lyricsPriority,
        lyricsOffsetMs: clampLyricsOffsetMs(lyricsOffsetMs),
        llmApiBaseUrl: llmApiBaseUrl.trim(),
        llmModel: llmModel.trim(),
        llmUseProxy,
        lyricsLlmNormalizeEnabled,
        furiganaEnabled,
        jevEnabled,
        jevApiBaseUrl: jevApiBaseUrl.trim(),
        jevModel: jevModel.trim(),
        jevUseProxy,
        outboundProxy: outboundProxy.trim(),
      };
      if (clearLlmKeyPending) {
        payload.clearLlmApiKey = true;
      } else if (llmApiKey.trim()) {
        payload.llmApiKey = llmApiKey.trim();
      }
      if (clearJevKeyPending) {
        payload.clearJevApiKey = true;
      } else if (jevApiKey.trim()) {
        payload.jevApiKey = jevApiKey.trim();
      }
      if (newCarPassword.trim()) {
        payload.carPassword = newCarPassword.trim();
        payload.newCarPassword = newCarPassword.trim();
      }
      if (newAdminPassword.trim()) {
        payload.adminPassword = newAdminPassword.trim();
        payload.newAdminPassword = newAdminPassword.trim();
      }
      await updateAdminSettings(payload);
      setNewCarPassword('');
      setNewAdminPassword('');
      setLlmApiKey('');
      setClearLlmKeyPending(false);
      setJevApiKey('');
      setClearJevKeyPending(false);
      showToast('success', '设置已保存生效');
      await Promise.all([loadOverview(), onRefreshAuth()]);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : '保存设置失败');
    } finally {
      setSettingsSaving(false);
    }
  };

  const handleTestFurigana = async () => {
    if (furiganaTestBusy) return;
    setFuriganaTestBusy(true);
    setFuriganaTestResult(null);
    try {
      const res = await testFurigana({
        text: furiganaTestText,
        apiBaseUrl: llmApiBaseUrl.trim() || undefined,
        apiKey: llmApiKey.trim() || undefined,
        model: llmModel.trim() || undefined,
        useProxy: llmUseProxy,
      });
      setFuriganaTestResult(res);
    } catch (err) {
      setFuriganaTestResult({
        ok: false,
        latencyMs: 0,
        error: err instanceof Error ? err.message : '测试请求失败',
      });
    } finally {
      setFuriganaTestBusy(false);
    }
  };

  const handleTestJev = async () => {
    if (jevTestBusy) return;
    setJevTestBusy(true);
    setJevTestResult(null);
    try {
      const res = await testJev({
        apiBaseUrl: jevApiBaseUrl.trim() || undefined,
        apiKey: jevApiKey.trim() || undefined,
        model: jevModel.trim() || undefined,
        useProxy: jevUseProxy,
      });
      setJevTestResult(res);
    } catch (err) {
      setJevTestResult({
        ok: false,
        latencyMs: 0,
        error: err instanceof Error ? err.message : '测试请求失败',
      });
    } finally {
      setJevTestBusy(false);
    }
  };

  const handleClearLyricsCache = async () => {
    if (clearingCache) return;
    setClearingCache(true);
    setBanner(null);
    try {
      const res = await clearLyricsCache();
      showToast(
        'success',
        typeof res.cleared === 'number'
          ? `歌词缓存已清空（共清理 ${res.cleared} 条）`
          : '歌词缓存已清空'
      );
      await loadOverview();
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : '清空歌词缓存失败');
    } finally {
      setClearingCache(false);
    }
  };

  const handleRunStreamTest = async (e: React.FormEvent) => {
    e.preventDefault();
    const vid = testVideoId.trim();
    if (!vid || testBusy) return;
    setTestBusy(true);
    setTestResult(null);
    try {
      const res = await testStream(vid);
      setTestResult(res);
      setTestAudioKey((k) => k + 1);
    } catch (err) {
      setTestResult({
        ok: false,
        videoId: vid,
        latencyMs: 0,
        error: err instanceof Error ? err.message : '流解析测试请求失败',
      });
    } finally {
      setTestBusy(false);
    }
  };

  const handleAdminLogout = async () => {
    await adminLogout().catch(() => {});
    await onRefreshAuth();
  };

  const account = overview?.googleAccount ?? authStatus.googleAccount;
  const googleConfigured =
    overview?.googleConfigured ?? authStatus.googleConfigured;
  const googleStatus = !googleConfigured
    ? 'unconfigured'
    : account?.valid
      ? 'connected'
      : 'expired';

  return (
    <div className="min-h-screen cockpit-canvas text-[var(--text-primary)] pb-14">
      {/* Sticky Top Header */}
      <header className="sticky top-0 z-20 bg-[var(--bg-dock)] border-b border-[var(--border-hairline)] px-4 sm:px-8 h-16 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <div
            className="w-9 h-9 rounded-xl border flex items-center justify-center shrink-0"
            style={{
              backgroundColor: 'var(--accent-brand-soft)',
              borderColor: 'var(--accent-brand-border)',
              color: 'var(--accent-brand)',
            }}
          >
            <Settings className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h1 className="text-base sm:text-lg font-bold text-[var(--text-primary)] truncate tracking-tight">
              Yet Another YouTube Music 管理后台
            </h1>
          </div>
        </div>

        <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
          <button
            type="button"
            onClick={toggleTheme}
            title={isDark ? '切换到日间模式' : '切换到夜间模式'}
            className="w-10 h-10 rounded-xl bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-elevated)] border border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors cursor-pointer"
          >
            {isDark ? <Sun className="w-4.5 h-4.5" /> : <Moon className="w-4.5 h-4.5" />}
          </button>

          <button
            type="button"
            onClick={onGoCar}
            className={secondaryBtnCls}
          >
            <ArrowLeft className="w-4 h-4" />
            <span>返回播放器</span>
          </button>

          <button
            type="button"
            onClick={() => void handleAdminLogout()}
            className="h-10 px-3.5 rounded-xl bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-elevated)] border border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--accent-danger-text)] text-sm font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            <span className="hidden sm:inline">退出后台</span>
          </button>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 sm:px-6 pt-6 space-y-6">
        {banner && (
          <div
            className="rounded-2xl px-4 py-3.5 border flex items-center justify-between gap-3 text-sm font-medium"
            style={
              banner.type === 'success'
                ? {
                    backgroundColor: 'var(--accent-success-bg)',
                    borderColor: 'var(--accent-success-border)',
                    color: 'var(--accent-success-text)',
                  }
                : {
                    backgroundColor: 'var(--accent-danger-bg)',
                    borderColor: 'var(--accent-danger-border)',
                    color: 'var(--accent-danger-text)',
                  }
            }
          >
            <div className="flex items-center gap-2">
              {banner.type === 'success' ? (
                <CheckCircle2 className="w-5 h-5 shrink-0" />
              ) : (
                <XCircle className="w-5 h-5 shrink-0" />
              )}
              <span>{banner.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setBanner(null)}
              className="text-xs opacity-75 hover:opacity-100 cursor-pointer"
            >
              关闭
            </button>
          </div>
        )}

        {/* Card 1: Google Account Management */}
        <section
          className="bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-[26px] p-5 sm:p-7 space-y-5"
          style={{ boxShadow: 'var(--card-shadow)' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              {googleStatus === 'connected' ? (
                <UserCheck className="w-6 h-6 text-[var(--accent-brand)]" />
              ) : (
                <UserX className="w-6 h-6 text-[var(--text-muted)]" />
              )}
              <div>
                <h2 className="text-xl font-bold text-[var(--text-primary)] tracking-tight">
                  Google 账号管理
                </h2>
                <p className="text-xs text-[var(--text-secondary)]">
                  绑定 YouTube Music 凭证以同步个人歌单、红心收藏与个性化推荐
                </p>
              </div>
            </div>

            <span
              className="px-3 py-1 rounded-full text-xs font-semibold border"
              style={
                googleStatus === 'connected'
                  ? {
                      backgroundColor: 'var(--accent-success-bg)',
                      borderColor: 'var(--accent-success-border)',
                      color: 'var(--accent-success-text)',
                    }
                  : googleStatus === 'expired'
                    ? {
                        backgroundColor: 'var(--accent-danger-bg)',
                        borderColor: 'var(--accent-danger-border)',
                        color: 'var(--accent-danger-text)',
                      }
                    : {
                        backgroundColor: 'var(--bg-surface-elevated)',
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--text-muted)',
                      }
              }
            >
              {googleStatus === 'connected'
                ? '已连接'
                : googleStatus === 'expired'
                  ? '已失效'
                  : '未配置'}
            </span>
          </div>

          {/* Account Profile Preview */}
          {account && (
            <div className="rounded-2xl bg-[var(--bg-surface-elevated)] border border-[var(--border-hairline)] p-4 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3.5 min-w-0">
                {account.avatar ? (
                  <img
                    src={account.avatar}
                    alt={account.name}
                    className="w-12 h-12 rounded-full object-cover border border-[var(--border-strong)] shrink-0"
                  />
                ) : (
                  <div className="w-12 h-12 rounded-full bg-[var(--bg-surface)] border border-[var(--border-hairline)] flex items-center justify-center text-lg font-bold text-[var(--text-primary)] shrink-0">
                    {(account.name || 'G').slice(0, 1).toUpperCase()}
                  </div>
                )}
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="font-semibold text-[var(--text-primary)] truncate">
                      {account.name}
                    </p>
                    {account.isPremium && (
                      <span
                        className="px-2 py-0.5 rounded-full text-[11px] font-semibold"
                        style={{
                          backgroundColor: 'var(--accent-brand-soft)',
                          color: 'var(--accent-brand)',
                        }}
                      >
                        Premium
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[var(--text-secondary)] truncate">
                    {account.email || account.handle || 'YouTube Music 账号'}
                  </p>
                  <p className="text-xs text-[var(--text-muted)] mt-0.5">
                    上次验证：{formatDateTime(account.lastVerifiedAt || account.updatedAt)}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={googleBusy}
                  onClick={() => void handleVerifyGoogle()}
                  className={secondaryBtnCls}
                >
                  <RefreshCw className={`w-4 h-4 ${googleBusy ? 'animate-spin' : ''}`} />
                  重新验证
                </button>
                <button
                  type="button"
                  disabled={googleBusy}
                  onClick={() => void handleDeleteGoogle()}
                  className="h-10 px-4 rounded-xl border text-sm font-medium flex items-center gap-1.5 transition-opacity hover:opacity-90 cursor-pointer disabled:opacity-50"
                  style={{
                    backgroundColor: 'var(--accent-danger-bg)',
                    borderColor: 'var(--accent-danger-border)',
                    color: 'var(--accent-danger-text)',
                  }}
                >
                  <Trash2 className="w-4 h-4" />
                  清除凭证
                </button>
              </div>
            </div>
          )}

          {/* Collapsible 3-step DevTools Guide */}
          <div className="rounded-2xl bg-[var(--bg-input)] border border-[var(--border-hairline)] overflow-hidden">
            <button
              type="button"
              onClick={() => setShowGuide((v) => !v)}
              className="w-full px-4 py-3.5 flex items-center justify-between text-left text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-soft)] cursor-pointer"
            >
              <span className="flex items-center gap-2">
                <HelpCircle className="w-4 h-4 text-[var(--accent-brand)]" />
                如何获取 YouTube Music Cookie / 请求头？（3 步教程）
              </span>
              {showGuide ? (
                <ChevronUp className="w-4 h-4 text-[var(--text-muted)]" />
              ) : (
                <ChevronDown className="w-4 h-4 text-[var(--text-muted)]" />
              )}
            </button>
            {showGuide && (
              <ol className="px-5 pb-4 pt-2 space-y-2 text-xs sm:text-sm text-[var(--text-secondary)] list-decimal list-inside border-t border-[var(--border-hairline)] leading-relaxed">
                <li>
                  在电脑浏览器打开{' '}
                  <code className="text-[var(--text-primary)] bg-[var(--bg-surface)] border border-[var(--border-hairline)] px-1.5 py-0.5 rounded">
                    https://music.youtube.com
                  </code>{' '}
                  并登录您的 Google 账号。
                </li>
                <li>
                  按{' '}
                  <code className="text-[var(--text-primary)] bg-[var(--bg-surface)] border border-[var(--border-hairline)] px-1.5 py-0.5 rounded">
                    F12
                  </code>{' '}
                  打开开发者工具，切换到 <strong>Network（网络）</strong> 面板，筛选{' '}
                  <code className="text-[var(--text-primary)] bg-[var(--bg-surface)] border border-[var(--border-hairline)] px-1.5 py-0.5 rounded">
                    browse
                  </code>{' '}
                  或刷新页面。
                </li>
                <li>
                  右键任意{' '}
                  <code className="text-[var(--text-primary)] bg-[var(--bg-surface)] border border-[var(--border-hairline)] px-1.5 py-0.5 rounded">
                    browse
                  </code>{' '}
                  请求 → 选择 <strong>Copy as cURL</strong>（或直接复制 Request Headers 中的{' '}
                  <code className="text-[var(--text-primary)] bg-[var(--bg-surface)] border border-[var(--border-hairline)] px-1.5 py-0.5 rounded">
                    Cookie
                  </code>{' '}
                  整段内容），粘贴到下方输入框并点击保存即可。
                </li>
              </ol>
            )}
          </div>

          {/* Paste Cookie / Headers / cURL */}
          <div className="space-y-3">
            <textarea
              rows={4}
              value={cookieInput}
              onChange={(e) => setCookieInput(e.target.value)}
              placeholder="在此粘贴 Cookie 字符串、完整 Request Headers 或 Copy as cURL 命令..."
              className="w-full rounded-2xl bg-[var(--bg-input)] border border-[var(--border-strong)] focus:border-[var(--accent-brand)] focus:outline-none p-4 text-sm text-[var(--text-primary)] font-mono placeholder:text-[var(--text-muted)] transition-colors"
            />
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={googleBusy || !cookieInput.trim()}
                onClick={() => void handleSaveGoogle()}
                className="h-11 px-6 rounded-xl bg-[var(--accent-primary)] text-[var(--accent-primary-fg)] hover:opacity-90 active:scale-[0.98] font-semibold text-sm flex items-center gap-2 transition-all cursor-pointer disabled:opacity-40"
              >
                {googleBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>保存并验证</span>
              </button>
            </div>
          </div>
        </section>

        {/* Card 2: Car Access & Playback Settings */}
        <form
          onSubmit={(e) => void handleSaveSettings(e)}
          className="bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-[26px] p-5 sm:p-7 space-y-6"
          style={{ boxShadow: 'var(--card-shadow)' }}
        >
          <div className="flex items-center justify-between gap-4">
            <div>
              <h2 className="text-xl font-bold text-[var(--text-primary)] tracking-tight">
                访问与播放设置
              </h2>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                调整访问解锁方式、音频流编码、歌词匹配、AI 服务与出站代理
              </p>
            </div>
            {overviewLoading && (
              <Loader2 className="w-5 h-5 animate-spin text-[var(--accent-brand)]" />
            )}
          </div>

          {/* Passwords & Car Session */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="block text-sm font-medium text-[var(--text-secondary)]">
                修改访问 PIN / 密码（留空不修改）
              </label>
              <input
                type="text"
                value={newCarPassword}
                onChange={(e) => setNewCarPassword(e.target.value)}
                placeholder="输入新访问解锁码..."
                className={inputCls}
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-sm font-medium text-[var(--text-secondary)]">
                修改管理员密码（留空不修改）
              </label>
              <input
                type="password"
                value={newAdminPassword}
                onChange={(e) => setNewAdminPassword(e.target.value)}
                placeholder="输入新管理员密码..."
                className={inputCls}
              />
            </div>

            <label className="flex items-center justify-between gap-3 rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)] px-4 py-3 cursor-pointer">
              <div>
                <p className="text-sm font-medium text-[var(--text-primary)]">
                  数字 PIN 键盘模式
                </p>
                <p className="text-xs text-[var(--text-muted)]">
                  登录页默认显示大号数字键盘
                </p>
              </div>
              <input
                type="checkbox"
                checked={carPinMode}
                onChange={(e) => setCarPinMode(e.target.checked)}
                className="w-5 h-5 accent-[var(--accent-brand)]"
              />
            </label>

            <div className="space-y-1.5">
              <label className="block text-sm font-medium text-[var(--text-secondary)]">
                免登录保持天数
              </label>
              <input
                type="number"
                min={1}
                max={365}
                value={carSessionDays}
                onChange={(e) => setCarSessionDays(Number(e.target.value))}
                className={inputCls}
              />
            </div>
          </div>

          {/* Audio Codec & Quality */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-3 border-t border-[var(--border-hairline)]">
            <div className="space-y-1.5">
              <label className="block text-sm font-medium text-[var(--text-secondary)]">
                音频编码格式
              </label>
              <select
                value={audioCodec}
                onChange={(e) =>
                  setAudioCodec(e.target.value as AudioCodecPreference)
                }
                className={inputCls}
              >
                <option value="aac">AAC (m4a, 兼容性最佳推荐)</option>
                <option value="opus">Opus (webm, 更省流量)</option>
                <option value="auto">自动选择</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="block text-sm font-medium text-[var(--text-secondary)]">
                音质偏好
              </label>
              <select
                value={audioQuality}
                onChange={(e) =>
                  setAudioQuality(e.target.value as AudioQualityPreference)
                }
                className={inputCls}
              >
                <option value="high">高音质（推荐）</option>
                <option value="medium">中音质（均衡）</option>
                <option value="low">低音质（极速缓冲 / 省流量）</option>
              </select>
            </div>
          </div>

          {/* Lyrics Priority Order */}
          <div className="space-y-3 pt-3 border-t border-[var(--border-hairline)]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  歌词匹配源优先级
                </h3>
                <p className="text-xs text-[var(--text-muted)]">
                  按顺序尝试匹配同步歌词与中文翻译
                </p>
              </div>
              <button
                type="button"
                disabled={clearingCache}
                onClick={() => void handleClearLyricsCache()}
                className="h-9 px-3.5 rounded-xl bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {clearingCache ? '清理中...' : '清空歌词缓存'}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {lyricsPriority.map((src, idx) => (
                <div
                  key={src}
                  className="rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)] px-3.5 py-2.5 flex items-center justify-between gap-2"
                >
                  <div className="flex items-center gap-2.5">
                    <span className="w-6 h-6 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[var(--text-secondary)] text-xs font-bold flex items-center justify-center">
                      {idx + 1}
                    </span>
                    <span className="text-sm font-medium text-[var(--text-primary)]">
                      {lyricSourceLabel(src)}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveLyricSource(idx, -1)}
                      aria-label="上移"
                      className="w-8 h-8 rounded-lg bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-[var(--text-primary)] flex items-center justify-center disabled:opacity-30 cursor-pointer"
                    >
                      <ArrowUp className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === lyricsPriority.length - 1}
                      onClick={() => moveLyricSource(idx, 1)}
                      aria-label="下移"
                      className="w-8 h-8 rounded-lg bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-[var(--text-primary)] flex items-center justify-center disabled:opacity-30 cursor-pointer"
                    >
                      <ArrowDown className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* Global Lyrics Timeline Offset (-500ms to +500ms) */}
            <div className="rounded-2xl bg-[var(--bg-input)] border border-[var(--border-hairline)] p-4 space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-xs font-semibold text-[var(--text-primary)]">
                    歌词时间轴偏移量（±500ms）
                  </span>
                  <p className="text-xs text-[var(--text-muted)] mt-0.5">
                    用于补偿蓝牙音频延迟或歌词节奏偏差；负值延后歌词、正值提前歌词，保存后实时同步到客户端。
                  </p>
                </div>
                <span
                  className="px-2.5 py-0.5 rounded-full text-xs font-bold tabular-nums shrink-0"
                  style={{
                    backgroundColor: 'var(--accent-brand-soft)',
                    color: 'var(--accent-brand)',
                  }}
                >
                  {formatLyricsOffsetLabel(lyricsOffsetMs)}
                </span>
              </div>

              <div className="flex items-center gap-3">
                <span className="text-xs font-medium text-[var(--text-muted)] tabular-nums whitespace-nowrap">
                  -500ms
                </span>
                <input
                  type="range"
                  min={LYRICS_OFFSET_MIN_MS}
                  max={LYRICS_OFFSET_MAX_MS}
                  step={10}
                  value={lyricsOffsetMs}
                  onChange={(e) => setLyricsOffsetMs(clampLyricsOffsetMs(Number(e.target.value)))}
                  aria-label="歌词时间轴偏移量"
                  className="flex-1 h-2 rounded-full accent-[var(--accent-brand)] cursor-pointer"
                />
                <span className="text-xs font-medium text-[var(--text-muted)] tabular-nums whitespace-nowrap text-right">
                  +500ms
                </span>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {LYRICS_OFFSET_PRESETS.map((preset) => {
                    const isSelected = lyricsOffsetMs === preset;
                    return (
                      <button
                        key={`lyric-offset-${preset}`}
                        type="button"
                        onClick={() => setLyricsOffsetMs(preset)}
                        className={`h-7 px-2.5 rounded-lg text-xs font-semibold tabular-nums transition-all cursor-pointer ${
                          isSelected
                            ? 'bg-[var(--accent-primary)] text-[var(--accent-primary-fg)]'
                            : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-[var(--border-hairline)]'
                        }`}
                      >
                        {preset > 0 ? `+${preset}ms` : `${preset}ms`}
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-1.5">
                  {([-50, -10, 10, 50] as const).map((delta) => (
                    <button
                      key={`lyric-step-${delta}`}
                      type="button"
                      disabled={
                        (delta < 0 && lyricsOffsetMs <= LYRICS_OFFSET_MIN_MS) ||
                        (delta > 0 && lyricsOffsetMs >= LYRICS_OFFSET_MAX_MS)
                      }
                      onClick={() =>
                        setLyricsOffsetMs((prev) => clampLyricsOffsetMs(prev + delta))
                      }
                      className="h-7 px-2 rounded-lg text-xs font-semibold tabular-nums bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-[var(--border-hairline)] transition-colors cursor-pointer disabled:opacity-35"
                    >
                      {delta > 0 ? `+${delta}` : delta}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* General LLM Service (OpenAI Responses API) */}
            <div className="rounded-2xl bg-[var(--bg-input)] border border-[var(--border-hairline)] p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-[var(--text-primary)]">
                      通用大语言模型服务（AI Responses API）
                    </span>
                    <span
                      className="px-2 py-0.5 rounded-full text-[11px] font-semibold"
                      style={
                        llmApiKeyConfigured && !clearLlmKeyPending
                          ? {
                              backgroundColor: 'var(--accent-success-bg)',
                              color: 'var(--accent-success-text)',
                            }
                          : {
                              backgroundColor: 'var(--bg-surface)',
                              color: 'var(--text-muted)',
                            }
                      }
                    >
                      {llmApiKeyConfigured && !clearLlmKeyPending
                        ? 'Key 已配置'
                        : '未配置 Key'}
                    </span>
                  </div>
                  <p className="text-xs text-[var(--text-muted)] mt-0.5">
                    统一的大语言模型服务配置，供歌词搜索前歌名/歌手规范化、日文歌词假名标注等能力共用；未配置或调用失败时自动降级为本地规则处理。
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="block text-xs font-medium text-[var(--text-secondary)]">
                    Responses API Base URL
                  </label>
                  <input
                    type="text"
                    value={llmApiBaseUrl}
                    onChange={(e) => setLlmApiBaseUrl(e.target.value)}
                    placeholder="https://api.openai.com/v1"
                    className={`${inputCls} font-mono text-xs`}
                  />
                </div>

                <div className="space-y-1">
                  <label className="block text-xs font-medium text-[var(--text-secondary)]">
                    模型名称
                  </label>
                  <input
                    type="text"
                    value={llmModel}
                    onChange={(e) => setLlmModel(e.target.value)}
                    placeholder="gpt-4.1-mini"
                    className={`${inputCls} font-mono text-xs`}
                  />
                </div>

                <div className="space-y-1 sm:col-span-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="block text-xs font-medium text-[var(--text-secondary)]">
                      API Key（AES-256-GCM 加密存储）
                    </label>
                    {llmApiKeyConfigured && !clearLlmKeyPending && (
                      <button
                        type="button"
                        onClick={() => {
                          setLlmApiKey('');
                          setClearLlmKeyPending(true);
                        }}
                        className="text-xs font-medium text-[var(--accent-danger-text)] hover:underline cursor-pointer"
                      >
                        标记清除已存 Key
                      </button>
                    )}
                    {clearLlmKeyPending && (
                      <button
                        type="button"
                        onClick={() => setClearLlmKeyPending(false)}
                        className="text-xs font-medium text-[var(--accent-brand)] hover:underline cursor-pointer"
                      >
                        撤销清除
                      </button>
                    )}
                  </div>
                  <input
                    type="password"
                    value={llmApiKey}
                    onChange={(e) => {
                      setLlmApiKey(e.target.value);
                      if (e.target.value.trim()) setClearLlmKeyPending(false);
                    }}
                    placeholder={
                      clearLlmKeyPending
                        ? '保存后将清除已存 API Key（或输入新 Key 覆盖）'
                        : llmApiKeyConfigured
                          ? '已加密保存，留空不修改；输入新 Key 将覆盖'
                          : 'sk-...'
                    }
                    className={`${inputCls} font-mono text-xs`}
                  />
                </div>
              </div>

              <label className="inline-flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={llmUseProxy}
                  onChange={(e) => setLlmUseProxy(e.target.checked)}
                  className="w-4 h-4 accent-[var(--accent-brand)]"
                />
                <span>通过下方配置的出站代理请求该接口</span>
              </label>

              {/* LLM Feature Toggles */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t border-[var(--border-hairline)]">
                <label className="flex items-start justify-between gap-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] px-3.5 py-3 cursor-pointer">
                  <div>
                    <p className="text-xs font-semibold text-[var(--text-primary)]">
                      歌词搜索前歌名 / 歌手智能预处理
                    </p>
                    <p className="text-[11px] text-[var(--text-muted)] mt-0.5 leading-relaxed">
                      繁转简、罗马音歌手转原名、去除多余括号与罗马拼音（保留 xxx version 等版本括号）。
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={lyricsLlmNormalizeEnabled}
                    onChange={(e) => setLyricsLlmNormalizeEnabled(e.target.checked)}
                    className="w-4.5 h-4.5 mt-0.5 shrink-0 accent-[var(--accent-brand)]"
                  />
                </label>

                <label className="flex items-start justify-between gap-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] px-3.5 py-3 cursor-pointer">
                  <div>
                    <p className="text-xs font-semibold text-[var(--text-primary)]">
                      日文歌词假名标注
                    </p>
                    <p className="text-[11px] text-[var(--text-muted)] mt-0.5 leading-relaxed">
                      检测到日文同步歌词时后台异步标注汉字振假名并缓存，开关状态实时同步到客户端。
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={furiganaEnabled}
                    onChange={(e) => setFuriganaEnabled(e.target.checked)}
                    className="w-4.5 h-4.5 mt-0.5 shrink-0 accent-[var(--accent-brand)]"
                  />
                </label>
              </div>

              {/* Inline Furigana Live Tester */}
              <div className="pt-3 border-t border-[var(--border-hairline)] space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[var(--text-secondary)]">
                    测试大模型连接（假名标注预览）
                  </span>
                  <button
                    type="button"
                    disabled={furiganaTestBusy || !furiganaTestText.trim()}
                    onClick={() => void handleTestFurigana()}
                    className="h-8 px-3.5 rounded-lg bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-strong)] text-xs font-semibold text-[var(--text-primary)] flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40"
                  >
                    {furiganaTestBusy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent-brand)]" />
                    ) : (
                      <Play className="w-3.5 h-3.5 text-[var(--accent-brand)] fill-current" />
                    )}
                    <span>{furiganaTestBusy ? '测试中...' : '测试标注'}</span>
                  </button>
                </div>

                <textarea
                  rows={2}
                  value={furiganaTestText}
                  onChange={(e) => setFuriganaTestText(e.target.value)}
                  placeholder="输入一两行日文歌词进行测试..."
                  className="w-full rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] focus:border-[var(--accent-brand)] focus:outline-none px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors"
                />

                {furiganaTestResult && (
                  <div
                    className="rounded-xl p-3 border text-xs space-y-2"
                    style={
                      furiganaTestResult.ok
                        ? {
                            backgroundColor: 'var(--accent-success-bg)',
                            borderColor: 'var(--accent-success-border)',
                            color: 'var(--accent-success-text)',
                          }
                        : {
                            backgroundColor: 'var(--accent-danger-bg)',
                            borderColor: 'var(--accent-danger-border)',
                            color: 'var(--accent-danger-text)',
                          }
                    }
                  >
                    <div className="flex items-center justify-between gap-2 font-semibold">
                      <span>
                        {furiganaTestResult.ok
                          ? `标注成功${furiganaTestResult.model ? `（${furiganaTestResult.model}）` : ''}`
                          : `标注失败：${furiganaTestResult.error || '未知错误'}`}
                      </span>
                      <span className="opacity-80 tabular-nums">
                        {furiganaTestResult.latencyMs} ms
                      </span>
                    </div>

                    {furiganaTestResult.ok && furiganaTestResult.lines && (
                      <div className="space-y-1.5 pt-1 text-[var(--text-primary)] text-base font-semibold leading-[2]">
                        {furiganaTestResult.lines.map((line, i) => (
                          <p key={i}>
                            {line.segments && line.segments.length > 0
                              ? line.segments.map((seg, j) =>
                                  seg.ruby ? (
                                    <ruby key={j} className="lyric-ruby">
                                      {seg.text}
                                      <rt className="lyric-rt">{seg.ruby}</rt>
                                    </ruby>
                                  ) : (
                                    <React.Fragment key={j}>{seg.text}</React.Fragment>
                                  )
                                )
                              : line.text}
                          </p>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Jev Lyrics Scoring Model (TypeSafe AI System One) */}
            <div className="rounded-2xl bg-[var(--bg-input)] border border-[var(--border-hairline)] p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-[var(--text-primary)]">
                      Jev 歌词候选打分模型（TypeSafe AI System One）
                    </span>
                    <span
                      className="px-2 py-0.5 rounded-full text-[11px] font-semibold"
                      style={
                        jevApiKeyConfigured && !clearJevKeyPending
                          ? {
                              backgroundColor: 'var(--accent-success-bg)',
                              color: 'var(--accent-success-text)',
                            }
                          : {
                              backgroundColor: 'var(--bg-surface)',
                              color: 'var(--text-muted)',
                            }
                      }
                    >
                      {jevApiKeyConfigured && !clearJevKeyPending
                        ? 'Key 已配置'
                        : '未配置 Key'}
                    </span>
                  </div>
                  <p className="text-xs text-[var(--text-muted)] mt-0.5">
                    并发召回网易云、酷狗、LRCLIB 候选歌词后，由 Jev 综合歌名、歌手、版本、时长与歌词内容打分选优；未配置或超时时自动降级为本地启发式打分。
                  </p>
                </div>

                <label className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={jevEnabled}
                    onChange={(e) => setJevEnabled(e.target.checked)}
                    className="w-5 h-5 accent-[var(--accent-brand)]"
                  />
                  <span>启用打分</span>
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="block text-xs font-medium text-[var(--text-secondary)]">
                    Jev API Endpoint
                  </label>
                  <input
                    type="text"
                    value={jevApiBaseUrl}
                    onChange={(e) => setJevApiBaseUrl(e.target.value)}
                    placeholder="https://api.typesafe.ai/v1/systemone"
                    className={`${inputCls} font-mono text-xs`}
                  />
                </div>

                <div className="space-y-1">
                  <label className="block text-xs font-medium text-[var(--text-secondary)]">
                    模型名称
                  </label>
                  <input
                    type="text"
                    value={jevModel}
                    onChange={(e) => setJevModel(e.target.value)}
                    placeholder="jev-latest"
                    className={`${inputCls} font-mono text-xs`}
                  />
                </div>

                <div className="space-y-1 sm:col-span-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="block text-xs font-medium text-[var(--text-secondary)]">
                      Jev API Key（AES-256-GCM 加密存储）
                    </label>
                    {jevApiKeyConfigured && !clearJevKeyPending && (
                      <button
                        type="button"
                        onClick={() => {
                          setJevApiKey('');
                          setClearJevKeyPending(true);
                        }}
                        className="text-xs font-medium text-[var(--accent-danger-text)] hover:underline cursor-pointer"
                      >
                        标记清除已存 Key
                      </button>
                    )}
                    {clearJevKeyPending && (
                      <button
                        type="button"
                        onClick={() => setClearJevKeyPending(false)}
                        className="text-xs font-medium text-[var(--accent-brand)] hover:underline cursor-pointer"
                      >
                        撤销清除
                      </button>
                    )}
                  </div>
                  <input
                    type="password"
                    value={jevApiKey}
                    onChange={(e) => {
                      setJevApiKey(e.target.value);
                      if (e.target.value.trim()) setClearJevKeyPending(false);
                    }}
                    placeholder={
                      clearJevKeyPending
                        ? '保存后将清除已存 Jev API Key（或输入新 Key 覆盖）'
                        : jevApiKeyConfigured
                          ? '已加密保存，留空不修改；输入新 Key 将覆盖'
                          : 'apikey_...'
                    }
                    className={`${inputCls} font-mono text-xs`}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <label className="inline-flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={jevUseProxy}
                    onChange={(e) => setJevUseProxy(e.target.checked)}
                    className="w-4 h-4 accent-[var(--accent-brand)]"
                  />
                  <span>通过下方配置的出站代理请求该接口</span>
                </label>

                <button
                  type="button"
                  disabled={jevTestBusy}
                  onClick={() => void handleTestJev()}
                  className="h-8 px-3.5 rounded-lg bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-strong)] text-xs font-semibold text-[var(--text-primary)] flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40"
                >
                  {jevTestBusy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent-brand)]" />
                  ) : (
                    <Play className="w-3.5 h-3.5 text-[var(--accent-brand)] fill-current" />
                  )}
                  <span>{jevTestBusy ? '测试中...' : '测试 Jev 打分'}</span>
                </button>
              </div>

              {jevTestResult && (
                <div
                  className="rounded-xl p-3 border text-xs space-y-1"
                  style={
                    jevTestResult.ok
                      ? {
                          backgroundColor: 'var(--accent-success-bg)',
                          borderColor: 'var(--accent-success-border)',
                          color: 'var(--accent-success-text)',
                        }
                      : {
                          backgroundColor: 'var(--accent-danger-bg)',
                          borderColor: 'var(--accent-danger-border)',
                          color: 'var(--accent-danger-text)',
                        }
                  }
                >
                  <div className="flex items-center justify-between gap-2 font-semibold">
                    <span>
                      {jevTestResult.ok
                        ? `Jev 打分正常${jevTestResult.model ? `（${jevTestResult.model}）` : ''}`
                        : `测试失败：${jevTestResult.error || '未知错误'}`}
                    </span>
                    <span className="opacity-80 tabular-nums">
                      {jevTestResult.latencyMs} ms
                    </span>
                  </div>
                  {jevTestResult.ok && (
                    <p className="opacity-90">
                      示例评测命中：{jevTestResult.choice ?? '-'}
                      {typeof jevTestResult.score === 'number'
                        ? ` · 得分 ${jevTestResult.score} / 4`
                        : ''}
                      {typeof jevTestResult.confidence === 'number'
                        ? ` · 置信度 ${Math.round(jevTestResult.confidence * 100)}%`
                        : ''}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Optional Outbound Proxy */}
          <div className="space-y-1.5 pt-3 border-t border-[var(--border-hairline)]">
            <label className="block text-sm font-medium text-[var(--text-secondary)]">
              出站 HTTP/SOCKS 代理（可选）
            </label>
            <input
              type="text"
              value={outboundProxy}
              onChange={(e) => setOutboundProxy(e.target.value)}
              placeholder="例如 http://127.0.0.1:7890（海外 VPS 留空即可直连）"
              className={inputCls}
            />
            <p className="text-xs text-[var(--text-muted)]">
              部署在海外 VPS 时留空即可直连 YouTube；如在国内网络环境部署可填写代理地址。
            </p>
          </div>

          <div className="pt-2">
            <button
              type="submit"
              disabled={settingsSaving}
              className="h-12 px-7 rounded-2xl bg-[var(--accent-primary)] text-[var(--accent-primary-fg)] hover:opacity-90 active:scale-[0.98] font-semibold text-sm flex items-center gap-2 transition-all cursor-pointer disabled:opacity-50"
            >
              {settingsSaving ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Save className="w-4 h-4" />
              )}
              <span>{settingsSaving ? '正在保存...' : '保存全部设置'}</span>
            </button>
          </div>
        </form>

        {/* Card 3: System Status & Stream Diagnostics */}
        <section
          className="bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-[26px] p-5 sm:p-7 space-y-6"
          style={{ boxShadow: 'var(--card-shadow)' }}
        >
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <Activity className="w-6 h-6 text-[var(--accent-brand)]" />
              <div>
                <h2 className="text-xl font-bold text-[var(--text-primary)] tracking-tight">
                  系统状态与流媒体诊断
                </h2>
                <p className="text-xs text-[var(--text-secondary)]">
                  实时查看服务运行指标并测试音频流解析
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={overviewLoading}
              onClick={() => void loadOverview()}
              className={secondaryBtnCls}
            >
              <RefreshCw
                className={`w-4 h-4 ${overviewLoading ? 'animate-spin' : ''}`}
              />
              刷新
            </button>
          </div>

          {/* Metrics Grid */}
          {overview && (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
              <div className="rounded-2xl bg-[var(--bg-input)] border border-[var(--border-hairline)] p-3.5">
                <p className="text-xs text-[var(--text-muted)]">运行时间</p>
                <p className="text-base font-bold text-[var(--text-primary)] mt-1">
                  {formatUptime(overview.stats.uptimeSec)}
                </p>
              </div>
              <div className="rounded-2xl bg-[var(--bg-input)] border border-[var(--border-hairline)] p-3.5">
                <p className="text-xs text-[var(--text-muted)]">内存 (RSS / Heap)</p>
                <p className="text-base font-bold text-[var(--text-primary)] mt-1">
                  {overview.stats.memoryRssMb} / {overview.stats.heapUsedMb} MB
                </p>
              </div>
              <div className="rounded-2xl bg-[var(--bg-input)] border border-[var(--border-hairline)] p-3.5">
                <p className="text-xs text-[var(--text-muted)]">歌词缓存数</p>
                <p className="text-base font-bold text-[var(--text-primary)] mt-1">
                  {overview.stats.lyricsCacheCount}
                </p>
              </div>
              <div className="rounded-2xl bg-[var(--bg-input)] border border-[var(--border-hairline)] p-3.5">
                <p className="text-xs text-[var(--text-muted)]">流地址缓存</p>
                <p className="text-base font-bold text-[var(--text-primary)] mt-1">
                  {overview.stats.streamCacheCount}
                </p>
              </div>
              <div className="rounded-2xl bg-[var(--bg-input)] border border-[var(--border-hairline)] p-3.5">
                <p className="text-xs text-[var(--text-muted)]">播放历史条数</p>
                <p className="text-base font-bold text-[var(--text-primary)] mt-1">
                  {overview.stats.historyCount}
                </p>
              </div>
            </div>
          )}

          {/* Stream Test Tool */}
          <div className="space-y-3 pt-3 border-t border-[var(--border-hairline)]">
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              音频流解析与播放测试
            </h3>
            <form
              onSubmit={(e) => void handleRunStreamTest(e)}
              className="flex flex-col sm:flex-row gap-3"
            >
              <input
                type="text"
                value={testVideoId}
                onChange={(e) => setTestVideoId(e.target.value)}
                placeholder="输入 YouTube videoId，例如 dQw4w9WgXcQ"
                className={`${inputCls} flex-1 font-mono`}
              />
              <button
                type="submit"
                disabled={testBusy || !testVideoId.trim()}
                className="h-11 px-5 rounded-xl bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-strong)] text-[var(--text-primary)] text-sm font-semibold flex items-center justify-center gap-2 shrink-0 transition-colors cursor-pointer disabled:opacity-40"
              >
                {testBusy ? (
                  <Loader2 className="w-4 h-4 animate-spin text-[var(--accent-brand)]" />
                ) : (
                  <Play className="w-4 h-4 text-[var(--accent-brand)] fill-current" />
                )}
                <span>测试音频流解析</span>
              </button>
            </form>

            {testResult && (
              <div
                className="rounded-2xl p-4 border space-y-3 text-sm"
                style={
                  testResult.ok
                    ? {
                        backgroundColor: 'var(--accent-success-bg)',
                        borderColor: 'var(--accent-success-border)',
                        color: 'var(--accent-success-text)',
                      }
                    : {
                        backgroundColor: 'var(--accent-danger-bg)',
                        borderColor: 'var(--accent-danger-border)',
                        color: 'var(--accent-danger-text)',
                      }
                }
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold flex items-center gap-2">
                    {testResult.ok ? (
                      <CheckCircle2 className="w-5 h-5" />
                    ) : (
                      <XCircle className="w-5 h-5" />
                    )}
                    <span>
                      {testResult.ok
                        ? `解析成功：${testResult.title || testResult.videoId}`
                        : `解析失败：${testResult.error || '未知错误'}`}
                    </span>
                  </div>
                  <span className="text-xs opacity-80">
                    耗时：{testResult.latencyMs} ms
                  </span>
                </div>

                {testResult.ok && (
                  <>
                    <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-[var(--text-secondary)]">
                      {testResult.client && <span>客户端：{testResult.client}</span>}
                      {testResult.mimeType && <span>格式：{testResult.mimeType}</span>}
                      {testResult.bitrate && (
                        <span>
                          码率：{Math.round(testResult.bitrate / 1000)} kbps
                        </span>
                      )}
                    </div>
                    <audio
                      key={`${testResult.videoId}-${testAudioKey}`}
                      controls
                      preload="none"
                      src={getStreamUrl(testResult.videoId)}
                      className="w-full h-11"
                    />
                  </>
                )}
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
