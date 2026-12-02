// QRLater Cloudflare Worker QR Integration
// -------------------------------
// Usage:
//   - Add env vars: VITE_CLOUDFLARE_WORKER_URL, VITE_ADMIN_API_SECRET (optional, can be set in Antideploy)
//   - Use getCloudflareRedirectUrl(shortCode) instead of buildPermanentCardUrl(baseUrl, slug)
//   - Use syncQrToCloudflare(qrRecord) to sync QR creation to D1 (optional backup)
//   - useCloudflareFallback() returns true if env vars are missing, so you can fallback UI
//
// Safety:
//   - If CLOUDFLARE_WORKER_URL is not set, all functions return the standard /c/:slug URL
//   - No UI breaks - functions always return a valid string
//   - Admin API calls only happen when explicitly triggered

export interface CloudflareQrRecord {
  short_code: string;
  target_url: string;
  title: string | null;
  is_active: boolean;
  scan_count: number;
}

export interface CloudflareQrSyncResult {
  success: boolean;
  cloudflareId?: string;
  error?: string;
}

/**
 * Returns the Cloudflare Worker redirect URL for a short code.
 * If env vars are missing, returns the standard /c/:slug URL as fallback.
 */
export function getCloudflareRedirectUrl(shortCode: string): string {
  const workerUrl = typeof window !== 'undefined'
    ? (import.meta.env?.VITE_CLOUDFLARE_WORKER_URL || '')
    : (process?.env?.VITE_CLOUDFLARE_WORKER_URL || '');

  if (!workerUrl) {
    // Fallback to standard URL format (existing behavior)
    return `/c/${shortCode}`;
  }

  // Ensure no trailing slash, add /r/ prefix
  const base = workerUrl.replace(/\/+$/, '');
  return `${base}/r/${shortCode}`;
}

/**
 * Checks if Cloudflare Worker integration is configured.
 * Returns true if env vars are missing and we should fallback to existing behavior.
 */
export function useCloudflareFallback(): boolean {
  const workerUrl = typeof window !== 'undefined'
    ? (import.meta.env?.VITE_CLOUDFLARE_WORKER_URL || '')
    : (process?.env?.VITE_CLOUDFLARE_WORKER_URL || '');

  return !workerUrl || workerUrl.trim() === '';
}

/**
 * Fetches the scan_count from Cloudflare D1 for a short code.
 * Returns 0 if not found, env vars missing, or on error.
 */
export async function getCloudflareScanCount(shortCode: string): Promise<number> {
  const workerUrl = typeof window !== 'undefined'
    ? (import.meta.env?.VITE_CLOUDFLARE_WORKER_URL || '')
    : (process?.env?.VITE_CLOUDFLARE_WORKER_URL || '');

  if (!workerUrl || workerUrl.trim() === '') {
    return 0;
  }

  try {
    const response = await fetch(`${workerUrl}/api/qr`, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...(typeof import.meta.env !== 'undefined' && import.meta.env.VITE_ADMIN_API_SECRET
          ? { Authorization: `Bearer ${import.meta.env.VITE_ADMIN_API_SECRET}` }
          : {}),
      },
    });

    if (!response.ok) {
      const text = await response.text();
      console.warn('Cloudflare QR API error:', response.status, text);
      return 0;
    }

    const data = await response.json();
    const record = data.records?.find((r: any) => r.short_code === shortCode);
    return record?.scan_count ?? 0;
  } catch (err) {
    console.error('Failed to fetch scan count from Cloudflare:', err);
    return 0;
  }
}

/**
 * Syncs a QR record to the Cloudflare Worker D1 database.
 * Use this after creating a QR in Supabase as a backup sync.
 */
export async function syncQrToCloudflare(
  record: CloudflareQrRecord,
  adminSecret?: string
): Promise<CloudflareQrSyncResult> {
  const workerUrl = typeof window !== 'undefined'
    ? (import.meta.env?.VITE_CLOUDFLARE_WORKER_URL || '')
    : (process?.env?.VITE_CLOUDFLARE_WORKER_URL || '');

  if (!workerUrl || workerUrl.trim() === '') {
    return { success: false, error: 'Cloudflare Worker URL not configured' };
  }

  if (!adminSecret) {
    // Try to read from env if not provided
    adminSecret = typeof window !== 'undefined'
      ? import.meta.env?.VITE_ADMIN_API_SECRET || ''
      : process?.env?.VITE_ADMIN_API_SECRET || '';
  }

  if (!adminSecret || adminSecret.trim() === '') {
    return { success: false, error: 'Admin API secret not configured' };
  }

  try {
    const response = await fetch(`${workerUrl}/api/qr`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminSecret}`,
      },
      body: JSON.stringify({
        short_code: record.short_code,
        target_url: record.target_url,
        title: record.title ?? null,
        is_active: record.is_active ? 1 : 0,
      }),
    });

    const data = await response.json();

    if (!response.ok) {
      return { success: false, error: data.error || `API error: ${response.status}` };
    }

    return { success: true, cloudflareId: data.id };
  } catch (err) {
    console.error('Failed to sync QR to Cloudflare:', err);
    return { success: false, error: (err as Error).message || 'Network error' };
  }
}

/**
 * Fetches all QR records from Cloudflare D1 and returns them sorted.
 * Useful for dashboard display.
 */
export async function fetchCloudflareQrRecords(
  adminSecret?: string
): Promise<CloudflareQrRecord[]> {
  const workerUrl = typeof window !== 'undefined'
    ? (import.meta.env?.VITE_CLOUDFLARE_WORKER_URL || '')
    : (process?.env?.VITE_CLOUDFLARE_WORKER_URL || '');

  if (!workerUrl || workerUrl.trim() === '') {
    return [];
  }

  if (!adminSecret) {
    adminSecret = typeof window !== 'undefined'
      ? import.meta.env?.VITE_ADMIN_API_SECRET || ''
      : process?.env?.VITE_ADMIN_API_SECRET || '';
  }

  if (!adminSecret || adminSecret.trim() === '') {
    console.warn('Admin API secret not provided; cannot fetch Cloudflare QR records');
    return [];
  }

  try {
    const response = await fetch(`${workerUrl}/api/qr`, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminSecret}`,
      },
    });

    const data = await response.json();
    return data.records || [];
  } catch (err) {
    console.error('Failed to fetch Cloudflare QR records:', err);
    return [];
  }
}

/**
 * Updates a QR record's is_active status in Cloudflare D1.
 */
export async function updateCloudflareQrStatus(
  shortCode: string,
  isActive: boolean,
  adminSecret?: string
): Promise<CloudflareQrSyncResult> {
  const workerUrl = typeof window !== 'undefined'
    ? (import.meta.env?.VITE_CLOUDFLARE_WORKER_URL || '')
    : (process?.env?.VITE_CLOUDFLARE_WORKER_URL || '');

  if (!workerUrl || workerUrl.trim() === '') {
    return { success: false, error: 'Cloudflare Worker URL not configured' };
  }

  if (!adminSecret) {
    adminSecret = typeof window !== 'undefined'
      ? import.meta.env?.VITE_ADMIN_API_SECRET || ''
      : process?.env?.VITE_ADMIN_API_SECRET || '';
  }

  if (!adminSecret || adminSecret.trim() === '') {
    return { success: false, error: 'Admin API secret not configured' };
  }

  try {
    const response = await fetch(`${workerUrl}/api/qr/${shortCode}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminSecret}`,
      },
      body: JSON.stringify({ is_active: isActive ? 1 : 0 }),
    });

    const data = await response.json();

    if (!response.ok) {
      return { success: false, error: data.error || `API error: ${response.status}` };
    }

    return { success: true };
  } catch (err) {
    console.error('Failed to update Cloudflare QR status:', err);
    return { success: false, error: (err as Error).message || 'Network error' };
  }
}

/**
 * Deletes a QR record from Cloudflare D1.
 */
export async function deleteCloudflareQr(
  shortCode: string,
  adminSecret?: string
): Promise<CloudflareQrSyncResult> {
  const workerUrl = typeof window !== 'undefined'
    ? (import.meta.env?.VITE_CLOUDFLARE_WORKER_URL || '')
    : (process?.env?.VITE_CLOUDFLARE_WORKER_URL || '');

  if (!workerUrl || workerUrl.trim() === '') {
    return { success: false, error: 'Cloudflare Worker URL not configured' };
  }

  if (!adminSecret) {
    adminSecret = typeof window !== 'undefined'
      ? import.meta.env?.VITE_ADMIN_API_SECRET || ''
      : process?.env?.VITE_ADMIN_API_SECRET || '';
  }

  if (!adminSecret || adminSecret.trim() === '') {
    return { success: false, error: 'Admin API secret not configured' };
  }

  try {
    const response = await fetch(`${workerUrl}/api/qr/${shortCode}`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminSecret}`,
      },
    });

    const data = await response.json();

    if (!response.ok) {
      return { success: false, error: data.error || `API error: ${response.status}` };
    }

    return { success: true };
  } catch (err) {
    console.error('Failed to delete Cloudflare QR:', err);
    return { success: false, error: (err as Error).message || 'Network error' };
  }
}