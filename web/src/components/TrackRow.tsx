import React, { useState } from 'react';
import { Heart, Music2, Radio } from 'lucide-react';
import type { TrackItem } from '../../../shared/types';
import { formatTime } from '../lib/format';
import { TrackMetaLinks } from './MetaLinks';

interface TrackRowProps {
  track: TrackItem;
  index?: number;
  isCurrent?: boolean;
  isPlaying?: boolean;
  compact?: boolean;
  onPlay: (track: TrackItem) => void;
  onRadio?: (track: TrackItem) => void;
  onToggleLike?: (track: TrackItem) => void;
}

export function TrackRow({
  track,
  index,
  isCurrent = false,
  isPlaying = false,
  compact = false,
  onPlay,
  onRadio,
  onToggleLike,
}: TrackRowProps) {
  const [imgError, setImgError] = useState(false);

  const durationLabel =
    track.durationText ||
    (track.durationSec && track.durationSec > 0
      ? formatTime(track.durationSec)
      : '');

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onPlay(track)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onPlay(track);
        }
      }}
      className={`group flex items-center gap-2.5 md:gap-3.5 rounded-xl transition-all active:scale-[0.99] cursor-pointer select-none ${
        compact
          ? 'min-h-[56px] md:min-h-[60px] px-1.5 md:px-2.5 py-1.5 md:py-2'
          : 'min-h-[60px] md:min-h-[66px] px-2 md:px-3 py-2 md:py-2.5'
      } ${
        isCurrent
          ? 'bg-[var(--bg-nav-active)]'
          : 'bg-transparent hover:bg-[var(--bg-surface-soft)]'
      }`}
      style={
        isCurrent ? { boxShadow: 'var(--nav-active-shadow)' } : undefined
      }
    >
      {/* Optional track index */}
      {typeof index === 'number' && (
        <div className="w-5 md:w-7 text-center shrink-0 text-[12.5px] md:text-[13px] font-semibold text-[var(--text-muted)]">
          {isCurrent && isPlaying ? (
            <div className="inline-flex items-end gap-[2.5px] h-3.5">
              <span className="w-[2.5px] h-3.5 bg-[var(--accent-brand)] rounded-full eq-bar" />
              <span className="w-[2.5px] h-3.5 bg-[var(--accent-brand)] rounded-full eq-bar eq-bar-2" />
              <span className="w-[2.5px] h-3.5 bg-[var(--accent-brand)] rounded-full eq-bar eq-bar-3" />
            </div>
          ) : (
            <span className={isCurrent ? 'text-[var(--accent-brand)]' : ''}>
              {index + 1}
            </span>
          )}
        </div>
      )}

      {/* Clean Borderless Cover Thumbnail */}
      <div
        className={`relative shrink-0 rounded-lg overflow-hidden bg-[var(--bg-surface-elevated)] flex items-center justify-center ${
          compact ? 'w-11 h-11' : 'w-12 h-12'
        }`}
      >
        {track.thumbnail && !imgError ? (
          <img
            src={track.thumbnail}
            alt={track.title}
            loading="lazy"
            onError={() => setImgError(true)}
            className="w-full h-full object-cover"
          />
        ) : (
          <Music2 className="w-5 h-5 text-[var(--text-muted)] opacity-60" />
        )}

        {isCurrent && typeof index !== 'number' && (
          <div className="absolute inset-0 bg-black/45 flex items-center justify-center">
            {isPlaying ? (
              <div className="flex items-end gap-[2.5px] h-3.5">
                <span className="w-[2.5px] h-3.5 bg-white rounded-full eq-bar" />
                <span className="w-[2.5px] h-3.5 bg-white rounded-full eq-bar eq-bar-2" />
                <span className="w-[2.5px] h-3.5 bg-white rounded-full eq-bar eq-bar-3" />
              </div>
            ) : (
              <span className="w-2 h-2 rounded-full bg-white" />
            )}
          </div>
        )}
      </div>

      {/* Title & Artist */}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <p
            className={`truncate font-semibold ${
              compact ? 'text-[14px] md:text-[14.5px]' : 'text-[14.5px] md:text-[15.5px]'
            } ${
              isCurrent
                ? 'text-[var(--accent-brand)]'
                : 'text-[var(--text-primary)]'
            }`}
          >
            {track.title}
          </p>
          {track.isExplicit && (
            <span className="shrink-0 text-[10px] font-bold px-1 py-0.5 rounded bg-[var(--bg-surface-soft)] text-[var(--text-muted)]">
              E
            </span>
          )}
        </div>
        <p className="truncate text-[12.5px] text-[var(--text-secondary)] mt-0.5">
          <TrackMetaLinks
            artists={track.artists}
            album={track.album}
            showAlbum={!compact}
            variant="row"
          />
        </p>
      </div>

      {/* Duration */}
      {durationLabel && (
        <span className="hidden sm:inline-block shrink-0 text-xs text-[var(--text-muted)] tabular-nums pr-1">
          {durationLabel}
        </span>
      )}

      {/* Pure Borderless Icon Actions */}
      {(onRadio || onToggleLike) && (
        <div
          className="flex items-center gap-0.5 shrink-0"
          onClick={(e) => e.stopPropagation()}
        >
          {onToggleLike && (
            <button
              type="button"
              title={track.isLiked ? '取消喜欢' : '喜欢'}
              aria-label={track.isLiked ? '取消喜欢' : '喜欢'}
              onClick={() => onToggleLike(track)}
              className={`w-8 h-8 md:w-9 md:h-9 flex items-center justify-center transition-all active:scale-90 cursor-pointer ${
                track.isLiked
                  ? 'text-[var(--accent-like)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Heart
                className="w-4.5 h-4.5"
                fill={track.isLiked ? 'currentColor' : 'none'}
              />
            </button>
          )}
          {onRadio && (
            <button
              type="button"
              title="开启漫游电台"
              aria-label="开启漫游电台"
              onClick={() => onRadio(track)}
              className="w-8 h-8 md:w-9 md:h-9 text-[var(--text-muted)] hover:text-[var(--text-primary)] active:scale-90 flex items-center justify-center transition-all cursor-pointer"
            >
              <Radio className="w-4.5 h-4.5" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
