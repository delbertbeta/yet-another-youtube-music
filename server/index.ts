import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { config } from './config.js';
import { getDeviceYtmToken } from './auth.js';
import { closeDatabase, getDeviceGoogleAuth, getGoogleCookie } from './db.js';
import { adminRoutes } from './routes/admin.js';
import { authRoutes } from './routes/auth.js';
import { musicRoutes } from './routes/music.js';
import { proxyRoutes } from './routes/proxy.js';
import { syncRoutes } from './routes/sync.js';
import { flushSyncPersistence } from './services/sync.js';
import { runWithYtmContext } from './services/ytmContext.js';

const app = new Hono();

// Prevent search engine indexing across all endpoints and pages
app.use('*', async (c, next) => {
  await next();
  c.header('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet');
});

app.get('/robots.txt', (c) => {
  return c.text('User-agent: *\nDisallow: /\n', 200, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'public, max-age=86400',
  });
});

app.onError((err, c) => {
  console.error('[server] Unhandled error:', err);
  const message = err instanceof Error ? err.message : '服务器内部错误';
  return c.json({ error: message }, 500);
});

// Resolve per-device Google Cookie override for client API routes (never overrides /api/admin)
app.use('/api/*', async (c, next) => {
  if (c.req.path.startsWith('/api/admin')) {
    await next();
    return;
  }

  const deviceToken = getDeviceYtmToken(c);
  if (deviceToken) {
    const deviceAuth = getDeviceGoogleAuth(deviceToken);
    if (deviceAuth?.cookie) {
      await runWithYtmContext(
        {
          accountKey: `device:${deviceToken}`,
          cookie: deviceAuth.cookie,
          source: 'device',
          deviceToken,
        },
        () => next(),
      );
      return;
    }
  }

  const serverCookie = getGoogleCookie();
  await runWithYtmContext(
    {
      accountKey: 'default',
      cookie: serverCookie,
      source: serverCookie ? 'server' : 'none',
    },
    () => next(),
  );
});

// Mount API routes
app.route('/api/auth', authRoutes);
app.route('/api/admin', adminRoutes);
app.route('/api/music', musicRoutes);
app.route('/api/sync', syncRoutes);
app.route('/api', proxyRoutes);

// Ensure unknown API routes always return JSON 404 instead of SPA HTML
app.all('/api/*', (c) => {
  return c.json({ error: 'API 接口不存在' }, 404);
});

// Resolve static frontend directory (dist/web) relative to project root
const currentDir = path.dirname(fileURLToPath(import.meta.url));
const candidateWebDirs = [
  // When running built JS from dist/server/server/index.js
  path.resolve(currentDir, '..', '..', 'web'),
  // When running via tsx from server/index.ts or project root cwd
  path.resolve(process.cwd(), 'dist', 'web'),
];
const webDistDir = candidateWebDirs.find((dir) => fs.existsSync(dir)) ?? candidateWebDirs[1];
const relativeWebRoot = path.relative(process.cwd(), webDistDir) || '.';
const indexHtmlPath = path.join(webDistDir, 'index.html');

// Serve static assets from dist/web
app.use('/*', serveStatic({ root: relativeWebRoot }));

// SPA fallback for client-side routes (e.g. /admin, /playlist/:id, /search)
app.get('*', (c) => {
  if (fs.existsSync(indexHtmlPath)) {
    const html = fs.readFileSync(indexHtmlPath, 'utf8');
    return c.html(html);
  }
  return c.text('Frontend bundle not found. Run `pnpm run build:web` first.', 404);
});

const server = serve(
  {
    fetch: app.fetch,
    port: config.port,
    hostname: config.host,
  },
  (info) => {
    console.log(
      `[yet-another-youtube-music] Server listening on http://${info.address}:${info.port} (dataDir: ${config.dataDir})`,
    );
  },
);

let shuttingDown = false;
function gracefulShutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[yet-another-youtube-music] Received ${signal}, shutting down gracefully...`);
  server.close(() => {
    flushSyncPersistence();
    closeDatabase();
    process.exit(0);
  });
  // Force exit if connections hang longer than 5s
  setTimeout(() => {
    flushSyncPersistence();
    closeDatabase();
    process.exit(0);
  }, 5000).unref();
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
