import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Disc3,
  Heart,
  Loader2,
  Play,
  RefreshCw,
  Shuffle,
} from 'lucide-react';
import type { PlaylistDetailResponse } from '../../../shared/types';
import {
  getAlbum,
  getCachedCollection,
  getPlaylist,
  preloadLyrics,
  updateCachedCollection,
} from '../lib/api';
import { useInfiniteScroll } from '../lib/useInfiniteScroll';
import { usePlayer } from '../store/player';
import { TrackMetaLinks } from '../components/MetaLinks';
import { TrackRow } from '../components/TrackRow';

const RENDER_CHUNK_SIZE = 30;

interface PlaylistPageProps {
  id: string;
  type: 'playlist' | 'album';
  fallbackTitle?: string;
  onBack: () => void;
}

export function PlaylistPage({
  id,
  type,
  fallbackTitle,
  onBack,
}: PlaylistPageProps) {
  const { currentTrack, isPlaying, playTrack, startRadio, toggleLike } =
    usePlayer();

  const [detail, setDetail] = useState<PlaylistDetailResponse | null>(
    () => getCachedCollection(type, id) ?? null
  );
  const [visibleCount, setVisibleCount] = useState(RENDER_CHUNK_SIZE);
  const [loading, setLoading] = useState(() => !getCachedCollection(type, id));
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [coverError, setCoverError] = useState(false);
  const prefetchedContinuationForRef = useRef<string | null>(null);

  const loadDetail = useCallback(
    async (forceRefresh = false) => {
      const cached = !forceRefresh ? getCachedCollection(type, id) : undefined;
      if (cached) {
        setDetail(cached);
        setLoading(false);
        setError(null);
        setCoverError(false);
        setVisibleCount(RENDER_CHUNK_SIZE);
        return;
      }

      setLoading(true);
      setError(null);
      setCoverError(false);
      setVisibleCount(RENDER_CHUNK_SIZE);
      try {
        const res =
          type === 'album'
            ? await getAlbum(id, { forceRefresh })
            : await getPlaylist(id, undefined, { forceRefresh });
        setDetail(res);
      } catch (err) {
        setError(err instanceof Error ? err.message : '加载歌单详情失败');
      } finally {
        setLoading(false);
      }
    },
    [id, type]
  );

  useEffect(() => {
    prefetchedContinuationForRef.current = null;
    void loadDetail(false);
  }, [loadDetail]);

  // Gently preload the first 2 tracks' lyrics + next playlist page once playlist opens
  useEffect(() => {
    if (!detail || detail.tracks.length === 0) return;
    let cancelled = false;

    const lyricTimer = window.setTimeout(() => {
      const headTracks = detail.tracks.slice(0, 2);
      void (async () => {
        for (const t of headTracks) {
          if (cancelled) break;
          await preloadLyrics(t);
        }
      })();
    }, 650);

    // Preload 1 continuation page ahead for playlists so play-all / shuffle / scroll have more tracks ready
    let pageTimer: number | null = null;
    if (
      type === 'playlist' &&
      detail.continuation &&
      detail.tracks.length <= 40 &&
      prefetchedContinuationForRef.current !== `${id}:${detail.continuation}`
    ) {
      const cont = detail.continuation;
      prefetchedContinuationForRef.current = `${id}:${cont}`;
      pageTimer = window.setTimeout(() => {
        if (cancelled) return;
        getPlaylist(id, cont)
          .then((nextPage) => {
            if (cancelled) return;
            setDetail((prev) => {
              if (!prev || prev.continuation !== cont) return prev;
              const existingIds = new Set(prev.tracks.map((t) => t.videoId));
              const fresh = nextPage.tracks.filter(
                (t) => t.videoId && !existingIds.has(t.videoId)
              );
              const merged: PlaylistDetailResponse = {
                ...prev,
                tracks: [...prev.tracks, ...fresh],
                continuation: fresh.length > 0 ? nextPage.continuation : undefined,
              };
              updateCachedCollection('playlist', id, merged);
              return merged;
            });
          })
          .catch(() => {
            // Ignore background continuation prefetch errors
          });
      }, 450);
    }

    return () => {
      cancelled = true;
      window.clearTimeout(lyricTimer);
      if (pageTimer !== null) window.clearTimeout(pageTimer);
    };
  }, [detail, id, type]);

  const totalLoaded = detail?.tracks.length ?? 0;
  const hasMoreLocal = visibleCount < totalLoaded;
  const hasMoreRemote = Boolean(type === 'playlist' && detail?.continuation);
  const hasMore = hasMoreLocal || hasMoreRemote;

  const handleLoadMore = useCallback(async () => {
    if (!detail || loadingMore) return;

    // 1. Reveal next local chunk first for instant smooth scrolling
    if (visibleCount < detail.tracks.length) {
      setVisibleCount((c) => Math.min(detail.tracks.length, c + RENDER_CHUNK_SIZE));
      return;
    }

    // 2. Fetch next remote continuation page from YouTube Music
    if (type !== 'playlist' || !detail.continuation) return;
    setLoadingMore(true);
    try {
      const nextPage = await getPlaylist(id, detail.continuation);
      setDetail((prev) => {
        if (!prev) return prev;
        const existingIds = new Set(prev.tracks.map((t) => t.videoId));
        const fresh = nextPage.tracks.filter(
          (t) => t.videoId && !existingIds.has(t.videoId)
        );
        const mergedTracks = [...prev.tracks, ...fresh];
        const merged: PlaylistDetailResponse = {
          ...prev,
          tracks: mergedTracks,
          continuation: fresh.length > 0 ? nextPage.continuation : undefined,
        };
        updateCachedCollection('playlist', id, merged);
        return merged;
      });
      setVisibleCount((c) => c + RENDER_CHUNK_SIZE);
    } catch {
      // Stop auto-retrying endlessly on broken continuation
      setDetail((prev) => (prev ? { ...prev, continuation: undefined } : prev));
    } finally {
      setLoadingMore(false);
    }
  }, [detail, id, loadingMore, type, visibleCount]);

  const sentinelRef = useInfiniteScroll({
    enabled: Boolean(detail) && hasMore && !loading,
    loading: loadingMore,
    onLoadMore: handleLoadMore,
    resetKey: `${visibleCount}-${totalLoaded}`,
  });

  const handlePlayAll = () => {
    if (!detail || detail.tracks.length === 0) return;
    playTrack(detail.tracks[0], detail.tracks, 0);
  };

  const handleShufflePlay = () => {
    if (!detail || detail.tracks.length === 0) return;
    const shuffled = [...detail.tracks];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = shuffled[i];
      shuffled[i] = shuffled[j];
      shuffled[j] = tmp;
    }
    playTrack(shuffled[0], shuffled, 0);
  };

  const isLikedPlaylist = id === 'LM';

  return (
    <div className="space-y-4 md:space-y-6 pb-2 md:pb-6">
      {/* Clean Borderless Top Back Row */}
      <div className="flex items-center justify-between gap-4">
        <button
          type="button"
          onClick={onBack}
          className="h-9 md:h-10 px-2.5 md:px-3 -ml-2.5 md:-ml-3 rounded-xl hover:bg-[var(--bg-surface-soft)] active:scale-95 text-[var(--text-primary)] font-medium text-[15px] flex items-center gap-1.5 transition-all cursor-pointer"
        >
          <ArrowLeft className="w-5 h-5" />
          <span>返回</span>
        </button>

        <button
          type="button"
          disabled={loading}
          onClick={() => void loadDetail(true)}
          className="text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-45"
        >
          <RefreshCw
            className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`}
          />
          <span>刷新</span>
        </button>
      </div>

      {loading && !detail ? (
        <div className="min-h-[300px] flex flex-col items-center justify-center gap-3 text-[var(--text-secondary)]">
          <Loader2 className="w-8 h-8 animate-spin text-[var(--accent-brand)]" />
          <p className="text-[15px] font-medium">
            正在加载「{fallbackTitle || '曲目列表'}」...
          </p>
        </div>
      ) : error && !detail ? (
        <div className="min-h-[300px] flex flex-col items-center justify-center gap-4 text-center">
          <AlertTriangle className="w-10 h-10 text-[var(--accent-danger-text)]" />
          <p className="text-base text-[var(--text-primary)]">{error}</p>
          <button
            type="button"
            onClick={() => void loadDetail(true)}
            className="h-11 px-6 rounded-xl bg-[var(--accent-primary)] text-[var(--accent-primary-fg)] hover:opacity-90 font-semibold text-sm cursor-pointer"
          >
            重试
          </button>
        </div>
      ) : detail ? (
        <>
          {/* Clean Borderless Collection Header */}
          <div className="flex flex-col sm:flex-row items-center sm:items-end gap-4 sm:gap-6 pb-1 md:pb-2">
            <div className="w-32 h-32 sm:w-36 sm:h-36 md:w-44 md:h-44 rounded-2xl overflow-hidden bg-[var(--bg-surface-elevated)] shrink-0 flex items-center justify-center shadow-[0_12px_30px_rgba(0,0,0,0.12)]">
              {detail.thumbnail && !coverError ? (
                <img
                  src={detail.thumbnail}
                  alt={detail.title}
                  onError={() => setCoverError(true)}
                  className="w-full h-full object-cover"
                />
              ) : isLikedPlaylist ? (
                <div
                  className="w-full h-full flex items-center justify-center"
                  style={{ background: 'var(--hero-liked-bg)' }}
                >
                  <Heart
                    className="w-16 h-16 text-white"
                    fill="currentColor"
                    strokeWidth={0}
                  />
                </div>
              ) : (
                <Disc3 className="w-16 h-16 text-[var(--text-muted)] opacity-45" />
              )}
            </div>

            <div className="min-w-0 flex-1 text-center sm:text-left space-y-3">
              <div>
                <p className="text-xs font-semibold text-[var(--text-muted)] tracking-wider uppercase mb-1">
                  {detail.type === 'album' ? '专辑' : '歌单'}
                </p>
                <h1 className="text-2xl md:text-[28px] font-bold text-[var(--text-primary)] leading-tight tracking-tight">
                  {detail.title || fallbackTitle || '未命名歌单'}
                </h1>
                {detail.artists && detail.artists.length > 0 && (
                  <p className="text-[var(--text-primary)] text-sm md:text-[15px] font-medium mt-1.5">
                    <TrackMetaLinks
                      artists={detail.artists}
                      showAlbum={false}
                      variant="row"
                    />
                  </p>
                )}
                {detail.subtitle && (
                  <p className="text-[var(--text-secondary)] text-sm md:text-[15px] mt-1">
                    {detail.subtitle}
                  </p>
                )}
                <p className="text-[var(--text-muted)] text-xs mt-1">
                  {detail.trackCountText || `共 ${detail.tracks.length} 首歌曲`}
                </p>
              </div>

              {/* Clean Borderless Pill Action Buttons */}
              <div className="flex flex-wrap items-center justify-center sm:justify-start gap-3 pt-1">
                <button
                  type="button"
                  disabled={detail.tracks.length === 0}
                  onClick={handlePlayAll}
                  className="h-11 px-6 rounded-full bg-[var(--accent-primary)] text-[var(--accent-primary-fg)] hover:opacity-90 active:scale-[0.97] font-semibold text-sm flex items-center gap-2 transition-all cursor-pointer disabled:opacity-40"
                >
                  <Play className="w-4 h-4 fill-current" />
                  <span>播放全部</span>
                </button>

                <button
                  type="button"
                  disabled={detail.tracks.length === 0}
                  onClick={handleShufflePlay}
                  className="h-11 px-6 rounded-full bg-[var(--bg-nav-active)] hover:opacity-90 active:scale-[0.97] text-[var(--text-primary)] font-semibold text-sm flex items-center gap-2 transition-all cursor-pointer disabled:opacity-40"
                  style={{ boxShadow: 'var(--nav-active-shadow)' }}
                >
                  <Shuffle className="w-4 h-4" />
                  <span>随机播放</span>
                </button>
              </div>
            </div>
          </div>

          {/* Borderless Track List */}
          {detail.tracks.length === 0 ? (
            <div
              className="rounded-2xl bg-[var(--bg-surface)] p-10 text-center text-[var(--text-muted)] text-base"
              style={{ boxShadow: 'var(--card-shadow)' }}
            >
              该列表暂无可播放曲目
            </div>
          ) : (
            <>
              <div className="space-y-1">
                {detail.tracks.slice(0, visibleCount).map((track, idx) => (
                  <TrackRow
                    key={`${track.videoId}-${idx}`}
                    track={track}
                    index={idx}
                    isCurrent={track.videoId === currentTrack?.videoId}
                    isPlaying={isPlaying}
                    onPlay={(t) => playTrack(t, detail.tracks, idx)}
                    onRadio={(t) => void startRadio(t)}
                    onToggleLike={(t) => void toggleLike(t)}
                  />
                ))}
              </div>

              <div
                ref={sentinelRef}
                className="py-5 flex items-center justify-center text-xs text-[var(--text-muted)]"
              >
                {loadingMore ? (
                  <span className="inline-flex items-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>正在加载更多歌曲...</span>
                  </span>
                ) : hasMore ? (
                  <span className="opacity-60">继续下滑自动加载</span>
                ) : (
                  <span>已显示全部 {detail.tracks.length} 首歌曲</span>
                )}
              </div>
            </>
          )}
        </>
      ) : null}
    </div>
  );
}
