import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim() || '';
const supabaseAnonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() || '';

export const isSupabaseEnabled = Boolean(supabaseUrl && supabaseAnonKey);

// ============================================================================
// PORTAL-SCOPED AUTH STORAGE
//
// The Owner Console and the Retailer Portal can legitimately be open at the same
// time in one browser. Supabase persists one session per storage key and mirrors
// sign-in / sign-out / token refreshes to every tab over a BroadcastChannel named
// after that same key, so a single shared key made the last sign-in win: signing
// in as a retailer in one tab replaced the owner session everywhere and the owner
// tab re-rendered as the Retailer Portal.
//
// Each portal therefore reads and writes its own session bucket. The bucket is
// chosen from the URL that opened the tab, so a tab keeps the portal it was
// opened with. The Owner key stays the supabase-js default, which keeps existing
// Owner sessions signed in.
// ============================================================================

function projectRefOf(url: string): string {
  try {
    return new URL(url).hostname.split('.')[0] || 'qrlater';
  } catch {
    return 'qrlater';
  }
}

const PROJECT_REF = projectRefOf(supabaseUrl);

/** supabase-js default storage key, kept for the Owner Console. */
export const OWNER_AUTH_STORAGE_KEY = `sb-${PROJECT_REF}-auth-token`;
export const RETAILER_AUTH_STORAGE_KEY = `sb-${PROJECT_REF}-retailer-auth-token`;

/**
 * A Retailer Portal entry is the private `?portal=<token>` link, a retailer
 * route, or a retailer invitation link. Every other entry (`/login`, `/owner`,
 * `/setup-owner`) belongs to the Owner Console.
 */
export function resolveAuthStorageKey(pathname: string, search: string): string {
  const hasPortalToken = Boolean(new URLSearchParams(search).get('portal')?.trim());
  const isRetailerPath =
    pathname.startsWith('/retailer') || pathname === '/scan' || pathname.startsWith('/invite/');
  return hasPortalToken || isRetailerPath ? RETAILER_AUTH_STORAGE_KEY : OWNER_AUTH_STORAGE_KEY;
}

/** Storage key bound to this document, resolved once at load time. */
export const authStorageKey =
  typeof window === 'undefined'
    ? OWNER_AUTH_STORAGE_KEY
    : resolveAuthStorageKey(window.location.pathname, window.location.search);

export const supabase: SupabaseClient | null = isSupabaseEnabled
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        storageKey: authStorageKey,
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    })
  : null;
