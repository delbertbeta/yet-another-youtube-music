import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ChevronRight,
  Heart,
  Loader2,
  RefreshCw,
  Settings,
} from 'lucide-react';
import type { CollectionItem, LibraryResponse } from '../../../shared/types';
import { getLibrary, preloadCollection } from '../lib/api';
import { usePlayer } from '../store/player';
import { CardShelf } from '../components/CardShelf';
import { TrackRow } from '../components/TrackRow';

interface LibraryPageProps {
  onOpenCollection: (collection: CollectionItem) => void;
  onOpenHistory: () => void;
  onOpenSettings: () => void;
}

export function LibraryPage({
  onOpenCollection,
  onOpenHistory,
  onOpenSettings,
}: LibraryPageProps) {
  const { currentTrack, isPlaying, playTrack, startRadio, toggleLike } =
    usePlayer();

  const [data, setData] = useState<LibraryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadLibrary = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getLibrary();
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载媒体库失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadLibrary();
  }, [loadLibrary]);

  // Gently preload Liked Music & top playlists in background so opening playlists feels instant
  useEffect(() => {
    if (!data) return;
    let cancelled = false;
    const idsToPreload: string[] = [];
    const seen = new Set<string>();
    const addId = (pid?: string) => {
      if (!pid || seen.has(pid)) return;
      seen.add(pid);
      idsToPreload.push(pid);
    };

    addId(data.likedPlaylistId || 'LM');
    for (const pl of (data.playlists || []).slice(0, 3)) {
      addId(pl.id);
    }

    const timer = window.setTimeout(() => {
      void (async () => {
        for (const pid of idsToPreload) {
          if (cancelled) break;
          await preloadCollection('playlist', pid);
          if (cancelled) break;
          await new Promise((r) => window.setTimeout(r, 250));
        }
      })();
    }, 500);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [data]);

  if (loading && !data) {
    return (
      <div className="h-full min-h-[320px] flex flex-col items-center justify-center gap-3 text-[var(--text-secondary)]">
        <Loader2 className="w-8 h-8 animate-spin text-[var(--accent-brand)]" />
        <p className="text-[15px] font-medium">正在加载内容...</p>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="h-full min-h-[320px] flex flex-col items-center justify-center gap-4 text-center">
        <AlertTriangle className="w-10 h-10 text-[var(--accent-danger-text)]" />
        <p className="text-base text-[var(--text-primary)]">{error}</p>
        <button
          type="button"
          onClick={() => void loadLibrary()}
          className="h-11 px-6 rounded-xl bg-[var(--accent-primary)] text-[var(--accent-primary-fg)] hover:opacity-90 active:scale-[0.97] font-semibold text-sm flex items-center gap-2 transition-all cursor-pointer"
        >
          <RefreshCw className="w-4 h-4" />
          重试
        </button>
      </div>
    );
  }

  const likedId = data?.likedPlaylistId || 'LM';
  const playlists = data?.playlists || [];
  const albums = data?.albums || [];
  const history = data?.history || [];

  const openLiked = () =>
    onOpenCollection({
      id: likedId,
      type: 'playlist',
      title: '我喜欢的音乐',
      subtitle: 'YouTube Music 自动同步',
      thumbnail: '',
    });

  // Unified "我的" page: Liked Music + Top 6 Recently Played (+ paginated detail) + All Playlists & Albums
  return (
    <div className="space-y-5 md:space-y-8 pb-2 md:pb-6">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-[20px] md:text-[22px] font-bold text-[var(--text-primary)] tracking-tight">
          我的音乐
        </h1>
        <div className="flex items-center gap-3.5">
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadLibrary()}
            className="text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-45"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`}
            />
            <span>同步</span>
          </button>
          <button
            type="button"
            onClick={onOpenSettings}
            className="text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Settings className="w-3.5 h-3.5" />
            <span>设置</span>
          </button>
        </div>
      </div>

      {/* Gradient Liked Music Banner */}
      <button
        type="button"
        onClick={openLiked}
        onMouseEnter={() => void preloadCollection('playlist', likedId)}
        onFocus={() => void preloadCollection('playlist', likedId)}
        className="group relative w-full h-[100px] md:h-[126px] rounded-2xl overflow-hidden px-4 md:px-6 flex items-center justify-between gap-4 md:gap-5 text-left active:scale-[0.99] transition-transform cursor-pointer"
        style={{ background: 'var(--hero-liked-bg)' }}
      >
        <div
          className="pointer-events-none absolute -right-4 -bottom-6 w-32 h-32 md:w-40 md:h-40 rounded-full bg-white/12 flex items-center justify-center"
          aria-hidden="true"
        >
          <Heart className="w-20 h-20 md:w-24 md:h-24 text-white/22" fill="currentColor" strokeWidth={0} />
        </div>

        <div className="relative z-10 flex items-center gap-3.5 md:gap-4 min-w-0">
          <div className="w-12 h-12 md:w-14 md:h-14 rounded-2xl bg-white/18 flex items-center justify-center shrink-0">
            <Heart className="w-6 h-6 md:w-7 md:h-7 text-white" fill="currentColor" strokeWidth={0} />
          </div>
          <div className="min-w-0">
            <h2 className="text-lg md:text-xl font-bold text-white truncate tracking-tight">
              我喜欢的音乐
            </h2>
            <p className="text-white/80 text-xs md:text-sm mt-0.5 truncate">
              {data?.authenticated
                ? '点击进入您点过红心的所有歌曲'
                : '绑定 Google 账号后自动同步红心歌单'}
            </p>
          </div>
        </div>
        <ChevronRight className="relative z-10 w-5 h-5 md:w-6 md:h-6 text-white/80 shrink-0 group-hover:translate-x-0.5 transition-transform" />
      </button>

      {/* Recently Played History (Top 6 preview + secondary paginated page) */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onOpenHistory}
            className="flex items-center gap-2 group cursor-pointer"
          >
            <div className="flex items-center gap-1">
              <h2 className="text-[18px] font-bold text-[var(--text-primary)] tracking-tight">
                最近播放
              </h2>
              <ChevronRight className="w-4.5 h-4.5 text-[var(--text-muted)] group-hover:translate-x-0.5 transition-transform" />
            </div>
            {(data?.cloudHistory?.length ?? 0) > 0 && (
              <span className="text-[11.5px] font-medium text-[var(--text-muted)]">
                已同步云端历史
              </span>
            )}
          </button>

          {history.length > 6 && (
            <button
              type="button"
              onClick={onOpenHistory}
              className="text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-0.5 transition-colors cursor-pointer"
            >
              <span>查看全部 ({history.length})</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {history.length === 0 ? (
          <div
            className="rounded-2xl bg-[var(--bg-surface)] p-8 text-center text-sm text-[var(--text-muted)]"
            style={{ boxShadow: 'var(--card-shadow)' }}
          >
            暂无播放记录，点击任意歌曲开始收听吧
          </div>
        ) : (
          <div className="@container">
            <div className="grid grid-cols-1 @[760px]:grid-cols-2 gap-x-4 gap-y-1">
              {history.slice(0, 6).map((track, idx) => (
                <TrackRow
                  key={`${track.videoId}-${idx}`}
                  track={track}
                  compact
                  isCurrent={track.videoId === currentTrack?.videoId}
                  isPlaying={isPlaying}
                  onPlay={(t) => playTrack(t, history, idx)}
                  onRadio={(t) => void startRadio(t)}
                  onToggleLike={(t) => void toggleLike(t)}
                />
              ))}
            </div>
          </div>
        )}
      </section>

      {/* All Synced Playlists & Albums */}
      {playlists.length > 0 && (
        <CardShelf
          title="我的歌单"
          subtitle={`共 ${playlists.length} 个`}
          items={playlists}
          onSelect={onOpenCollection}
        />
      )}

      {albums.length > 0 && (
        <CardShelf
          title="收藏的专辑"
          subtitle={`共 ${albums.length} 张`}
          items={albums}
          onSelect={onOpenCollection}
        />
      )}
    </div>
  );
}
