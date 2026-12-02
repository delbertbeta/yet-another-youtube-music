import { Hono } from 'hono';
import type { SearchFilter, TrackItem } from '../../shared/types.js';
import { requireCarOrAdmin } from '../auth.js';
import { recordPlayHistory } from '../db.js';
import { preheatStream } from '../services/stream.js';
import { getActiveAccountKey } from '../services/ytmContext.js';
import {
  getAlbum,
  getArtist,
  getHome,
  getLibrary,
  getMergedHistory,
  getNextQueue,
  getPlaylist,
  getSearchSuggestions,
  invalidateHistoryCache,
  reportPlaybackToYtm,
  searchMusic,
  setLikeStatus,
} from '../services/ytm.js';

const VALID_SEARCH_FILTERS = new Set<SearchFilter>(['all', 'songs', 'playlists', 'albums', 'artists']);

export const musicRoutes = new Hono();

musicRoutes.use('*', requireCarOrAdmin);

musicRoutes.get('/home', async (c) => {
  const continuation = c.req.query('continuation')?.trim() || undefined;
  const data = await getHome(continuation);
  return c.json(data);
});

musicRoutes.get('/search', async (c) => {
  const q = c.req.query('q')?.trim() || '';
  const rawFilter = (c.req.query('filter')?.trim() || 'all') as SearchFilter;
  const filter: SearchFilter = VALID_SEARCH_FILTERS.has(rawFilter) ? rawFilter : 'all';
  const data = await searchMusic(q, filter);
  return c.json(data);
});

musicRoutes.get('/suggestions', async (c) => {
  const q = c.req.query('q')?.trim() || '';
  const suggestions = await getSearchSuggestions(q);
  return c.json({ suggestions });
});

musicRoutes.get('/library', async (c) => {
  const data = await getLibrary();
  return c.json(data);
});

musicRoutes.get('/history', async (c) => {
  const offset = Number.parseInt(c.req.query('offset') || '0', 10);
  const limit = Number.parseInt(c.req.query('limit') || '20', 10);
  const refresh = c.req.query('refresh') === '1' || c.req.query('refresh') === 'true';
  const data = await getMergedHistory({
    offset: Number.isFinite(offset) ? offset : 0,
    limit: Number.isFinite(limit) ? limit : 20,
    refresh,
  });
  return c.json(data);
});

musicRoutes.get('/playlist/:id', async (c) => {
  const id = c.req.param('id')?.trim();
  if (!id) {
    return c.json({ error: '缺少歌单 ID' }, 400);
  }
  const continuation = c.req.query('continuation')?.trim() || undefined;
  const data = await getPlaylist(id, continuation);
  return c.json(data);
});

musicRoutes.get('/album/:id', async (c) => {
  const id = c.req.param('id')?.trim();
  if (!id) {
    return c.json({ error: '缺少专辑 ID' }, 400);
  }
  const data = await getAlbum(id);
  return c.json(data);
});

musicRoutes.get('/artist/:id', async (c) => {
  const id = c.req.param('id')?.trim();
  if (!id) {
    return c.json({ error: '缺少歌手 ID' }, 400);
  }
  const data = await getArtist(id);
  return c.json(data);
});

musicRoutes.get('/next', async (c) => {
  const videoId = c.req.query('videoId')?.trim();
  if (!videoId) {
    return c.json({ error: '缺少 videoId 参数' }, 400);
  }
  const playlistId = c.req.query('playlistId')?.trim() || undefined;
  const data = await getNextQueue(videoId, playlistId);
  return c.json(data);
});

musicRoutes.post('/like', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    videoId?: unknown;
    status?: unknown;
    liked?: unknown;
  };
  const videoId = typeof body.videoId === 'string' ? body.videoId.trim() : '';
  if (!videoId) {
    return c.json({ error: '缺少 videoId' }, 400);
  }

  let status: 'like' | 'indifferent' | 'dislike' = 'like';
  if (body.status === 'like' || body.status === 'indifferent' || body.status === 'dislike') {
    status = body.status;
  } else if (typeof body.liked === 'boolean') {
    status = body.liked ? 'like' : 'indifferent';
  }

  await setLikeStatus(videoId, status);
  return c.json({ ok: true, videoId, status });
});

musicRoutes.post('/history', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { track?: TrackItem } & Partial<TrackItem>;
  const track: Partial<TrackItem> = body.track ?? body;

  if (!track || typeof track.videoId !== 'string' || !track.videoId.trim()) {
    return c.json({ error: '缺少有效的歌曲信息' }, 400);
  }

  const normalized: TrackItem = {
    videoId: track.videoId.trim(),
    title: typeof track.title === 'string' && track.title.trim() ? track.title.trim() : track.videoId.trim(),
    artists: Array.isArray(track.artists) ? track.artists : [],
    album: track.album,
    durationSec: track.durationSec,
    durationText: track.durationText,
    thumbnail: typeof track.thumbnail === 'string' ? track.thumbnail : '',
    playlistId: track.playlistId,
    isLiked: track.isLiked,
    isExplicit: track.isExplicit,
  };

  const accountKey = getActiveAccountKey();
  recordPlayHistory(normalized, accountKey);
  invalidateHistoryCache(accountKey);
  // Fire-and-forget cloud watch-history ping so car playback syncs back to YouTube Music
  void reportPlaybackToYtm(normalized.videoId);
  return c.json({ ok: true });
});

musicRoutes.get('/preheat/:videoId', async (c) => {
  const videoId = c.req.param('videoId')?.trim();
  if (!videoId) {
    return c.json({ error: '缺少 videoId' }, 400);
  }
  try {
    const result = await preheatStream(videoId);
    return c.json(result);
  } catch (err) {
    return c.json(
      { ok: false, error: err instanceof Error ? err.message : '预热失败' },
      502,
    );
  }
});
