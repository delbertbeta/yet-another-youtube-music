import React from 'react';
import type { AlbumRef, ArtistRef } from '../../../shared/types';
import { useNavigation } from '../store/navigation';

interface TrackMetaLinksProps {
  artists?: ArtistRef[];
  album?: AlbumRef;
  showAlbum?: boolean;
  extraSuffix?: string | null;
  variant?: 'player' | 'row';
  className?: string;
}

/**
 * Clickable Artist(s) & Album metadata line.
 * Stops click propagation so clicking an artist/album inside a TrackRow opens
 * the Artist or Album page without triggering row playback.
 */
export function TrackMetaLinks({
  artists,
  album,
  showAlbum = true,
  extraSuffix,
  variant = 'row',
  className = '',
}: TrackMetaLinksProps) {
  const { openArtist, openAlbum } = useNavigation();

  const validArtists = (artists ?? []).filter((a) => Boolean(a?.name?.trim()));
  const albumName = showAlbum ? album?.name?.trim() : '';

  const linkClass =
    variant === 'player'
      ? 'hover:text-white hover:underline underline-offset-2 transition-colors cursor-pointer'
      : 'hover:text-[var(--text-primary)] hover:underline underline-offset-2 transition-colors cursor-pointer';

  return (
    <span className={className}>
      {validArtists.length > 0 ? (
        validArtists.map((artist, idx) => (
          <React.Fragment key={`${artist.id || artist.name}-${idx}`}>
            {idx > 0 && <span className="opacity-70"> / </span>}
            <span
              role="button"
              tabIndex={0}
              onClick={(e) => {
                e.stopPropagation();
                openArtist(artist);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  e.stopPropagation();
                  openArtist(artist);
                }
              }}
              className={linkClass}
              title={`查看歌手：${artist.name}`}
            >
              {artist.name}
            </span>
          </React.Fragment>
        ))
      ) : (
        <span>未知歌手</span>
      )}

      {albumName && (
        <>
          <span className="opacity-70"> · </span>
          <span
            role="button"
            tabIndex={0}
            onClick={(e) => {
              e.stopPropagation();
              if (album) openAlbum(album);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                e.stopPropagation();
                if (album) openAlbum(album);
              }
            }}
            className={linkClass}
            title={`查看专辑：${albumName}`}
          >
            {albumName}
          </span>
        </>
      )}

      {extraSuffix && <span className="opacity-80"> · {extraSuffix}</span>}
    </span>
  );
}
