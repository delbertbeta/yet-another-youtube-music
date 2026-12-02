import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ChevronRight,
  Loader2,
  Play,
  Radio,
  RefreshCw,
  User,
} from 'lucide-react';
import type { ArtistDetailResponse, CollectionItem } from '../../../shared/types';
import { getArtist } from '../lib/api';
import { usePlayer } from '../store/player';
import { CardShelf } from '../components/CardShelf';
import { TrackRow } from '../components/TrackRow';

interface ArtistPageProps {
  id: string;
  fallbackName?: string;
  onBack: () => void;
  onOpenCollection: (col: CollectionItem) => void;
}

export function ArtistPage({
  id,
  fallbackName,
  onBack,
  onOpenCollection,
}: ArtistPageProps) {
  const { currentTrack, isPlaying, playTrack, startRadio, toggleLike } =
    usePlayer();

  const [detail, setDetail] = useState<ArtistDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [imgError, setImgError] = useState(false);
  const [bioExpanded, setBioExpanded] = useState(false);

  const loadArtist = useCallback(async () => {
    setLoading(true);
    setError(null);
    setImgError(false);
    setBioExpanded(false);
    try {
      const res = await getArtist(id);
      setDetail(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载歌手主页失败');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void loadArtist();
  }, [loadArtist]);

  const handlePlayTopSongs = () => {
    if (!detail || detail.topSongs.length === 0) return;
    playTrack(detail.topSongs[0], detail.topSongs, 0);
  };

  const handleStartArtistRadio = () => {
    if (!detail) return;
    const seed = detail.topSongs[0];
    if (seed) {
      void startRadio(seed);
    }
  };

  return (
    <div className="space-y-5 md:space-y-7 pb-2 md:pb-6">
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
          onClick={() => void loadArtist()}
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
            正在加载歌手「{fallbackName || '主页'}」...
          </p>
        </div>
      ) : error && !detail ? (
        <div className="min-h-[300px] flex flex-col items-center justify-center gap-4 text-center">
          <AlertTriangle className="w-10 h-10 text-[var(--accent-danger-text)]" />
          <p className="text-base text-[var(--text-primary)]">{error}</p>
          <button
            type="button"
            onClick={() => void loadArtist()}
            className="h-11 px-6 rounded-xl bg-[var(--accent-primary)] text-[var(--accent-primary-fg)] hover:opacity-90 font-semibold text-sm cursor-pointer"
          >
            重试
          </button>
        </div>
      ) : detail ? (
        <>
          {/* Artist Hero Header */}
          <div className="flex flex-col sm:flex-row items-center sm:items-end gap-4 sm:gap-6 pb-1 md:pb-2">
            <div className="w-28 h-28 sm:w-36 sm:h-36 md:w-44 md:h-44 rounded-full overflow-hidden bg-[var(--bg-surface-elevated)] shrink-0 flex items-center justify-center shadow-[0_12px_30px_rgba(0,0,0,0.14)]">
              {detail.thumbnail && !imgError ? (
                <img
                  src={detail.thumbnail}
                  alt={detail.name}
                  onError={() => setImgError(true)}
                  className="w-full h-full object-cover"
                />
              ) : (
                <User className="w-16 h-16 text-[var(--text-muted)] opacity-45" />
              )}
            </div>

            <div className="min-w-0 flex-1 text-center sm:text-left space-y-3">
              <div>
                <p className="text-xs font-semibold text-[var(--text-muted)] tracking-wider uppercase mb-1">
                  歌手
                </p>
                <h1 className="text-2xl md:text-[30px] font-bold text-[var(--text-primary)] leading-tight tracking-tight">
                  {detail.name || fallbackName || '未知歌手'}
                </h1>
                {detail.subtitle && (
                  <p className="text-[var(--text-secondary)] text-sm mt-1">
                    {detail.subtitle}
                  </p>
                )}
                {detail.description && (
                  <button
                    type="button"
                    onClick={() => setBioExpanded((v) => !v)}
                    className={`mt-2 text-xs sm:text-[13px] text-[var(--text-secondary)] leading-relaxed text-left hover:text-[var(--text-primary)] transition-colors cursor-pointer ${
                      bioExpanded ? '' : 'line-clamp-2'
                    }`}
                    title="点击展开或收起简介"
                  >
                    {detail.description}
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-center sm:justify-start gap-3 pt-1">
                <button
                  type="button"
                  disabled={detail.topSongs.length === 0}
                  onClick={handlePlayTopSongs}
                  className="h-11 px-6 rounded-full bg-[var(--accent-primary)] text-[var(--accent-primary-fg)] hover:opacity-90 active:scale-[0.97] font-semibold text-sm flex items-center gap-2 transition-all cursor-pointer disabled:opacity-40"
                >
                  <Play className="w-4 h-4 fill-current" />
                  <span>播放热门歌曲</span>
                </button>

                <button
                  type="button"
                  disabled={detail.topSongs.length === 0}
                  onClick={handleStartArtistRadio}
                  className="h-11 px-6 rounded-full bg-[var(--bg-nav-active)] hover:opacity-90 active:scale-[0.97] text-[var(--text-primary)] font-semibold text-sm flex items-center gap-2 transition-all cursor-pointer disabled:opacity-40"
                  style={{ boxShadow: 'var(--nav-active-shadow)' }}
                >
                  <Radio className="w-4 h-4" />
                  <span>歌手电台</span>
                </button>
              </div>
            </div>
          </div>

          {/* Top Songs */}
          {detail.topSongs.length > 0 && (
            <section className="space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-1 min-w-0">
                  <h2 className="text-[18px] font-bold text-[var(--text-primary)] tracking-tight">
                    热门歌曲
                  </h2>
                  <ChevronRight className="w-4.5 h-4.5 text-[var(--text-muted)] shrink-0" />
                </div>

                {detail.topSongsPlaylistId && (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenCollection({
                        id: detail.topSongsPlaylistId!,
                        type: 'playlist',
                        title: `${detail.name} 的全部热门歌曲`,
                        thumbnail: detail.thumbnail,
                      })
                    }
                    className="text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-0.5 transition-colors cursor-pointer"
                  >
                    <span>查看全部</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="space-y-1">
                {detail.topSongs.map((track, idx) => (
                  <TrackRow
                    key={`${track.videoId}-${idx}`}
                    track={track}
                    index={idx}
                    isCurrent={track.videoId === currentTrack?.videoId}
                    isPlaying={isPlaying}
                    onPlay={(t) => playTrack(t, detail.topSongs, idx)}
                    onRadio={(t) => void startRadio(t)}
                    onToggleLike={(t) => void toggleLike(t)}
                  />
                ))}
              </div>
            </section>
          )}

          {/* Albums */}
          {detail.albums.length > 0 && (
            <CardShelf
              title="专辑"
              subtitle={`共 ${detail.albums.length} 张`}
              items={detail.albums}
              onSelect={onOpenCollection}
            />
          )}

          {/* Singles & EPs */}
          {detail.singles.length > 0 && (
            <CardShelf
              title="单曲与 EP"
              subtitle={`共 ${detail.singles.length} 张`}
              items={detail.singles}
              onSelect={onOpenCollection}
            />
          )}

          {/* Artist Playlists */}
          {detail.playlists.length > 0 && (
            <CardShelf
              title="精选歌单"
              items={detail.playlists}
              onSelect={onOpenCollection}
            />
          )}

          {/* Related Artists */}
          {detail.relatedArtists.length > 0 && (
            <CardShelf
              title="粉丝可能还会喜欢"
              items={detail.relatedArtists}
              onSelect={onOpenCollection}
            />
          )}
        </>
      ) : null}
    </div>
  );
}
