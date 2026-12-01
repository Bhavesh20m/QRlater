import crypto from 'node:crypto';
import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import type { Request } from 'express';
import type {
  AiReviewConfigRecord,
  AiReviewDraftRecord,
  AiWritingStyle,
  CardRecord,
  InternalReviewRecord,
  PlatformSettingsRecord,
  ProfileData,
  PublicAiReviewConfig,
  PublicCardPayload,
  RetailerRecord,
  ReviewEventRecord,
  ReviewLanguage,
} from '../src/types/platform.ts';
import {
  computeReviewAnalyticsSummary,
  DEFAULT_AI_REVIEW_CONFIG,
  generateSecureId,
  resolveEffectiveAiReviewConfig,
  sanitizeAiReviewConfigInput,
  sanitizeReviewFeedbackInput,
  validateEmail,
  validatePasswordStrength,
} from '../src/shared/validation.ts';
import { generateGroundedCustomerReview } from './aiReviewService.ts';

export class HttpServiceError extends Error {
  status: number;
  code?: string;
  details?: Record<string, unknown>;
  constructor(status: number, message: string, code?: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const AI_REVIEW_REQUIRED_TABLES = [
  'ai_review_configs',
  'ai_review_drafts',
  'internal_reviews',
  'review_events',
] as const;

const PRINTING_REQUIRED_TABLES = [
  'printing_batches',
  'printing_batch_cards',
  'printing_batch_history',
] as const;

function isSchemaMissingDbError(err: { code?: string; message?: string; details?: string } | null | undefined): boolean {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || '').toLowerCase();
  return (
    code === 'PGRST205' ||
    code === '42P01' ||
    msg.includes('schema cache') ||
    msg.includes('could not find the table') ||
    (msg.includes('relation') && msg.includes('does not exist')) ||
    (msg.includes('column') && msg.includes('does not exist'))
  );
}

function buildAiReviewSchemaMissingError(missingTables: string[]): HttpServiceError {
  const uniqueTables = Array.from(new Set(missingTables.length > 0 ? missingTables : [...AI_REVIEW_REQUIRED_TABLES]));
  return new HttpServiceError(
    503,
    `AI Review database tables (${uniqueTables.join(', ')}) are missing or PostgREST schema cache is stale. Run supabase/migrations/004_bulk_printing_and_ai_review_ensure.sql in Supabase SQL Editor and click Retry.`,
    'AI_REVIEW_SCHEMA_MISSING',
    {
      missingTables: uniqueTables,
      migrationFile: 'supabase/migrations/004_bulk_printing_and_ai_review_ensure.sql',
      reloadCommand: "NOTIFY pgrst, 'reload schema';",
    }
  );
}

function getSupabaseEnv() {
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const anonKey = (process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || '').trim();
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  return { url, anonKey, serviceRoleKey };
}

export function isSupabaseConfiguredOnServer(): boolean {
  const { url, anonKey } = getSupabaseEnv();
  return Boolean(url && anonKey);
}

export function isSupabaseServiceRoleConfigured(): boolean {
  const { url, serviceRoleKey } = getSupabaseEnv();
  return Boolean(url && serviceRoleKey);
}

let cachedAnonClient: SupabaseClient | null = null;
let cachedServiceClient: SupabaseClient | null = null;

function getServerAnonClient(): SupabaseClient | null {
  const { url, anonKey } = getSupabaseEnv();
  if (!url || !anonKey) return null;
  if (!cachedAnonClient) {
    cachedAnonClient = createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return cachedAnonClient;
}

function getServerServiceClient(): SupabaseClient | null {
  const { url, serviceRoleKey } = getSupabaseEnv();
  if (!url || !serviceRoleKey) return null;
  if (!cachedServiceClient) {
    cachedServiceClient = createClient(url, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return cachedServiceClient;
}

function getServerAdminOrAnonClient(): SupabaseClient | null {
  const serviceClient = getServerServiceClient();
  if (serviceClient) return serviceClient;
  return getServerAnonClient();
}

export async function verifySupabaseBearerToken(req: Request): Promise<User | null> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;

  // Try service role client first (more reliably configured on live hosts),
  // fall back to anon client if service role is unavailable.
  const serviceClient = getServerServiceClient();
  if (serviceClient) {
    const { data, error } = await serviceClient.auth.getUser(token);
    if (error || !data.user) return null;
    return data.user;
  }

  const client = getServerAnonClient();
  if (!client) return null;

  const { data, error } = await client.auth.getUser(token);
  if (error || !data.user) return null;
  return data.user;
}

export async function isOwnerInSupabase(uid: string, accessToken?: string): Promise<boolean> {
  const { url, anonKey } = getSupabaseEnv();
  if (!url || !uid) return false;

  const serviceClient = getServerServiceClient();
  if (serviceClient) {
    const [{ data: adm }, { data: usr }] = await Promise.all([
      serviceClient.from('admins').select('uid').eq('uid', uid).maybeSingle(),
      serviceClient.from('users').select('uid, role').eq('uid', uid).maybeSingle(),
    ]);
    return Boolean(adm && usr && usr.role === 'owner');
  }

  if (anonKey && accessToken) {
    const userClient = createClient(url, anonKey, {
      global: { headers: { Authorization: `Bearer ${accessToken}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const [{ data: adm }, { data: usr }] = await Promise.all([
      userClient.from('admins').select('uid').eq('uid', uid).maybeSingle(),
      userClient.from('users').select('uid, role').eq('uid', uid).maybeSingle(),
    ]);
    return Boolean(adm && usr && usr.role === 'owner');
  }

  return false;
}

export async function isOwnerBootstrappedInSupabase(accessToken?: string): Promise<boolean> {
  const { url, anonKey, serviceRoleKey } = getSupabaseEnv();
  if (!url) return false;

  if (serviceRoleKey) {
    const admin = getServerServiceClient();
    if (!admin) return false;
    const [{ data: bootData }, { data: adminRows }] = await Promise.all([
      admin.from('bootstrap_config').select('id').eq('id', 'owner').maybeSingle(),
      admin.from('admins').select('uid').limit(1),
    ]);
    return Boolean(bootData || (adminRows && adminRows.length > 0));
  }

  if (anonKey && accessToken) {
    const userClient = createClient(url, anonKey, {
      global: { headers: { Authorization: `Bearer ${accessToken}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const [{ data: bootData }, { data: adminRows }] = await Promise.all([
      userClient.from('bootstrap_config').select('id').eq('id', 'owner').maybeSingle(),
      userClient.from('admins').select('uid').limit(1),
    ]);
    return Boolean(bootData || (adminRows && adminRows.length > 0));
  }

  return false;
}

export async function createOwnerAccountInSupabase(input: {
  ownerUid: string;
  displayName: string;
  email: string;
  password: string;
}): Promise<{
  uid: string;
  email: string;
  displayName: string;
  role: 'owner';
}> {
  const admin = getServerServiceClient();
  if (!admin) {
    throw new HttpServiceError(
      503,
      'Server SUPABASE_SERVICE_ROLE_KEY is not configured. Add SUPABASE_SERVICE_ROLE_KEY to server environment secrets to create Owner accounts.'
    );
  }

  const cleanName = input.displayName.trim().slice(0, 120);
  if (cleanName.length < 2) {
    throw new HttpServiceError(400, 'Owner display name must be at least 2 characters.');
  }

  const emailCheck = validateEmail(input.email);
  if (!emailCheck.valid) {
    throw new HttpServiceError(400, emailCheck.error || 'Please enter a valid email address.');
  }
  const passCheck = validatePasswordStrength(input.password);
  if (!passCheck.valid) {
    throw new HttpServiceError(400, passCheck.error || 'Password does not meet security requirements.');
  }

  const normalizedEmail = emailCheck.email;

  const [{ data: existingAdmin }, { data: existingUser }, { data: existingRetailer }] = await Promise.all([
    admin.from('admins').select('uid').ilike('email', normalizedEmail).maybeSingle(),
    admin.from('users').select('uid, role').ilike('email', normalizedEmail).maybeSingle(),
    admin.from('retailers').select('id').ilike('email', normalizedEmail).maybeSingle(),
  ]);

  if (existingAdmin) {
    throw new HttpServiceError(409, `An Owner account for ${normalizedEmail} already exists.`);
  }
  if (existingRetailer || existingUser) {
    throw new HttpServiceError(409, `An account with email ${normalizedEmail} already exists.`);
  }

  const { data: createdAuth, error: authErr } = await admin.auth.admin.createUser({
    email: normalizedEmail,
    password: input.password,
    email_confirm: true,
    user_metadata: {
      full_name: cleanName,
      role: 'owner',
    },
  });

  if (authErr || !createdAuth.user) {
    const msg = authErr?.message || 'Unable to create Owner authentication account.';
    const lower = msg.toLowerCase();
    if (lower.includes('already') || lower.includes('registered') || lower.includes('exists')) {
      throw new HttpServiceError(409, `An authentication account for ${normalizedEmail} already exists.`);
    }
    throw new HttpServiceError(400, msg);
  }

  const createdUid = createdAuth.user.id;
  const nowIso = new Date().toISOString();

  try {
    const { error: admErr } = await admin.from('admins').insert({
      uid: createdUid,
      email: normalizedEmail,
      granted_by: input.ownerUid,
      created_at: nowIso,
    });
    if (admErr) throw new Error(admErr.message);

    const { error: uErr } = await admin.from('users').insert({
      uid: createdUid,
      email: normalizedEmail,
      display_name: cleanName,
      role: 'owner',
      invited_by_uid: input.ownerUid,
      created_at: nowIso,
      updated_at: nowIso,
    });
    if (uErr) throw new Error(uErr.message);

    const { error: logErr } = await admin.from('audit_logs').insert({
      id: generateSecureId('log', 14),
      actor_uid: input.ownerUid,
      actor_role: 'owner',
      action_type: 'owner_created',
      target_entity_type: 'admin',
      target_entity_id: createdUid,
      summary: `Created additional Platform Owner account (${cleanName} · ${normalizedEmail})`,
    });
    if (logErr) {
      console.warn('Audit log write failed for owner_created:', logErr.message);
    }

    return {
      uid: createdUid,
      email: normalizedEmail,
      displayName: cleanName,
      role: 'owner',
    };
  } catch (dbErr) {
    try {
      await admin.from('users').delete().eq('uid', createdUid);
    } catch {
      // Ignore rollback cleanup failure
    }
    try {
      await admin.from('admins').delete().eq('uid', createdUid);
    } catch {
      // Ignore rollback cleanup failure
    }
    try {
      await admin.auth.admin.deleteUser(createdUid);
    } catch {
      // Ignore rollback cleanup failure
    }
    const message = dbErr instanceof Error ? dbErr.message : 'Failed to persist Owner account.';
    throw new HttpServiceError(500, message);
  }
}

export async function createRetailerAccountInSupabase(input: {
  ownerUid: string;
  email: string;
  password: string;
}): Promise<{
  retailerId: string;
  uid: string;
  email: string;
  name: string;
  status: 'active';
}> {
  const admin = getServerServiceClient();
  if (!admin) {
    throw new HttpServiceError(
      503,
      'Server SUPABASE_SERVICE_ROLE_KEY is not configured. Add SUPABASE_SERVICE_ROLE_KEY to server environment secrets to create retailer accounts with initial passwords.'
    );
  }

  const emailCheck = validateEmail(input.email);
  if (!emailCheck.valid) {
    throw new HttpServiceError(400, emailCheck.error || 'Please enter a valid email address.');
  }
  const passCheck = validatePasswordStrength(input.password);
  if (!passCheck.valid) {
    throw new HttpServiceError(400, passCheck.error || 'Password does not meet security requirements.');
  }

  const normalizedEmail = emailCheck.email;

  const { data: existingRetailer } = await admin
    .from('retailers')
    .select('id')
    .ilike('email', normalizedEmail)
    .maybeSingle();
  if (existingRetailer) {
    throw new HttpServiceError(409, `A retailer account for ${normalizedEmail} already exists.`);
  }

  const { data: existingUser } = await admin
    .from('users')
    .select('uid, role')
    .ilike('email', normalizedEmail)
    .maybeSingle();
  if (existingUser) {
    throw new HttpServiceError(409, `An account with email ${normalizedEmail} already exists.`);
  }

  const defaultName = normalizedEmail.split('@')[0].slice(0, 120) || 'Retailer';
  const retailerId = generateSecureId('ret', 12);

  const { data: createdAuth, error: authErr } = await admin.auth.admin.createUser({
    email: normalizedEmail,
    password: input.password,
    email_confirm: true,
    user_metadata: {
      full_name: defaultName,
      role: 'retailer',
    },
  });

  if (authErr || !createdAuth.user) {
    const msg = authErr?.message || 'Unable to create authentication user.';
    const lower = msg.toLowerCase();
    if (lower.includes('already') || lower.includes('registered') || lower.includes('exists')) {
      throw new HttpServiceError(409, `An authentication account for ${normalizedEmail} already exists.`);
    }
    throw new HttpServiceError(400, msg);
  }

  const createdUid = createdAuth.user.id;

  try {
    const nowIso = new Date().toISOString();
    const { error: rErr } = await admin.from('retailers').insert({
      id: retailerId,
      uid: createdUid,
      name: defaultName,
      email: normalizedEmail,
      status: 'active',
      created_by_uid: input.ownerUid,
      approved_by_uid: input.ownerUid,
      created_at: nowIso,
      updated_at: nowIso,
    });
    if (rErr) throw new Error(rErr.message);

    const { error: uErr } = await admin.from('users').insert({
      uid: createdUid,
      email: normalizedEmail,
      display_name: defaultName,
      role: 'retailer',
      retailer_id: retailerId,
      invited_by_uid: input.ownerUid,
      created_at: nowIso,
      updated_at: nowIso,
    });
    if (uErr) throw new Error(uErr.message);

    const { error: logErr } = await admin.from('audit_logs').insert({
      id: generateSecureId('log', 14),
      actor_uid: input.ownerUid,
      actor_role: 'owner',
      action_type: 'retailer_created',
      target_entity_type: 'retailer',
      target_entity_id: retailerId,
      summary: `Created active retailer account (${normalizedEmail})`,
    });
    if (logErr) {
      console.warn('Audit log write failed for retailer_created:', logErr.message);
    }

    return {
      retailerId,
      uid: createdUid,
      email: normalizedEmail,
      name: defaultName,
      status: 'active',
    };
  } catch (dbErr) {
    // Rollback auth user and partial retailer row if database persistence failed
    try {
      await admin.from('retailers').delete().eq('id', retailerId);
    } catch {
      // Ignore rollback cleanup failure
    }
    try {
      await admin.auth.admin.deleteUser(createdUid);
    } catch {
      // Ignore rollback cleanup failure
    }
    const message = dbErr instanceof Error ? dbErr.message : 'Failed to save retailer profile.';
    throw new HttpServiceError(500, message);
  }
}

export async function resetRetailerPasswordInSupabase(input: {
  ownerUid: string;
  retailerId: string;
  newPassword: string;
}): Promise<{ ok: true; retailerId: string; email: string }> {
  const admin = getServerServiceClient();
  if (!admin) {
    throw new HttpServiceError(
      503,
      'Server SUPABASE_SERVICE_ROLE_KEY is not configured. Add SUPABASE_SERVICE_ROLE_KEY to server environment secrets to reset retailer passwords.'
    );
  }

  const passCheck = validatePasswordStrength(input.newPassword);
  if (!passCheck.valid) {
    throw new HttpServiceError(400, passCheck.error || 'New password does not meet security requirements.');
  }

  const cleanRetailerId = input.retailerId.trim();
  if (!cleanRetailerId) {
    throw new HttpServiceError(400, 'Retailer ID is required.');
  }

  const { data: retailerRow, error: rErr } = await admin
    .from('retailers')
    .select('id, uid, email, name')
    .eq('id', cleanRetailerId)
    .maybeSingle();

  if (rErr) {
    throw new HttpServiceError(500, rErr.message);
  }
  if (!retailerRow) {
    throw new HttpServiceError(404, 'Retailer account not found.');
  }
  if (!retailerRow.uid) {
    throw new HttpServiceError(
      400,
      'This legacy retailer record does not have a linked authentication UID yet.'
    );
  }

  const { data: userRow } = await admin
    .from('users')
    .select('uid, role')
    .eq('uid', retailerRow.uid)
    .maybeSingle();

  if (userRow?.role === 'owner') {
    throw new HttpServiceError(403, 'Owner account passwords cannot be modified via retailer password reset.');
  }

  const { error: updErr } = await admin.auth.admin.updateUserById(retailerRow.uid, {
    password: input.newPassword,
  });

  if (updErr) {
    throw new HttpServiceError(400, updErr.message || 'Failed to update retailer password.');
  }

  const { error: logErr } = await admin.from('audit_logs').insert({
    id: generateSecureId('log', 14),
    actor_uid: input.ownerUid,
    actor_role: 'owner',
    action_type: 'retailer_password_reset',
    target_entity_type: 'retailer',
    target_entity_id: retailerRow.id,
    summary: `Owner reset password for retailer ${retailerRow.email}`,
  });
  if (logErr) {
    console.warn('Audit log write failed for retailer_password_reset:', logErr.message);
  }

  return {
    ok: true,
    retailerId: retailerRow.id,
    email: retailerRow.email,
  };
}

export async function deleteRetailerAccountInSupabase(input: {
  ownerUid: string;
  retailerId: string;
}): Promise<{
  ok: true;
  retailerId: string;
  email: string;
  unassignedCount: number;
  detachedActivatedCount: number;
}> {
  const admin = getServerServiceClient();
  if (!admin) {
    throw new HttpServiceError(
      503,
      'Server SUPABASE_SERVICE_ROLE_KEY is not configured. Add SUPABASE_SERVICE_ROLE_KEY to server environment secrets to delete retailer accounts.'
    );
  }

  const cleanRetailerId = input.retailerId.trim();
  if (!cleanRetailerId) {
    throw new HttpServiceError(400, 'Retailer ID is required.');
  }

  const { data: retailerRow, error: rErr } = await admin
    .from('retailers')
    .select('id, uid, email, name')
    .eq('id', cleanRetailerId)
    .maybeSingle();

  if (rErr) {
    throw new HttpServiceError(500, rErr.message);
  }
  if (!retailerRow) {
    throw new HttpServiceError(404, 'Retailer account not found.');
  }

  if (retailerRow.uid) {
    if (retailerRow.uid === input.ownerUid) {
      throw new HttpServiceError(403, 'You cannot delete your own active Owner account.');
    }
    const [{ data: admRow }, { data: usrRow }] = await Promise.all([
      admin.from('admins').select('uid').eq('uid', retailerRow.uid).maybeSingle(),
      admin.from('users').select('uid, role').eq('uid', retailerRow.uid).maybeSingle(),
    ]);
    if (admRow || usrRow?.role === 'owner') {
      throw new HttpServiceError(403, 'Platform Owner accounts cannot be deleted via retailer deletion.');
    }
  }

  const nowIso = new Date().toISOString();

  // 1. Inspect assigned cards so unactivated cards return to Available and activated cards stay live
  const { data: assignedCards, error: cardsErr } = await admin
    .from('cards')
    .select('id, status')
    .eq('assigned_retailer_id', retailerRow.id);

  if (cardsErr) {
    throw new HttpServiceError(500, cardsErr.message);
  }

  const unactivatedIds = (assignedCards || [])
    .filter((c) => c.status === 'Assigned')
    .map((c) => String(c.id));
  const changeReqIds = (assignedCards || [])
    .filter((c) => c.status === 'Change Requested')
    .map((c) => String(c.id));
  const otherAssignedIds = (assignedCards || [])
    .filter((c) => c.status !== 'Assigned' && c.status !== 'Change Requested')
    .map((c) => String(c.id));

  if (unactivatedIds.length > 0) {
    const { error: unassignErr } = await admin
      .from('cards')
      .update({
        status: 'Available',
        assigned_retailer_id: null,
        assigned_retailer_uid: null,
        assigned_retailer_name: null,
        assigned_at: null,
        updated_at: nowIso,
      })
      .in('id', unactivatedIds);
    if (unassignErr) throw new HttpServiceError(500, unassignErr.message);
  }

  if (changeReqIds.length > 0) {
    const { error: crErr } = await admin
      .from('cards')
      .update({
        status: 'Activated',
        assigned_retailer_id: null,
        assigned_retailer_uid: null,
        assigned_retailer_name: null,
        updated_at: nowIso,
      })
      .in('id', changeReqIds);
    if (crErr) throw new HttpServiceError(500, crErr.message);
  }

  if (otherAssignedIds.length > 0) {
    const { error: detachErr } = await admin
      .from('cards')
      .update({
        assigned_retailer_id: null,
        assigned_retailer_uid: null,
        assigned_retailer_name: null,
        updated_at: nowIso,
      })
      .in('id', otherAssignedIds);
    if (detachErr) throw new HttpServiceError(500, detachErr.message);
  }

  // 2. Close any pending retailer link-change or transfer requests cleanly
  await Promise.all([
    admin
      .from('link_change_requests')
      .update({
        status: 'rejected',
        admin_note: 'Retailer account deleted by Platform Owner.',
        reviewed_by_uid: input.ownerUid,
        reviewed_at: nowIso,
        updated_at: nowIso,
      })
      .eq('retailer_id', retailerRow.id)
      .eq('status', 'pending'),
    admin
      .from('card_transfer_requests')
      .update({
        status: 'rejected',
        admin_note: 'Retailer account deleted by Platform Owner.',
        reviewed_by_uid: input.ownerUid,
        reviewed_at: nowIso,
        updated_at: nowIso,
      })
      .eq('from_retailer_id', retailerRow.id)
      .eq('status', 'pending'),
  ]);

  // 3. Delete retailer record (invitations cascade via FK)
  const { error: delRetailerErr } = await admin.from('retailers').delete().eq('id', retailerRow.id);
  if (delRetailerErr) {
    throw new HttpServiceError(500, delRetailerErr.message);
  }

  // 4. Delete user profile & Supabase Auth user
  if (retailerRow.uid) {
    await admin.from('users').delete().eq('uid', retailerRow.uid);
    const { error: authDelErr } = await admin.auth.admin.deleteUser(retailerRow.uid);
    if (authDelErr && !authDelErr.message.toLowerCase().includes('not found')) {
      throw new HttpServiceError(500, authDelErr.message || 'Failed to delete retailer auth credentials.');
    }
  }

  // 5. Audit log
  const { error: logErr } = await admin.from('audit_logs').insert({
    id: generateSecureId('log', 14),
    actor_uid: input.ownerUid,
    actor_role: 'owner',
    action_type: 'retailer_deleted',
    target_entity_type: 'retailer',
    target_entity_id: retailerRow.id,
    summary: `Deleted retailer account (${retailerRow.name} · ${retailerRow.email}); unassigned ${unactivatedIds.length} card(s)`,
  });
  if (logErr) {
    console.warn('Audit log write failed for retailer_deleted:', logErr.message);
  }

  return {
    ok: true,
    retailerId: retailerRow.id,
    email: retailerRow.email,
    unassignedCount: unactivatedIds.length,
    detachedActivatedCount: changeReqIds.length + otherAssignedIds.length,
  };
}

export async function fetchSupabasePublicCardBySlug(slug: string): Promise<PublicCardPayload | null> {
  if (!/^[a-zA-Z0-9_-]{8,64}$/.test(slug)) return null;
  const client = getServerAdminOrAnonClient();
  if (!client) return null;

  const { data, error } = await client.rpc('get_public_card_by_slug', { p_slug: slug });
  if (error) {
    throw new Error(`Supabase public card lookup failed: ${error.message}`);
  }
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) return null;

  return {
    slug: String(row.slug || slug),
    cardCode: String(row.card_code || ''),
    cardName: String(row.card_name || 'Smart Card'),
    status: row.status as PublicCardPayload['status'],
    destinationType: (row.destination_type || 'none') as PublicCardPayload['destinationType'],
    directUrl: row.direct_url ? String(row.direct_url) : undefined,
    profileData: (row.profile_data || undefined) as ProfileData | undefined,
  };
}

export async function recordSupabaseScanEvent(input: {
  slug: string;
  cardCode: string;
  source: 'qr' | 'nfc' | 'direct_web' | 'unknown';
  userAgentType: 'mobile' | 'desktop' | 'tablet' | 'unknown';
}): Promise<void> {
  const client = getServerAdminOrAnonClient();
  if (!client) return;

  const eventId = generateSecureId('scan', 16);
  const now = new Date();
  const dateKey = now.toISOString().slice(0, 10);
  const monthKey = now.toISOString().slice(0, 7);

  const { error } = await client.rpc('record_public_scan', {
    p_id: eventId,
    p_slug: input.slug,
    p_card_code: input.cardCode,
    p_source: input.source,
    p_date_key: dateKey,
    p_month_key: monthKey,
    p_ua_type: input.userAgentType,
  });

  if (error) {
    console.warn('Supabase scan event telemetry skipped:', error.message);
  }
}

// ============================================================================
// AI-POWERED REVIEW SYSTEM (SUPABASE SERVER SERVICE LAYER)
// ============================================================================

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapSbAiReviewConfig(r: any): AiReviewConfigRecord {
  return {
    id: r.id,
    scopeType: r.scope_type,
    scopeId: r.scope_id,
    enabled: Boolean(r.enabled),
    businessName: r.business_name || '',
    logoUrl: r.logo_url || '',
    googleReviewUrl: r.google_review_url || '',
    welcomeMessage: r.welcome_message || DEFAULT_AI_REVIEW_CONFIG.welcomeMessage,
    allowInternalReviews: r.allow_internal_reviews ?? true,
    allowVoiceInput: r.allow_voice_input ?? true,
    supportedLanguages: (r.supported_languages || DEFAULT_AI_REVIEW_CONFIG.supportedLanguages) as ReviewLanguage[],
    feedbackTags: r.feedback_tags || DEFAULT_AI_REVIEW_CONFIG.feedbackTags,
    writingStyle: (r.writing_style || 'friendly') as AiWritingStyle,
    dailyCardLimit: Number(r.daily_card_limit || DEFAULT_AI_REVIEW_CONFIG.dailyCardLimit),
    dailyGlobalLimit: Number(r.daily_global_limit || DEFAULT_AI_REVIEW_CONFIG.dailyGlobalLimit),
    retailerId: r.retailer_id ?? undefined,
    cardId: r.card_id ?? undefined,
    updatedByUid: r.updated_by_uid ?? undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapSbAiReviewDraft(r: any): AiReviewDraftRecord {
  return {
    id: r.id,
    cardId: r.card_id,
    cardCode: r.card_code,
    slug: r.slug,
    retailerId: r.retailer_id ?? undefined,
    language: r.language,
    rating: Number(r.rating),
    selectedTags: r.selected_tags || [],
    voiceTranscript: r.voice_transcript || '',
    generatedText: r.generated_text || '',
    editedText: r.edited_text || '',
    modelName: r.model_name || 'gemini-4-hydrogen',
    status: r.status || 'draft',
    dateKey: r.date_key,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapSbInternalReview(r: any): InternalReviewRecord {
  return {
    id: r.id,
    draftId: r.draft_id ?? undefined,
    cardId: r.card_id,
    cardCode: r.card_code,
    slug: r.slug,
    retailerId: r.retailer_id ?? undefined,
    businessName: r.business_name || '',
    language: r.language,
    rating: Number(r.rating),
    selectedTags: r.selected_tags || [],
    reviewText: r.review_text || '',
    customerConfirmedHonest: Boolean(r.customer_confirmed_honest),
    createdAt: r.created_at,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapSbReviewEvent(r: any): ReviewEventRecord {
  return {
    id: r.id,
    cardId: r.card_id,
    cardCode: r.card_code,
    slug: r.slug,
    retailerId: r.retailer_id ?? undefined,
    eventType: r.event_type,
    rating: typeof r.rating === 'number' ? r.rating : undefined,
    language: r.language ?? undefined,
    draftId: r.draft_id ?? undefined,
    dateKey: r.date_key,
    createdAt: r.created_at,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapSbCardBasic(r: any): CardRecord {
  return {
    id: r.id,
    cardCode: r.card_code,
    slug: r.slug,
    name: r.name,
    cardType: r.card_type,
    status: r.status,
    assignedRetailerId: r.assigned_retailer_id ?? undefined,
    assignedRetailerUid: r.assigned_retailer_uid ?? undefined,
    assignedRetailerName: r.assigned_retailer_name ?? undefined,
    customerId: r.customer_id ?? undefined,
    customerName: r.customer_name ?? undefined,
    allowedModes: r.allowed_modes || ['direct_url', 'digital_profile'],
    allowedProfileFields: r.allowed_profile_fields || [],
    destinationType: r.destination_type,
    directUrl: r.direct_url || '',
    profileData: r.profile_data || {},
    printingStatus: r.printing_status ?? undefined,
    printingBatchId: r.printing_batch_id ?? undefined,
    printingBatchCode: r.printing_batch_code ?? undefined,
    printingSequence: typeof r.printing_sequence === 'number' ? r.printing_sequence : undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function checkAiReviewSchemaHealthInSupabase(): Promise<{
  healthy: boolean;
  missingTables: string[];
  printingHealthy: boolean;
  missingPrintingTables: string[];
}> {
  const admin = getServerServiceClient();
  if (!admin) {
    throw new HttpServiceError(503, 'Server SUPABASE_SERVICE_ROLE_KEY is required.');
  }

  const aiChecks = await Promise.all(
    AI_REVIEW_REQUIRED_TABLES.map(async (tbl) => {
      const { error } = await admin.from(tbl).select('id').limit(1);
      return isSchemaMissingDbError(error) ? tbl : null;
    })
  );
  const printChecks = await Promise.all(
    PRINTING_REQUIRED_TABLES.map(async (tbl) => {
      const { error } = await admin.from(tbl).select('id').limit(1);
      return isSchemaMissingDbError(error) ? tbl : null;
    })
  );

  const missingTables = aiChecks.filter((t): t is (typeof AI_REVIEW_REQUIRED_TABLES)[number] => Boolean(t));
  const missingPrintingTables = printChecks.filter((t): t is (typeof PRINTING_REQUIRED_TABLES)[number] => Boolean(t));
  return {
    healthy: missingTables.length === 0,
    missingTables,
    printingHealthy: missingPrintingTables.length === 0,
    missingPrintingTables,
  };
}

export async function resolveSupabasePublicAiReviewBundle(slug: string): Promise<{
  cardId: string;
  cardCode: string;
  slug: string;
  cardName: string;
  status: string;
  destinationType: string;
  retailerId?: string;
  config: PublicAiReviewConfig & { dailyCardLimit: number; dailyGlobalLimit: number };
} | null> {
  if (!/^[a-zA-Z0-9_-]{8,64}$/.test(slug)) return null;
  const admin = getServerServiceClient();
  if (!admin) return null;

  const { data: cardRow, error: cardErr } = await admin
    .from('cards')
    .select('id, card_code, slug, name, status, destination_type, assigned_retailer_id, profile_data')
    .eq('slug', slug)
    .maybeSingle();

  if (cardErr || !cardRow) return null;

  const scopeFilters = [`and(scope_type.eq.global,scope_id.eq.global)`, `and(scope_type.eq.card,scope_id.eq.${cardRow.id})`];
  if (cardRow.assigned_retailer_id) {
    scopeFilters.push(`and(scope_type.eq.retailer,scope_id.eq.${cardRow.assigned_retailer_id})`);
  }

  const { data: cfgRows } = await admin
    .from('ai_review_configs')
    .select('*')
    .or(scopeFilters.join(','));

  const configs = (cfgRows || []).map(mapSbAiReviewConfig);
  const globalCfg = configs.find((c) => c.scopeType === 'global') || null;
  const retailerCfg = cardRow.assigned_retailer_id
    ? configs.find((c) => c.scopeType === 'retailer' && c.scopeId === cardRow.assigned_retailer_id) || null
    : null;
  const cardCfg = configs.find((c) => c.scopeType === 'card' && c.scopeId === cardRow.id) || null;

  const resolved = resolveEffectiveAiReviewConfig({
    globalConfig: globalCfg,
    retailerConfig: retailerCfg,
    cardConfig: cardCfg,
    cardProfile: (cardRow.profile_data || {}) as ProfileData,
    cardName: cardRow.name,
  });

  return {
    cardId: String(cardRow.id),
    cardCode: String(cardRow.card_code),
    slug: String(cardRow.slug),
    cardName: String(cardRow.name),
    status: String(cardRow.status),
    destinationType: String(cardRow.destination_type),
    retailerId: cardRow.assigned_retailer_id ? String(cardRow.assigned_retailer_id) : undefined,
    config: resolved,
  };
}

export async function recordSupabaseReviewVisit(slug: string): Promise<void> {
  const bundle = await resolveSupabasePublicAiReviewBundle(slug);
  if (!bundle) return;
  if (bundle.status !== 'Activated' && bundle.status !== 'Change Requested') return;
  if (bundle.destinationType !== 'ai_review' || !bundle.config.enabled) return;

  const admin = getServerServiceClient();
  if (!admin) return;

  const dateKey = new Date().toISOString().slice(0, 10);
  await admin.from('review_events').insert({
    id: generateSecureId('rev', 16),
    card_id: bundle.cardId,
    card_code: bundle.cardCode,
    slug: bundle.slug,
    retailer_id: bundle.retailerId || null,
    event_type: 'page_visit',
    date_key: dateKey,
  });
}

export async function generateSupabaseAiReview(input: {
  slug: string;
  rating: unknown;
  language: unknown;
  selectedTags: unknown;
  voiceTranscript?: unknown;
}): Promise<{ draftId: string; reviewText: string; modelName: string; remainingCardToday: number }> {
  const bundle = await resolveSupabasePublicAiReviewBundle(input.slug);
  if (!bundle) {
    throw new HttpServiceError(404, 'Card not found.');
  }
  if (bundle.status !== 'Activated' && bundle.status !== 'Change Requested') {
    throw new HttpServiceError(403, 'This card is not currently active for customer reviews.');
  }
  if (bundle.destinationType !== 'ai_review') {
    throw new HttpServiceError(400, 'This card is not configured in AI Review Experience mode.');
  }
  if (!bundle.config.enabled) {
    throw new HttpServiceError(403, 'AI Review Experience is currently disabled for this card.');
  }

  const feedbackCheck = sanitizeReviewFeedbackInput(input);
  if (!feedbackCheck.valid) {
    throw new HttpServiceError(400, feedbackCheck.error || 'Invalid feedback input.');
  }
  if (!bundle.config.supportedLanguages.includes(feedbackCheck.language)) {
    throw new HttpServiceError(400, 'Selected language is not enabled for this card.');
  }

  const admin = getServerServiceClient();
  if (!admin) {
    throw new HttpServiceError(503, 'Server database credentials are not configured.');
  }

  const dateKey = new Date().toISOString().slice(0, 10);
  const [{ count: cardTodayCount }, { count: globalTodayCount }] = await Promise.all([
    admin
      .from('ai_review_drafts')
      .select('id', { count: 'exact', head: true })
      .eq('card_id', bundle.cardId)
      .eq('date_key', dateKey),
    admin
      .from('ai_review_drafts')
      .select('id', { count: 'exact', head: true })
      .eq('date_key', dateKey),
  ]);

  if ((cardTodayCount || 0) >= bundle.config.dailyCardLimit) {
    throw new HttpServiceError(
      429,
      'Daily AI generation limit reached for this card. You can still write or edit your review directly below.'
    );
  }
  if ((globalTodayCount || 0) >= bundle.config.dailyGlobalLimit) {
    throw new HttpServiceError(
      429,
      'Platform daily AI generation limit reached. You can still write your own honest review below.'
    );
  }

  const generated = await generateGroundedCustomerReview({
    businessName: bundle.config.businessName,
    language: feedbackCheck.language,
    writingStyle: bundle.config.writingStyle,
    rating: feedbackCheck.rating,
    selectedTags: feedbackCheck.selectedTags,
    voiceTranscript: bundle.config.allowVoiceInput ? feedbackCheck.voiceTranscript : '',
  });

  const draftId = generateSecureId('drf', 16);
  const { error: dErr } = await admin.from('ai_review_drafts').insert({
    id: draftId,
    card_id: bundle.cardId,
    card_code: bundle.cardCode,
    slug: bundle.slug,
    retailer_id: bundle.retailerId || null,
    language: feedbackCheck.language,
    rating: feedbackCheck.rating,
    selected_tags: feedbackCheck.selectedTags,
    voice_transcript: '',
    generated_text: generated.text,
    edited_text: generated.text,
    model_name: generated.modelName,
    status: 'draft',
    date_key: dateKey,
  });
  if (dErr) {
    throw new HttpServiceError(500, dErr.message);
  }

  // Analytics must never delay the customer's draft response.
  void admin
    .from('review_events')
    .insert({
      id: generateSecureId('rev', 16),
      card_id: bundle.cardId,
      card_code: bundle.cardCode,
      slug: bundle.slug,
      retailer_id: bundle.retailerId || null,
      event_type: 'ai_generated',
      rating: feedbackCheck.rating,
      language: feedbackCheck.language,
      draft_id: draftId,
      date_key: dateKey,
    })
    .then(({ error: evErr }) => {
      if (evErr) console.warn('AI review event persistence warning:', evErr.message);
    });

  return {
    draftId,
    reviewText: generated.text,
    modelName: generated.modelName,
    remainingCardToday: Math.max(0, bundle.config.dailyCardLimit - ((cardTodayCount || 0) + 1)),
  };
}

export async function submitSupabaseInternalReview(input: {
  slug: string;
  draftId?: unknown;
  rating: unknown;
  language: unknown;
  selectedTags: unknown;
  reviewText: unknown;
  honestyConfirmed: unknown;
}): Promise<{ reviewId: string }> {
  const bundle = await resolveSupabasePublicAiReviewBundle(input.slug);
  if (!bundle) {
    throw new HttpServiceError(404, 'Card not found.');
  }
  if (bundle.status !== 'Activated' && bundle.status !== 'Change Requested') {
    throw new HttpServiceError(403, 'This card is not active.');
  }
  if (bundle.destinationType !== 'ai_review' || !bundle.config.enabled) {
    throw new HttpServiceError(403, 'AI Review Experience is not active on this card.');
  }
  if (!bundle.config.allowInternalReviews) {
    throw new HttpServiceError(403, 'Internal platform review submissions are disabled for this business.');
  }
  if (input.honestyConfirmed !== true) {
    throw new HttpServiceError(400, 'Please confirm that the review honestly reflects your actual experience.');
  }

  const check = sanitizeReviewFeedbackInput({
    rating: input.rating,
    language: input.language,
    selectedTags: input.selectedTags,
  });
  if (!check.valid) {
    throw new HttpServiceError(400, check.error || 'Invalid rating or language.');
  }

  const rawText = typeof input.reviewText === 'string' ? input.reviewText.trim().slice(0, 2000) : '';
  if (rawText.length < 3) {
    throw new HttpServiceError(400, 'Review text must be at least 3 characters.');
  }

  const admin = getServerServiceClient();
  if (!admin) {
    throw new HttpServiceError(503, 'Server database credentials are not configured.');
  }

  const draftId = typeof input.draftId === 'string' && /^[a-zA-Z0-9_-]{4,128}$/.test(input.draftId)
    ? input.draftId
    : undefined;

  const dedupeKey = draftId
    ? `draft:${bundle.cardId}:${draftId}`
    : `text:${bundle.cardId}:${check.rating}:${rawText.toLowerCase()}`;
  const dedupeHash = crypto.createHash('sha256').update(dedupeKey).digest('hex');

  const { data: existingDup } = await admin
    .from('internal_reviews')
    .select('id')
    .eq('dedupe_hash', dedupeHash)
    .maybeSingle();

  if (existingDup) {
    throw new HttpServiceError(409, 'This review has already been submitted. Thank you!');
  }

  const reviewId = generateSecureId('irev', 16);
  const dateKey = new Date().toISOString().slice(0, 10);

  const { error: iErr } = await admin.from('internal_reviews').insert({
    id: reviewId,
    draft_id: draftId || null,
    card_id: bundle.cardId,
    card_code: bundle.cardCode,
    slug: bundle.slug,
    retailer_id: bundle.retailerId || null,
    business_name: bundle.config.businessName.slice(0, 120),
    language: check.language,
    rating: check.rating,
    selected_tags: check.selectedTags,
    review_text: rawText,
    customer_confirmed_honest: true,
    dedupe_hash: dedupeHash,
  });
  if (iErr) {
    if (iErr.message.toLowerCase().includes('duplicate')) {
      throw new HttpServiceError(409, 'This review has already been submitted.');
    }
    throw new HttpServiceError(500, iErr.message);
  }

  if (draftId) {
    await admin
      .from('ai_review_drafts')
      .update({
        status: 'submitted_internal',
        edited_text: rawText,
        updated_at: new Date().toISOString(),
      })
      .eq('id', draftId)
      .eq('card_id', bundle.cardId);
  }

  await admin.from('review_events').insert({
    id: generateSecureId('rev', 16),
    card_id: bundle.cardId,
    card_code: bundle.cardCode,
    slug: bundle.slug,
    retailer_id: bundle.retailerId || null,
    event_type: 'internal_submitted',
    rating: check.rating,
    language: check.language,
    draft_id: draftId || null,
    date_key: dateKey,
  });

  return { reviewId };
}

export async function trackSupabaseGoogleReviewClick(input: {
  slug: string;
  draftId?: unknown;
  rating?: unknown;
  language?: unknown;
}): Promise<{ ok: true }> {
  const bundle = await resolveSupabasePublicAiReviewBundle(input.slug);
  if (!bundle || (bundle.status !== 'Activated' && bundle.status !== 'Change Requested')) {
    return { ok: true };
  }
  const admin = getServerServiceClient();
  if (!admin) return { ok: true };

  const draftId = typeof input.draftId === 'string' && /^[a-zA-Z0-9_-]{4,128}$/.test(input.draftId)
    ? input.draftId
    : undefined;
  const numRating = Number(input.rating);
  const validRating = Number.isInteger(numRating) && numRating >= 1 && numRating <= 5 ? numRating : null;
  const validLang =
    typeof input.language === 'string' && ['en', 'hi', 'mr', 'hinglish'].includes(input.language)
      ? input.language
      : null;

  const dateKey = new Date().toISOString().slice(0, 10);
  await admin.from('review_events').insert({
    id: generateSecureId('rev', 16),
    card_id: bundle.cardId,
    card_code: bundle.cardCode,
    slug: bundle.slug,
    retailer_id: bundle.retailerId || null,
    event_type: 'google_click',
    rating: validRating,
    language: validLang,
    draft_id: draftId || null,
    date_key: dateKey,
  });

  if (draftId) {
    await admin
      .from('ai_review_drafts')
      .update({ status: 'clicked_google', updated_at: new Date().toISOString() })
      .eq('id', draftId)
      .eq('card_id', bundle.cardId)
      .eq('status', 'draft');
  }

  return { ok: true };
}

export async function getOwnerReviewsOverviewInSupabase() {
  const admin = getServerServiceClient();
  if (!admin) {
    throw new HttpServiceError(503, 'Server SUPABASE_SERVICE_ROLE_KEY is required.');
  }

  const [cfgRes, draftRes, revRes, evtRes, cardsRes, retRes, setRes] = await Promise.all([
    admin.from('ai_review_configs').select('*').order('updated_at', { ascending: false }).limit(1000),
    admin.from('ai_review_drafts').select('*').order('created_at', { ascending: false }).limit(1500),
    admin.from('internal_reviews').select('*').order('created_at', { ascending: false }).limit(1500),
    admin.from('review_events').select('*').order('created_at', { ascending: false }).limit(3000),
    admin.from('cards').select('*').order('created_at', { ascending: false }).limit(1500),
    admin.from('retailers').select('*').order('created_at', { ascending: false }).limit(500),
    admin.from('platform_settings').select('*').eq('id', 'global').maybeSingle(),
  ]);

  const aiChecks = [
    { table: 'ai_review_configs', error: cfgRes.error },
    { table: 'ai_review_drafts', error: draftRes.error },
    { table: 'internal_reviews', error: revRes.error },
    { table: 'review_events', error: evtRes.error },
  ];
  const missingAiTables = aiChecks.filter((c) => isSchemaMissingDbError(c.error)).map((c) => c.table);
  if (missingAiTables.length > 0) {
    throw buildAiReviewSchemaMissingError(missingAiTables);
  }

  const firstErr = [cfgRes.error, draftRes.error, revRes.error, evtRes.error, cardsRes.error, retRes.error].find(Boolean);
  if (firstErr) {
    throw new HttpServiceError(500, firstErr.message);
  }

  const configs = (cfgRes.data || []).map(mapSbAiReviewConfig);
  const drafts = (draftRes.data || []).map(mapSbAiReviewDraft);
  const internalReviews = (revRes.data || []).map(mapSbInternalReview);
  const events = (evtRes.data || []).map(mapSbReviewEvent);
  const cards = (cardsRes.data || []).map(mapSbCardBasic);
  const retailers: RetailerRecord[] = (retRes.data || []).map((r) => ({
    id: r.id,
    uid: r.uid ?? undefined,
    name: r.name,
    email: r.email,
    phone: r.phone ?? undefined,
    companyName: r.company_name ?? undefined,
    status: r.status,
    allowAiReviewConfig: r.allow_ai_review_config ?? true,
    notes: r.notes ?? undefined,
    createdByUid: r.created_by_uid,
    approvedByUid: r.approved_by_uid ?? undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));

  const settings: PlatformSettingsRecord = setRes.data
    ? {
        brandName: setRes.data.brand_name || 'QRLater Enterprise',
        canonicalDomain: setRes.data.canonical_domain || '',
        nfcInstructions: setRes.data.nfc_instructions || '',
        requireCustomerEmail: Boolean(setRes.data.require_customer_email),
        allowRetailerTransferRequests: setRes.data.allow_retailer_transfer_requests ?? true,
        allowRetailerAiReviewConfig: setRes.data.allow_retailer_ai_review_config ?? true,
        defaultAllowedModes: setRes.data.default_allowed_modes || ['direct_url', 'digital_profile'],
        updatedByUid: setRes.data.updated_by_uid ?? undefined,
        updatedAt: setRes.data.updated_at,
      }
    : {
        brandName: 'QRLater Enterprise',
        canonicalDomain: '',
        nfcInstructions: '',
        requireCustomerEmail: false,
        allowRetailerTransferRequests: true,
        allowRetailerAiReviewConfig: true,
        defaultAllowedModes: ['direct_url', 'digital_profile'],
      };

  const analytics = computeReviewAnalyticsSummary({ events, drafts, internalReviews, cards });

  return { configs, drafts, internalReviews, events, analytics, retailers, cards, settings };
}

export async function saveOwnerAiReviewConfigInSupabase(input: {
  ownerUid: string;
  scopeType: 'global' | 'retailer' | 'card';
  scopeId: string;
  patch: Partial<AiReviewConfigRecord>;
}): Promise<AiReviewConfigRecord> {
  const admin = getServerServiceClient();
  if (!admin) {
    throw new HttpServiceError(503, 'Server SUPABASE_SERVICE_ROLE_KEY is required.');
  }

  if (!['global', 'retailer', 'card'].includes(input.scopeType)) {
    throw new HttpServiceError(400, 'Invalid config scopeType.');
  }
  const cleanScopeId = input.scopeType === 'global' ? 'global' : input.scopeId.trim();
  if (!cleanScopeId || !/^[a-zA-Z0-9_-]{1,128}$/.test(cleanScopeId)) {
    throw new HttpServiceError(400, 'Invalid scopeId.');
  }

  const sanitized = sanitizeAiReviewConfigInput(input.patch, { isRetailer: false });
  if (!sanitized.valid) {
    throw new HttpServiceError(400, sanitized.error || 'Invalid AI review configuration.');
  }

  let retailerId: string | null = null;
  let cardId: string | null = null;
  if (input.scopeType === 'retailer') {
    const { data: rRow } = await admin.from('retailers').select('id').eq('id', cleanScopeId).maybeSingle();
    if (!rRow) throw new HttpServiceError(404, 'Retailer not found.');
    retailerId = rRow.id;
  } else if (input.scopeType === 'card') {
    const { data: cRow } = await admin
      .from('cards')
      .select('id, assigned_retailer_id')
      .eq('id', cleanScopeId)
      .maybeSingle();
    if (!cRow) throw new HttpServiceError(404, 'Card not found.');
    cardId = cRow.id;
    retailerId = cRow.assigned_retailer_id || null;
  }

  const docId = input.scopeType === 'global' ? 'global' : `${input.scopeType}_${cleanScopeId}`;
  const { data: existingRow } = await admin
    .from('ai_review_configs')
    .select('*')
    .eq('id', docId)
    .maybeSingle();

  const existing = existingRow ? mapSbAiReviewConfig(existingRow) : null;
  const nowIso = new Date().toISOString();

  const payload = {
    id: docId,
    scope_type: input.scopeType,
    scope_id: cleanScopeId,
    enabled: sanitized.data.enabled ?? existing?.enabled ?? true,
    business_name: sanitized.data.businessName ?? existing?.businessName ?? '',
    logo_url: sanitized.data.logoUrl ?? existing?.logoUrl ?? '',
    google_review_url: sanitized.data.googleReviewUrl ?? existing?.googleReviewUrl ?? '',
    welcome_message: sanitized.data.welcomeMessage ?? existing?.welcomeMessage ?? DEFAULT_AI_REVIEW_CONFIG.welcomeMessage,
    allow_internal_reviews: sanitized.data.allowInternalReviews ?? existing?.allowInternalReviews ?? true,
    allow_voice_input: sanitized.data.allowVoiceInput ?? existing?.allowVoiceInput ?? true,
    supported_languages: sanitized.data.supportedLanguages ?? existing?.supportedLanguages ?? DEFAULT_AI_REVIEW_CONFIG.supportedLanguages,
    feedback_tags: sanitized.data.feedbackTags ?? existing?.feedbackTags ?? DEFAULT_AI_REVIEW_CONFIG.feedbackTags,
    writing_style: sanitized.data.writingStyle ?? existing?.writingStyle ?? 'friendly',
    daily_card_limit: sanitized.data.dailyCardLimit ?? existing?.dailyCardLimit ?? DEFAULT_AI_REVIEW_CONFIG.dailyCardLimit,
    daily_global_limit: sanitized.data.dailyGlobalLimit ?? existing?.dailyGlobalLimit ?? DEFAULT_AI_REVIEW_CONFIG.dailyGlobalLimit,
    retailer_id: retailerId,
    card_id: cardId,
    updated_by_uid: input.ownerUid,
    updated_at: nowIso,
  };

  const { data: savedRow, error: upErr } = await admin
    .from('ai_review_configs')
    .upsert(payload, { onConflict: 'id' })
    .select('*')
    .single();
  if (upErr) {
    if (isSchemaMissingDbError(upErr)) {
      throw buildAiReviewSchemaMissingError(['ai_review_configs']);
    }
    throw new HttpServiceError(500, upErr.message);
  }

  await admin.from('audit_logs').insert({
    id: generateSecureId('log', 14),
    actor_uid: input.ownerUid,
    actor_role: 'owner',
    action_type: 'ai_review_config_updated',
    target_entity_type: 'aiReviewConfig',
    target_entity_id: docId,
    summary: `Owner updated AI Review configuration (${input.scopeType}: ${cleanScopeId})`,
  });

  return mapSbAiReviewConfig(savedRow);
}

export async function updateRetailerReviewPermissionInSupabase(input: {
  ownerUid: string;
  retailerId: string;
  allowAiReviewConfig: boolean;
}): Promise<void> {
  const admin = getServerServiceClient();
  if (!admin) throw new HttpServiceError(503, 'Server SUPABASE_SERVICE_ROLE_KEY is required.');

  const { data: rRow, error: rErr } = await admin
    .from('retailers')
    .update({ allow_ai_review_config: Boolean(input.allowAiReviewConfig), updated_at: new Date().toISOString() })
    .eq('id', input.retailerId.trim())
    .select('id, name, email')
    .maybeSingle();

  if (rErr) throw new HttpServiceError(500, rErr.message);
  if (!rRow) throw new HttpServiceError(404, 'Retailer not found.');

  await admin.from('audit_logs').insert({
    id: generateSecureId('log', 14),
    actor_uid: input.ownerUid,
    actor_role: 'owner',
    action_type: 'retailer_review_permission_updated',
    target_entity_type: 'retailer',
    target_entity_id: rRow.id,
    summary: `${input.allowAiReviewConfig ? 'Enabled' : 'Disabled'} AI Review self-configuration for retailer ${rRow.name}`,
  });
}

export async function getRetailerReviewsOverviewInSupabase(retailerUid: string) {
  const admin = getServerServiceClient();
  if (!admin) throw new HttpServiceError(503, 'Server SUPABASE_SERVICE_ROLE_KEY is required.');

  const [{ data: retailerRow }, { data: settingsRow }] = await Promise.all([
    admin.from('retailers').select('*').eq('uid', retailerUid).eq('status', 'active').maybeSingle(),
    admin.from('platform_settings').select('*').eq('id', 'global').maybeSingle(),
  ]);

  if (!retailerRow) {
    throw new HttpServiceError(403, 'Active retailer authorization required.');
  }

  const { data: cardsData, error: cErr } = await admin
    .from('cards')
    .select('*')
    .eq('assigned_retailer_uid', retailerUid)
    .order('created_at', { ascending: false })
    .limit(1000);
  if (cErr) throw new HttpServiceError(500, cErr.message);

  const cards = (cardsData || []).map(mapSbCardBasic);
  const cardIds = cards.map((c) => c.id);

  const [globalCfgRes, retCfgRes, cardCfgsRes, revRes, evtRes, draftRes] = await Promise.all([
    admin.from('ai_review_configs').select('*').eq('id', 'global').maybeSingle(),
    admin.from('ai_review_configs').select('*').eq('scope_type', 'retailer').eq('scope_id', retailerRow.id).maybeSingle(),
    cardIds.length > 0
      ? admin.from('ai_review_configs').select('*').eq('scope_type', 'card').in('card_id', cardIds)
      : Promise.resolve({ data: [], error: null }),
    cardIds.length > 0
      ? admin.from('internal_reviews').select('*').in('card_id', cardIds).order('created_at', { ascending: false }).limit(500)
      : Promise.resolve({ data: [], error: null }),
    cardIds.length > 0
      ? admin.from('review_events').select('*').in('card_id', cardIds).order('created_at', { ascending: false }).limit(1500)
      : Promise.resolve({ data: [], error: null }),
    cardIds.length > 0
      ? admin.from('ai_review_drafts').select('*').in('card_id', cardIds).order('created_at', { ascending: false }).limit(500)
      : Promise.resolve({ data: [], error: null }),
  ]);

  const missingRetailerAiTables = [
    { table: 'ai_review_configs', error: globalCfgRes.error || retCfgRes.error || cardCfgsRes.error },
    { table: 'internal_reviews', error: revRes.error },
    { table: 'review_events', error: evtRes.error },
    { table: 'ai_review_drafts', error: draftRes.error },
  ]
    .filter((x) => isSchemaMissingDbError(x.error))
    .map((x) => x.table);
  if (missingRetailerAiTables.length > 0) {
    throw buildAiReviewSchemaMissingError(missingRetailerAiTables);
  }

  const globalConfig = globalCfgRes.data ? mapSbAiReviewConfig(globalCfgRes.data) : null;
  const retailerConfig = retCfgRes.data ? mapSbAiReviewConfig(retCfgRes.data) : null;
  const cardConfigs = (cardCfgsRes.data || []).map(mapSbAiReviewConfig);
  const internalReviews = (revRes.data || []).map(mapSbInternalReview);
  const events = (evtRes.data || []).map(mapSbReviewEvent);
  const drafts = (draftRes.data || []).map(mapSbAiReviewDraft);

  const globalAllows = settingsRow?.allow_retailer_ai_review_config ?? true;
  const retailerAllows = retailerRow.allow_ai_review_config ?? true;
  const canConfigure = Boolean(globalAllows && retailerAllows);
  const analytics = computeReviewAnalyticsSummary({ events, drafts, internalReviews, cards });

  return {
    canConfigure,
    globalAllows,
    retailerAllows,
    globalConfig,
    retailerConfig,
    cardConfigs,
    cards,
    internalReviews,
    analytics,
  };
}

export async function saveRetailerCardReviewConfigInSupabase(input: {
  retailerUid: string;
  cardId: string;
  patch: Partial<AiReviewConfigRecord>;
}): Promise<AiReviewConfigRecord> {
  const admin = getServerServiceClient();
  if (!admin) throw new HttpServiceError(503, 'Server SUPABASE_SERVICE_ROLE_KEY is required.');

  const [{ data: retailerRow }, { data: settingsRow }, { data: cardRow }] = await Promise.all([
    admin.from('retailers').select('*').eq('uid', input.retailerUid).eq('status', 'active').maybeSingle(),
    admin.from('platform_settings').select('allow_retailer_ai_review_config').eq('id', 'global').maybeSingle(),
    admin.from('cards').select('*').eq('id', input.cardId.trim()).maybeSingle(),
  ]);

  if (!retailerRow) {
    throw new HttpServiceError(403, 'Active retailer authorization required.');
  }
  if (settingsRow && settingsRow.allow_retailer_ai_review_config === false) {
    throw new HttpServiceError(403, 'Platform Owner has disabled retailer AI Review configuration.');
  }
  if (retailerRow.allow_ai_review_config === false) {
    throw new HttpServiceError(403, 'Owner permission for your account to edit AI Review settings is disabled.');
  }
  if (!cardRow || cardRow.assigned_retailer_uid !== input.retailerUid) {
    throw new HttpServiceError(403, 'You can only configure AI Review settings on cards assigned to you.');
  }
  if (!Array.isArray(cardRow.allowed_modes) || !cardRow.allowed_modes.includes('ai_review')) {
    throw new HttpServiceError(403, 'AI Review Experience mode is not enabled on this card.');
  }

  const sanitized = sanitizeAiReviewConfigInput(input.patch, { isRetailer: true });
  if (!sanitized.valid) {
    throw new HttpServiceError(400, sanitized.error || 'Invalid AI review settings.');
  }

  const docId = `card_${cardRow.id}`;
  const { data: existingRow } = await admin.from('ai_review_configs').select('*').eq('id', docId).maybeSingle();
  const existing = existingRow ? mapSbAiReviewConfig(existingRow) : null;

  const payload = {
    id: docId,
    scope_type: 'card' as const,
    scope_id: cardRow.id,
    enabled: sanitized.data.enabled ?? existing?.enabled ?? true,
    business_name: sanitized.data.businessName ?? existing?.businessName ?? '',
    logo_url: sanitized.data.logoUrl ?? existing?.logoUrl ?? '',
    google_review_url: sanitized.data.googleReviewUrl ?? existing?.googleReviewUrl ?? '',
    welcome_message: sanitized.data.welcomeMessage ?? existing?.welcomeMessage ?? DEFAULT_AI_REVIEW_CONFIG.welcomeMessage,
    allow_internal_reviews: existing?.allowInternalReviews ?? true,
    allow_voice_input: sanitized.data.allowVoiceInput ?? existing?.allowVoiceInput ?? true,
    supported_languages: sanitized.data.supportedLanguages ?? existing?.supportedLanguages ?? DEFAULT_AI_REVIEW_CONFIG.supportedLanguages,
    feedback_tags: sanitized.data.feedbackTags ?? existing?.feedbackTags ?? DEFAULT_AI_REVIEW_CONFIG.feedbackTags,
    writing_style: sanitized.data.writingStyle ?? existing?.writingStyle ?? 'friendly',
    daily_card_limit: existing?.dailyCardLimit ?? DEFAULT_AI_REVIEW_CONFIG.dailyCardLimit,
    daily_global_limit: existing?.dailyGlobalLimit ?? DEFAULT_AI_REVIEW_CONFIG.dailyGlobalLimit,
    retailer_id: retailerRow.id,
    card_id: cardRow.id,
    updated_by_uid: input.retailerUid,
    updated_at: new Date().toISOString(),
  };

  const { data: savedRow, error: upErr } = await admin
    .from('ai_review_configs')
    .upsert(payload, { onConflict: 'id' })
    .select('*')
    .single();
  if (upErr) throw new HttpServiceError(500, upErr.message);

  await admin.from('audit_logs').insert({
    id: generateSecureId('log', 14),
    actor_uid: input.retailerUid,
    actor_role: 'retailer',
    action_type: 'ai_review_config_updated',
    target_entity_type: 'card',
    target_entity_id: cardRow.id,
    summary: `Retailer ${retailerRow.name} updated AI Review config on ${cardRow.card_code}`,
  });

  return mapSbAiReviewConfig(savedRow);
}


