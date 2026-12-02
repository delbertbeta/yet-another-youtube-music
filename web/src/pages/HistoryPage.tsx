import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Loader2,
  Play,
  RefreshCw,
} from 'lucide-react';
import type { TrackItem } from '../../../shared/types';
import { getHistory } from '../lib/api';
import { useInfiniteScroll } from '../lib/useInfiniteScroll';
import { usePlayer } from '../store/player';
import { TrackRow } from '../components/TrackRow';

const PAGE_SIZE = 20;

interface HistoryPageProps {
  onBack: () => void;
}

export function HistoryPage({ onBack }: HistoryPageProps) {
  const { currentTrack, isPlaying, playTrack, startRadio, toggleLike } =
    usePlayer();

  const [tracks, setTracks] = useState<TrackItem[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [hasCloud, setHasCloud] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadFirstPage = useCallback(async (forceRefresh = false) => {
    setLoading(true);
    setError(null);
    try {
      const res = await getHistory({
        offset: 0,
        limit: PAGE_SIZE,
        refresh: forceRefresh,
      });
      setTracks(res.history);
      setTotal(res.total);
      setHasMore(res.hasMore);
      setHasCloud((res.cloudHistory?.length ?? 0) > 0);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载最近播放失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadFirstPage(false);
  }, [loadFirstPage]);

  const handleLoadMore = useCallback(async () => {
    if (!hasMore || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await getHistory({
        offset: tracks.length,
        limit: PAGE_SIZE,
      });
      setTracks((prev) => {
        const seen = new Set(prev.map((t) => t.videoId));
        const nextItems = res.history.filter((t) => !seen.has(t.videoId));
        return [...prev, ...nextItems];
      });
      setTotal(res.total);
      setHasMore(res.hasMore && res.history.length > 0);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载更多失败');
      setHasMore(false);
    } finally {
      setLoadingMore(false);
    }
  }, [hasMore, loadingMore, tracks.length]);

  const sentinelRef = useInfiniteScroll({
    enabled: hasMore && !loading,
    loading: loadingMore,
    onLoadMore: handleLoadMore,
    resetKey: tracks.length,
  });

  const handlePlayAll = () => {
    if (tracks.length > 0) {
      playTrack(tracks[0], tracks, 0);
    }
  };

  return (
    <div className="space-y-4 md:space-y-6 pb-2 md:pb-6">
      {/* Top Back & Refresh Row */}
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
          onClick={() => void loadFirstPage(true)}
          className="text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-45"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>同步刷新</span>
        </button>
      </div>

      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl md:text-[26px] font-bold text-[var(--text-primary)] tracking-tight">
            最近播放
          </h1>
          <p className="text-xs sm:text-sm text-[var(--text-secondary)] mt-1">
            {total > 0
              ? `共 ${total} 首${hasCloud ? ' · 已同步 YouTube Music 云端播放记录' : ' · 本地播放记录'}`
              : '车机与多端播放记录'}
          </p>
        </div>

        {tracks.length > 0 && (
          <button
            type="button"
            onClick={handlePlayAll}
            className="h-11 px-6 rounded-full bg-[var(--accent-primary)] text-[var(--accent-primary-fg)] hover:opacity-90 active:scale-[0.97] font-semibold text-sm flex items-center gap-2 transition-all cursor-pointer"
          >
            <Play className="w-4 h-4 fill-current" />
            <span>播放全部</span>
          </button>
        )}
      </div>

      {/* Content */}
      {loading && tracks.length === 0 ? (
        <div className="min-h-[280px] flex flex-col items-center justify-center gap-3 text-[var(--text-secondary)]">
          <Loader2 className="w-8 h-8 animate-spin text-[var(--accent-brand)]" />
          <p className="text-[15px] font-medium">正在同步最近播放...</p>
        </div>
      ) : error && tracks.length === 0 ? (
        <div className="min-h-[280px] flex flex-col items-center justify-center gap-4 text-center">
          <AlertTriangle className="w-10 h-10 text-[var(--accent-danger-text)]" />
          <p className="text-base text-[var(--text-primary)]">{error}</p>
          <button
            type="button"
            onClick={() => void loadFirstPage(true)}
            className="h-11 px-6 rounded-xl bg-[var(--accent-primary)] text-[var(--accent-primary-fg)] hover:opacity-90 font-semibold text-sm cursor-pointer"
          >
            重试
          </button>
        </div>
      ) : tracks.length === 0 ? (
        <div
          className="rounded-2xl bg-[var(--bg-surface)] p-10 text-center text-sm text-[var(--text-muted)]"
          style={{ boxShadow: 'var(--card-shadow)' }}
        >
          暂无播放记录，去首页听一首歌吧
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-x-4 gap-y-1">
            {tracks.map((track, idx) => (
              <TrackRow
                key={`${track.videoId}-${idx}`}
                track={track}
                index={idx}
                isCurrent={track.videoId === currentTrack?.videoId}
                isPlaying={isPlaying}
                onPlay={(t) => playTrack(t, tracks, idx)}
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
                <span>正在加载更多...</span>
              </span>
            ) : hasMore ? (
              <span className="opacity-60">继续下滑自动加载</span>
            ) : (
              <span>已显示全部 {tracks.length} 首最近播放</span>
            )}
          </div>
        </>
      )}
    </div>
  );
}
