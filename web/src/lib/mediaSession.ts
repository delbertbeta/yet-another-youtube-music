import type { TrackItem } from '../../../shared/types';
import { formatArtists } from './format';

export interface MediaSessionHandlers {
  onPlay: () => void;
  onPause: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeekTo: (timeSec: number) => void;
  onSeekBackward?: (offsetSec: number) => void;
  onSeekForward?: (offsetSec: number) => void;
  onStop?: () => void;
}

function detectImageType(url: string): string | undefined {
  const clean = url.split('?')[0].toLowerCase();
  if (clean.endsWith('.png')) return 'image/png';
  if (clean.endsWith('.webp')) return 'image/webp';
  if (clean.endsWith('.jpg') || clean.endsWith('.jpeg')) return 'image/jpeg';
  return undefined;
}

export function updateMediaSessionMetadata(track: TrackItem | null): void {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
    return;
  }

  if (!track) {
    navigator.mediaSession.metadata = null;
    return;
  }

  try {
    const artworkUrl = track.thumbnail
      ? new URL(track.thumbnail, window.location.origin).href
      : '';
    const detectedType = artworkUrl ? detectImageType(artworkUrl) : undefined;
    const sizes = ['96x96', '128x128', '256x256', '512x512'];
    const artwork: MediaImage[] = artworkUrl
      ? sizes.map((size) =>
          detectedType
            ? { src: artworkUrl, sizes: size, type: detectedType }
            : { src: artworkUrl, sizes: size }
        )
      : [];

    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title || '未知歌曲',
      artist: formatArtists(track.artists),
      album: track.album?.name || 'Yet Another YouTube Music',
      artwork,
    });
  } catch {
    // Older car browsers may partially implement MediaMetadata
  }
}

export function updateMediaSessionPlaybackState(isPlaying: boolean): void {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
    return;
  }
  try {
    navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
  } catch {
    // Ignore unsupported browser implementations
  }
}

export function updateMediaSessionPosition(
  duration: number,
  position: number,
  playbackRate = 1
): void {
  if (
    typeof navigator === 'undefined' ||
    !('mediaSession' in navigator) ||
    typeof navigator.mediaSession.setPositionState !== 'function'
  ) {
    return;
  }
  if (!Number.isFinite(duration) || duration <= 0) {
    return;
  }
  try {
    const clampedPos = Math.max(0, Math.min(position, duration));
    navigator.mediaSession.setPositionState({
      duration,
      position: clampedPos,
      playbackRate,
    });
  } catch {
    // Some Chromium 80 builds throw if position exceeds duration slightly
  }
}

export function bindMediaSessionHandlers(handlers: MediaSessionHandlers): () => void {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
    return () => {};
  }

  const ms = navigator.mediaSession;
  const setHandler = (
    action: MediaSessionAction,
    handler: MediaSessionActionHandler | null
  ) => {
    try {
      ms.setActionHandler(action, handler);
    } catch {
      // Action not supported on this engine
    }
  };

  setHandler('play', () => handlers.onPlay());
  setHandler('pause', () => handlers.onPause());
  setHandler('previoustrack', () => handlers.onPrev());
  setHandler('nexttrack', () => handlers.onNext());
  setHandler('seekto', (details) => {
    if (typeof details.seekTime === 'number' && Number.isFinite(details.seekTime)) {
      handlers.onSeekTo(details.seekTime);
    }
  });
  setHandler('seekbackward', (details) => {
    const offset =
      typeof details.seekOffset === 'number' && details.seekOffset > 0
        ? details.seekOffset
        : 10;
    if (handlers.onSeekBackward) {
      handlers.onSeekBackward(offset);
    }
  });
  setHandler('seekforward', (details) => {
    const offset =
      typeof details.seekOffset === 'number' && details.seekOffset > 0
        ? details.seekOffset
        : 10;
    if (handlers.onSeekForward) {
      handlers.onSeekForward(offset);
    }
  });
  setHandler('stop', () => {
    if (handlers.onStop) {
      handlers.onStop();
    } else {
      handlers.onPause();
    }
  });

  return () => {
    setHandler('play', null);
    setHandler('pause', null);
    setHandler('previoustrack', null);
    setHandler('nexttrack', null);
    setHandler('seekto', null);
    setHandler('seekbackward', null);
    setHandler('seekforward', null);
    setHandler('stop', null);
  };
}
