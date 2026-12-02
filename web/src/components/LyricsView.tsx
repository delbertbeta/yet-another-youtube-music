import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Music2 } from 'lucide-react';
import type { LyricsResponse } from '../../../shared/types';

interface LyricsViewProps {
  lyrics: LyricsResponse | null;
  loading: boolean;
  currentTime: number;
  lyricsOffsetMs?: number;
  onSeek: (sec: number) => void;
  centered?: boolean;
  compact?: boolean;
  onCompactClick?: () => void;
  topAnchorPx?: number;
  showTranslation?: boolean;
  showFurigana?: boolean;
  fallbackCover?: string;
  fallbackTitle?: string;
}

interface LineWaveState {
  fromY: number;
  currentY: number;
  startAt: number;
  duration: number;
  easing: (t: number) => number;
}

/**
 * Exact cubic-bezier evaluator (Newton-Raphson with bisection fallback).
 * Supports overshoot (y2 > 1) and subtle anticipation (y1 < 0).
 */
function createCubicBezier(x1: number, y1: number, x2: number, y2: number) {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;

  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;

  const sampleX = (u: number) => ((ax * u + bx) * u + cx) * u;
  const sampleY = (u: number) => ((ay * u + by) * u + cy) * u;
  const sampleDerivativeX = (u: number) => (3 * ax * u + 2 * bx) * u + cx;

  return (t: number): number => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;

    let u = t;
    for (let i = 0; i < 6; i++) {
      const err = sampleX(u) - t;
      if (Math.abs(err) < 1e-5) return sampleY(u);
      const dx = sampleDerivativeX(u);
      if (Math.abs(dx) < 1e-6) break;
      u -= err / dx;
    }

    let lo = 0;
    let hi = 1;
    u = t;
    for (let i = 0; i < 12; i++) {
      const x = sampleX(u);
      if (Math.abs(x - t) < 1e-5) break;
      if (x < t) lo = u;
      else hi = u;
      u = (lo + hi) * 0.5;
    }
    return sampleY(u);
  };
}

// Punchy monotonic slow-fast-slow curve (zero anticipation, zero overshoot)
const EASE_POWER_SMOOTH = createCubicBezier(0.72, 0, 0.18, 1);
// Crisp monotonic curve for long-distance seek jumps
const EASE_JUMP_SMOOTH = createCubicBezier(0.68, 0, 0.2, 1);
// Crisp decay when user takes over manual scroll
const EASE_MANUAL_SETTLE = createCubicBezier(0.22, 1, 0.36, 1);

const FULLSCREEN_TOP_ANCHOR_RATIO = 0.2;
const BASE_WAVE_DURATION_MS = 540;
const STAGGER_STEP_MS = 14;
const BACKWARD_STAGGER_STEP_MS = 12;

export function LyricsView({
  lyrics,
  loading,
  currentTime,
  lyricsOffsetMs = 0,
  onSeek,
  centered = true,
  compact = false,
  onCompactClick,
  topAnchorPx,
  showTranslation = true,
  showFurigana: showFuriganaProp = true,
  fallbackCover,
  fallbackTitle,
}: LyricsViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const lineRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const userScrollUntilRef = useRef<number>(0);
  const manualScrollTimerRef = useRef<number | null>(null);
  const prevActiveIndexRef = useRef<number>(-1);
  const prevVideoIdRef = useRef<string | undefined>(undefined);
  const lineWavesRef = useRef<Map<number, LineWaveState>>(new Map());
  const rafIdRef = useRef<number | null>(null);

  const [isManualScrolling, setIsManualScrolling] = useState(false);
  const [containerHeight, setContainerHeight] = useState<number>(0);

  const lines = lyrics?.synced ? lyrics.lines : [];
  const hasSynced = Boolean(lyrics?.synced && lines.length > 0);
  const hasPlain = Boolean(lyrics?.plainText && lyrics.plainText.trim().length > 0);
  const hasFurigana = useMemo(
    () => lines.some((line) => Boolean(line.segments?.some((seg) => Boolean(seg.ruby)))),
    [lines],
  );
  const showFurigana = showFuriganaProp && hasFurigana;

  const clearWaveTransforms = () => {
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    lineWavesRef.current.forEach((_state, idx) => {
      const node = lineRefs.current[idx];
      if (node) {
        node.style.transform = '';
        node.style.willChange = '';
      }
    });
    lineWavesRef.current.clear();
  };

  const startWaveLoop = () => {
    if (rafIdRef.current !== null) return;

    const tick = (now: number) => {
      let hasRunning = false;

      lineWavesRef.current.forEach((state, idx) => {
        const node = lineRefs.current[idx];
        if (!node) {
          lineWavesRef.current.delete(idx);
          return;
        }

        const elapsed = now - state.startAt;
        if (elapsed <= 0) {
          state.currentY = state.fromY;
          node.style.transform = `translate3d(0, ${state.fromY.toFixed(2)}px, 0)`;
          hasRunning = true;
          return;
        }

        const progress = Math.min(1, elapsed / state.duration);
        const eased = state.easing(progress);
        const nextY = state.fromY * (1 - eased);

        if (progress >= 1 || (progress > 0.92 && Math.abs(nextY) < 0.15)) {
          state.currentY = 0;
          node.style.transform = '';
          node.style.willChange = '';
          lineWavesRef.current.delete(idx);
        } else {
          state.currentY = nextY;
          node.style.transform = `translate3d(0, ${nextY.toFixed(2)}px, 0)`;
          hasRunning = true;
        }
      });

      if (hasRunning) {
        rafIdRef.current = window.requestAnimationFrame(tick);
      } else {
        rafIdRef.current = null;
      }
    };

    rafIdRef.current = window.requestAnimationFrame(tick);
  };

  // Measure actual scroll container height (immune to CSS `zoom` vs `vh` mismatch)
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const syncHeight = () => {
      const h = el.clientHeight;
      if (h > 0) setContainerHeight(h);
    };
    syncHeight();
    const ro = new ResizeObserver(syncHeight);
    ro.observe(el);
    window.addEventListener('resize', syncHeight);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', syncHeight);
    };
  }, [hasSynced, loading]);

  const safeLyricsOffsetMs = Number.isFinite(lyricsOffsetMs)
    ? Math.min(500, Math.max(-500, Math.round(lyricsOffsetMs)))
    : 0;

  const activeIndex = useMemo(() => {
    if (!lyrics?.synced || lines.length === 0) return -1;
    const nowMs = currentTime * 1000 + 240 + safeLyricsOffsetMs;
    let idx = -1;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].timeMs <= nowMs) {
        idx = i;
      } else {
        break;
      }
    }
    return idx;
  }, [lyrics?.synced, lines, currentTime, safeLyricsOffsetMs]);

  // Keep active lyric anchored near the top with per-line staggered elastic wave
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const sameTrack = prevVideoIdRef.current === lyrics?.videoId;
    if (!sameTrack) {
      prevVideoIdRef.current = lyrics?.videoId;
      prevActiveIndexRef.current = -1;
      userScrollUntilRef.current = 0;
      setIsManualScrolling(false);
      clearWaveTransforms();
      if (manualScrollTimerRef.current !== null) {
        window.clearTimeout(manualScrollTimerRef.current);
        manualScrollTimerRef.current = null;
      }
      if (activeIndex < 0) {
        container.scrollTop = 0;
        return;
      }
    }

    if (activeIndex < 0) return;

    const prevActive = prevActiveIndexRef.current;
    prevActiveIndexRef.current = activeIndex;

    if (Date.now() < userScrollUntilRef.current) return;

    const el = lineRefs.current[activeIndex];
    if (!el) return;

    const getTargetTop = () => {
      const topAnchor = compact
        ? 0
        : typeof topAnchorPx === 'number' && Number.isFinite(topAnchorPx)
          ? Math.max(0, topAnchorPx)
          : Math.max(32, Math.round(container.clientHeight * FULLSCREEN_TOP_ANCHOR_RATIO));
      const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
      return Math.max(0, Math.min(maxScroll, el.offsetTop - topAnchor));
    };

    const targetTop = getTargetTop();
    const prevScrollTop = container.scrollTop;
    const rawDelta = targetTop - prevScrollTop;

    // Instant align on initial track mount or layout-only resize without active line change
    const activeChanged = sameTrack && prevActive >= 0 && prevActive !== activeIndex;
    if (!activeChanged || Math.abs(rawDelta) < 1) {
      if (Math.abs(rawDelta) >= 1) {
        clearWaveTransforms();
        container.scrollTop = targetTop;
      }
      return;
    }

    const isBigJump = Math.abs(rawDelta) > container.clientHeight * 0.72;
    const maxVisualDelta = Math.max(180, container.clientHeight * 0.65);
    const visualDelta = isBigJump
      ? Math.sign(rawDelta) * Math.min(Math.abs(rawDelta), maxVisualDelta)
      : rawDelta;

    // Commit final scrollTop atomically before paint, then FLIP-compensate visible lines
    container.scrollTop = targetTop;

    const now = performance.now();
    const isForward = rawDelta >= 0;
    const rangeStart = Math.max(0, Math.min(activeIndex, prevActive) - 6);
    const rangeEnd = Math.min(lines.length - 1, activeIndex + 16);
    const indicesToAnimate = new Set<number>(lineWavesRef.current.keys());
    for (let i = rangeStart; i <= rangeEnd; i++) {
      indicesToAnimate.add(i);
    }

    indicesToAnimate.forEach((idx) => {
      const node = lineRefs.current[idx];
      if (!node) {
        lineWavesRef.current.delete(idx);
        return;
      }

      const prevWave = lineWavesRef.current.get(idx);
      const fromY = (prevWave ? prevWave.currentY : 0) + visualDelta;

      let delay = 0;
      if (isForward) {
        if (idx === activeIndex) {
          delay = 0;
        } else if (idx < activeIndex) {
          delay = Math.min(activeIndex - idx, 3) * 10;
        } else {
          const dist = idx - activeIndex;
          delay = Math.min(dist, 5) * STAGGER_STEP_MS;
        }
      } else {
        const dist = Math.abs(idx - activeIndex);
        delay = Math.min(dist, 5) * BACKWARD_STAGGER_STEP_MS;
      }

      const duration = isBigJump ? 500 : BASE_WAVE_DURATION_MS;
      lineWavesRef.current.set(idx, {
        fromY,
        currentY: fromY,
        startAt: now + delay,
        duration,
        easing: isBigJump ? EASE_JUMP_SMOOTH : EASE_POWER_SMOOTH,
      });

      node.style.willChange = 'transform';
      node.style.transform = `translate3d(0, ${fromY.toFixed(2)}px, 0)`;
    });

    startWaveLoop();

    // Re-settle silently only if layout / fullscreen transition shifted coordinates
    const settleTimer = window.setTimeout(() => {
      if (Date.now() < userScrollUntilRef.current) return;
      const latestEl = lineRefs.current[activeIndex];
      if (!containerRef.current || !latestEl) return;
      const latestTop = getTargetTop();
      if (Math.abs(latestTop - containerRef.current.scrollTop) > 2) {
        containerRef.current.scrollTop = latestTop;
      }
    }, 460);

    return () => window.clearTimeout(settleTimer);
  }, [activeIndex, centered, compact, containerHeight, topAnchorPx, lyrics?.videoId, lines.length, showFurigana]);

  useEffect(() => {
    return () => {
      clearWaveTransforms();
      if (manualScrollTimerRef.current !== null) {
        window.clearTimeout(manualScrollTimerRef.current);
      }
    };
  }, []);

  const markManualScroll = () => {
    userScrollUntilRef.current = Date.now() + 4000;
    setIsManualScrolling(true);

    // Smoothly settle any active wave offsets in 140ms so manual scrolling feels immediate
    if (lineWavesRef.current.size > 0) {
      const now = performance.now();
      lineWavesRef.current.forEach((state) => {
        state.fromY = state.currentY;
        state.startAt = now;
        state.duration = 140;
        state.easing = EASE_MANUAL_SETTLE;
      });
      startWaveLoop();
    }

    if (manualScrollTimerRef.current !== null) {
      window.clearTimeout(manualScrollTimerRef.current);
    }
    manualScrollTimerRef.current = window.setTimeout(() => {
      manualScrollTimerRef.current = null;
      setIsManualScrolling(false);
    }, 4000);
  };

  if (loading) {
    if (compact) {
      return (
        <div
          onClick={onCompactClick}
          className="h-full flex items-center justify-center gap-2 text-white/65 cursor-pointer"
        >
          <Loader2 className="w-4 h-4 animate-spin text-white/70" />
          <p className="text-xs font-medium">正在匹配歌词...</p>
        </div>
      );
    }
    return (
      <div className="h-full flex flex-col items-center justify-center gap-3 text-white/75">
        <Loader2 className="w-8 h-8 animate-spin text-white/80" />
        <p className="text-base font-medium">正在匹配歌词...</p>
      </div>
    );
  }

  if (!lyrics || (!hasSynced && !hasPlain)) {
    if (compact) {
      return (
        <div
          onClick={onCompactClick}
          className="h-full flex flex-col items-center justify-center px-4 text-center cursor-pointer"
        >
          <p className="text-sm font-medium text-white/60">纯音乐 / 暂无歌词</p>
        </div>
      );
    }
    return (
      <div className="h-full flex flex-col items-center justify-center gap-5 px-6 text-center">
        {centered && fallbackCover ? (
          <div className="w-52 h-52 sm:w-60 sm:h-60 rounded-2xl overflow-hidden shadow-[0_24px_60px_rgba(0,0,0,0.35)]">
            <img
              src={fallbackCover}
              alt={fallbackTitle || ''}
              className="w-full h-full object-cover"
            />
          </div>
        ) : (
          <Music2 className="w-12 h-12 text-white/35" />
        )}
        <div className="space-y-1">
          <p className="text-xl font-semibold text-white/85">纯音乐 / 暂无歌词</p>
          <p className="text-sm text-white/50">静享此刻旋律</p>
        </div>
      </div>
    );
  }

  const topPadPx = compact
    ? 0
    : typeof topAnchorPx === 'number' && Number.isFinite(topAnchorPx)
      ? Math.max(0, topAnchorPx)
      : containerHeight > 0
        ? Math.max(32, Math.round(containerHeight * FULLSCREEN_TOP_ANCHOR_RATIO))
        : 72;
  const bottomPadPx = compact
    ? containerHeight > 0
      ? Math.max(64, containerHeight)
      : 96
    : containerHeight > 0
      ? Math.max(160, Math.round(containerHeight * 0.8))
      : 320;

  // Dynamic top fade mask: hugs just above the active lyric so past lines fade out early
  // while keeping the active line 100% crisp; widens temporarily during manual scrollback.
  const solidStartPx = Math.max(12, topPadPx - 4);
  const clearEndPx = Math.max(0, Math.round(solidStartPx * 0.42));
  const syncedMaskImage = compact
    ? 'linear-gradient(to bottom, #000 0%, #000 72%, transparent 100%)'
    : isManualScrolling
      ? 'linear-gradient(to bottom, transparent 0%, #000 7%, #000 82%, transparent 100%)'
      : `linear-gradient(to bottom, transparent 0px, transparent ${clearEndPx}px, #000 ${solidStartPx}px, #000 82%, transparent 100%)`;

  return (
    <div className="relative h-full min-h-0 flex flex-col overflow-hidden">
      {hasSynced ? (
        <div
          ref={containerRef}
          onWheel={compact ? undefined : markManualScroll}
          onTouchStart={compact ? undefined : markManualScroll}
          onClick={compact ? onCompactClick : undefined}
          style={{
            paddingTop: topPadPx,
            paddingBottom: bottomPadPx,
            WebkitMaskImage: syncedMaskImage,
            maskImage: syncedMaskImage,
          }}
          className={`flex-1 min-h-0 overflow-y-auto overflow-x-hidden no-scrollbar relative ${
            compact
              ? 'px-3 space-y-2 cursor-pointer'
              : centered
                ? 'px-6 sm:px-14 lg:px-24 space-y-4 md:space-y-4.5'
                : 'px-2 sm:px-4 space-y-3.5 md:space-y-4'
          }`}
        >
          {lines.map((line, i) => {
            const isActive = i === activeIndex;
            const isPast = activeIndex >= 0 && i < activeIndex;
            const distance = activeIndex >= 0 ? Math.abs(i - activeIndex) : 99;
            const inactiveOpacity = isPast
              ? distance === 1
                ? 'text-white/30'
                : distance === 2
                  ? 'text-white/16'
                  : 'text-white/10'
              : distance === 1
                ? 'text-white/55'
                : distance === 2
                  ? 'text-white/38'
                  : distance === 3
                    ? 'text-white/26'
                    : 'text-white/18';

            // Progressive depth-of-field blur: subtle recession so inactive lines stay legible
            const blurClass =
              compact || isActive || isManualScrolling || activeIndex < 0
                ? 'blur-none'
                : isPast
                  ? distance === 1
                    ? 'blur-[1.2px] hover:blur-none'
                    : distance === 2
                      ? 'blur-[2px] hover:blur-none'
                      : 'blur-[2.8px] hover:blur-none'
                  : distance === 1
                    ? 'blur-[0.25px] hover:blur-none'
                    : distance === 2
                      ? 'blur-[0.6px] hover:blur-none'
                      : distance === 3
                        ? 'blur-[1px] hover:blur-none'
                        : 'blur-[1.5px] hover:blur-none';

            return (
              <button
                key={`${line.timeMs}-${i}`}
                ref={(node) => {
                  lineRefs.current[i] = node;
                }}
                type="button"
                onClick={(e) => {
                  if (compact && onCompactClick) {
                    e.stopPropagation();
                    onCompactClick();
                    return;
                  }
                  userScrollUntilRef.current = 0;
                  setIsManualScrolling(false);
                  onSeek(Math.max(0, (line.timeMs - safeLyricsOffsetMs) / 1000));
                }}
                className={`block w-full rounded-2xl transition-[filter,opacity,color] duration-400 ease-out cursor-pointer ${
                  compact ? 'px-2 py-0.5' : 'px-3 py-1'
                } ${blurClass} ${
                  centered ? 'text-center' : 'text-left'
                } ${isActive ? '' : 'hover:text-white/85'}`}
              >
                <div
                  className={`lyric-line-inner ${
                    centered ? 'origin-center' : 'origin-left'
                  } ${isActive ? 'scale-100' : 'scale-[0.95]'}`}
                >
                  <p
                    className={`font-bold tracking-tight transition-colors duration-300 ${
                      showFurigana ? 'leading-[1.82]' : 'leading-snug'
                    } ${
                      compact
                        ? 'text-[15.5px]'
                        : centered
                          ? 'text-[25px] sm:text-[30px] lg:text-[35px]'
                          : 'text-[21px] sm:text-[24px] lg:text-[28px]'
                    } ${
                      isActive
                        ? 'text-white drop-shadow-[0_2px_12px_rgba(0,0,0,0.22)]'
                        : inactiveOpacity
                    }`}
                  >
                    {showFuriganaProp && line.segments && line.segments.length > 0
                      ? line.segments.map((seg, segIdx) =>
                          seg.ruby ? (
                            <ruby key={segIdx} className="lyric-ruby">
                              {seg.text}
                              <rt className="lyric-rt">{seg.ruby}</rt>
                            </ruby>
                          ) : (
                            <React.Fragment key={segIdx}>{seg.text}</React.Fragment>
                          ),
                        )
                      : line.text || '♪'}
                  </p>

                  {showTranslation && line.translation && (
                    <p
                      className={`font-semibold leading-snug transition-colors duration-300 ${
                        compact
                          ? 'mt-0.5 text-[12.5px]'
                          : centered
                            ? 'mt-1 text-[17px] sm:text-[19px] lg:text-[21px]'
                            : 'mt-1 text-[14.5px] sm:text-[16px] lg:text-[18px]'
                      } ${
                        isActive
                          ? 'text-white/90'
                          : inactiveOpacity
                      }`}
                    >
                      {line.translation}
                    </p>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      ) : (
        <div
          onClick={compact ? onCompactClick : undefined}
          className={`flex-1 overflow-y-auto no-scrollbar lyrics-fade-mask ${
            compact
              ? 'py-3 px-4 text-center cursor-pointer'
              : centered
                ? 'py-16 px-8 sm:px-20 text-center'
                : 'py-16 px-6 sm:px-10 text-left'
          }`}
        >
          <div
            className={`${
              compact
                ? 'text-sm leading-relaxed text-white/75 font-medium'
                : 'text-xl lg:text-2xl leading-[2.2] text-white/85 font-bold'
            } whitespace-pre-line`}
          >
            {lyrics.plainText}
          </div>
        </div>
      )}
    </div>
  );
}
