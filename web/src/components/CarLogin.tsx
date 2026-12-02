import React, { useState } from 'react';
import {
  CornerDownLeft,
  Delete,
  KeyRound,
  Lock,
  Moon,
  Settings,
  ShieldAlert,
  Sun,
} from 'lucide-react';
import { carLogin } from '../lib/api';
import { useTheme } from '../store/theme';

interface CarLoginProps {
  needsAdminSetup: boolean;
  carPinMode: boolean;
  onSuccess: () => void;
  onOpenAdmin: () => void;
}

const PIN_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

export function CarLogin({
  needsAdminSetup,
  carPinMode,
  onSuccess,
  onOpenAdmin,
}: CarLoginProps) {
  const { isDark, toggleTheme } = useTheme();
  const [usePinPad, setUsePinPad] = useState(carPinMode);
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (pwd: string) => {
    const trimmed = pwd.trim();
    if (!trimmed || loading) return;
    setLoading(true);
    setError(null);
    try {
      await carLogin(trimmed);
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : '解锁密码错误，请重试');
      setPassword('');
    } finally {
      setLoading(false);
    }
  };

  const handlePinKey = (digit: string) => {
    if (loading || password.length >= 16) return;
    setError(null);
    setPassword((prev) => prev + digit);
  };

  const handleBackspace = () => {
    if (loading) return;
    setError(null);
    setPassword((prev) => prev.slice(0, -1));
  };

  const themeToggleBtn = (
    <button
      type="button"
      onClick={toggleTheme}
      className="fixed top-5 right-5 z-20 h-10 px-4 rounded-xl bg-[var(--bg-nav-active)] active:scale-95 text-[var(--text-secondary)] hover:text-[var(--text-primary)] text-sm font-medium flex items-center gap-2 transition-all cursor-pointer"
      style={{ boxShadow: 'var(--nav-active-shadow)' }}
    >
      {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
      <span>{isDark ? '日间' : '夜间'}</span>
    </button>
  );

  if (needsAdminSetup) {
    return (
      <div className="min-h-full w-full cockpit-canvas flex items-center justify-center p-6 relative">
        {themeToggleBtn}
        <div
          className="w-full max-w-lg bg-[var(--bg-surface)] rounded-3xl p-8 md:p-10 text-center space-y-6"
          style={{ boxShadow: 'var(--float-shadow)' }}
        >
          <div
            className="mx-auto w-16 h-16 rounded-2xl flex items-center justify-center"
            style={{
              backgroundColor: 'var(--accent-brand-soft)',
              color: 'var(--accent-brand)',
            }}
          >
            <ShieldAlert className="w-8 h-8" />
          </div>
          <div className="space-y-2">
            <h1 className="text-2xl font-bold text-[var(--text-primary)] tracking-tight">
              欢迎使用 Yet Another YouTube Music
            </h1>
            <p className="text-[var(--text-secondary)] text-[15px] leading-relaxed">
              系统尚未初始化。请先使用手机或电脑打开管理后台，设置管理员密码、车机解锁 PIN 码并绑定您的 YouTube Music 账号。
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenAdmin}
            className="w-full h-13 px-6 rounded-2xl bg-[var(--accent-primary)] text-[var(--accent-primary-fg)] hover:opacity-90 active:scale-[0.985] font-semibold text-base flex items-center justify-center gap-2.5 transition-all cursor-pointer"
          >
            <Settings className="w-5 h-5" />
            前往初始化管理后台 (/admin)
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-full w-full cockpit-canvas flex items-center justify-center p-4 md:p-8 relative">
      {themeToggleBtn}

      <div
        className="w-full max-w-4xl bg-[var(--bg-surface)] rounded-3xl p-6 md:p-10 grid grid-cols-1 md:grid-cols-12 gap-7 md:gap-10 items-center"
        style={{ boxShadow: 'var(--float-shadow)' }}
      >
        {/* Left brand & status panel */}
        <div className="md:col-span-5 flex flex-col justify-between space-y-6 text-center md:text-left">
          <div className="space-y-4">
            <div className="mx-auto md:mx-0 w-14 h-14 rounded-full bg-[#e6172a] flex items-center justify-center shadow-[0_6px_18px_rgba(230,23,42,0.28)]">
              <svg viewBox="0 0 40 40" className="w-[72%] h-[72%]" fill="none">
                <circle
                  cx="20"
                  cy="20"
                  r="13.5"
                  stroke="#ffffff"
                  strokeWidth="2.1"
                  strokeOpacity="0.92"
                />
                <path d="M17.2 14.3L26.2 20L17.2 25.7V14.3Z" fill="#ffffff" />
              </svg>
            </div>
            <div>
              <h1 className="text-2xl md:text-3xl font-bold text-[var(--text-primary)] tracking-tight">
                Yet Another YouTube Music
              </h1>
              <p className="text-[var(--text-secondary)] text-[15px] mt-1">
                YouTube Music 座舱端
              </p>
            </div>
          </div>

          <div className="space-y-3.5">
            <div className="flex items-center justify-center md:justify-start gap-2 text-[var(--text-secondary)] text-sm font-medium">
              <Lock className="w-4 h-4 text-[var(--accent-brand)]" />
              <span>请输入车机访问{usePinPad ? ' PIN 码' : '密码'}解锁</span>
            </div>

            {error && (
              <div
                className="rounded-xl px-4 py-2.5 text-sm font-medium"
                style={{
                  backgroundColor: 'var(--accent-danger-bg)',
                  color: 'var(--accent-danger-text)',
                }}
              >
                {error}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-center md:justify-start gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setUsePinPad((v) => !v);
                  setPassword('');
                  setError(null);
                }}
                className="h-10 px-4 rounded-xl bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] active:scale-95 text-[var(--text-primary)] text-sm font-medium flex items-center gap-2 transition-all cursor-pointer"
              >
                <KeyRound className="w-4 h-4 text-[var(--text-secondary)]" />
                {usePinPad ? '密码键盘' : '数字 PIN'}
              </button>

              <button
                type="button"
                onClick={onOpenAdmin}
                className="h-10 px-4 rounded-xl bg-transparent hover:bg-[var(--bg-surface-soft)] active:scale-95 text-[var(--text-secondary)] hover:text-[var(--text-primary)] text-sm font-medium flex items-center gap-1.5 transition-all cursor-pointer"
              >
                <Settings className="w-4 h-4" />
                管理后台
              </button>
            </div>
          </div>
        </div>

        {/* Right input / Borderless Soft Numeric Keypad */}
        <div className="md:col-span-7">
          {usePinPad ? (
            <div className="space-y-3.5">
              {/* PIN Indicator Display Bar */}
              <div className="h-14 rounded-2xl bg-[var(--bg-surface-elevated)] px-5 flex items-center justify-between">
                <div className="flex items-center gap-3 overflow-hidden">
                  {password.length === 0 ? (
                    <span className="text-[var(--text-muted)] text-[15px]">
                      请输入数字 PIN
                    </span>
                  ) : (
                    Array.from({ length: password.length }).map((_, idx) => (
                      <span
                        key={idx}
                        className="w-3 h-3 rounded-full bg-[var(--text-primary)] inline-block shrink-0"
                      />
                    ))
                  )}
                </div>
                {password.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setPassword('');
                      setError(null);
                    }}
                    className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] text-sm font-medium px-2 py-1 cursor-pointer"
                  >
                    清空
                  </button>
                )}
              </div>

              {/* 3x4 Soft Borderless Numeric Keypad */}
              <div className="grid grid-cols-3 gap-2.5">
                {PIN_KEYS.map((digit) => (
                  <button
                    key={digit}
                    type="button"
                    disabled={loading}
                    onClick={() => handlePinKey(digit)}
                    className="h-16 md:h-[68px] rounded-2xl bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] active:scale-[0.95] text-[var(--text-primary)] text-2xl font-semibold transition-all cursor-pointer disabled:opacity-50"
                  >
                    {digit}
                  </button>
                ))}

                <button
                  type="button"
                  disabled={loading || password.length === 0}
                  onClick={handleBackspace}
                  aria-label="退格"
                  className="h-16 md:h-[68px] rounded-2xl bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] active:scale-[0.95] text-[var(--text-secondary)] flex items-center justify-center transition-all cursor-pointer disabled:opacity-40"
                >
                  <Delete className="w-6 h-6" />
                </button>

                <button
                  type="button"
                  disabled={loading}
                  onClick={() => handlePinKey('0')}
                  className="h-16 md:h-[68px] rounded-2xl bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] active:scale-[0.95] text-[var(--text-primary)] text-2xl font-semibold transition-all cursor-pointer disabled:opacity-50"
                >
                  0
                </button>

                <button
                  type="button"
                  disabled={loading || password.length === 0}
                  onClick={() => void handleSubmit(password)}
                  className="h-16 md:h-[68px] rounded-2xl bg-[var(--accent-primary)] text-[var(--accent-primary-fg)] hover:opacity-90 active:scale-[0.95] text-base font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer disabled:opacity-40"
                >
                  <CornerDownLeft className="w-5 h-5" />
                  <span>{loading ? '...' : '确认'}</span>
                </button>
              </div>
            </div>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSubmit(password);
              }}
              className="space-y-4 bg-[var(--bg-surface-elevated)] rounded-2xl p-6"
            >
              <label className="block text-sm font-medium text-[var(--text-secondary)]">
                车机访问密码
              </label>
              <input
                type="password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  setError(null);
                }}
                placeholder="请输入密码..."
                autoFocus
                className="w-full h-13 px-4 rounded-xl bg-[var(--bg-surface)] focus:outline-none text-[var(--text-primary)] text-base placeholder:text-[var(--text-muted)]"
              />
              <button
                type="submit"
                disabled={loading || !password.trim()}
                className="w-full h-13 rounded-xl bg-[var(--accent-primary)] text-[var(--accent-primary-fg)] hover:opacity-90 active:scale-[0.985] font-semibold text-base transition-all cursor-pointer disabled:opacity-40"
              >
                {loading ? '正在验证...' : '立即解锁'}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
