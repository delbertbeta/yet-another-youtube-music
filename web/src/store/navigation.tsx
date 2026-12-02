import React, { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import type { AlbumRef, ArtistRef, CollectionItem, SearchFilter } from '../../../shared/types';
import type { MainTab } from '../components/Layout';
import { usePlayer } from './player';
import { useSync } from './sync';

export type DetailRoute =
  | { kind: 'collection'; id: string; type: 'playlist' | 'album'; title?: string }
  | { kind: 'artist'; id: string; name?: string }
  | { kind: 'history' };

export interface SearchTrigger {
  query: string;
  filter?: SearchFilter;
  seq: number;
}

interface NavigationContextValue {
  activeTab: MainTab;
  detailStack: DetailRoute[];
  currentDetail: DetailRoute | null;
  searchTrigger: SearchTrigger | null;
  selectTab: (tab: MainTab) => void;
  openCollection: (col: CollectionItem) => void;
  openArtist: (artist: ArtistRef) => void;
  openAlbum: (album: AlbumRef) => void;
  openHistory: () => void;
  goBack: () => void;
}

const NavigationContext = createContext<NavigationContextValue | null>(null);

export function NavigationProvider({ children }: { children: React.ReactNode }) {
  const { closeFullPlayer } = usePlayer();
  const { closeFollowMode } = useSync();

  const [activeTab, setActiveTab] = useState<MainTab>('home');
  const [detailStack, setDetailStack] = useState<DetailRoute[]>([]);
  const [searchTrigger, setSearchTrigger] = useState<SearchTrigger | null>(null);
  const seqRef = useRef(0);

  const dismissPlayers = useCallback(() => {
    closeFullPlayer();
    closeFollowMode();
  }, [closeFullPlayer, closeFollowMode]);

  const selectTab = useCallback((tab: MainTab) => {
    setDetailStack([]);
    setActiveTab(tab);
  }, []);

  const pushRoute = useCallback((route: DetailRoute) => {
    setDetailStack((prev) => {
      const top = prev[prev.length - 1];
      // Avoid pushing exact duplicate consecutive route
      if (
        top &&
        top.kind === route.kind &&
        ((top.kind === 'artist' && route.kind === 'artist' && top.id === route.id) ||
          (top.kind === 'collection' &&
            route.kind === 'collection' &&
            top.id === route.id &&
            top.type === route.type) ||
          (top.kind === 'history' && route.kind === 'history'))
      ) {
        return prev;
      }
      return [...prev.slice(-14), route];
    });
  }, []);

  const triggerSearch = useCallback((query: string, filter?: SearchFilter) => {
    const q = query.trim();
    if (!q) return;
    seqRef.current += 1;
    setDetailStack([]);
    setActiveTab('search');
    setSearchTrigger({ query: q, filter, seq: seqRef.current });
  }, []);

  const openCollection = useCallback(
    (col: CollectionItem) => {
      dismissPlayers();
      if (col.type === 'artist') {
        pushRoute({ kind: 'artist', id: col.id, name: col.title });
      } else {
        pushRoute({
          kind: 'collection',
          id: col.id,
          type: col.type === 'album' ? 'album' : 'playlist',
          title: col.title,
        });
      }
    },
    [dismissPlayers, pushRoute],
  );

  const openArtist = useCallback(
    (artist: ArtistRef) => {
      dismissPlayers();
      if (artist.id) {
        pushRoute({ kind: 'artist', id: artist.id, name: artist.name });
      } else if (artist.name && artist.name !== '未知歌手') {
        triggerSearch(artist.name, 'artists');
      }
    },
    [dismissPlayers, pushRoute, triggerSearch],
  );

  const openAlbum = useCallback(
    (album: AlbumRef) => {
      dismissPlayers();
      if (album.id) {
        pushRoute({
          kind: 'collection',
          id: album.id,
          type: 'album',
          title: album.name,
        });
      } else if (album.name) {
        triggerSearch(album.name, 'albums');
      }
    },
    [dismissPlayers, pushRoute, triggerSearch],
  );

  const openHistory = useCallback(() => {
    dismissPlayers();
    pushRoute({ kind: 'history' });
  }, [dismissPlayers, pushRoute]);

  const goBack = useCallback(() => {
    setDetailStack((prev) => (prev.length > 0 ? prev.slice(0, -1) : prev));
  }, []);

  const currentDetail = detailStack.length > 0 ? detailStack[detailStack.length - 1] : null;

  const value = useMemo<NavigationContextValue>(
    () => ({
      activeTab,
      detailStack,
      currentDetail,
      searchTrigger,
      selectTab,
      openCollection,
      openArtist,
      openAlbum,
      openHistory,
      goBack,
    }),
    [
      activeTab,
      detailStack,
      currentDetail,
      searchTrigger,
      selectTab,
      openCollection,
      openArtist,
      openAlbum,
      openHistory,
      goBack,
    ],
  );

  return (
    <NavigationContext.Provider value={value}>
      {children}
    </NavigationContext.Provider>
  );
}

export function useNavigation(): NavigationContextValue {
  const ctx = useContext(NavigationContext);
  if (!ctx) {
    throw new Error('useNavigation must be used inside NavigationProvider');
  }
  return ctx;
}
