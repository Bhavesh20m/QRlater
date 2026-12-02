# Cloudflare Worker + D1 QR Redirect Engine - Deployment Checklist

## 1. Create D1 Database (one-time setup)

### Option A: Via Wrangler CLI
```bash
# From the cloudflare-worker directory
cd cloudflare-worker

# Create the D1 database
npx wrangler d1 create qrlater-qr-db

# Note the returned database_id - you'll need this for wrangler.toml

# Apply the schema
npx wrangler d1 execute qrlater-qr-db --file=./schema.sql

# Or set the database_id in wrangler.toml after creation
```

### Option B: Via Cloudflare Dashboard
1. Go to Cloudflare Dashboard > Workers & Pages > Your Worker > Settings > D1
2. Click "Create a new D1 database"
3. Name: `qrlater-qr-db`
4. Go to "Console" tab
5. Click "Run script" and paste the contents of `cloudflare-worker/schema.sql`
6. Save

### Update `wrangler.toml`
Replace `<DATABASE_ID>` in `cloudflare-worker/wrangler.toml` with the actual database ID from step 1:
```toml
[[d1_databases]]
binding = "DB"
database_name = "qrlater-qr-db"
database_id = "<ACTUAL_DATABASE_ID>"
```

## 2. Set Environment Variables in Antideploy

Add these to your Antideploy app environment (via the Antideploy dashboard or .antideploy.json):

```env
# Cloudflare Worker URL (required for QR redirect engine)
VITE_CLOUDFLARE_WORKER_URL="https://qrlater-qr-redirect.your-subdomain.workers.dev"

# Admin API secret (required for create/update/delete API endpoints)
# Generate a strong random string: openssl rand -hex 32
VITE_ADMIN_API_SECRET="sk_live_YOUR_ADMIN_SECRET_HERE"
```

## 3. Set Worker Secret (Cloudflare Dashboard)

1. Go to Cloudflare Dashboard > Workers & Pages > Your Worker > Settings > Variables
2. Click "Add variable"
   - Name: `ADMIN_API_SECRET`
   - Value: same value as `VITE_ADMIN_API_SECRET` above
   - Environment: production (and preview if testing)
3. Save

## 4. Deploy the Worker

```bash
cd cloudflare-worker
npx wrangler deploy
```

Verify deployment:
```bash
npx wrangler qr redirect your-worker-subdomain.workers.dev /health
# Should return: {"status":"ok"}

npx wrangler qr redirect your-worker-subdomain.workers.dev /r/TESTCODE
# Should return 404 (code doesn't exist yet) or redirect if it was created via API
```

## 5. Test the Endpoints

### Health check (no auth required)
```
GET https://your-worker.subdomain.workers.dev/health
# Expected: {"status":"ok"}
```

### Public redirect (no auth required)
```
GET https://your-worker.subdomain.workers.dev/r/SHORTCODE
# If code exists and is_active=1: returns 302 redirect to target_url
# If code doesn't exist: returns HTML fallback page
# If code is inactive: returns inactive HTML fallback page
```

### Admin API - Create QR (Bearer auth required)
```
POST https://your-worker.subdomain.workers.dev/api/qr
Authorization: Bearer sk_live_YOUR_ADMIN_SECRET_HERE
Content-Type: application/json

Body:
{
  "short_code": "ABC123",
  "target_url": "https://example.com/permanent-page",
  "title": "My QR Code",
  "is_active": true
}
# Expected: { "success": true, "id": "...", "short_code": "ABC123" }
```

### Admin API - List all QR (Bearer auth required)
```
GET https://your-worker.subdomain.workers.dev/api/qr
Authorization: Bearer sk_live_YOUR_ADMIN_SECRET_HERE
# Expected: { "records": [...], "count": N }
```

### Admin API - Update QR status (Bearer auth required)
```
PUT https://your-worker.subdomain.workers.dev/api/qr/ABC123
Authorization: Bearer sk_live_YOUR_ADMIN_SECRET_HERE
Content-Type: application/json

Body:
{
  "is_active": false
}
# Expected: { "success": true }
```

### Admin API - Delete QR (Bearer auth required)
```
DELETE https://your-worker.subdomain.workers.dev/api/qr/ABC123
Authorization: Bearer sk_live_YOUR_ADMIN_SECRET_HERE
# Expected: { "success": true, "short_code": "ABC123" }
```

## 6. Frontend Integration

### QR Code Generator URL
The `getCloudflareRedirectUrl(shortCode)` function in `src/lib/cloudflareQr.ts` now generates:
- **With Cloudflare configured**: `${VITE_CLOUDFLARE_WORKER_URL}/r/${shortCode}`
- **Without Cloudflare configured**: Falls back to `/c/${shortCode}` (existing behavior)

### Dashboard scan_count display
```tsx
import { getCloudflareScanCount } from '@/lib/cloudflareQr';

// In your dashboard component
const scanCount = await getCloudflareScanCount('ABC123');
// Returns number of scans from D1, or 0 if not configured
```

### Safety fallback pattern
```tsx
import { useCloudflareFallback, getCloudflareRedirectUrl } from '@/lib/cloudflareQr';

// Render condition
if (useCloudflareFallback()) {
  // Show existing /c/:slug UI
  <a href={`/c/${card.slug}`}>View permanent card</a>
} else {
  // Show Cloudflare Worker UI
  <a href={getCloudflareRedirectUrl(shortCode)}>View QR redirect</a>
}
```

## 7. Verify No Breaks

1. Run `npm run lint` - should pass
2. Run `npx tsc --noEmit` - should pass with zero errors
3. Run `npm run build` - should succeed
4. Start dev server: `npm run dev`
5. Test that existing /c/:slug URLs still work
6. Test that new /r/:shortCode URLs work when Cloudflare is configured
7. Test fallback when Cloudflare env vars are missing

## Rollback Plan

If anything goes wrong:
1. Remove `VITE_CLOUDFLARE_WORKER_URL` and `VITE_ADMIN_API_SECRET` from Antideploy env
2. The frontend automatically falls back to `/c/:slug` URLs
3. The existing live website UI is completely unaffected
4. Cloudflare Worker can be undeployed via `npx wrangler undeploy`