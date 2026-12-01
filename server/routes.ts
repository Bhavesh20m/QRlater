import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Express, Request, Response, NextFunction } from 'express';
import { createRateLimiter, shouldRecordScan } from './rateLimit.ts';
import { generateGroundedCustomerReview } from './aiReviewService.ts';
import {
  createAiReviewDraftViaRest,
  createInternalReviewViaRest,
  fetchPublicAiReviewBundleViaRest,
  fetchPublicCardBySlug,
  isOwnerBootstrappedInFirestore,
  isOwnerInFirestore,
  recordReviewEventViaRest,
  recordScanEventViaRest,
  verifyBearerToken,
} from './firebaseVerify.ts';
import {
  checkAiReviewSchemaHealthInSupabase,
  createOwnerAccountInSupabase,
  createRetailerAccountInSupabase,
  deleteRetailerAccountInSupabase,
  fetchSupabasePublicCardBySlug,
  generateSupabaseAiReview,
  getOwnerReviewsOverviewInSupabase,
  getRetailerReviewsOverviewInSupabase,
  HttpServiceError,
  isOwnerBootstrappedInSupabase,
  isOwnerInSupabase,
  isSupabaseConfiguredOnServer,
  isSupabaseServiceRoleConfigured,
  recordSupabaseReviewVisit,
  recordSupabaseScanEvent,
  resetRetailerPasswordInSupabase,
  resolveSupabasePublicAiReviewBundle,
  saveOwnerAiReviewConfigInSupabase,
  saveRetailerCardReviewConfigInSupabase,
  submitSupabaseInternalReview,
  trackSupabaseGoogleReviewClick,
  updateRetailerReviewPermissionInSupabase,
  verifySupabaseBearerToken,
} from './supabaseVerify.ts';
import {
  generateSecureId,
  resolveEffectiveAiReviewConfig,
  sanitizeReviewFeedbackInput,
  validateConfirmPassword,
  validateDestinationUrl,
  validateEmail,
  validatePasswordStrength,
} from '../src/shared/validation.ts';

const bootstrapLimiter = createRateLimiter({ name: 'bootstrap', windowMs: 15 * 60 * 1000, maxRequests: 15 });
const publicCardLimiter = createRateLimiter({ name: 'publicCard', windowMs: 60 * 1000, maxRequests: 120 });
const publicReviewGenLimiter = createRateLimiter({ name: 'publicReviewGen', windowMs: 15 * 60 * 1000, maxRequests: 25 });
const publicReviewWriteLimiter = createRateLimiter({ name: 'publicReviewWrite', windowMs: 15 * 60 * 1000, maxRequests: 40 });
const ownerAdminLimiter = createRateLimiter({ name: 'ownerAdmin', windowMs: 15 * 60 * 1000, maxRequests: 60 });

// In-memory daily counter & dedupe guard used in Firebase REST mode (Supabase uses persistent DB counts + dedupe_hash)
const fbDailyCardCounts = new Map<string, number>();
const fbSubmittedHashes = new Set<string>();

const pendingRetailerCreates = new Set<string>();
const pendingOwnerCreates = new Set<string>();
const FALLBACK_PORTAL_SECRET_FILE = path.join(os.tmpdir(), 'qrlater-retailer-portal-secret.txt');
let cachedFallbackPortalSecret: string | null = null;

function getPersistedFallbackPortalSecret(): string {
  if (cachedFallbackPortalSecret) return cachedFallbackPortalSecret;
  try {
    if (fs.existsSync(FALLBACK_PORTAL_SECRET_FILE)) {
      const existing = fs.readFileSync(FALLBACK_PORTAL_SECRET_FILE, 'utf8').trim();
      if (existing.length >= 32) {
        cachedFallbackPortalSecret = existing;
        return existing;
      }
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(FALLBACK_PORTAL_SECRET_FILE, generated, { mode: 0o600 });
    cachedFallbackPortalSecret = generated;
    return generated;
  } catch {
    cachedFallbackPortalSecret = crypto.randomBytes(32).toString('hex');
    return cachedFallbackPortalSecret;
  }
}

function getPortalSigningKey(): string {
  return (
    process.env.RETAILER_PORTAL_SECRET?.trim() ||
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    process.env.OWNER_BOOTSTRAP_SECRET?.trim() ||
    getPersistedFallbackPortalSecret()
  );
}

function derivePortalToken(signingKey: string): string {
  return crypto
    .createHmac('sha256', signingKey)
    .update('qrlater-authorized-retailer-portal-v1')
    .digest('base64url')
    .slice(0, 32);
}

function getRetailerPortalToken(): string {
  return derivePortalToken(getPortalSigningKey());
}

function isValidRetailerPortalToken(providedToken: string): boolean {
  const trimmed = providedToken.trim();
  if (!trimmed || trimmed.length > 128) return false;

  const explicitPortalSecret = process.env.RETAILER_PORTAL_SECRET?.trim();
  if (explicitPortalSecret) {
    // Explicit RETAILER_PORTAL_SECRET allows intentional instant link rotation
    return timingSafeMatch(trimmed, derivePortalToken(explicitPortalSecret));
  }

  const candidateKeys = [
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim(),
    process.env.OWNER_BOOTSTRAP_SECRET?.trim(),
    getPersistedFallbackPortalSecret(),
  ].filter((k): k is string => Boolean(k));

  return candidateKeys.some((key) => timingSafeMatch(trimmed, derivePortalToken(key)));
}

function isLoopbackHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]' || h.endsWith('.localhost');
}

export function getCanonicalBaseUrl(req: Request): string {
  const protoHeader = req.headers['x-forwarded-proto'];
  const proto = typeof protoHeader === 'string' ? protoHeader.split(',')[0].trim() : req.protocol;
  const host =
    (typeof req.headers['x-forwarded-host'] === 'string'
      ? req.headers['x-forwarded-host'].split(',')[0].trim()
      : '') ||
    req.get('host') ||
    'localhost:3000';
  const requestBase = `${proto}://${host}`.replace(/\/+$/, '');

  const configured = [process.env.PUBLIC_APP_URL, process.env.APP_URL]
    .map((value) => (value || '').trim())
    .find((value) => value && /^https?:\/\//i.test(value));

  if (!configured) return requestBase;

  try {
    const configuredUrl = new URL(configured);
    const requestHostname = new URL(requestBase).hostname;
    // Local development: the port actually serving this request is authoritative.
    // A stale loopback APP_URL (e.g. localhost:3000 while running on another port)
    // otherwise mints shared Retailer Portal links that cannot be reached.
    // A loopback APP_URL is unreachable from a public host, so the live request
    // origin must win there as well as during local development.
    if (isLoopbackHostname(configuredUrl.hostname) || isLoopbackHostname(requestHostname)) {
      return requestBase;
    }
  } catch {
    return requestBase;
  }

  return configured.replace(/\/+$/, '');
}

function detectSource(req: Request): 'qr' | 'nfc' | 'direct_web' | 'unknown' {
  const src = String(req.query.src || req.query.source || '').toLowerCase();
  if (src === 'nfc') return 'nfc';
  if (src === 'qr') return 'qr';
  const referer = String(req.headers.referer || '');
  if (referer) return 'direct_web';
  return 'unknown';
}

function detectUserAgentType(req: Request): 'mobile' | 'desktop' | 'tablet' | 'unknown' {
  const ua = String(req.headers['user-agent'] || '').toLowerCase();
  if (!ua) return 'unknown';
  if (/ipad|tablet/.test(ua)) return 'tablet';
  if (/mobile|iphone|android/.test(ua)) return 'mobile';
  if (/mozilla|chrome|safari|firefox|edg/.test(ua)) return 'desktop';
  return 'unknown';
}

function timingSafeMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function registerRoutes(app: Express): void {
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      service: 'qrlater-enterprise',
      provider: isSupabaseConfiguredOnServer() ? 'supabase' : 'firebase',
    });
  });

  app.get('/api/config', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    const hasBootstrapSecret = Boolean(process.env.OWNER_BOOTSTRAP_SECRET?.trim());
    const useSupabase = isSupabaseConfiguredOnServer();
    let ownerBootstrapped = false;
    try {
      ownerBootstrapped = useSupabase
        ? await isOwnerBootstrappedInSupabase()
        : await isOwnerBootstrappedInFirestore('');
    } catch {
      ownerBootstrapped = false;
    }
    res.json({
      backendProvider: useSupabase ? 'supabase' : 'firebase',
      publicBaseUrl: getCanonicalBaseUrl(req),
      bootstrapSecretRequired: hasBootstrapSecret,
      retailerAdminReady: useSupabase ? isSupabaseServiceRoleConfigured() : false,
      ownerBootstrapped,
    });
  });

  app.post('/api/bootstrap/verify-secret', bootstrapLimiter, async (req: Request, res: Response) => {
    const useSupabase = isSupabaseConfiguredOnServer();
    const authHeader = req.headers.authorization || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

    let uid = '';
    let email = '';

    if (useSupabase) {
      const sbUser = await verifySupabaseBearerToken(req);
      if (!sbUser || !sbUser.email || !sbUser.email_confirmed_at) {
        res.status(401).json({ error: 'Verified Supabase authentication session is required.' });
        return;
      }
      uid = sbUser.id;
      email = sbUser.email;

      const alreadyBootstrapped = await isOwnerBootstrappedInSupabase(bearerToken);
      if (alreadyBootstrapped) {
        res.status(409).json({ error: 'An Owner has already been bootstrapped for this platform.' });
        return;
      }
    } else {
      const decoded = await verifyBearerToken(req);
      if (!decoded || !decoded.email_verified) {
        res.status(401).json({ error: 'Verified Firebase authentication token is required.' });
        return;
      }
      uid = decoded.uid;
      email = decoded.email || '';

      const alreadyBootstrapped = await isOwnerBootstrappedInFirestore(bearerToken);
      if (alreadyBootstrapped) {
        res.status(409).json({ error: 'An Owner has already been bootstrapped for this platform.' });
        return;
      }
    }

    const configuredSecret = process.env.OWNER_BOOTSTRAP_SECRET?.trim();
    if (configuredSecret) {
      const provided = typeof req.body?.secret === 'string' ? req.body.secret.trim() : '';
      if (!provided || !timingSafeMatch(provided, configuredSecret)) {
        res.status(403).json({ error: 'Invalid Owner bootstrap secret.' });
        return;
      }
    }

    res.json({ verified: true, uid, email });
  });

  // Owner-only: Create an active retailer account with strictly Email + Password
  app.post('/api/owner/retailers', ownerAdminLimiter, async (req: Request, res: Response) => {
    const useSupabase = isSupabaseConfiguredOnServer();
    if (!useSupabase) {
      res.status(503).json({
        error:
          'Server-side retailer provisioning is configured for Supabase (SUPABASE_SERVICE_ROLE_KEY). Direct user creation via Firebase Admin SDK is unavailable on Google-hosted Starter Tier projects.',
      });
      return;
    }

    const authHeader = req.headers.authorization || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const sbUser = await verifySupabaseBearerToken(req);
    if (!sbUser || !sbUser.email_confirmed_at) {
      res.status(401).json({ error: 'Valid Owner authentication session is required.' });
      return;
    }

    const callerIsOwner = await isOwnerInSupabase(sbUser.id, bearerToken);
    if (!callerIsOwner) {
      res.status(403).json({ error: 'Only the Platform Owner can create retailer accounts.' });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const bodyKeys = Object.keys(body);
    const allowedKeys = new Set(['email', 'password']);
    if (bodyKeys.some((k) => !allowedKeys.has(k))) {
      res.status(400).json({ error: 'Only email and password fields are accepted.' });
      return;
    }

    const rawEmail = typeof body.email === 'string' ? body.email : '';
    const rawPassword = typeof body.password === 'string' ? body.password : '';

    const emailCheck = validateEmail(rawEmail);
    if (!emailCheck.valid) {
      res.status(400).json({ error: emailCheck.error || 'Please enter a valid email address.' });
      return;
    }

    const passCheck = validatePasswordStrength(rawPassword);
    if (!passCheck.valid) {
      res.status(400).json({ error: passCheck.error || 'Password must be at least 8 characters.' });
      return;
    }

    if (pendingRetailerCreates.has(emailCheck.email)) {
      res.status(409).json({ error: 'Retailer creation is already in progress for this email.' });
      return;
    }

    pendingRetailerCreates.add(emailCheck.email);
    try {
      const created = await createRetailerAccountInSupabase({
        ownerUid: sbUser.id,
        email: emailCheck.email,
        password: rawPassword,
      });
      res.status(201).json({ retailer: created });
    } catch (err) {
      if (err instanceof HttpServiceError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('POST /api/owner/retailers failed:', err);
      res.status(500).json({ error: 'Unable to create retailer account.' });
    } finally {
      pendingRetailerCreates.delete(emailCheck.email);
    }
  });

  // Owner-only: Reset an existing retailer's password
  app.post('/api/owner/retailers/:retailerId/reset-password', ownerAdminLimiter, async (req: Request, res: Response) => {
    const useSupabase = isSupabaseConfiguredOnServer();
    if (!useSupabase) {
      res.status(503).json({
        error:
          'Server-side retailer password resets require Supabase (SUPABASE_SERVICE_ROLE_KEY). Direct Firebase Auth user updates are unavailable on Google-hosted Starter Tier projects.',
      });
      return;
    }

    const authHeader = req.headers.authorization || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const sbUser = await verifySupabaseBearerToken(req);
    if (!sbUser || !sbUser.email_confirmed_at) {
      res.status(401).json({ error: 'Valid Owner authentication session is required.' });
      return;
    }

    const callerIsOwner = await isOwnerInSupabase(sbUser.id, bearerToken);
    if (!callerIsOwner) {
      res.status(403).json({ error: 'Only the Platform Owner can reset retailer passwords.' });
      return;
    }

    const retailerId = String(req.params.retailerId || '').trim();
    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    const confirmPassword = typeof body.confirmPassword === 'string' ? body.confirmPassword : '';

    const check = validateConfirmPassword(newPassword, confirmPassword);
    if (!check.valid) {
      res.status(400).json({ error: check.error || 'Invalid password input.' });
      return;
    }

    try {
      const result = await resetRetailerPasswordInSupabase({
        ownerUid: sbUser.id,
        retailerId,
        newPassword,
      });
      res.json(result);
    } catch (err) {
      if (err instanceof HttpServiceError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('POST /api/owner/retailers/:id/reset-password failed:', err);
      res.status(500).json({ error: 'Unable to reset retailer password.' });
    }
  });

  // Owner-only: Permanently delete a retailer account and revoke its credentials
  app.delete('/api/owner/retailers/:retailerId', ownerAdminLimiter, async (req: Request, res: Response) => {
    const useSupabase = isSupabaseConfiguredOnServer();
    if (!useSupabase) {
      res.status(503).json({
        error:
          'Server-side retailer deletion requires Supabase (SUPABASE_SERVICE_ROLE_KEY). Direct Firebase Auth user deletion is unavailable on Starter Tier projects.',
      });
      return;
    }

    const authHeader = req.headers.authorization || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const sbUser = await verifySupabaseBearerToken(req);
    if (!sbUser || !sbUser.email_confirmed_at) {
      res.status(401).json({ error: 'Valid Owner authentication session is required.' });
      return;
    }

    const callerIsOwner = await isOwnerInSupabase(sbUser.id, bearerToken);
    if (!callerIsOwner) {
      res.status(403).json({ error: 'Only the Platform Owner can delete retailer accounts.' });
      return;
    }

    const retailerId = String(req.params.retailerId || '').trim();
    if (!retailerId) {
      res.status(400).json({ error: 'Retailer ID is required.' });
      return;
    }

    try {
      const result = await deleteRetailerAccountInSupabase({
        ownerUid: sbUser.id,
        retailerId,
      });
      res.json(result);
    } catch (err) {
      if (err instanceof HttpServiceError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('DELETE /api/owner/retailers/:id failed:', err);
      res.status(500).json({ error: 'Unable to delete retailer account.' });
    }
  });

  // Owner-only: Create an additional Owner account strictly from an existing authenticated Owner Dashboard session
  app.post('/api/owner/owners', ownerAdminLimiter, async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    const useSupabase = isSupabaseConfiguredOnServer();
    if (!useSupabase) {
      res.status(503).json({
        error:
          'Server-side Owner account creation requires Supabase (SUPABASE_SERVICE_ROLE_KEY). Direct user creation via Firebase Admin SDK is unavailable on Starter Tier projects.',
      });
      return;
    }

    const authHeader = req.headers.authorization || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const sbUser = await verifySupabaseBearerToken(req);
    if (!sbUser || !sbUser.email_confirmed_at) {
      res.status(401).json({ error: 'Valid Owner authentication session is required.' });
      return;
    }

    const callerIsOwner = await isOwnerInSupabase(sbUser.id, bearerToken);
    if (!callerIsOwner) {
      res.status(403).json({ error: 'Only an existing Platform Owner can create another Owner account.' });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const bodyKeys = Object.keys(body);
    const allowedKeys = new Set(['displayName', 'email', 'password', 'confirmPassword']);
    if (bodyKeys.some((k) => !allowedKeys.has(k))) {
      res.status(400).json({ error: 'Unexpected fields provided.' });
      return;
    }

    const displayName = typeof body.displayName === 'string' ? body.displayName.trim().slice(0, 120) : '';
    const rawEmail = typeof body.email === 'string' ? body.email : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const confirmPassword = typeof body.confirmPassword === 'string' ? body.confirmPassword : '';

    if (displayName.length < 2) {
      res.status(400).json({ error: 'Owner display name must be at least 2 characters.' });
      return;
    }

    const emailCheck = validateEmail(rawEmail);
    if (!emailCheck.valid) {
      res.status(400).json({ error: emailCheck.error || 'Please enter a valid email address.' });
      return;
    }

    const passCheck = validateConfirmPassword(password, confirmPassword);
    if (!passCheck.valid) {
      res.status(400).json({ error: passCheck.error || 'Passwords do not match or are too weak.' });
      return;
    }

    if (pendingOwnerCreates.has(emailCheck.email)) {
      res.status(409).json({ error: 'Owner account creation is already in progress for this email.' });
      return;
    }

    pendingOwnerCreates.add(emailCheck.email);
    try {
      const created = await createOwnerAccountInSupabase({
        ownerUid: sbUser.id,
        displayName,
        email: emailCheck.email,
        password,
      });
      res.status(201).json({ owner: created });
    } catch (err) {
      if (err instanceof HttpServiceError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('POST /api/owner/owners failed:', err);
      res.status(500).json({ error: 'Unable to create Owner account.' });
    } finally {
      pendingOwnerCreates.delete(emailCheck.email);
    }
  });

  // Owner-only: Retrieve the protected Retailer Portal URL that only the Owner shares with authorized retailers
  app.get('/api/owner/retailer-portal-link', ownerAdminLimiter, async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    const authHeader = req.headers.authorization || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const useSupabase = isSupabaseConfiguredOnServer();

    if (useSupabase) {
      const sbUser = await verifySupabaseBearerToken(req);
      if (!sbUser || !sbUser.email_confirmed_at) {
        res.status(401).json({ error: 'Valid Owner authentication session is required.' });
        return;
      }
      const callerIsOwner = await isOwnerInSupabase(sbUser.id, bearerToken);
      if (!callerIsOwner) {
        res.status(403).json({ error: 'Only the Platform Owner can access the Retailer Portal link.' });
        return;
      }
    } else {
      const decoded = await verifyBearerToken(req);
      if (!decoded || !decoded.email_verified) {
        res.status(401).json({ error: 'Valid Owner authentication session is required.' });
        return;
      }
      const callerIsOwner = await isOwnerInFirestore(decoded.uid, bearerToken);
      if (!callerIsOwner) {
        res.status(403).json({ error: 'Only the Platform Owner can access the Retailer Portal link.' });
        return;
      }
    }

    const token = getRetailerPortalToken();
    const portalPath = `/login?portal=${encodeURIComponent(token)}`;
    const portalUrl = `${getCanonicalBaseUrl(req)}${portalPath}`;
    res.json({ portalPath, portalUrl });
  });

  // Public verification endpoint: confirms whether a shared Retailer Portal link token is valid
  app.get('/api/portal/verify-retailer-link', publicCardLimiter, (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    const token = typeof req.query.token === 'string' ? req.query.token : '';
    res.json({ valid: isValidRetailerPortalToken(token) });
  });

  app.get('/api/public/cards/:slug', publicCardLimiter, async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');

    const slug = String(req.params.slug || '').trim();
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(slug)) {
      res.status(404).json({ error: 'Card not found.' });
      return;
    }

    const useSupabase = isSupabaseConfiguredOnServer();

    try {
      const card = useSupabase
        ? await fetchSupabasePublicCardBySlug(slug)
        : await fetchPublicCardBySlug(slug);
      if (!card) {
        res.status(404).json({ error: 'Card not found.' });
        return;
      }

      const skipTelemetry = req.query.peek === '1';
      if (!skipTelemetry && shouldRecordScan(req, slug) && card.cardCode) {
        const telemetry = {
          slug: card.slug,
          cardCode: card.cardCode,
          source: detectSource(req),
          userAgentType: detectUserAgentType(req),
        };
        if (useSupabase) {
          await recordSupabaseScanEvent(telemetry);
        } else {
          await recordScanEventViaRest(telemetry);
        }
      }

      if (card.destinationType === 'ai_review') {
        if (useSupabase) {
          const bundle = await resolveSupabasePublicAiReviewBundle(slug);
          if (bundle) {
            const { dailyCardLimit: _c, dailyGlobalLimit: _g, ...publicConfig } = bundle.config;
            card.aiReviewConfig = publicConfig;
          } else {
            const { dailyCardLimit: _c, dailyGlobalLimit: _g, ...fallbackConfig } =
              resolveEffectiveAiReviewConfig({
                cardProfile: card.profileData,
                cardName: card.cardName,
              });
            card.aiReviewConfig = fallbackConfig;
          }
        } else {
          const fbBundle = await fetchPublicAiReviewBundleViaRest(slug);
          if (fbBundle) {
            card.aiReviewConfig = fbBundle.config;
          } else {
            const { dailyCardLimit: _c, dailyGlobalLimit: _g, ...fallbackConfig } =
              resolveEffectiveAiReviewConfig({
                cardProfile: card.profileData,
                cardName: card.cardName,
              });
            card.aiReviewConfig = fallbackConfig;
          }
        }
      }

      // Return ONLY non-PII public routing metadata
      res.json({ card });
    } catch (err) {
      console.error('Public card resolve error:', err);
      res.status(500).json({ error: 'Unable to resolve card at this time.' });
    }
  });

  // ============================================================================
  // AI REVIEW EXPERIENCE: PUBLIC ENDPOINTS
  // ============================================================================

  app.post('/api/public/reviews/:slug/visit', publicCardLimiter, async (req: Request, res: Response) => {
    const slug = String(req.params.slug || '').trim();
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(slug)) {
      res.status(404).json({ error: 'Card not found.' });
      return;
    }

    const useSupabase = isSupabaseConfiguredOnServer();
    try {
      if (useSupabase) {
        await recordSupabaseReviewVisit(slug);
      } else {
        const card = await fetchPublicCardBySlug(slug);
        if (
          card &&
          (card.status === 'Activated' || card.status === 'Change Requested') &&
          card.destinationType === 'ai_review'
        ) {
          const bundle = await fetchPublicAiReviewBundleViaRest(slug);
          await recordReviewEventViaRest({
            cardId: bundle?.cardId || slug,
            cardCode: card.cardCode,
            slug: card.slug,
            retailerId: bundle?.retailerId,
            retailerUid: bundle?.retailerUid,
            eventType: 'page_visit',
          });
        }
      }
      res.json({ ok: true });
    } catch (err) {
      console.warn('POST /api/public/reviews/:slug/visit warning:', err);
      res.json({ ok: true });
    }
  });

  app.post('/api/public/reviews/:slug/generate', publicReviewGenLimiter, async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    const slug = String(req.params.slug || '').trim();
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(slug)) {
      res.status(404).json({ error: 'Card not found.' });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const useSupabase = isSupabaseConfiguredOnServer();

    try {
      if (useSupabase) {
        const result = await generateSupabaseAiReview({
          slug,
          rating: body.rating,
          language: body.language,
          selectedTags: body.selectedTags,
          voiceTranscript: body.voiceTranscript,
        });
        res.json(result);
        return;
      }

      // Firebase mode — fetch the card and its review config in parallel.
      const [card, bundle] = await Promise.all([
        fetchPublicCardBySlug(slug),
        fetchPublicAiReviewBundleViaRest(slug).catch(() => null),
      ]);
      if (!card) {
        res.status(404).json({ error: 'Card not found.' });
        return;
      }
      if (card.status !== 'Activated' && card.status !== 'Change Requested') {
        res.status(403).json({ error: 'This card is not currently active.' });
        return;
      }
      if (card.destinationType !== 'ai_review') {
        res.status(400).json({ error: 'This card is not set to AI Review Experience mode.' });
        return;
      }

      const effectiveCfg = bundle?.config ?? resolveEffectiveAiReviewConfig({
        cardProfile: card.profileData,
        cardName: card.cardName,
      });
      if (!effectiveCfg.enabled) {
        res.status(403).json({ error: 'AI Review Experience is disabled for this card.' });
        return;
      }

      const check = sanitizeReviewFeedbackInput({
        rating: body.rating,
        language: body.language,
        selectedTags: body.selectedTags,
        voiceTranscript: body.voiceTranscript,
      });
      if (!check.valid) {
        res.status(400).json({ error: check.error || 'Invalid feedback input.' });
        return;
      }
      if (!effectiveCfg.supportedLanguages.includes(check.language)) {
        res.status(400).json({ error: 'Selected language is not enabled for this card.' });
        return;
      }

      const dateKey = new Date().toISOString().slice(0, 10);
      const cardLimit = bundle?.dailyCardLimit ?? 30;
      const counterKey = `${dateKey}:${slug}`;
      const usedToday = fbDailyCardCounts.get(counterKey) || 0;
      if (usedToday >= cardLimit) {
        res.status(429).json({
          error: 'Daily AI generation limit reached for this card. You can still write or edit your review directly below.',
        });
        return;
      }

      const generated = await generateGroundedCustomerReview({
        businessName: effectiveCfg.businessName,
        language: check.language,
        writingStyle: effectiveCfg.writingStyle,
        rating: check.rating,
        selectedTags: check.selectedTags,
        voiceTranscript: effectiveCfg.allowVoiceInput ? check.voiceTranscript : '',
      });

      fbDailyCardCounts.set(counterKey, usedToday + 1);
      const draftId = generateSecureId('drf', 16);
      // Persist the draft + analytics after responding so the customer never waits on writes.
      void Promise.all([
        createAiReviewDraftViaRest({
          id: draftId,
          cardId: bundle?.cardId || slug,
          cardCode: card.cardCode,
          slug: card.slug,
          retailerId: bundle?.retailerId,
          retailerUid: bundle?.retailerUid,
          language: check.language,
          rating: check.rating,
          selectedTags: check.selectedTags,
          generatedText: generated.text,
          modelName: generated.modelName,
        }),
        recordReviewEventViaRest({
          cardId: bundle?.cardId || slug,
          cardCode: card.cardCode,
          slug: card.slug,
          retailerId: bundle?.retailerId,
          retailerUid: bundle?.retailerUid,
          eventType: 'ai_generated',
          rating: check.rating,
          language: check.language,
          draftId,
        }),
      ]).catch((persistErr) => {
        console.warn('AI review draft persistence warning:', persistErr);
      });

      res.json({
        draftId,
        reviewText: generated.text,
        modelName: generated.modelName,
        remainingCardToday: Math.max(0, cardLimit - (usedToday + 1)),
      });
    } catch (err) {
      if (err instanceof HttpServiceError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('POST /api/public/reviews/:slug/generate failed:', err);
      res.status(500).json({ error: 'Unable to generate review right now.' });
    }
  });

  app.post('/api/public/reviews/:slug/submit', publicReviewWriteLimiter, async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    const slug = String(req.params.slug || '').trim();
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(slug)) {
      res.status(404).json({ error: 'Card not found.' });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const useSupabase = isSupabaseConfiguredOnServer();

    try {
      if (useSupabase) {
        const result = await submitSupabaseInternalReview({
          slug,
          draftId: body.draftId,
          rating: body.rating,
          language: body.language,
          selectedTags: body.selectedTags,
          reviewText: body.reviewText,
          honestyConfirmed: body.honestyConfirmed,
        });
        res.status(201).json(result);
        return;
      }

      const card = await fetchPublicCardBySlug(slug);
      if (!card) {
        res.status(404).json({ error: 'Card not found.' });
        return;
      }
      if (card.status !== 'Activated' && card.status !== 'Change Requested') {
        res.status(403).json({ error: 'This card is not active.' });
        return;
      }
      if (card.destinationType !== 'ai_review') {
        res.status(400).json({ error: 'This card is not in AI Review Experience mode.' });
        return;
      }
      const bundle = await fetchPublicAiReviewBundleViaRest(slug);
      const effectiveCfg = bundle?.config ?? resolveEffectiveAiReviewConfig({
        cardProfile: card.profileData,
        cardName: card.cardName,
      });
      if (!effectiveCfg.enabled || !effectiveCfg.allowInternalReviews) {
        res.status(403).json({ error: 'Internal platform reviews are disabled for this business.' });
        return;
      }
      if (body.honestyConfirmed !== true) {
        res.status(400).json({ error: 'Please confirm that the review honestly reflects your actual experience.' });
        return;
      }

      const check = sanitizeReviewFeedbackInput({
        rating: body.rating,
        language: body.language,
        selectedTags: body.selectedTags,
      });
      if (!check.valid) {
        res.status(400).json({ error: check.error || 'Invalid feedback fields.' });
        return;
      }
      const rawText = typeof body.reviewText === 'string' ? body.reviewText.trim().slice(0, 2000) : '';
      if (rawText.length < 3) {
        res.status(400).json({ error: 'Please enter at least 3 characters for your review.' });
        return;
      }

      const draftId =
        typeof body.draftId === 'string' && /^[a-zA-Z0-9_-]{4,128}$/.test(body.draftId)
          ? body.draftId
          : undefined;
      const dedupeKey = draftId
        ? `draft:${slug}:${draftId}`
        : `text:${slug}:${check.rating}:${rawText.toLowerCase()}`;
      const dedupeHash = crypto.createHash('sha256').update(dedupeKey).digest('hex');
      if (fbSubmittedHashes.has(dedupeHash)) {
        res.status(409).json({ error: 'This review has already been submitted. Thank you!' });
        return;
      }

      const reviewId = generateSecureId('irev', 16);
      await createInternalReviewViaRest({
        id: reviewId,
        draftId,
        cardId: bundle?.cardId || slug,
        cardCode: card.cardCode,
        slug: card.slug,
        retailerId: bundle?.retailerId,
        retailerUid: bundle?.retailerUid,
        businessName: effectiveCfg.businessName,
        language: check.language,
        rating: check.rating,
        selectedTags: check.selectedTags,
        reviewText: rawText,
      });
      fbSubmittedHashes.add(dedupeHash);

      await recordReviewEventViaRest({
        cardId: bundle?.cardId || slug,
        cardCode: card.cardCode,
        slug: card.slug,
        retailerId: bundle?.retailerId,
        retailerUid: bundle?.retailerUid,
        eventType: 'internal_submitted',
        rating: check.rating,
        language: check.language,
        draftId,
      });

      res.status(201).json({ reviewId });
    } catch (err) {
      if (err instanceof HttpServiceError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('POST /api/public/reviews/:slug/submit failed:', err);
      res.status(500).json({ error: 'Unable to submit review right now.' });
    }
  });

  app.post('/api/public/reviews/:slug/google-click', publicReviewWriteLimiter, async (req: Request, res: Response) => {
    const slug = String(req.params.slug || '').trim();
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(slug)) {
      res.status(404).json({ error: 'Card not found.' });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const useSupabase = isSupabaseConfiguredOnServer();

    try {
      if (useSupabase) {
        const result = await trackSupabaseGoogleReviewClick({
          slug,
          draftId: body.draftId,
          rating: body.rating,
          language: body.language,
        });
        res.json(result);
        return;
      }

      const card = await fetchPublicCardBySlug(slug);
      if (card && (card.status === 'Activated' || card.status === 'Change Requested') && card.destinationType === 'ai_review') {
        const bundle = await fetchPublicAiReviewBundleViaRest(slug);
        const numRating = Number(body.rating);
        const validRating = Number.isInteger(numRating) && numRating >= 1 && numRating <= 5 ? numRating : undefined;
        const validLang =
          typeof body.language === 'string' && ['en', 'hi', 'mr', 'hinglish'].includes(body.language)
            ? (body.language as 'en' | 'hi' | 'mr' | 'hinglish')
            : undefined;
        await recordReviewEventViaRest({
          cardId: bundle?.cardId || slug,
          cardCode: card.cardCode,
          slug: card.slug,
          retailerId: bundle?.retailerId,
          retailerUid: bundle?.retailerUid,
          eventType: 'google_click',
          rating: validRating,
          language: validLang,
          draftId: typeof body.draftId === 'string' ? body.draftId : undefined,
        });
      }
      res.json({ ok: true });
    } catch {
      res.json({ ok: true });
    }
  });

  // ============================================================================
  // AI REVIEW SYSTEM: OWNER & RETAILER MANAGEMENT ENDPOINTS (SUPABASE)
  // ============================================================================

  app.get('/api/owner/reviews/schema-health', ownerAdminLimiter, async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    if (!isSupabaseConfiguredOnServer()) {
      res.json({ healthy: true, missingTables: [], printingHealthy: true, missingPrintingTables: [] });
      return;
    }
    const authHeader = req.headers.authorization || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const sbUser = await verifySupabaseBearerToken(req);
    if (!sbUser || !sbUser.email_confirmed_at) {
      res.status(401).json({ error: 'Valid Owner authentication session is required.' });
      return;
    }
    if (!(await isOwnerInSupabase(sbUser.id, bearerToken))) {
      res.status(403).json({ error: 'Only the Platform Owner can check database schema health.' });
      return;
    }
    try {
      const status = await checkAiReviewSchemaHealthInSupabase();
      res.json(status);
    } catch (err) {
      if (err instanceof HttpServiceError) {
        res.status(err.status).json({ error: err.message, code: err.code, details: err.details });
        return;
      }
      res.status(500).json({ error: 'Unable to check AI Review database schema health.' });
    }
  });

  app.get('/api/owner/reviews/overview', ownerAdminLimiter, async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    if (!isSupabaseConfiguredOnServer()) {
      res.status(503).json({ error: 'Use Firestore direct overview on Starter Firebase mode.' });
      return;
    }
    const authHeader = req.headers.authorization || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const sbUser = await verifySupabaseBearerToken(req);
    if (!sbUser || !sbUser.email_confirmed_at) {
      res.status(401).json({ error: 'Valid Owner authentication session is required.' });
      return;
    }
    if (!(await isOwnerInSupabase(sbUser.id, bearerToken))) {
      res.status(403).json({ error: 'Only the Platform Owner can access AI Review overview.' });
      return;
    }
    try {
      const overview = await getOwnerReviewsOverviewInSupabase();
      res.json(overview);
    } catch (err) {
      if (err instanceof HttpServiceError) {
        res.status(err.status).json({ error: err.message, code: err.code, details: err.details });
        return;
      }
      res.status(500).json({ error: 'Unable to load AI review overview.' });
    }
  });

  app.put('/api/owner/reviews/config', ownerAdminLimiter, async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    if (!isSupabaseConfiguredOnServer()) {
      res.status(503).json({ error: 'Use Firestore config service on Starter Firebase mode.' });
      return;
    }
    const authHeader = req.headers.authorization || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const sbUser = await verifySupabaseBearerToken(req);
    if (!sbUser || !sbUser.email_confirmed_at) {
      res.status(401).json({ error: 'Valid Owner authentication session is required.' });
      return;
    }
    if (!(await isOwnerInSupabase(sbUser.id, bearerToken))) {
      res.status(403).json({ error: 'Only the Platform Owner can update AI Review settings.' });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const scopeType = body.scopeType as 'global' | 'retailer' | 'card';
    const scopeId = typeof body.scopeId === 'string' ? body.scopeId : 'global';
    const patch = (body.config && typeof body.config === 'object' ? body.config : body) as Record<string, unknown>;

    try {
      const config = await saveOwnerAiReviewConfigInSupabase({
        ownerUid: sbUser.id,
        scopeType,
        scopeId,
        patch,
      });
      res.json({ config });
    } catch (err) {
      if (err instanceof HttpServiceError) {
        res.status(err.status).json({ error: err.message, code: err.code, details: err.details });
        return;
      }
      res.status(500).json({ error: 'Unable to save AI Review configuration.' });
    }
  });

  app.put('/api/owner/retailers/:retailerId/review-permission', ownerAdminLimiter, async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    if (!isSupabaseConfiguredOnServer()) {
      res.status(503).json({ error: 'Use Firestore permission toggle on Starter Firebase mode.' });
      return;
    }
    const authHeader = req.headers.authorization || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const sbUser = await verifySupabaseBearerToken(req);
    if (!sbUser || !sbUser.email_confirmed_at) {
      res.status(401).json({ error: 'Valid Owner authentication session is required.' });
      return;
    }
    if (!(await isOwnerInSupabase(sbUser.id, bearerToken))) {
      res.status(403).json({ error: 'Only the Platform Owner can manage retailer permissions.' });
      return;
    }
    const retailerId = String(req.params.retailerId || '').trim();
    const allowAiReviewConfig = Boolean(req.body?.allowAiReviewConfig);
    try {
      await updateRetailerReviewPermissionInSupabase({
        ownerUid: sbUser.id,
        retailerId,
        allowAiReviewConfig,
      });
      res.json({ ok: true });
    } catch (err) {
      if (err instanceof HttpServiceError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Unable to update retailer AI review permission.' });
    }
  });

  app.get('/api/retailer/reviews/overview', ownerAdminLimiter, async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    if (!isSupabaseConfiguredOnServer()) {
      res.status(503).json({ error: 'Use Firestore scoped retailer overview on Starter Firebase mode.' });
      return;
    }
    const sbUser = await verifySupabaseBearerToken(req);
    if (!sbUser || !sbUser.email_confirmed_at) {
      res.status(401).json({ error: 'Valid authentication session is required.' });
      return;
    }
    try {
      const overview = await getRetailerReviewsOverviewInSupabase(sbUser.id);
      res.json(overview);
    } catch (err) {
      if (err instanceof HttpServiceError) {
        res.status(err.status).json({ error: err.message, code: err.code, details: err.details });
        return;
      }
      res.status(500).json({ error: 'Unable to load retailer review overview.' });
    }
  });

  app.put('/api/retailer/cards/:cardId/review-config', ownerAdminLimiter, async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    if (!isSupabaseConfiguredOnServer()) {
      res.status(503).json({ error: 'Use Firestore card review config update on Starter Firebase mode.' });
      return;
    }
    const sbUser = await verifySupabaseBearerToken(req);
    if (!sbUser || !sbUser.email_confirmed_at) {
      res.status(401).json({ error: 'Valid authentication session is required.' });
      return;
    }
    const cardId = String(req.params.cardId || '').trim();
    const patch = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    try {
      const config = await saveRetailerCardReviewConfigInSupabase({
        retailerUid: sbUser.id,
        cardId,
        patch,
      });
      res.json({ config });
    } catch (err) {
      if (err instanceof HttpServiceError) {
        res.status(err.status).json({ error: err.message, code: err.code, details: err.details });
        return;
      }
      res.status(500).json({ error: 'Unable to save card AI Review configuration.' });
    }
  });

  // Permanent dynamic route shared by BOTH printed QR codes and NFC tags: /c/:slug
  app.get('/c/:slug', publicCardLimiter, async (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');

    const slug = String(req.params.slug || '').trim();
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(slug)) {
      next();
      return;
    }

    const useSupabase = isSupabaseConfiguredOnServer();

    try {
      const card = useSupabase
        ? await fetchSupabasePublicCardBySlug(slug)
        : await fetchPublicCardBySlug(slug);
      if (!card) {
        next();
        return;
      }

      if (
        (card.status === 'Activated' || card.status === 'Change Requested') &&
        card.destinationType === 'direct_url' &&
        card.directUrl
      ) {
        const urlCheck = validateDestinationUrl(card.directUrl, true);
        if (urlCheck.valid && urlCheck.normalizedUrl) {
          if (shouldRecordScan(req, slug) && card.cardCode) {
            const telemetry = {
              slug: card.slug,
              cardCode: card.cardCode,
              source: detectSource(req),
              userAgentType: detectUserAgentType(req),
            };
            if (useSupabase) {
              await recordSupabaseScanEvent(telemetry);
            } else {
              await recordScanEventViaRest(telemetry);
            }
          }
          res.redirect(302, urlCheck.normalizedUrl);
          return;
        }
      }

      // Digital Profile, Inactive, Suspended, Archived, or 404 renders via the SPA route /c/:slug
      next();
    } catch (err) {
      console.error('GET /c/:slug handler error:', err);
      next();
    }
  });
}
