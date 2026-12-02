import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Compass,
  ListMusic,
  Loader2,
  Maximize2,
  Minimize2,
  MonitorSmartphone,
  Moon,
  Music2,
  Pause,
  Play,
  Search,
  Sun,
  User,
} from 'lucide-react';
import { formatArtists } from '../lib/format';
import { usePlayer } from '../store/player';
import { useSync } from '../store/sync';
import { useTheme } from '../store/theme';

export type MainTab = 'home' | 'mine' | 'devices' | 'search';
export type NavTab = MainTab | 'detail';

interface LayoutProps {
  activeTab: NavTab;
  onSelectTab: (tab: MainTab) => void;
  googleConfigured: boolean;
  onOpenAdmin: () => void;
  children: React.ReactNode;
}

const PURE_TEXT_NAV_ITEMS: Array<{
  id: 'home' | 'mine' | 'devices';
  label: string;
}> = [
  { id: 'home', label: '发现' },
  { id: 'mine', label: '我的' },
  { id: 'devices', label: '来自其他设备' },
];

const MOBILE_BOTTOM_TABS: Array<{
  id: MainTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'home', label: '发现', icon: Compass },
  { id: 'search', label: '搜索', icon: Search },
  { id: 'devices', label: '设备', icon: MonitorSmartphone },
  { id: 'mine', label: '我的', icon: User },
];

type WebkitDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};

type WebkitHTMLElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};

function getIsFullscreen(): boolean {
  if (typeof document === 'undefined') return false;
  const doc = document as WebkitDocument;
  return Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
}

function YtmDiscLogo({ className = 'w-[2.875rem] h-[2.875rem]' }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 176 176"
      className={`${className} shrink-0 rounded-full shadow-[0_4px_14px_rgba(255,0,0,0.24)]`}
      aria-hidden="true"
    >
      <circle fill="#FF0000" cx="88" cy="88" r="88" />
      <path
        fill="#FFFFFF"
        d="M88,46c23.1,0,42,18.8,42,42s-18.8,42-42,42s-42-18.8-42-42S64.9,46,88,46 M88,42c-25.4,0-46,20.6-46,46s20.6,46,46,46s46-20.6,46-46S113.4,42,88,42L88,42z"
      />
      <polygon fill="#FFFFFF" points="72,111 111,87 72,65" />
    </svg>
  );
}

export function Layout({
  activeTab,
  onSelectTab,
  googleConfigured,
  onOpenAdmin,
  children,
}: LayoutProps) {
  const {
    currentTrack,
    isPlaying,
    isBuffering,
    togglePlay,
    openFullPlayer,
    openQueue,
  } = usePlayer();
  const { hasOtherPlayingDevice } = useSync();
  const { isDark, toggleTheme } = useTheme();

  const [discImgError, setDiscImgError] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(getIsFullscreen);

  useEffect(() => {
    setDiscImgError(false);
  }, [currentTrack?.thumbnail]);

  useEffect(() => {
    const syncFullscreen = () => setIsFullscreen(getIsFullscreen());
    document.addEventListener('fullscreenchange', syncFullscreen);
    document.addEventListener('webkitfullscreenchange', syncFullscreen);
    return () => {
      document.removeEventListener('fullscreenchange', syncFullscreen);
      document.removeEventListener('webkitfullscreenchange', syncFullscreen);
    };
  }, []);

  const toggleFullscreen = useCallback(() => {
    const doc = document as WebkitDocument;
    const el = document.documentElement as WebkitHTMLElement;
    try {
      if (getIsFullscreen()) {
        if (typeof doc.exitFullscreen === 'function') {
          void Promise.resolve(doc.exitFullscreen()).catch(() => {});
        } else if (typeof doc.webkitExitFullscreen === 'function') {
          void Promise.resolve(doc.webkitExitFullscreen()).catch(() => {});
        }
      } else {
        if (typeof el.requestFullscreen === 'function') {
          void Promise.resolve(el.requestFullscreen()).catch(() => {});
        } else if (typeof el.webkitRequestFullscreen === 'function') {
          void Promise.resolve(el.webkitRequestFullscreen()).catch(() => {});
        }
      }
    } catch {
      // Ignore fullscreen rejection on restricted embedded browsers
    }
  }, []);

  return (
    <div className="h-full w-full overflow-hidden cockpit-canvas text-[var(--text-primary)] flex flex-col md:flex-row">
      {/* Left Sidebar — Authentic Li Auto Seamless Sidebar (Pure Text Nav + Bottom Vinyl Disc) */}
      <aside className="hidden md:flex w-[11rem] lg:w-[12.25rem] shrink-0 bg-[var(--bg-sidebar)] flex-col items-center justify-between py-6 px-5 z-20 select-none">
        <div className="w-full flex flex-col items-center">
          {/* Top Brand Circular Disc */}
          <button
            type="button"
            onClick={() => onSelectTab('home')}
            aria-label="返回发现首页"
            className="mb-6 rounded-full active:scale-95 transition-transform cursor-pointer"
          >
            <YtmDiscLogo className="w-[2.875rem] h-[2.875rem]" />
          </button>

          {/* Soft Borderless Search Trigger Pill */}
          <button
            type="button"
            onClick={() => onSelectTab('search')}
            className={`w-full h-11 rounded-xl px-4 flex items-center justify-center gap-2 text-[0.9375rem] transition-all active:scale-[0.97] cursor-pointer mb-5 ${
              activeTab === 'search'
                ? 'bg-[var(--bg-nav-active)] text-[var(--text-primary)] font-semibold'
                : 'bg-[var(--bg-search-pill)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium'
            }`}
            style={
              activeTab === 'search'
                ? { boxShadow: 'var(--nav-active-shadow)' }
                : undefined
            }
          >
            <Search className="w-4 h-4 shrink-0 opacity-80" />
            <span>搜索</span>
          </button>

          {/* Pure Text Navigation — ZERO Icons Beside Labels */}
          <nav className="w-full flex flex-col gap-1.5" aria-label="主导航">
            {PURE_TEXT_NAV_ITEMS.map((item) => {
              const isActive = activeTab === item.id;
              const showLiveDot = item.id === 'devices' && hasOtherPlayingDevice;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectTab(item.id)}
                  className={`w-full h-12 rounded-xl px-2 flex items-center justify-center gap-1.5 text-[1.0625rem] tracking-wide whitespace-nowrap transition-all active:scale-[0.97] cursor-pointer ${
                    isActive
                      ? 'bg-[var(--bg-nav-active)] text-[var(--text-primary)] font-semibold'
                      : 'bg-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium'
                  }`}
                  style={
                    isActive
                      ? { boxShadow: 'var(--nav-active-shadow)' }
                      : undefined
                  }
                >
                  <span>{item.label}</span>
                  {showLiveDot && (
                    <span
                      className="w-2 h-2 rounded-full bg-emerald-500 shrink-0 shadow-[0_0_6px_rgba(16,185,129,0.7)]"
                      aria-label="其他设备正在播放"
                    />
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Bottom-Left Signature Spinning Vinyl Album Disc + Ultra-Subtle Utilities */}
        <div className="w-full flex flex-col items-center gap-4">
          <button
            type="button"
            onClick={openFullPlayer}
            disabled={!currentTrack}
            title={
              currentTrack
                ? `展开全屏歌词：${currentTrack.title}`
                : '暂未播放歌曲'
            }
            className={`group relative w-16 h-16 rounded-full p-[5px] bg-[#181a20] shadow-[0_8px_22px_rgba(0,0,0,0.22)] transition-transform ${
              currentTrack
                ? 'hover:scale-[1.04] active:scale-[0.95] cursor-pointer'
                : 'opacity-40 cursor-default'
            }`}
          >
            <div
              className={`w-full h-full rounded-full overflow-hidden bg-[#262934] flex items-center justify-center vinyl-spin ${
                isPlaying ? '' : 'vinyl-paused'
              }`}
            >
              {currentTrack?.thumbnail && !discImgError ? (
                <img
                  key={currentTrack.thumbnail}
                  src={currentTrack.thumbnail}
                  alt={currentTrack.title}
                  onError={() => setDiscImgError(true)}
                  className="w-full h-full object-cover"
                />
              ) : (
                <Music2 className="w-6 h-6 text-white/45" />
              )}
            </div>
            {/* Subtle vinyl center hole */}
            <span
              className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-2.5 h-2.5 rounded-full bg-[#181a20] ring-1 ring-white/25"
              aria-hidden="true"
            />
          </button>

          {/* Subtle Borderless Utility Icons (Fullscreen + One-time Theme Override) */}
          <div className="flex items-center justify-center gap-3">
            <button
              type="button"
              onClick={toggleFullscreen}
              title={isFullscreen ? '退出全屏' : '进入全屏'}
              aria-label={isFullscreen ? '退出全屏' : '进入全屏'}
              className="w-8 h-8 flex items-center justify-center text-[var(--text-secondary)] opacity-50 hover:opacity-100 active:scale-90 transition-all cursor-pointer"
            >
              {isFullscreen ? (
                <Minimize2 className="w-4 h-4" />
              ) : (
                <Maximize2 className="w-4 h-4" />
              )}
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              title={isDark ? '临时切换日间座舱' : '临时切换夜间座舱'}
              aria-label={isDark ? '临时切换日间座舱' : '临时切换夜间座舱'}
              className="w-8 h-8 flex items-center justify-center text-[var(--text-secondary)] opacity-50 hover:opacity-100 active:scale-90 transition-all cursor-pointer"
            >
              {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Area — Full Vertical Height */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden relative">
        {!googleConfigured && (
          <div
            className="shrink-0 mx-3.5 sm:mx-5 md:mx-7 mt-3 md:mt-4 rounded-xl px-3.5 md:px-4 py-2 flex items-center justify-between gap-3 text-xs sm:text-sm"
            style={{
              backgroundColor: 'var(--accent-warn-bg)',
              color: 'var(--accent-warn-text)',
            }}
          >
            <div className="flex items-center gap-2 min-w-0">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span className="truncate font-medium">
                当前为访客模式（未绑定 Google 账号，个人歌单与红心同步不可用）
              </span>
            </div>
            <button
              type="button"
              onClick={onOpenAdmin}
              className="shrink-0 px-3 py-1 rounded-lg bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs font-semibold hover:opacity-90 transition-opacity cursor-pointer"
            >
              前往绑定
            </button>
          </div>
        )}

        <main
          className={`flex-1 overflow-y-auto px-3.5 sm:px-5 md:px-7 pt-3.5 md:pt-6 md:pb-7 ${
            currentTrack
              ? 'pb-[calc(8.75rem+env(safe-area-inset-bottom))]'
              : 'pb-[calc(4.75rem+env(safe-area-inset-bottom))]'
          }`}
        >
          {children}
        </main>

        {/* Mobile Floating Mini Player + Bottom Tab Bar (< md only) */}
        <div className="md:hidden fixed inset-x-0 bottom-0 z-30 pointer-events-none flex flex-col">
          {currentTrack && (
            <div className="px-3 pb-2 pointer-events-none">
              <div
                role="button"
                tabIndex={0}
                onClick={openFullPlayer}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    openFullPlayer();
                  }
                }}
                aria-label={`展开播放：${currentTrack.title}`}
                className="pointer-events-auto h-[54px] rounded-full bg-[var(--bg-surface)]/92 backdrop-blur-xl border border-[var(--border-hairline)] pl-2 pr-2.5 flex items-center gap-2.5 active:scale-[0.99] transition-transform cursor-pointer select-none"
                style={{ boxShadow: 'var(--float-shadow)' }}
              >
                {/* Mini Spinning Vinyl Disc */}
                <div className="relative w-10 h-10 rounded-full p-[3px] bg-[#181a20] shrink-0 shadow-[0_3px_10px_rgba(0,0,0,0.2)]">
                  <div
                    className={`w-full h-full rounded-full overflow-hidden bg-[#262934] flex items-center justify-center vinyl-spin ${
                      isPlaying ? '' : 'vinyl-paused'
                    }`}
                  >
                    {currentTrack.thumbnail && !discImgError ? (
                      <img
                        key={currentTrack.thumbnail}
                        src={currentTrack.thumbnail}
                        alt={currentTrack.title}
                        onError={() => setDiscImgError(true)}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <Music2 className="w-4 h-4 text-white/55" />
                    )}
                  </div>
                  <span
                    className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-1.5 h-1.5 rounded-full bg-[#181a20] ring-1 ring-white/25"
                    aria-hidden="true"
                  />
                </div>

                {/* Track Title & Artist */}
                <div className="min-w-0 flex-1">
                  <p className="text-[13.5px] font-semibold text-[var(--text-primary)] truncate leading-tight">
                    {currentTrack.title}
                  </p>
                  <p className="text-[11.5px] text-[var(--text-secondary)] truncate leading-tight mt-0.5">
                    {formatArtists(currentTrack.artists)}
                  </p>
                </div>

                {/* Quick Play/Pause & Queue Controls */}
                <div
                  className="flex items-center gap-0.5 shrink-0"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={togglePlay}
                    aria-label={isPlaying ? '暂停' : '播放'}
                    className="w-9 h-9 rounded-full flex items-center justify-center text-[var(--text-primary)] active:scale-90 transition-transform cursor-pointer"
                  >
                    {isBuffering ? (
                      <Loader2 className="w-5 h-5 animate-spin" />
                    ) : isPlaying ? (
                      <Pause className="w-5 h-5 fill-current" />
                    ) : (
                      <Play className="w-5 h-5 fill-current ml-0.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={openQueue}
                    aria-label="打开待播队列"
                    className="w-9 h-9 rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] active:scale-90 transition-transform cursor-pointer"
                  >
                    <ListMusic className="w-5 h-5" />
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Mobile Bottom Navigation Bar */}
          <nav
            aria-label="底部导航"
            className="pointer-events-auto bg-[var(--bg-surface)]/92 backdrop-blur-xl border-t border-[var(--border-hairline)] pb-[env(safe-area-inset-bottom)] select-none"
          >
            <div className="grid grid-cols-4 h-[56px] px-1">
              {MOBILE_BOTTOM_TABS.map((item) => {
                const Icon = item.icon;
                const isActive = activeTab === item.id;
                const showLiveDot = item.id === 'devices' && hasOtherPlayingDevice;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onSelectTab(item.id)}
                    className={`flex flex-col items-center justify-center gap-0.5 active:scale-95 transition-all cursor-pointer ${
                      isActive
                        ? 'text-[var(--accent-brand)]'
                        : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    <span className="relative flex items-center justify-center">
                      <Icon className="w-[21px] h-[21px]" />
                      {showLiveDot && (
                        <span
                          className="absolute -top-0.5 -right-1.5 w-2 h-2 rounded-full bg-emerald-500 ring-2 ring-[var(--bg-surface)]"
                          aria-label="其他设备正在播放"
                        />
                      )}
                    </span>
                    <span className={`text-[10.5px] leading-tight ${isActive ? 'font-semibold' : 'font-medium'}`}>
                      {item.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </nav>
        </div>
      </div>
    </div>
  );
}
