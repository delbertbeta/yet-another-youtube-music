import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  ChevronDown,
  Heart,
  ListMusic,
  Music2,
  Pause,
  Play,
  Radio,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Trash2,
  X,
} from 'lucide-react';
import type { LyricsResponse, RemoteCommandAction, RemoteCommandPayload, SyncDeviceState } from '../../../shared/types';
import {
  getCachedLyricsClient,
  getLyrics,
  invalidateClientLyricsCache,
  preloadLyrics,
} from '../lib/api';
import { formatArtists, formatTime } from '../lib/format';
import {
  buildFullPlayerGradient,
  getPlayerTopThemeColor,
  useAmbientColor,
} from '../lib/colorExtract';
import { usePlayerLayoutMorph } from '../lib/usePlayerMorph';
import { useSync } from '../store/sync';
import { useTheme } from '../store/theme';
import { LyricsView } from './LyricsView';
import { TrackMetaLinks } from './MetaLinks';

function getIsMobileViewport(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(max-width: 767px)').matches;
}

interface FollowPlayerProps {
  lyricsOffsetMs?: number;
  furiganaEnabled?: boolean;
}

export function FollowPlayer({
  lyricsOffsetMs = 0,
  furiganaEnabled = true,
}: FollowPlayerProps) {
  const {
    followingDevice: liveDevice,
    lastLyricsUpdated,
    getInterpolatedTime,
    closeFollowMode,
    sendCommand,
    takeOverDevice,
  } = useSync();
  const { setThemeColorOverride } = useTheme();

  const [isMobile, setIsMobile] = useState<boolean>(getIsMobileViewport);
  const [showLyrics, setShowLyrics] = useState<boolean>(() => !getIsMobileViewport());
  const {
    headerCoverRef,
    headerMetaRef,
    bigCoverRef,
    bigMetaRef,
    lyricsWrapRef,
    captureBeforeToggle,
  } = usePlayerLayoutMorph(showLyrics);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mql = window.matchMedia('(max-width: 767px)');
    const onChange = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    setIsMobile(mql.matches);
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    }
    mql.addListener(onChange);
    return () => mql.removeListener(onChange);
  }, []);

  const handleToggleLyrics = () => {
    captureBeforeToggle();
    setShowLyrics((v) => !v);
  };
  const [showTranslation, setShowTranslation] = useState(true);
  const [queueOpen, setQueueOpen] = useState(false);
  const [queueMounted, setQueueMounted] = useState(false);
  const [queueVisible, setQueueVisible] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [visible, setVisible] = useState(false);
  const [coverError, setCoverError] = useState(false);
  const [draggingTime, setDraggingTime] = useState<number | null>(null);
  const [displayTime, setDisplayTime] = useState(0);
  const [lyrics, setLyrics] = useState<LyricsResponse | null>(null);
  const [lyricsLoading, setLyricsLoading] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const coverColRef = useRef<HTMLDivElement | null>(null);
  const [splitAnchorTop, setSplitAnchorTop] = useState<number | undefined>(undefined);
  const lyricsReqIdRef = useRef(0);
  const lastDeviceRef = useRef<SyncDeviceState | null>(liveDevice);
  if (liveDevice) {
    lastDeviceRef.current = liveDevice;
  }
  const device = liveDevice ?? lastDeviceRef.current;
  const currentTrack = device?.currentTrack ?? null;

  const ambientRgb = useAmbientColor(currentTrack?.thumbnail);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMsg(null);
      toastTimerRef.current = null;
    }, 1800);
  };

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setCoverError(false);
  }, [currentTrack?.videoId]);

  // Measure split-mode album cover top relative to lyrics container (desktop/car md+ only)
  useLayoutEffect(() => {
    if (showLyrics || isMobile) {
      setSplitAnchorTop(undefined);
      return;
    }
    const coverCol = coverColRef.current;
    const lyricsWrap = lyricsWrapRef.current;
    if (!coverCol || !lyricsWrap) return;

    const syncAnchor = () => {
      const offset = coverCol.offsetTop - lyricsWrap.offsetTop;
      if (Number.isFinite(offset) && offset >= 0) {
        setSplitAnchorTop(Math.max(0, Math.round(offset - 4)));
      }
    };

    syncAnchor();
    const ro = new ResizeObserver(syncAnchor);
    ro.observe(coverCol);
    ro.observe(lyricsWrap);
    window.addEventListener('resize', syncAnchor);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', syncAnchor);
    };
  }, [showLyrics, isMobile, mounted, currentTrack?.videoId]);

  // Sync Chrome `<meta name="theme-color">` with extracted ambient backdrop top color while open
  useEffect(() => {
    if (visible && device) {
      setThemeColorOverride('follow-player', getPlayerTopThemeColor(ambientRgb));
    } else {
      setThemeColorOverride('follow-player', null);
    }
  }, [visible, device, ambientRgb, setThemeColorOverride]);

  useEffect(() => {
    return () => {
      setThemeColorOverride('follow-player', null);
    };
  }, [setThemeColorOverride]);

  // Smooth open/close animation matching PlayerFull
  useEffect(() => {
    if (liveDevice) {
      setMounted(true);
      let raf2 = 0;
      const raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => {
          setVisible(true);
        });
      });
      return () => {
        cancelAnimationFrame(raf1);
        cancelAnimationFrame(raf2);
      };
    } else {
      setVisible(false);
      setQueueOpen(false);
      const timer = window.setTimeout(() => {
        setMounted(false);
      }, 360);
      return () => window.clearTimeout(timer);
    }
  }, [liveDevice]);

  // Smooth slide-in/out animation for remote queue drawer
  useEffect(() => {
    if (queueOpen) {
      setQueueMounted(true);
      let raf2 = 0;
      const raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => {
          setQueueVisible(true);
        });
      });
      return () => {
        cancelAnimationFrame(raf1);
        cancelAnimationFrame(raf2);
      };
    } else {
      setQueueVisible(false);
      const timer = window.setTimeout(() => {
        setQueueMounted(false);
      }, 300);
      return () => window.clearTimeout(timer);
    }
  }, [queueOpen]);

  // Fetch synced bilingual lyrics whenever followed track changes (with instant cache hit)
  useEffect(() => {
    const track = liveDevice?.currentTrack ?? null;
    const reqId = ++lyricsReqIdRef.current;
    if (!track) {
      setLyrics(null);
      setLyricsLoading(false);
      return;
    }

    const cached = getCachedLyricsClient(track.videoId);
    if (cached) {
      setLyrics(cached);
      setLyricsLoading(false);
      return;
    }

    setLyrics(null);
    setLyricsLoading(true);
    getLyrics(track)
      .then((res) => {
        if (lyricsReqIdRef.current === reqId) {
          setLyrics(res);
        }
      })
      .catch(() => {
        if (lyricsReqIdRef.current === reqId) {
          setLyrics({
            videoId: track.videoId,
            synced: false,
            source: 'none',
            lines: [],
          });
        }
      })
      .finally(() => {
        if (lyricsReqIdRef.current === reqId) {
          setLyricsLoading(false);
        }
      });
  }, [liveDevice?.currentTrack?.videoId]);

  // Preload next track lyrics for followed device queue
  useEffect(() => {
    const q = liveDevice?.queue;
    const curIdx = liveDevice?.currentIndex ?? -1;
    if (!q || q.length <= 1 || curIdx < 0 || liveDevice?.repeat === 'one') return;
    const nextIdx =
      curIdx + 1 < q.length ? curIdx + 1 : liveDevice?.repeat === 'all' ? 0 : -1;
    const nextTrack = nextIdx >= 0 ? q[nextIdx] : null;
    if (!nextTrack || nextTrack.videoId === liveDevice?.currentTrack?.videoId) return;

    const timer = window.setTimeout(() => {
      void preloadLyrics(nextTrack);
    }, 800);
    return () => window.clearTimeout(timer);
  }, [
    liveDevice?.currentTrack?.videoId,
    liveDevice?.currentIndex,
    liveDevice?.queue,
    liveDevice?.repeat,
  ]);

  // Silently refresh lyrics when background furigana annotation finishes via SSE
  useEffect(() => {
    const track = liveDevice?.currentTrack ?? null;
    if (!track || !lastLyricsUpdated || lastLyricsUpdated.videoId !== track.videoId) return;
    invalidateClientLyricsCache(track.videoId);
    const reqId = ++lyricsReqIdRef.current;
    getLyrics(track, { bypassCache: true })
      .then((res) => {
        if (lyricsReqIdRef.current === reqId) {
          setLyrics(res);
        }
      })
      .catch(() => {
        // Ignore transient refresh failure
      });
  }, [lastLyricsUpdated, liveDevice?.currentTrack?.videoId]);

  // Smooth 250ms client-side progress interpolation synced with SSE updates
  useEffect(() => {
    if (!liveDevice) return;
    const syncTime = () => {
      setDisplayTime(getInterpolatedTime(liveDevice));
    };
    syncTime();

    if (!liveDevice.isPlaying || !liveDevice.online) return;
    const timer = window.setInterval(syncTime, 250);
    return () => window.clearInterval(timer);
  }, [
    liveDevice,
    liveDevice?.currentTime,
    liveDevice?.updatedAt,
    liveDevice?.isPlaying,
    liveDevice?.online,
    liveDevice?.duration,
    getInterpolatedTime,
  ]);

  if (!mounted || !device) return null;

  const queue = device.queue ?? [];
  const currentIndex = device.currentIndex;
  const isPlaying = device.isPlaying && device.online;
  const shuffle = device.shuffle;
  const repeat = device.repeat;

  const effectiveTime = draggingTime !== null ? draggingTime : displayTime;
  const maxDuration =
    device.duration > 0
      ? device.duration
      : currentTrack?.durationSec ?? 0;
  const progressPct =
    maxDuration > 0
      ? Math.min(100, Math.max(0, (effectiveTime / maxDuration) * 100))
      : 0;

  const dispatchRemote = async (
    action: RemoteCommandAction,
    extra?: Partial<Omit<RemoteCommandPayload, 'targetDeviceId' | 'action'>>,
    successToast?: string
  ) => {
    try {
      const res = await sendCommand(action, extra, device.deviceId);
      if (res && !res.delivered) {
        showToast('目标设备当前离线，指令暂未送达');
      } else if (successToast) {
        showToast(successToast);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '远程指令发送失败');
    }
  };

  const handleRemoteSeek = (sec: number) => {
    setDisplayTime(sec);
    void dispatchRemote('seek', { seekSec: sec });
  };

  const handleCyclePlayMode = () => {
    const nextHint = shuffle
      ? '列表循环'
      : repeat === 'one'
        ? '随机播放'
        : '单曲循环';
    void dispatchRemote('cyclePlayMode', undefined, `已切换：${nextHint}`);
  };

  const handleToggleLike = () => {
    if (!currentTrack) return;
    const hint = currentTrack.isLiked ? '已请求取消喜欢' : '已请求添加喜欢';
    void dispatchRemote('toggleLike', { videoId: currentTrack.videoId }, hint);
  };

  const playModeLabel = shuffle
    ? '随机播放'
    : repeat === 'one'
      ? '单曲循环'
      : '列表循环';

  const backdropStyle: React.CSSProperties = {
    background: buildFullPlayerGradient(ambientRgb),
    transform: visible
      ? 'translate3d(0, 0, 0) scale(1)'
      : 'translate3d(0, 100%, 0) scale(0.985)',
    opacity: visible ? 1 : 0,
    transition:
      'transform 360ms cubic-bezier(0.22, 1, 0.36, 1), opacity 260ms ease, background 0.85s ease',
    willChange: 'transform, opacity',
  };

  const isMobileCoverMode = isMobile && !showLyrics;

  return (
    <div
      aria-hidden={!visible}
      className={`fixed inset-0 z-50 text-white flex flex-col overflow-hidden select-none ${
        visible ? 'pointer-events-auto' : 'pointer-events-none'
      }`}
      style={backdropStyle}
    >
      {/* Subtle depth vignette so pure white lyrics remain crisp on any album hue */}
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'radial-gradient(circle at 50% 42%, rgba(0,0,0,0.05) 0%, rgba(0,0,0,0.3) 100%)',
        }}
        aria-hidden="true"
      />

      {/* Top Bar */}
      <header className="relative z-20 shrink-0 px-4 md:px-9 pt-[max(0.875rem,env(safe-area-inset-top))] md:pt-5 pb-1 md:pb-2 flex items-center justify-between gap-2.5 md:gap-4 overflow-visible">
        <div className="flex items-center gap-3 md:gap-3.5 min-w-0 min-h-[44px] md:min-h-[52px]">
          {/* Translucent Collapse Button */}
          <button
            type="button"
            onClick={closeFollowMode}
            aria-label="退出跟随模式"
            className="w-10 h-10 md:w-11 md:h-11 rounded-xl bg-white/15 hover:bg-white/25 active:scale-95 text-white flex items-center justify-center transition-all cursor-pointer shrink-0"
          >
            <ChevronDown className="w-6 h-6" />
          </button>

          {/* Spinning Circular Album Cover + Title (FLIP-morphed from/to the big cover) */}
          {showLyrics && currentTrack && (
            <>
              <div
                ref={headerCoverRef}
                className="w-10 h-10 md:w-12 md:h-12 rounded-full ring-[2.5px] ring-black/25 bg-white/10 overflow-hidden shrink-0 shadow-md will-change-transform"
              >
                <div
                  className={`w-full h-full rounded-[inherit] overflow-hidden flex items-center justify-center vinyl-spin ${
                    isPlaying ? '' : 'vinyl-paused'
                  }`}
                >
                  {currentTrack.thumbnail && !coverError ? (
                    <img
                      src={currentTrack.thumbnail}
                      alt={currentTrack.title}
                      onError={() => setCoverError(true)}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <Music2 className="w-5 h-5 text-white/60" />
                  )}
                </div>
              </div>

              <div ref={headerMetaRef} className="min-w-0 will-change-transform">
                <h1 className="text-[16px] md:text-[1.25rem] font-semibold text-white truncate leading-tight">
                  {currentTrack.title}
                </h1>
                <p className="text-[12.5px] md:text-[0.84375rem] text-white/75 truncate mt-0.5">
                  <TrackMetaLinks
                    artists={currentTrack.artists}
                    album={currentTrack.album}
                    showAlbum
                    variant="player"
                  />
                </p>
              </div>
            </>
          )}
        </div>

        {/* Top-Right Live Follow Pill + Take Over Handoff Button */}
        <div className="flex items-center gap-1.5 md:gap-2.5 shrink-0">
          <div className="inline-flex items-center gap-1.5 md:gap-2 h-8 md:h-9 px-2.5 md:px-3.5 rounded-full bg-white/14 backdrop-blur-md text-[11px] md:text-xs font-medium text-white/95 max-w-[9rem] sm:max-w-[14rem] md:max-w-[18rem]">
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                device.online
                  ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]'
                  : 'bg-amber-400'
              }`}
            />
            <span className="truncate">
              {device.deviceName}
              {!device.online ? '（离线）' : ''}
            </span>
          </div>

          {currentTrack && (
            <button
              type="button"
              onClick={() => takeOverDevice(device, { openFullPlayer: true })}
              className="h-8 md:h-9 px-2.5 md:px-3.5 rounded-full bg-white text-[#14171f] hover:bg-white/90 active:scale-95 text-[11px] md:text-xs font-semibold inline-flex items-center gap-1 md:gap-1.5 shadow-md transition-all cursor-pointer shrink-0"
            >
              <ArrowDownToLine className="w-3.5 h-3.5" />
              <span>接力</span>
            </button>
          )}
        </div>
      </header>

      {/* Center Stage: Mobile Vertical Cover + Compact Lyrics (< md), Desktop/Car FLIP Split (md+) */}
      <div className="relative z-10 flex-1 min-h-0 flex items-center justify-center overflow-visible">
        {!currentTrack ? (
          <div className="w-full h-full flex flex-col items-center justify-center gap-3 text-white/70 px-6 text-center">
            <Music2 className="w-12 h-12 text-white/40" />
            <p className="text-lg font-semibold text-white/90">
              {device.deviceName} 当前未在播放歌曲
            </p>
            <p className="text-sm text-white/55">
              在该设备上开始播放后，此处将实时同步歌词与进度
            </p>
          </div>
        ) : (
          <div
            className={`relative w-full h-full min-h-0 flex items-center justify-center ${
              showLyrics
                ? 'flex-row max-w-full px-0 gap-0'
                : isMobileCoverMode
                  ? 'flex-col justify-start pt-3 px-6 gap-0'
                  : 'flex-row max-w-[820px] pl-6 pr-4 sm:pl-12 sm:pr-6 gap-[clamp(1.25rem,calc(3.2vw/var(--ui-scale,1)),2.75rem)]'
            }`}
          >
            {/* Cover + Song Info */}
            {!showLyrics && (
              <div
                ref={coverColRef}
                className={
                  isMobileCoverMode
                    ? 'w-full max-w-[min(86vw,340px)] shrink-0 flex flex-col items-center justify-center overflow-visible'
                    : 'w-[clamp(96px,min(calc(22vw/var(--ui-scale,1)),calc(32vh/var(--ui-scale,1))),248px)] shrink-0 flex flex-col items-center justify-center overflow-visible'
                }
              >
                <div
                  ref={bigCoverRef}
                  className={
                    isMobileCoverMode
                      ? 'w-[min(74vw,38vh,300px)] aspect-square rounded-[24px] overflow-hidden bg-white/10 flex items-center justify-center shadow-[0_20px_50px_rgba(0,0,0,0.42)] will-change-transform'
                      : 'w-full aspect-square rounded-[22px] overflow-hidden bg-white/10 flex items-center justify-center shadow-[0_18px_42px_rgba(0,0,0,0.38)] will-change-transform'
                  }
                >
                  {currentTrack.thumbnail && !coverError ? (
                    <img
                      src={currentTrack.thumbnail}
                      alt={currentTrack.title}
                      onError={() => setCoverError(true)}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <Music2 className="w-16 h-16 text-white/40" />
                  )}
                </div>

                <div
                  ref={bigMetaRef}
                  className={
                    isMobileCoverMode
                      ? 'w-full text-center mt-5 px-1 will-change-transform'
                      : 'w-full text-center mt-3.5 sm:mt-4 px-1 will-change-transform'
                  }
                >
                  <h1
                    className={
                      isMobileCoverMode
                        ? 'text-[22px] font-bold text-white truncate tracking-tight leading-snug'
                        : 'text-lg sm:text-xl lg:text-[22px] font-bold text-white truncate tracking-tight leading-snug'
                    }
                  >
                    {currentTrack.title}
                  </h1>
                  <p
                    className={
                      isMobileCoverMode
                        ? 'text-sm text-white/75 truncate mt-1'
                        : 'text-xs sm:text-sm text-white/75 truncate mt-1'
                    }
                  >
                    <TrackMetaLinks
                      artists={currentTrack.artists}
                      album={currentTrack.album}
                      showAlbum
                      variant="player"
                    />
                  </p>
                </div>
              </div>
            )}

            {/* Scrolling Lyrics */}
            <div
              ref={lyricsWrapRef}
              className={
                showLyrics
                  ? 'flex-1 min-w-0 h-full min-h-0 max-w-full will-change-transform'
                  : isMobileCoverMode
                    ? 'w-full max-w-[min(92vw,380px)] h-[96px] mt-4 shrink-0 min-h-0 will-change-transform'
                    : 'flex-1 min-w-0 h-full min-h-0 max-w-[430px] lg:max-w-[460px] will-change-transform'
              }
            >
              <LyricsView
                lyrics={lyrics}
                loading={lyricsLoading}
                currentTime={effectiveTime}
                lyricsOffsetMs={lyricsOffsetMs}
                onSeek={handleRemoteSeek}
                centered={showLyrics || isMobileCoverMode}
                compact={isMobileCoverMode}
                onCompactClick={isMobileCoverMode ? handleToggleLyrics : undefined}
                topAnchorPx={showLyrics || isMobileCoverMode ? undefined : splitAnchorTop}
                showTranslation={showTranslation}
                showFurigana={furiganaEnabled}
                fallbackCover={
                  showLyrics && !coverError ? currentTrack.thumbnail : undefined
                }
                fallbackTitle={currentTrack.title}
              />
            </div>
          </div>
        )}
      </div>

      {/* Bottom Controls — Matching PlayerFull */}
      <footer className="relative z-10 shrink-0 px-5 md:px-10 pb-[calc(2.25rem+env(safe-area-inset-bottom))] md:pb-8 pt-1.5 md:pt-2">
        {toastMsg && (
          <div className="pointer-events-none absolute -top-9 left-1/2 -translate-x-1/2 px-4 py-1.5 rounded-full bg-black/55 text-white text-xs font-medium tracking-wide shadow-lg whitespace-nowrap">
            {toastMsg}
          </div>
        )}

        {/* Mobile Controls (< md): Icon Row Above Slider + Symmetrical 3-Key Transport Below */}
        <div className="md:hidden max-w-md mx-auto">
          <div className="flex items-center justify-between px-2 mb-2.5">
            <button
              type="button"
              disabled={!currentTrack}
              onClick={handleToggleLike}
              aria-label={currentTrack?.isLiked ? '取消喜欢' : '喜欢'}
              className={`w-10 h-10 flex items-center justify-center active:scale-90 transition-all cursor-pointer disabled:opacity-40 ${
                currentTrack?.isLiked
                  ? 'text-[#ff3b4e]'
                  : 'text-white/85 hover:text-white'
              }`}
            >
              <Heart
                className="w-[21px] h-[21px]"
                fill={currentTrack?.isLiked ? 'currentColor' : 'none'}
                strokeWidth={currentTrack?.isLiked ? 0 : 2}
              />
            </button>

            <button
              type="button"
              onClick={handleCyclePlayMode}
              aria-label={playModeLabel}
              className={`w-10 h-10 flex items-center justify-center active:scale-90 transition-all cursor-pointer ${
                shuffle || repeat !== 'off'
                  ? 'text-white/95'
                  : 'text-white/70'
              }`}
            >
              {shuffle ? (
                <Shuffle className="w-[20px] h-[20px]" />
              ) : repeat === 'one' ? (
                <Repeat1 className="w-[20px] h-[20px]" />
              ) : (
                <Repeat className="w-[20px] h-[20px]" />
              )}
            </button>

            <button
              type="button"
              onClick={handleToggleLyrics}
              aria-label="切换全屏歌词"
              className="w-10 h-10 flex items-center justify-center active:scale-90 transition-all cursor-pointer"
            >
              <span
                className={`w-[21px] h-[21px] rounded-[5px] text-[12px] font-bold flex items-center justify-center transition-all ${
                  showLyrics
                    ? 'border-[1.6px] border-white/85 text-white'
                    : 'border-[1.6px] border-white/35 text-white/40'
                }`}
              >
                词
              </span>
            </button>

            <button
              type="button"
              disabled={!currentTrack}
              onClick={() => setShowTranslation((v) => !v)}
              aria-label={showTranslation ? '隐藏歌词翻译' : '显示歌词翻译'}
              className="w-10 h-10 flex items-center justify-center active:scale-90 transition-all cursor-pointer disabled:opacity-40"
            >
              <span
                className={`w-[21px] h-[21px] rounded-[5px] text-[12px] font-bold flex items-center justify-center transition-all ${
                  showTranslation
                    ? 'border-[1.6px] border-white/85 text-white'
                    : 'border-[1.6px] border-white/35 text-white/40'
                }`}
              >
                译
              </span>
            </button>

            <button
              type="button"
              disabled={!currentTrack}
              onClick={() =>
                void dispatchRemote('startRadio', undefined, '已发送漫游电台指令')
              }
              aria-label="远程漫游电台"
              className="w-10 h-10 flex items-center justify-center text-white/85 hover:text-white active:scale-90 transition-all cursor-pointer disabled:opacity-40"
            >
              <Radio className="w-[20px] h-[20px]" />
            </button>

            <button
              type="button"
              onClick={() => setQueueOpen(true)}
              aria-label="打开远程待播队列"
              className="w-10 h-10 flex items-center justify-center text-white/85 hover:text-white active:scale-90 transition-all cursor-pointer"
            >
              <ListMusic className="w-[21px] h-[21px]" />
            </button>
          </div>

          <div className="flex items-center gap-2.5 px-1">
            <span className="text-[11px] font-medium text-white/70 tabular-nums w-9 text-left shrink-0">
              {formatTime(effectiveTime)}
            </span>
            <input
              type="range"
              min={0}
              max={maxDuration || 100}
              step={0.5}
              value={Math.min(effectiveTime, maxDuration || 100)}
              disabled={!currentTrack}
              style={
                { '--slider-progress': `${progressPct}%` } as React.CSSProperties
              }
              onChange={(e) => setDraggingTime(Number(e.target.value))}
              onMouseUp={(e) => {
                const val = Number((e.target as HTMLInputElement).value);
                setDraggingTime(null);
                handleRemoteSeek(val);
              }}
              onTouchEnd={(e) => {
                const val = Number((e.target as HTMLInputElement).value);
                setDraggingTime(null);
                handleRemoteSeek(val);
              }}
              aria-label="远程播放进度"
              className="player-slider flex-1 disabled:opacity-40"
            />
            <span className="text-[11px] font-medium text-white/70 tabular-nums w-9 text-right shrink-0">
              {formatTime(maxDuration)}
            </span>
          </div>

          <div className="flex items-center justify-center gap-9 mt-3">
            <button
              type="button"
              onClick={() => void dispatchRemote('prev')}
              aria-label="远程上一首"
              className="w-12 h-12 flex items-center justify-center text-white/95 active:scale-90 transition-all cursor-pointer"
            >
              <SkipBack className="w-7 h-7 fill-current" />
            </button>

            <button
              type="button"
              onClick={() => void dispatchRemote('togglePlay')}
              aria-label={isPlaying ? '远程暂停' : '远程播放'}
              className="w-15 h-15 rounded-full bg-white/18 active:scale-90 text-white flex items-center justify-center transition-all cursor-pointer"
            >
              {isPlaying ? (
                <Pause className="w-8 h-8 fill-current" />
              ) : (
                <Play className="w-8 h-8 fill-current ml-0.5" />
              )}
            </button>

            <button
              type="button"
              onClick={() => void dispatchRemote('next')}
              aria-label="远程下一首"
              className="w-12 h-12 flex items-center justify-center text-white/95 active:scale-90 transition-all cursor-pointer"
            >
              <SkipForward className="w-7 h-7 fill-current" />
            </button>
          </div>
        </div>

        {/* Desktop & Car Cockpit Controls (md+): Completely Unchanged */}
        <div className="hidden md:block">
          {/* Progress Pill + Draggable Remote Seek Slider */}
          <div className="max-w-xl mx-auto mb-3 flex flex-col items-center">
            <div className="inline-flex items-center gap-2 px-2.5 py-0.5 rounded-md bg-white/10 text-[11px] font-medium text-white/80 tabular-nums mb-1">
              <span>{formatTime(effectiveTime)}</span>
              <span className="opacity-45">/</span>
              <span>{formatTime(maxDuration)}</span>
              {!device.online && <span className="text-amber-300">· 设备离线</span>}
            </div>

            <input
              type="range"
              min={0}
              max={maxDuration || 100}
              step={0.5}
              value={Math.min(effectiveTime, maxDuration || 100)}
              disabled={!currentTrack}
              style={
                { '--slider-progress': `${progressPct}%` } as React.CSSProperties
              }
              onChange={(e) => setDraggingTime(Number(e.target.value))}
              onMouseUp={(e) => {
                const val = Number((e.target as HTMLInputElement).value);
                setDraggingTime(null);
                handleRemoteSeek(val);
              }}
              onTouchEnd={(e) => {
                const val = Number((e.target as HTMLInputElement).value);
                setDraggingTime(null);
                handleRemoteSeek(val);
              }}
              aria-label="远程播放进度"
              className="player-slider disabled:opacity-40"
            />
          </div>

          <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3">
            <div aria-hidden="true" />
            <div className="flex items-center justify-center gap-4 lg:gap-7 xl:gap-10">
              <button
                type="button"
                onClick={handleToggleLyrics}
                title={showLyrics ? '切换为左侧封面 + 右侧歌词' : '切换为全屏居中歌词'}
                aria-label="切换歌词布局"
                className="p-2.5 active:scale-90 transition-all cursor-pointer"
              >
                <span
                  className={`w-[1.625rem] h-[1.625rem] rounded-[6px] text-[0.8125rem] font-bold flex items-center justify-center transition-all ${
                    showLyrics
                      ? 'bg-white text-black/80 shadow-sm'
                      : 'border-[1.8px] border-white/80 text-white'
                  }`}
                >
                  词
                </span>
              </button>

              <button
                type="button"
                disabled={!currentTrack}
                onClick={handleToggleLike}
                aria-label={currentTrack?.isLiked ? '取消喜欢' : '喜欢'}
                className={`p-2.5 active:scale-90 transition-all cursor-pointer disabled:opacity-40 ${
                  currentTrack?.isLiked
                    ? 'text-[#ff3b4e]'
                    : 'text-white/90 hover:text-white'
                }`}
              >
                <Heart
                  className="w-7 h-7"
                  fill={currentTrack?.isLiked ? 'currentColor' : 'none'}
                  strokeWidth={currentTrack?.isLiked ? 0 : 2}
                />
              </button>

              <button
                type="button"
                onClick={() => void dispatchRemote('prev')}
                aria-label="远程上一首"
                className="p-2.5 text-white/95 hover:text-white active:scale-90 transition-all cursor-pointer"
              >
                <SkipBack className="w-7 h-7 fill-current" />
              </button>

              <button
                type="button"
                onClick={() => void dispatchRemote('togglePlay')}
                aria-label={isPlaying ? '远程暂停' : '远程播放'}
                className="p-2.5 text-white hover:scale-105 active:scale-90 transition-all cursor-pointer"
              >
                {isPlaying ? (
                  <Pause className="w-9 h-9 fill-current" />
                ) : (
                  <Play className="w-9 h-9 fill-current ml-0.5" />
                )}
              </button>

              <button
                type="button"
                onClick={() => void dispatchRemote('next')}
                aria-label="远程下一首"
                className="p-2.5 text-white/95 hover:text-white active:scale-90 transition-all cursor-pointer"
              >
                <SkipForward className="w-7 h-7 fill-current" />
              </button>

              <button
                type="button"
                onClick={handleCyclePlayMode}
                title={`当前模式：${playModeLabel}（点击远程切换）`}
                aria-label={playModeLabel}
                className={`p-2.5 active:scale-90 transition-all cursor-pointer ${
                  shuffle || repeat !== 'off'
                    ? 'text-white'
                    : 'text-white/75 hover:text-white'
                }`}
              >
                {shuffle ? (
                  <Shuffle className="w-6.5 h-6.5" />
                ) : repeat === 'one' ? (
                  <Repeat1 className="w-6.5 h-6.5" />
                ) : (
                  <Repeat className="w-6.5 h-6.5" />
                )}
              </button>

              <button
                type="button"
                onClick={() => setQueueOpen(true)}
                title={`远程待播队列 (${queue.length})`}
                aria-label="打开远程待播队列"
                className="p-2.5 text-white/90 hover:text-white active:scale-90 transition-all cursor-pointer"
              >
                <ListMusic className="w-7 h-7" />
              </button>
            </div>

            <div className="flex items-center justify-self-end gap-2">
              <button
                type="button"
                disabled={!currentTrack}
                onClick={() =>
                  void dispatchRemote('startRadio', undefined, '已发送漫游电台指令')
                }
                title="让远端设备以此歌曲开启漫游电台"
                className="w-11 h-11 rounded-xl bg-white/12 hover:bg-white/22 active:scale-95 text-white/85 flex flex-col items-center justify-center gap-0.5 transition-all cursor-pointer disabled:opacity-40 shrink-0"
              >
                <Radio className="w-4 h-4" />
                <span className="text-[10px] font-medium leading-none">漫游</span>
              </button>

              {currentTrack && (
                <button
                  type="button"
                  onClick={() => setShowTranslation((v) => !v)}
                  title={showTranslation ? '隐藏歌词翻译' : '显示歌词翻译'}
                  className={`w-11 h-11 rounded-xl active:scale-95 flex flex-col items-center justify-center gap-0.5 transition-all cursor-pointer shrink-0 ${
                    showTranslation
                      ? 'bg-white/12 hover:bg-white/22 text-white/85'
                      : 'bg-white/8 hover:bg-white/18 text-white/45'
                  }`}
                >
                  <span className="text-[13px] font-bold leading-none">译</span>
                  <span className="text-[10px] font-medium leading-none">翻译</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </footer>

      {/* Remote Up Next Queue Drawer (Mobile: Bottom Sheet; Desktop/Car: Right Slide-Over) */}
      {queueMounted && (
        <div
          className={`fixed inset-0 z-[60] flex items-end md:items-stretch md:justify-end bg-black/40 backdrop-blur-[2px] transition-opacity duration-300 ${
            queueVisible
              ? 'opacity-100 pointer-events-auto'
              : 'opacity-0 pointer-events-none'
          }`}
          onClick={() => setQueueOpen(false)}
        >
          <div
            className="w-full md:max-w-md h-[72vh] md:h-full rounded-t-[26px] md:rounded-none bg-[#161922]/92 backdrop-blur-2xl text-white flex flex-col shadow-2xl pb-[env(safe-area-inset-bottom)] md:pb-0"
            style={{
              transform: queueVisible
                ? 'translate3d(0, 0, 0)'
                : isMobile
                  ? 'translate3d(0, 100%, 0)'
                  : 'translate3d(100%, 0, 0)',
              transition: 'transform 300ms cubic-bezier(0.22, 1, 0.36, 1)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="shrink-0 px-6 py-5 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-lg font-semibold text-white truncate">
                  {device.deviceName} · 队列（{queue.length}）
                </h2>
                <p className="text-xs text-white/55 mt-0.5">
                  点击歌曲可远程切歌，操作实时同步
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={!currentTrack}
                  onClick={() =>
                    void dispatchRemote(
                      'startRadio',
                      undefined,
                      '已发送漫游电台指令'
                    )
                  }
                  className="h-9 px-3 rounded-xl bg-white/12 hover:bg-white/20 text-xs font-medium text-white flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-45"
                >
                  <Radio className="w-3.5 h-3.5" />
                  <span>漫游</span>
                </button>
                <button
                  type="button"
                  onClick={() => setQueueOpen(false)}
                  aria-label="关闭队列"
                  className="w-9 h-9 rounded-xl bg-white/10 hover:bg-white/20 text-white flex items-center justify-center transition-colors cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto px-4 pb-6 space-y-1">
              {queue.length === 0 ? (
                <div className="py-12 text-center text-sm text-white/50">
                  远端待播队列为空
                </div>
              ) : (
                queue.map((track, idx) => {
                  const isActive = idx === currentIndex;
                  return (
                    <div
                      key={`${track.videoId}-${idx}`}
                      className={`flex items-center gap-3 rounded-xl px-3 py-2.5 transition-colors ${
                        isActive ? 'bg-white/15' : 'hover:bg-white/8'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          void dispatchRemote('jump', { queueIndex: idx })
                        }
                        className="flex-1 min-w-0 flex items-center gap-3 text-left cursor-pointer"
                      >
                        <div className="w-5 text-center text-xs font-semibold shrink-0">
                          {isActive && isPlaying ? (
                            <div className="inline-flex items-end gap-[2px] h-3.5">
                              <span className="w-[2.5px] h-3.5 bg-white rounded-full eq-bar" />
                              <span className="w-[2.5px] h-3.5 bg-white rounded-full eq-bar eq-bar-2" />
                              <span className="w-[2.5px] h-3.5 bg-white rounded-full eq-bar eq-bar-3" />
                            </div>
                          ) : (
                            <span
                              className={
                                isActive ? 'text-white' : 'text-white/45'
                              }
                            >
                              {idx + 1}
                            </span>
                          )}
                        </div>

                        <div className="w-10 h-10 rounded-lg overflow-hidden bg-white/10 shrink-0 flex items-center justify-center">
                          {track.thumbnail ? (
                            <img
                              src={track.thumbnail}
                              alt={track.title}
                              loading="lazy"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <Music2 className="w-4 h-4 text-white/45" />
                          )}
                        </div>

                        <div className="min-w-0 flex-1">
                          <p
                            className={`text-sm font-medium truncate ${
                              isActive ? 'text-white' : 'text-white/90'
                            }`}
                          >
                            {track.title}
                          </p>
                          <p className="text-xs text-white/55 truncate mt-0.5">
                            {formatArtists(track.artists)}
                          </p>
                        </div>
                      </button>

                      <button
                        type="button"
                        title="移出远端队列"
                        onClick={() =>
                          void dispatchRemote('removeQueue', { queueIndex: idx })
                        }
                        className="w-8 h-8 rounded-lg text-white/40 hover:text-[#ff3b4e] flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
