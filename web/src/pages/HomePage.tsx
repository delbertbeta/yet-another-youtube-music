import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronRight,
  Heart,
  Loader2,
  Music,
  Play,
  RefreshCw,
} from 'lucide-react';
import type {
  CollectionItem,
  MusicShelf,
  TrackItem,
} from '../../../shared/types';
import { getHistory, getHome, getNextQueue } from '../lib/api';
import { useInfiniteScroll } from '../lib/useInfiniteScroll';
import { usePlayer } from '../store/player';
import { CardShelf } from '../components/CardShelf';
import { TrackRow } from '../components/TrackRow';

interface HomePageProps {
  onOpenCollection: (collection: CollectionItem) => void;
}

export function HomePage({ onOpenCollection }: HomePageProps) {
  const {
    currentTrack,
    isPlaying,
    radioLoading,
    playTrack,
    startRadio,
    toggleLike,
  } = usePlayer();

  const [sections, setSections] = useState<MusicShelf[]>([]);
  const [continuation, setContinuation] = useState<string | undefined>();
  const [latestCloudTrack, setLatestCloudTrack] = useState<TrackItem | null>(null);
  const [fetchingRadioSeed, setFetchingRadioSeed] = useState(false);
  const [shelfTrackOverrides, setShelfTrackOverrides] = useState<Record<number, TrackItem[]>>({});
  const [shelfTrackPool, setShelfTrackPool] = useState<Record<number, TrackItem[]>>({});
  const [refreshingShelfIdx, setRefreshingShelfIdx] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadHome = useCallback(async () => {
    setLoading(true);
    setError(null);
    setShelfTrackOverrides({});
    setShelfTrackPool({});
    try {
      const [homeRes, historyRes] = await Promise.all([
        getHome(),
        getHistory().catch(() => null),
      ]);
      setSections(homeRes.sections || []);
      setContinuation(homeRes.continuation);
      if (historyRes) {
        setLatestCloudTrack(historyRes.cloudHistory[0] ?? historyRes.history[0] ?? null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载首页推荐失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHome();
  }, [loadHome]);

  const handleLoadMore = useCallback(async () => {
    if (!continuation || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await getHome(continuation);
      setSections((prev) => [...prev, ...(res.sections || [])]);
      setContinuation(res.continuation);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载更多内容失败');
      setContinuation(undefined);
    } finally {
      setLoadingMore(false);
    }
  }, [continuation, loadingMore]);

  const homeSentinelRef = useInfiniteScroll({
    enabled: Boolean(continuation) && !loading,
    loading: loadingMore,
    onLoadMore: handleLoadMore,
    resetKey: sections.length,
  });

  // Swap ONLY the tracks inside a specific track shelf ("精选单曲 / 快速选曲")
  const handleRefreshShelfTracks = useCallback(
    async (shelfIdx: number, currentDisplayed: TrackItem[], allOriginalTracks: TrackItem[]) => {
      if (refreshingShelfIdx !== null) return;
      const batchSize = Math.min(12, Math.max(6, currentDisplayed.length || 9));
      const shownIds = new Set(currentDisplayed.map((t) => t.videoId));

      // 1. Check if we already have buffered fresh tracks in this shelf's pool
      const existingPool = (shelfTrackPool[shelfIdx] ?? []).filter(
        (t) => t.videoId && !shownIds.has(t.videoId)
      );
      if (existingPool.length >= Math.min(6, batchSize)) {
        const nextBatch = existingPool.slice(0, batchSize);
        const remaining = existingPool.slice(batchSize);
        setShelfTrackOverrides((prev) => ({ ...prev, [shelfIdx]: nextBatch }));
        setShelfTrackPool((prev) => ({ ...prev, [shelfIdx]: remaining }));
        return;
      }

      // 2. Fetch fresh personalized tracks via YouTube Music Automix using a random seed from this shelf
      const seeds = [...currentDisplayed, ...allOriginalTracks].filter((t) => Boolean(t.videoId));
      const seed =
        seeds.length > 0
          ? seeds[Math.floor(Math.random() * seeds.length)]
          : latestCloudTrack || currentTrack;
      if (!seed) return;

      setRefreshingShelfIdx(shelfIdx);
      try {
        const res = await getNextQueue(seed.videoId);
        const candidates = [...existingPool, ...res.tracks];
        const fresh: TrackItem[] = [];
        const seen = new Set(shownIds);
        for (const t of candidates) {
          if (!t.videoId || seen.has(t.videoId)) continue;
          seen.add(t.videoId);
          fresh.push(t);
        }

        if (fresh.length > 0) {
          const nextBatch = fresh.slice(0, batchSize);
          const remaining = fresh.slice(batchSize);
          setShelfTrackOverrides((prev) => ({ ...prev, [shelfIdx]: nextBatch }));
          setShelfTrackPool((prev) => ({ ...prev, [shelfIdx]: remaining }));
        }
      } catch {
        // Keep current tracks untouched if network hiccups
      } finally {
        setRefreshingShelfIdx(null);
      }
    },
    [currentTrack, latestCloudTrack, refreshingShelfIdx, shelfTrackPool]
  );

  // Extract first available track list for Hero Cards ("私人漫游" & "每日推荐")
  const quickPickTracks = useMemo(() => {
    const collected: TrackItem[] = [];
    for (const shelf of sections) {
      for (const item of shelf.items) {
        if (item.kind === 'track') {
          collected.push(item.track);
        }
      }
      if (collected.length >= 12) break;
    }
    return collected;
  }, [sections]);

  const handleStartPersonalRadio = async () => {
    if (radioLoading || fetchingRadioSeed) return;
    setFetchingRadioSeed(true);
    try {
      // Refresh cloud playback history on click so songs just played on phone YM are picked up immediately
      const freshHistory = await getHistory({ offset: 0, limit: 10, refresh: true }).catch(() => null);
      const latestSeed =
        freshHistory?.cloudHistory[0] ??
        freshHistory?.history[0] ??
        latestCloudTrack ??
        currentTrack ??
        quickPickTracks[0];
      if (freshHistory) {
        setLatestCloudTrack(freshHistory.cloudHistory[0] ?? freshHistory.history[0] ?? null);
      }
      if (latestSeed) {
        await startRadio(latestSeed);
      }
    } finally {
      setFetchingRadioSeed(false);
    }
  };

  const handlePlayDailyHits = () => {
    if (quickPickTracks.length > 0) {
      playTrack(quickPickTracks[0], quickPickTracks, 0);
    }
  };

  const handleOpenLikedSongs = () => {
    onOpenCollection({
      id: 'LM',
      type: 'playlist',
      title: '我喜欢的音乐',
      subtitle: 'YouTube Music 自动同步',
      thumbnail: '',
    });
  };

  if (loading && sections.length === 0) {
    return (
      <div className="h-full min-h-[320px] flex flex-col items-center justify-center gap-3 text-[var(--text-secondary)]">
        <Loader2 className="w-8 h-8 animate-spin text-[var(--accent-brand)]" />
        <p className="text-[15px] font-medium">正在加载发现内容...</p>
      </div>
    );
  }

  if (error && sections.length === 0) {
    return (
      <div className="h-full min-h-[320px] flex flex-col items-center justify-center gap-4 text-center px-4">
        <AlertTriangle className="w-10 h-10 text-[var(--accent-danger-text)]" />
        <p className="text-base text-[var(--text-primary)] font-medium">{error}</p>
        <button
          type="button"
          onClick={() => void loadHome()}
          className="h-11 px-6 rounded-xl bg-[var(--accent-primary)] text-[var(--accent-primary-fg)] hover:opacity-90 active:scale-[0.97] font-semibold text-sm flex items-center gap-2 transition-all cursor-pointer"
        >
          <RefreshCw className="w-4 h-4" />
          重新加载
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-5 md:space-y-7 pb-2 md:pb-6">
      {/* Top 3 Signature Li Auto Gradient Hero Cards */}
      <section className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 sm:gap-4">
        {/* 1. 私人漫游 Radio Station */}
        <button
          type="button"
          disabled={
            radioLoading ||
            fetchingRadioSeed ||
            (!latestCloudTrack && !currentTrack && quickPickTracks.length === 0)
          }
          onClick={() => void handleStartPersonalRadio()}
          className="group relative h-[92px] sm:h-[126px] lg:h-[140px] rounded-2xl overflow-hidden text-left active:scale-[0.985] transition-transform cursor-pointer disabled:opacity-70"
          style={{
            background:
              'linear-gradient(128deg, #8898FF 0%, #6373F6 54%, #505CE8 100%)',
          }}
        >
          {/* Decorative Translucent Vinyl Disc + Play Triangle Motif */}
          <div
            className="pointer-events-none absolute -right-5 top-1/2 -translate-y-1/2 w-28 h-28 sm:w-36 sm:h-36 rounded-full bg-white/14 flex items-center justify-center transition-transform duration-500 group-hover:scale-105"
            aria-hidden="true"
          >
            <div className="w-20 h-20 sm:w-24 sm:h-24 rounded-full bg-white/14 flex items-center justify-center">
              <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-full bg-[#4a57e5]/75 flex items-center justify-center text-white shadow-inner">
                {radioLoading || fetchingRadioSeed ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : (
                  <Play className="w-5 h-5 fill-current ml-0.5" />
                )}
              </div>
            </div>
          </div>

          <div className="relative z-10 h-full p-4 sm:p-5 flex flex-col justify-end">
            <h2 className="text-[17px] sm:text-[19px] lg:text-[21px] font-bold text-white leading-tight tracking-tight whitespace-nowrap drop-shadow-[0_1px_6px_rgba(0,0,0,0.18)]">
              私人漫游
            </h2>
            <p className="text-[11.5px] font-medium text-white/85 mt-0.5 sm:mt-1 tracking-wide truncate drop-shadow-[0_1px_4px_rgba(0,0,0,0.16)]">
              {latestCloudTrack
                ? `续播漫游 · ${latestCloudTrack.title}`
                : 'Radio Station'}
            </p>
          </div>
        </button>

        {/* 2. 每日推荐 Today's Hits */}
        <button
          type="button"
          disabled={quickPickTracks.length === 0}
          onClick={handlePlayDailyHits}
          className="group relative h-[92px] sm:h-[126px] lg:h-[140px] rounded-2xl overflow-hidden text-left active:scale-[0.985] transition-transform cursor-pointer disabled:opacity-70"
          style={{
            background:
              'linear-gradient(128deg, #FFA27A 0%, #FF6B4A 56%, #F04642 100%)',
          }}
        >
          {/* Decorative Translucent Oversized Music Note Silhouette */}
          <div
            className="pointer-events-none absolute right-2 -top-3 text-white/20 transition-transform duration-500 group-hover:scale-105 group-hover:-rotate-3"
            aria-hidden="true"
          >
            <Music className="w-28 h-28 sm:w-36 sm:h-36" strokeWidth={1.6} />
          </div>

          <div className="relative z-10 h-full p-4 sm:p-5 flex flex-col justify-end">
            <h2 className="text-[17px] sm:text-[19px] lg:text-[21px] font-bold text-white leading-tight tracking-tight whitespace-nowrap drop-shadow-[0_1px_6px_rgba(0,0,0,0.18)]">
              每日推荐
            </h2>
            <p className="text-[11.5px] font-medium text-white/80 mt-0.5 sm:mt-1 tracking-wide truncate">
              Today&apos;s Hits
            </p>
          </div>
        </button>

        {/* 3. 我喜欢的音乐 Liked Songs */}
        <button
          type="button"
          onClick={handleOpenLikedSongs}
          className="group relative h-[92px] sm:h-[126px] lg:h-[140px] rounded-2xl overflow-hidden text-left active:scale-[0.985] transition-transform cursor-pointer"
          style={{
            background:
              'linear-gradient(128deg, #F6539A 0%, #DF266E 56%, #B81A63 100%)',
          }}
        >
          {/* Decorative Translucent Heart + Concentric Arcs */}
          <div
            className="pointer-events-none absolute -right-4 -bottom-5 w-28 h-28 sm:w-36 sm:h-36 rounded-full bg-white/12 flex items-center justify-center transition-transform duration-500 group-hover:scale-105"
            aria-hidden="true"
          >
            <Heart
              className="w-16 h-16 sm:w-20 sm:h-20 text-white/25"
              fill="currentColor"
              strokeWidth={0}
            />
          </div>

          <div className="relative z-10 h-full p-4 sm:p-5 flex flex-col justify-end">
            <h2 className="text-[17px] sm:text-[19px] lg:text-[21px] font-bold text-white leading-tight tracking-tight whitespace-nowrap drop-shadow-[0_1px_6px_rgba(0,0,0,0.18)]">
              我喜欢的音乐
            </h2>
            <p className="text-[11.5px] font-medium text-white/80 mt-0.5 sm:mt-1 tracking-wide truncate">
              Liked Songs
            </p>
          </div>
        </button>
      </section>

      {/* Dynamic YouTube Music Shelves: Borderless 6-Column Cover Grids & Clean Track Grids */}
      {sections.map((shelf, shelfIdx) => {
        const rawTracks = shelf.items
          .filter(
            (i): i is { kind: 'track'; track: TrackItem } => i.kind === 'track'
          )
          .map((i) => i.track);

        const displayedTracks = shelfTrackOverrides[shelfIdx] ?? rawTracks;
        const isRefreshingThisShelf = refreshingShelfIdx === shelfIdx;

        const collections = shelf.items
          .filter(
            (i): i is { kind: 'collection'; collection: CollectionItem } =>
              i.kind === 'collection'
          )
          .map((i) => i.collection);

        if (displayedTracks.length === 0 && collections.length === 0) return null;

        // Grid shelves containing collections (e.g. "再听一遍") preserve mixed card order so tracks play on tap
        const renderAsMixedCardGrid = shelf.layout === 'grid' && collections.length > 0;

        if (renderAsMixedCardGrid) {
          return (
            <div key={`${shelf.title}-${shelfIdx}`} className="space-y-5">
              <CardShelf
                title={shelf.title || '歌单推荐'}
                subtitle={shelf.subtitle}
                shelfItems={shelf.items}
                onSelect={onOpenCollection}
                onPlayTrack={(t, list, idx) => playTrack(t, list, idx)}
                currentTrackId={currentTrack?.videoId}
                isPlaying={isPlaying}
              />
            </div>
          );
        }

        return (
          <div key={`${shelf.title}-${shelfIdx}`} className="space-y-5">
            {collections.length > 0 && (
              <CardShelf
                title={shelf.title || '歌单推荐'}
                subtitle={shelf.subtitle}
                items={collections}
                onSelect={onOpenCollection}
              />
            )}

            {displayedTracks.length > 0 && (
              <section className="space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-1 min-w-0">
                    <h2 className="text-[16.5px] md:text-[18px] font-bold text-[var(--text-primary)] truncate tracking-tight">
                      {collections.length === 0
                        ? shelf.title || '快速选曲'
                        : '精选单曲'}
                    </h2>
                    <ChevronRight className="w-4 h-4 md:w-4.5 md:h-4.5 text-[var(--text-muted)] shrink-0" />
                  </div>
                  <button
                    type="button"
                    disabled={refreshingShelfIdx !== null}
                    onClick={() =>
                      void handleRefreshShelfTracks(shelfIdx, displayedTracks, rawTracks)
                    }
                    title="换一批单曲"
                    className="text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-45"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${isRefreshingThisShelf ? 'animate-spin' : ''}`}
                    />
                    <span>{isRefreshingThisShelf ? '换曲中...' : '换一批'}</span>
                  </button>
                </div>

                <div className="@container">
                  <div className="grid grid-cols-1 @[760px]:grid-cols-2 @[1180px]:grid-cols-3 gap-x-4 gap-y-1">
                    {displayedTracks.map((track, idx) => (
                      <TrackRow
                        key={`${track.videoId}-${idx}`}
                        track={track}
                        compact
                        isCurrent={track.videoId === currentTrack?.videoId}
                        isPlaying={isPlaying}
                        onPlay={(t) => playTrack(t, displayedTracks, idx)}
                        onRadio={(t) => void startRadio(t)}
                        onToggleLike={(t) => void toggleLike(t)}
                      />
                    ))}
                  </div>
                </div>
              </section>
            )}
          </div>
        );
      })}

      {continuation && (
        <div
          ref={homeSentinelRef}
          className="py-4 flex items-center justify-center text-xs text-[var(--text-muted)]"
        >
          {loadingMore ? (
            <span className="inline-flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>正在加载更多推荐...</span>
            </span>
          ) : (
            <span className="opacity-60">继续下滑自动加载</span>
          )}
        </div>
      )}
    </div>
  );
}
