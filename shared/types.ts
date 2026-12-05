/**
 * Shared API & Domain Types between Server (Hono) and Frontend (Car Web + Admin).
 * Note: All `thumbnail` URLs returned by server APIs are already proxied via `/api/img?url=...`
 * so the car browser never connects directly to Google/YouTube domains.
 */

export interface ArtistRef {
  name: string;
  id?: string;
}

export interface AlbumRef {
  name: string;
  id?: string;
}

export interface TrackItem {
  videoId: string;
  title: string;
  artists: ArtistRef[];
  album?: AlbumRef;
  durationSec?: number;
  durationText?: string;
  thumbnail: string;
  playlistId?: string;
  isLiked?: boolean;
  isExplicit?: boolean;
}

export type CollectionType = 'playlist' | 'album' | 'artist';

export interface CollectionItem {
  id: string;
  type: CollectionType;
  title: string;
  subtitle?: string;
  thumbnail: string;
  trackCountText?: string;
}

export type ShelfItem =
  | { kind: 'track'; track: TrackItem }
  | { kind: 'collection'; collection: CollectionItem };

export interface MusicShelf {
  title: string;
  subtitle?: string;
  layout?: 'grid' | 'list';
  items: ShelfItem[];
}

export interface HomeResponse {
  sections: MusicShelf[];
  continuation?: string;
  authenticated: boolean;
}

export interface SearchResponse {
  query: string;
  filter: SearchFilter;
  tracks: TrackItem[];
  collections: CollectionItem[];
  sections: MusicShelf[];
}

export type SearchFilter = 'all' | 'songs' | 'playlists' | 'albums' | 'artists';

export interface LibraryResponse {
  likedPlaylistId: string;
  playlists: CollectionItem[];
  albums: CollectionItem[];
  history: TrackItem[];
  cloudHistory?: TrackItem[];
  authenticated: boolean;
}

export interface HistoryResponse {
  cloudHistory: TrackItem[];
  localHistory: TrackItem[];
  history: TrackItem[];
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
  authenticated: boolean;
}

export interface PlaylistDetailResponse {
  id: string;
  type: 'playlist' | 'album';
  title: string;
  subtitle?: string;
  description?: string;
  thumbnail: string;
  trackCountText?: string;
  artists?: ArtistRef[];
  tracks: TrackItem[];
  continuation?: string;
}

export interface ArtistDetailResponse {
  id: string;
  name: string;
  subtitle?: string;
  description?: string;
  thumbnail: string;
  topSongs: TrackItem[];
  topSongsPlaylistId?: string;
  radioVideoId?: string;
  radioPlaylistId?: string;
  albums: CollectionItem[];
  singles: CollectionItem[];
  playlists: CollectionItem[];
  relatedArtists: CollectionItem[];
}

export interface NextQueueResponse {
  tracks: TrackItem[];
  playlistId?: string;
}

export interface LyricRubySegment {
  text: string;
  ruby?: string;
}

export interface LyricLine {
  timeMs: number;
  text: string;
  translation?: string;
  segments?: LyricRubySegment[];
}

export type LyricSource = 'netease' | 'kugou' | 'lrclib' | 'ytm' | 'none';
export type FuriganaStatus = 'none' | 'pending' | 'ready' | 'failed';

export interface LyricsResponse {
  videoId: string;
  synced: boolean;
  source: LyricSource;
  lines: LyricLine[];
  plainText?: string;
  cached?: boolean;
  furiganaStatus?: FuriganaStatus;
}

export interface GoogleAccountInfo {
  name: string;
  handle?: string;
  email?: string;
  avatar?: string;
  isPremium?: boolean;
  updatedAt: string;
  lastVerifiedAt?: string;
  valid: boolean;
}

export type AudioCodecPreference = 'aac' | 'opus' | 'auto';
export type AudioQualityPreference = 'high' | 'medium' | 'low';

export interface AppSettings {
  audioCodec: AudioCodecPreference;
  audioQuality: AudioQualityPreference;
  lyricsPriority: LyricSource[];
  lyricsOffsetMs: number;
  llmApiBaseUrl: string;
  llmModel: string;
  llmUseProxy: boolean;
  lyricsLlmNormalizeEnabled: boolean;
  furiganaEnabled: boolean;
  jevEnabled: boolean;
  jevApiBaseUrl: string;
  jevModel: string;
  jevUseProxy: boolean;
  outboundProxy: string;
  carSessionDays: number;
  carPinMode: boolean;
  uiScale: number;
  uiScaleFullscreen: number;
}

export type GoogleAuthSource = 'device' | 'server' | 'none';

export interface AuthStatusResponse {
  carAuthenticated: boolean;
  adminAuthenticated: boolean;
  needsAdminSetup: boolean;
  googleConfigured: boolean;
  googleAccount: GoogleAccountInfo | null;
  googleAuthSource: GoogleAuthSource;
  serverGoogleConfigured: boolean;
  serverGoogleAccount: GoogleAccountInfo | null;
  carPinMode: boolean;
  uiScale: number;
  uiScaleFullscreen: number;
  lyricsOffsetMs: number;
  furiganaEnabled: boolean;
}

export type SyncRepeatMode = 'off' | 'all' | 'one';

export interface SyncDeviceState {
  deviceId: string;
  deviceName: string;
  platform: string;
  queue: TrackItem[];
  currentIndex: number;
  currentTrack: TrackItem | null;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  shuffle: boolean;
  repeat: SyncRepeatMode;
  updatedAt: number;
  online: boolean;
}

export type RemoteCommandAction =
  | 'play'
  | 'pause'
  | 'togglePlay'
  | 'next'
  | 'prev'
  | 'seek'
  | 'jump'
  | 'removeQueue'
  | 'cyclePlayMode'
  | 'toggleLike'
  | 'startRadio';

export interface RemoteCommandPayload {
  targetDeviceId: string;
  action: RemoteCommandAction;
  seekSec?: number;
  queueIndex?: number;
  videoId?: string;
}

export interface SyncDevicesResponse {
  devices: SyncDeviceState[];
  serverTime: number;
}

export interface AdminOverviewResponse {
  googleAccount: GoogleAccountInfo | null;
  googleConfigured: boolean;
  llmApiKeyConfigured: boolean;
  jevApiKeyConfigured: boolean;
  furiganaApiKeyConfigured: boolean;
  settings: AppSettings;
  stats: {
    uptimeSec: number;
    memoryRssMb: number;
    heapUsedMb: number;
    lyricsCacheCount: number;
    historyCount: number;
    streamCacheCount: number;
  };
}

export interface FuriganaTestResponse {
  ok: boolean;
  lines?: Array<{ text: string; segments?: LyricRubySegment[] }>;
  model?: string;
  latencyMs: number;
  error?: string;
}

export interface JevTestResponse {
  ok: boolean;
  model?: string;
  choice?: string;
  score?: number;
  confidence?: number;
  latencyMs: number;
  error?: string;
}

export interface StreamTestResponse {
  ok: boolean;
  videoId: string;
  title?: string;
  mimeType?: string;
  bitrate?: number;
  client?: string;
  latencyMs: number;
  error?: string;
}
