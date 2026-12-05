import React, { useEffect, useState } from 'react';
import { ChevronRight, Disc3, Headphones, Play, User } from 'lucide-react';
import type { CollectionItem, ShelfItem, TrackItem } from '../../../shared/types';
import { preloadCollection } from '../lib/api';

interface CardShelfProps {
  title: string;
  subtitle?: string;
  items?: CollectionItem[];
  shelfItems?: ShelfItem[];
  onSelect: (collection: CollectionItem) => void;
  onPlayTrack?: (track: TrackItem, allTracks: TrackItem[], trackIndex: number) => void;
  currentTrackId?: string;
  isPlaying?: boolean;
}

function CoverTile({
  item,
  onSelect,
}: {
  item: CollectionItem;
  onSelect: (c: CollectionItem) => void;
}) {
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [item.thumbnail]);

  const isArtist = item.type === 'artist';

  const handlePrefetch = () => {
    if (item.type === 'playlist' || item.type === 'album') {
      void preloadCollection(item.type, item.id);
    }
  };

  return (
    <button
      type="button"
      onClick={() => onSelect(item)}
      onMouseEnter={handlePrefetch}
      onFocus={handlePrefetch}
      className={`group flex flex-col cursor-pointer active:scale-[0.98] transition-transform ${
        isArtist ? 'text-center items-center' : 'text-left'
      }`}
    >
      <div
        className={`relative w-full aspect-square overflow-hidden bg-[var(--bg-surface-elevated)] flex items-center justify-center shadow-[0_3px_12px_rgba(0,0,0,0.06)] ${
          isArtist ? 'rounded-full' : 'rounded-xl'
        }`}
      >
        {item.thumbnail && !imgError ? (
          <img
            src={item.thumbnail}
            alt={item.title}
            loading="lazy"
            onError={() => setImgError(true)}
            className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
          />
        ) : isArtist ? (
          <User className="w-10 h-10 text-[var(--text-muted)] opacity-45" />
        ) : (
          <Disc3 className="w-10 h-10 text-[var(--text-muted)] opacity-45" />
        )}

        {/* Subtle bottom-right badge matching ref_17 / ref_18 */}
        {!isArtist && item.trackCountText && (
          <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded-md bg-black/45 backdrop-blur-sm text-[10.5px] font-medium text-white inline-flex items-center gap-1 max-w-[85%] truncate">
            <Headphones className="w-2.5 h-2.5 shrink-0 opacity-90" />
            <span className="truncate">{item.trackCountText}</span>
          </span>
        )}

        {/* Subtle hover play overlay — never blocks artwork at rest */}
        <div className="absolute inset-0 bg-black/0 group-hover:bg-black/18 transition-colors flex items-center justify-center">
          {!isArtist && (
            <span className="w-10 h-10 rounded-full bg-white/90 text-[#14171f] flex items-center justify-center shadow-md opacity-0 group-hover:opacity-100 scale-90 group-hover:scale-100 transition-all">
              <Play className="w-4.5 h-4.5 fill-current ml-0.5" />
            </span>
          )}
        </div>
      </div>

      <p className="mt-1.5 md:mt-2 w-full text-[12.5px] md:text-[13.5px] leading-[1.35] font-medium text-[var(--text-primary)] line-clamp-2">
        {item.title}
      </p>
      {item.subtitle && (
        <p className="mt-0.5 w-full text-[11px] md:text-[11.5px] text-[var(--text-secondary)] truncate">
          {item.subtitle}
        </p>
      )}
    </button>
  );
}

function TrackTile({
  track,
  isCurrent,
  isPlaying,
  onPlay,
}: {
  track: TrackItem;
  isCurrent: boolean;
  isPlaying: boolean;
  onPlay: () => void;
}) {
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [track.thumbnail]);

  const artistText = track.artists.map((a) => a.name).join(' / ');

  return (
    <button
      type="button"
      onClick={onPlay}
      className="group flex flex-col text-left cursor-pointer active:scale-[0.98] transition-transform"
    >
      <div className="relative w-full aspect-square rounded-xl overflow-hidden bg-[var(--bg-surface-elevated)] flex items-center justify-center shadow-[0_3px_12px_rgba(0,0,0,0.06)]">
        {track.thumbnail && !imgError ? (
          <img
            src={track.thumbnail}
            alt={track.title}
            loading="lazy"
            onError={() => setImgError(true)}
            className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
          />
        ) : (
          <Disc3 className="w-10 h-10 text-[var(--text-muted)] opacity-45" />
        )}

        <div
          className={`absolute inset-0 transition-colors flex items-center justify-center ${
            isCurrent ? 'bg-black/28' : 'bg-black/0 group-hover:bg-black/18'
          }`}
        >
          {isCurrent && isPlaying ? (
            <span className="w-10 h-10 rounded-full bg-white/92 text-[var(--accent-brand)] flex items-end justify-center gap-[3px] pb-3 shadow-md">
              <span className="w-[3px] h-3.5 rounded-full bg-current eq-bar" />
              <span className="w-[3px] h-3.5 rounded-full bg-current eq-bar eq-bar-2" />
              <span className="w-[3px] h-3.5 rounded-full bg-current eq-bar eq-bar-3" />
            </span>
          ) : (
            <span
              className={`w-10 h-10 rounded-full bg-white/90 text-[#14171f] flex items-center justify-center shadow-md transition-all ${
                isCurrent
                  ? 'opacity-100 scale-100'
                  : 'opacity-0 group-hover:opacity-100 scale-90 group-hover:scale-100'
              }`}
            >
              <Play className="w-4.5 h-4.5 fill-current ml-0.5" />
            </span>
          )}
        </div>
      </div>

      <p
        className={`mt-1.5 md:mt-2 w-full text-[12.5px] md:text-[13.5px] leading-[1.35] font-medium line-clamp-2 ${
          isCurrent ? 'text-[var(--accent-brand)]' : 'text-[var(--text-primary)]'
        }`}
      >
        {track.title}
      </p>
      {artistText && (
        <p className="mt-0.5 w-full text-[11px] md:text-[11.5px] text-[var(--text-secondary)] truncate">
          {artistText}
        </p>
      )}
    </button>
  );
}

export function CardShelf({
  title,
  subtitle,
  items,
  shelfItems,
  onSelect,
  onPlayTrack,
  currentTrackId,
  isPlaying = false,
}: CardShelfProps) {
  const entries: ShelfItem[] =
    shelfItems ?? (items ?? []).map((collection) => ({ kind: 'collection', collection }));

  if (entries.length === 0) return null;

  const trackQueue = entries
    .filter((entry): entry is { kind: 'track'; track: TrackItem } => entry.kind === 'track')
    .map((entry) => entry.track);

  let trackCounter = 0;

  return (
    <section className="space-y-2.5 md:space-y-3.5">
      <div className="flex items-baseline justify-between gap-3">
        <div className="min-w-0 flex items-center gap-1">
          <h2 className="text-[16.5px] md:text-[18px] font-bold text-[var(--text-primary)] truncate tracking-tight">
            {title}
          </h2>
          <ChevronRight className="w-4 h-4 md:w-4.5 md:h-4.5 text-[var(--text-muted)] shrink-0" />
        </div>
        {subtitle && (
          <span className="text-xs text-[var(--text-muted)] truncate shrink-0">
            {subtitle}
          </span>
        )}
      </div>

      <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-x-2.5 gap-y-3.5 sm:gap-x-4 sm:gap-y-5">
        {entries.map((entry, idx) => {
          if (entry.kind === 'collection') {
            return (
              <CoverTile
                key={`col-${entry.collection.type}-${entry.collection.id}-${idx}`}
                item={entry.collection}
                onSelect={onSelect}
              />
            );
          }

          const currentTrackIdx = trackCounter;
          trackCounter += 1;
          return (
            <TrackTile
              key={`track-${entry.track.videoId}-${idx}`}
              track={entry.track}
              isCurrent={entry.track.videoId === currentTrackId}
              isPlaying={isPlaying}
              onPlay={() => onPlayTrack?.(entry.track, trackQueue, currentTrackIdx)}
            />
          );
        })}
      </div>
    </section>
  );
}
