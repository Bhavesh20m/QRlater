import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

interface Bucket {
  timestamps: number[];
}

const rateBuckets = new Map<string, Bucket>();
const recentScanCache = new Map<string, number>();

const PROCESS_SALT = crypto.randomBytes(16).toString('hex');

export function getClientKey(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  const rawIp =
    typeof forwarded === 'string' && forwarded.length > 0
      ? forwarded.split(',')[0].trim()
      : req.ip || 'unknown';
  // Never store raw IP addresses; use a process-scoped HMAC digest
  return crypto.createHmac('sha256', PROCESS_SALT).update(rawIp).digest('hex').slice(0, 24);
}

export function createRateLimiter(options: {
  name: string;
  windowMs: number;
  maxRequests: number;
}) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const key = `${options.name}:${getClientKey(req)}`;
    const now = Date.now();
    const cutoff = now - options.windowMs;

    let bucket = rateBuckets.get(key);
    if (!bucket) {
      bucket = { timestamps: [] };
      rateBuckets.set(key, bucket);
    }

    bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);
    if (bucket.timestamps.length >= options.maxRequests) {
      res.status(429).json({
        error: 'Too many requests. Please wait a moment before trying again.',
      });
      return;
    }

    bucket.timestamps.push(now);

    // Opportunistic cleanup to keep memory bounded
    if (rateBuckets.size > 5000) {
      for (const [k, b] of rateBuckets.entries()) {
        if (b.timestamps.length === 0 || b.timestamps[b.timestamps.length - 1] <= cutoff) {
          rateBuckets.delete(k);
        }
      }
    }

    next();
  };
}

export function shouldRecordScan(req: Request, slug: string): boolean {
  if (req.method !== 'GET') return false;

  // Skip automated browser prefetch/link-preview bots when clearly indicated
  const purpose = String(req.headers['purpose'] || req.headers['sec-purpose'] || '').toLowerCase();
  if (purpose.includes('prefetch')) {
    return false;
  }

  const ua = String(req.headers['user-agent'] || '').toLowerCase();
  if (/bot|crawler|spider|preview|slurp|lighthouse|uptime/.test(ua)) {
    return false;
  }

  // Deduplicate rapid double-fires from the same client on the same slug within 4 seconds
  const clientHash = getClientKey(req);
  const cacheKey = `${clientHash}:${slug}`;
  const now = Date.now();
  const lastSeen = recentScanCache.get(cacheKey);
  if (lastSeen && now - lastSeen < 4000) {
    return false;
  }

  recentScanCache.set(cacheKey, now);
  if (recentScanCache.size > 10000) {
    const cutoff = now - 10000;
    for (const [k, ts] of recentScanCache.entries()) {
      if (ts < cutoff) recentScanCache.delete(k);
    }
  }

  return true;
}
