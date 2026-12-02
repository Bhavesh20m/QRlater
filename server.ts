import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerRoutes } from './server/routes.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer(): Promise<void> {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false, limit: '64kb' }));

  // Security headers (X-Frame-Options is intentionally omitted so the AI Studio
  // preview iframe keeps working; frame-ancestors is enforced by the host).
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    if (process.env.NODE_ENV === 'production') {
      res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
    }
    next();
  });

  // Same-origin API policy: the browser app is served from this origin, so no
  // third-party site may call authenticated or state-changing endpoints.
  const configuredOrigins = new Set<string>();
  for (const candidate of [process.env.PUBLIC_APP_URL, process.env.APP_URL]) {
    const raw = candidate?.trim();
    if (!raw) continue;
    try {
      configuredOrigins.add(new URL(raw).host.toLowerCase());
    } catch {
      // Ignore malformed configuration rather than failing startup.
    }
  }

  app.use('/api', (req, res, next) => {
    res.setHeader('Vary', 'Origin');
    res.setHeader('Cache-Control', 'no-store');

    const origin = req.headers.origin;
    if (!origin) {
      // Same-origin navigations, server-to-server and native apps send no Origin.
      next();
      return;
    }

    let originHost: string;
    try {
      originHost = new URL(origin).host.toLowerCase();
    } catch {
      res.status(403).json({ error: 'Request origin is not allowed.' });
      return;
    }

    // Platform proxies (Cloudflare/Antideploy) may set x-forwarded-host to the
    // public host while the raw Host header reflects an internal container name.
    // Prefer x-forwarded-host, matching the host resolution used elsewhere.
    let requestHost = (req.get('host') || '').toLowerCase();
    const forwardedHost = req.headers['x-forwarded-host'];
    if (typeof forwardedHost === 'string' && forwardedHost.trim()) {
      try {
        requestHost = new URL(`http://${forwardedHost.split(',')[0].trim()}`).host.toLowerCase();
      } catch {
        // Fall back to the raw Host header if parsing fails.
      }
    }
    const allowed = originHost === requestHost || configuredOrigins.has(originHost);
    if (!allowed) {
      res.status(403).json({ error: 'Request origin is not allowed.' });
      return;
    }

    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Max-Age', '600');
      res.status(204).end();
      return;
    }

    res.setHeader('Access-Control-Allow-Origin', origin);
    next();
  });

  registerRoutes(app);

  // Unknown API endpoints return 404 JSON instead of falling through to SPA HTML
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Never leak stack traces or parser internals to the client.
  app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const status = (err as { status?: number; statusCode?: number })?.status ??
      (err as { statusCode?: number })?.statusCode;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      res.status(status).json({ error: status === 413 ? 'Request body is too large.' : 'Invalid request.' });
      return;
    }
    console.error('Unhandled server error:', err instanceof Error ? err.message : 'unknown');
    res.status(500).json({ error: 'Unable to process this request.' });
  });

  const httpServer = http.createServer(app);
  // Bounded connections so a slow client cannot hold a socket forever.
  httpServer.headersTimeout = 30_000;
  httpServer.requestTimeout = 60_000;
  httpServer.keepAliveTimeout = 15_000;
  const distDir = path.resolve(__dirname, 'dist');
  const isProd =
    process.env.NODE_ENV === 'production' || process.env.npm_lifecycle_event === 'start';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  // In a container/CI deployment a loopback bind is unreachable from the platform
  // proxy, so production always binds all interfaces. Local dev keeps the HOST hint.
  const configuredHost = process.env.HOST?.trim();
  const host = isProd
    ? '0.0.0.0'
    : configuredHost && configuredHost !== '0.0.0.0'
      ? configuredHost
      : '0.0.0.0';
  httpServer.listen(port, host, () => {
    console.log(`QRLater Enterprise NFC & QR server listening on http://${host}:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
