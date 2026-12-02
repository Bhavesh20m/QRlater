// QRLater Cloudflare Worker + D1 QR Redirect Engine
// Endpoints:
//   GET  /r/:code        -> 302 redirect to target_url (public, increments scan_count)
//   GET  /health          -> { status: "ok" }
//   GET  /api/qr          -> List all QR records (admin auth)
//   POST /api/qr          -> Create QR record (admin auth)
//   PUT  /api/qr/:code    -> Update QR record (admin auth)
//   DELETE /api/qr/:code  -> Delete QR record (admin auth)

// ---------------------------------------------------------------------------
// Export interface so callers can type the records
// ---------------------------------------------------------------------------
export interface QrRecord {
  id: string;
  short_code: string;
  target_url: string;
  title: string | null;
  is_active: number;
  scan_count: number;
  created_at: string;
  updated_at: string;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
const ALLOWED_ORIGIN = 'https://qrlater.antideploy.app';
const ALLOWED_ORIGINS = new Set([ALLOWED_ORIGIN, 'http://localhost:5173', 'http://localhost:3000']);

// Rate limiting config
const RATE_LIMIT_WINDOW_MS = 60_000; // 1 minute
const RATE_LIMIT_MAX_REQUESTS = 60;   // 60 requests per minute per IP

// ---------------------------------------------------------------------------
// CORS helpers
// ---------------------------------------------------------------------------

/** Returns the allowed origin for a given request path. */
function getAllowedOrigin(path: string, requestOrigin: string | null): string {
  // Public redirect and health endpoints: allow all origins
  if (path === '/health' || path.startsWith('/r/')) {
    return '*';
  }
  // Admin API endpoints: restrict to known origins
  if (requestOrigin && ALLOWED_ORIGINS.has(requestOrigin)) {
    return requestOrigin;
  }
  return ALLOWED_ORIGIN;
}

/** Build CORS headers for a response. */
function corsHeaders(origin: string): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}

// ---------------------------------------------------------------------------
// Rate limiting (in-memory, per-isolate — best-effort abuse protection)
// ---------------------------------------------------------------------------
const rateLimitMap = new Map<string, { count: number; resetAt: number }>();

function checkRateLimit(ip: string): { allowed: boolean; retryAfter?: number } {
  const now = Date.now();
  const entry = rateLimitMap.get(ip);

  if (!entry || now > entry.resetAt) {
    rateLimitMap.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return { allowed: true };
  }

  if (entry.count >= RATE_LIMIT_MAX_REQUESTS) {
    return { allowed: false, retryAfter: Math.ceil((entry.resetAt - now) / 1000) };
  }

  entry.count++;
  return { allowed: true };
}

// ---------------------------------------------------------------------------
// URL validation
// ---------------------------------------------------------------------------
function isValidUrl(value: string): boolean {
  try {
    const url = new URL(value);
    // Only allow http and https schemes to prevent XSS/open-redirect
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return false;
    }
    // Reject javascript:, data:, vbscript:, etc. (already covered by protocol check)
    // Reject URLs with embedded credentials
    if (url.username || url.password) {
      return false;
    }
    // Reject URLs with dangerous characters in the host
    if (!/^[\w.\-:]+$/.test(url.hostname)) {
      return false;
    }
    // Reject URLs that are just the origin (no path) — require at least a host
    if (!url.hostname) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Input sanitization
// ---------------------------------------------------------------------------
function sanitizeShortCode(code: string): string {
  // Allow alphanumeric, hyphens, underscores only
  return code.replace(/[^a-zA-Z0-9_-]/g, '');
}

function sanitizeString(value: string | null | undefined, maxLength: number = 500): string | null {
  if (value === null || value === undefined) return null;
  // Trim and limit length
  const trimmed = value.trim().slice(0, maxLength);
  // Remove any HTML tags to prevent stored XSS
  return trimmed.replace(/<[^>]*>/g, '');
}

// ---------------------------------------------------------------------------
// JSON response helper
// ---------------------------------------------------------------------------
function jsonResp(data: unknown, status: number = 200, origin: string = '*'): Response {
  const body = JSON.stringify(data);
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders(origin),
    },
  });
}

// ---------------------------------------------------------------------------
// Unauthorized response
// ---------------------------------------------------------------------------
function unauthorizedResp(origin: string = '*'): Response {
  return jsonResp({ error: 'Unauthorized' }, 401, origin);
}

// ---------------------------------------------------------------------------
// Rate-limited response
// ---------------------------------------------------------------------------
function rateLimitedResp(origin: string = '*', retryAfter: number = 60): Response {
  return jsonResp(
    { error: 'Too many requests. Please try again later.' },
    429,
    origin,
  );
}

// ---------------------------------------------------------------------------
// Admin auth: check Bearer token
// ---------------------------------------------------------------------------
function checkAuth(authHeader: string | null, adminSecret: string): boolean {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
  const token = authHeader.slice(7);
  return token === adminSecret;
}

// ---------------------------------------------------------------------------
// D1 prepared-statement row shape
// ---------------------------------------------------------------------------
interface QrRow {
  short_code: string;
  target_url: string;
  is_active: number;
}

// ---------------------------------------------------------------------------
// Main fetch event handler
// ---------------------------------------------------------------------------
export default {
  async fetch(request: Request, env: { DB: D1Database; ADMIN_API_SECRET: string }, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '*';
    const path = url.pathname;
    const allowedOrigin = getAllowedOrigin(path, origin);

    // ---- Rate limiting (public endpoints only) ----
    if (path === '/health' || path.startsWith('/r/')) {
      const clientIp = request.headers.get('CF-Connecting-IP') || 'unknown';
      const rl = checkRateLimit(clientIp);
      if (!rl.allowed) {
        return rateLimitedResp(allowedOrigin, rl.retryAfter ?? 60);
      }
    }

    // ---- CORS preflight ----
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: corsHeaders(allowedOrigin),
      });
    }

    // ---- /health ----
    if (path === '/health' && request.method === 'GET') {
      return jsonResp({ status: 'ok' }, 200, allowedOrigin);
    }

    // ---- GET /r/:code (public redirect, no auth required) ----
    const redirectMatch = path.match(/^\/r\/([^\/]+)$/);
    if (redirectMatch && request.method === 'GET') {
      const code = sanitizeShortCode(decodeURIComponent(redirectMatch[1]));

      if (!code) {
        const html = `<!doctype html><html><head><meta charset="utf-8"/><title>Invalid Code</title>
          <style>body{font-family:sans-serif;display:grid;place-items:center;height:100vh;background:#f8fafc;color:#1e293b}h1{margin:0} p{color:#64748b}</style></head>
          <body><div><h1>Invalid QR Code</h1><p>The provided code is invalid.</p></div></body></html>`;
        return new Response(html, {
          status: 400,
          headers: { 'Content-Type': 'text/html; charset=utf-8', ...corsHeaders(allowedOrigin) },
        });
      }

      try {
        const stmt = env.DB.prepare('SELECT short_code, target_url, is_active FROM qr_codes WHERE short_code = ?');
        const result: QrRow | null = await stmt.bind(code).first();

        if (!result) {
          const html = `<!doctype html><html><head><meta charset="utf-8"/><title>QR Code Not Found</title>
            <style>body{font-family:sans-serif;display:grid;place-items:center;height:100vh;background:#f8fafc;color:#1e293b}h1{margin:0} p{color:#64748b}</style></head>
            <body><div><h1>QR Code Not Found</h1><p>This QR code does not exist or has been removed.</p></div></body></html>`;
          return new Response(html, {
            status: 404,
            headers: { 'Content-Type': 'text/html; charset=utf-8', ...corsHeaders(allowedOrigin) },
          });
        }

        if (result.is_active !== 1) {
          const html = `<!doctype html><html><head><meta charset="utf-8"/><title>QR Code Inactive</title>
            <style>body{font-family:sans-serif;display:grid;place-items:center;height:100vh;background:#f8fafc;color:#1e293b}h1{margin:0} p{color:#64748b}</style></head>
            <body><div><h1>QR Code Inactive</h1><p>This QR code is currently inactive. Please contact the owner.</p></div></body></html>`;
          return new Response(html, {
            status: 410,
            headers: { 'Content-Type': 'text/html; charset=utf-8', ...corsHeaders(allowedOrigin) },
          });
        }

        // Asynchronously increment scan_count (non-blocking, doesn't delay redirect)
        const now = new Date().toISOString();
        const updateStmt = env.DB.prepare('UPDATE qr_codes SET scan_count = scan_count + 1, updated_at = ? WHERE short_code = ?');
        ctx.waitUntil(updateStmt.bind(now, code).run());

        // Return 302 redirect
        const redirectResp = new Response(null, {
          status: 302,
          headers: { Location: result.target_url },
        });
        return new Response(redirectResp.body, {
          status: redirectResp.status,
          headers: { ...Object.fromEntries(redirectResp.headers), ...corsHeaders(allowedOrigin) },
        });
      } catch (err) {
        console.error('Redirect error:', err);
        const html = `<!doctype html><html><head><meta charset="utf-8"/><title>Error</title>
          <style>body{font-family:sans-serif;display:grid;place-items:center;height:100vh;background:#f8fafc;color:#1e293b}h1{margin:0}</style></head>
          <body><div><h1>Error</h1><p>Failed to process QR redirect.</p></div></body></html>`;
        return new Response(html, {
          status: 500,
          headers: { 'Content-Type': 'text/html; charset=utf-8', ...corsHeaders(allowedOrigin) },
        });
      }
    }

    // ---- Admin: GET /api/qr (list all) ----
    if (path === '/api/qr' && request.method === 'GET') {
      if (!checkAuth(request.headers.get('Authorization'), env.ADMIN_API_SECRET)) return unauthorizedResp(allowedOrigin);

      try {
        const stmt = env.DB.prepare('SELECT id, short_code, target_url, title, is_active, scan_count, created_at, updated_at FROM qr_codes ORDER BY created_at DESC');
        const results: any = await stmt.all();
        return jsonResp({ records: results.results || [], count: results.results?.length ?? 0 }, 200, allowedOrigin);
      } catch (err) {
        console.error('List error:', err);
        return jsonResp({ error: 'Failed to list QR records' }, 500, allowedOrigin);
      }
    }

    // ---- Admin: POST /api/qr (create) ----
    if (path === '/api/qr' && request.method === 'POST') {
      if (!checkAuth(request.headers.get('Authorization'), env.ADMIN_API_SECRET)) return unauthorizedResp(allowedOrigin);

      try {
        const body: { id?: string; short_code: string; target_url: string; title?: string; is_active?: number } =
          await request.json();

        if (!body.short_code || !body.target_url) {
          return jsonResp({ error: 'short_code and target_url are required' }, 400, allowedOrigin);
        }

        // Sanitize short_code
        const shortCode = sanitizeShortCode(body.short_code);
        if (!shortCode || shortCode.length < 3 || shortCode.length > 64) {
          return jsonResp({ error: 'short_code must be 3-64 alphanumeric characters' }, 400, allowedOrigin);
        }

        // Validate target_url
        if (!isValidUrl(body.target_url)) {
          return jsonResp({ error: 'target_url must be a valid http or https URL' }, 400, allowedOrigin);
        }

        const id = body.id || crypto.randomUUID();
        const isActive = body.is_active !== undefined ? body.is_active : 1;
        const now = new Date().toISOString();
        const title = sanitizeString(body.title, 120);

        const stmt = env.DB.prepare(
          'INSERT INTO qr_codes (id, short_code, target_url, title, is_active, scan_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)'
        );
        await stmt.bind(id, shortCode, body.target_url.trim(), title, isActive, now, now).run();

        return jsonResp({ success: true, id, short_code: shortCode }, 201, allowedOrigin);
      } catch (err: any) {
        console.error('Create error:', err);
        if (err?.message?.includes('UNIQUE constraint')) {
          return jsonResp({ error: 'short_code already exists' }, 409, allowedOrigin);
        }
        return jsonResp({ error: 'Failed to create QR record' }, 500, allowedOrigin);
      }
    }

    // ---- Admin: PUT /api/qr/:code (update) ----
    const updateMatch = path.match(/^\/api\/qr\/([^\/]+)$/);
    if (updateMatch && request.method === 'PUT') {
      if (!checkAuth(request.headers.get('Authorization'), env.ADMIN_API_SECRET)) return unauthorizedResp(allowedOrigin);

      const code = sanitizeShortCode(decodeURIComponent(updateMatch[1]));

      try {
        const body: { target_url?: string; title?: string; is_active?: number } = await request.json();

        const now = new Date().toISOString();
        const updates: string[] = [];
        const values: (string | number | null)[] = [];

        if (body.target_url !== undefined) {
          if (!isValidUrl(body.target_url)) {
            return jsonResp({ error: 'target_url must be a valid http or https URL' }, 400, allowedOrigin);
          }
          updates.push('target_url = ?');
          values.push(body.target_url.trim());
        }
        if (body.title !== undefined) {
          updates.push('title = ?');
          values.push(sanitizeString(body.title, 120));
        }
        if (body.is_active !== undefined) {
          updates.push('is_active = ?');
          values.push(body.is_active);
        }

        if (updates.length === 0) {
          return jsonResp({ error: 'No fields to update' }, 400, allowedOrigin);
        }

        updates.push('updated_at = ?');
        values.push(now);
        values.push(code);

        const stmt = env.DB.prepare(`UPDATE qr_codes SET ${updates.join(', ')} WHERE short_code = ?`);
        const result = await stmt.bind(...values).run();

        if (result.meta?.changes === 0) {
          return jsonResp({ error: 'QR record not found' }, 404, allowedOrigin);
        }

        return jsonResp({ success: true, short_code: code }, 200, allowedOrigin);
      } catch (err) {
        console.error('Update error:', err);
        return jsonResp({ error: 'Failed to update QR record' }, 500, allowedOrigin);
      }
    }

    // ---- Admin: DELETE /api/qr/:code (delete) ----
    const deleteMatch = path.match(/^\/api\/qr\/([^\/]+)$/);
    if (deleteMatch && request.method === 'DELETE') {
      if (!checkAuth(request.headers.get('Authorization'), env.ADMIN_API_SECRET)) return unauthorizedResp(allowedOrigin);

      const code = sanitizeShortCode(decodeURIComponent(deleteMatch[1]));

      try {
        const stmt = env.DB.prepare('DELETE FROM qr_codes WHERE short_code = ?');
        const result = await stmt.bind(code).run();

        if (result.meta?.changes === 0) {
          return jsonResp({ error: 'QR record not found' }, 404, allowedOrigin);
        }

        return jsonResp({ success: true, short_code: code }, 200, allowedOrigin);
      } catch (err) {
        console.error('Delete error:', err);
        return jsonResp({ error: 'Failed to delete QR record' }, 500, allowedOrigin);
      }
    }

    // ---- 404 fallback ----
    return jsonResp({ error: 'Not found' }, 404, allowedOrigin);
  },
} as any;