import { Hono } from 'hono';
import { isAdminAuthenticated, isCarAuthenticated, requireCarOrAdmin } from '../auth.js';
import { handleImageProxy, verifyImageSignature } from '../services/image.js';
import { getLyricsForTrack } from '../services/lyrics.js';
import { handleStreamProxy } from '../services/stream.js';

export const proxyRoutes = new Hono();

proxyRoutes.get('/stream/:videoId', requireCarOrAdmin, async (c) => {
  const videoId = c.req.param('videoId')?.trim() || '';
  return handleStreamProxy(c, videoId);
});

proxyRoutes.get('/img', async (c) => {
  const url = c.req.query('url')?.trim() || '';
  const sig = c.req.query('sig')?.trim();
  if (!isCarAuthenticated(c) && !isAdminAuthenticated(c) && !verifyImageSignature(url, sig)) {
    return c.json({ error: '未登录，请先输入访问密码' }, 401);
  }
  return handleImageProxy(c);
});

proxyRoutes.get('/lyrics/:videoId', requireCarOrAdmin, async (c) => {
  const videoId = c.req.param('videoId')?.trim();
  if (!videoId) {
    return c.json({ error: '缺少 videoId' }, 400);
  }

  const title = c.req.query('title')?.trim() || undefined;
  const artist = c.req.query('artist')?.trim() || undefined;
  const album = c.req.query('album')?.trim() || undefined;
  const rawDuration = c.req.query('duration') || c.req.query('durationSec') || '';
  const durationSec = rawDuration ? Number.parseFloat(rawDuration) : undefined;
  const forceRefresh = c.req.query('refresh') === '1' || c.req.query('refresh') === 'true';

  const result = await getLyricsForTrack({
    videoId,
    title,
    artist,
    album,
    durationSec: Number.isFinite(durationSec) ? durationSec : undefined,
    forceRefresh,
  });

  return c.json(result);
});
