import { supabase } from './supabase.ts';
import {
  ALL_PROFILE_FIELDS,
  type AllowedDestinationMode,
  type AuditLogRecord,
  type BatchCardSetupRecord,
  type CardActivationRecord,
  type CardAssignmentRecord,
  type CardPrintingStatus,
  type CardRecord,
  type CardStatus,
  type CardTransferRequestRecord,
  type CardType,
  type CommonQrBatchRecord,
  type CustomerRecord,
  type InvitationRecord,
  type LinkChangeRequestRecord,
  type PlatformSettingsRecord,
  type PrintLayoutConfig,
  type PrintingBatchCardItem,
  type PrintingBatchHistoryEntry,
  type PrintingBatchRecord,
  type PrintingWorkflowStage,
  type ProfileData,
  type ProfileFieldKey,
  type RetailerRecord,
  type ScanEventRecord,
  type UserAccount,
} from '../types/platform.ts';
import {
  extractSlugFromScan,
  generateCardCode,
  generateNextBatchCode,
  generateSecureId,
  generateSecureSlug,
  isValidCardTransition,
  sanitizeProfileData,
  validateDestinationUrl,
  validateEmail,
  verifyPrintingBatchCards,
  workflowStageToCardPrintingStatus,
  type CsvImportRowInput,
} from '../shared/validation.ts';

const DEFAULT_ALLOWED_PROFILE_FIELDS: ProfileFieldKey[] = ALL_PROFILE_FIELDS.map((f) => f.key);

export const SUPABASE_DEFAULT_SETTINGS: PlatformSettingsRecord = {
  brandName: 'QRLater Enterprise',
  canonicalDomain: typeof window !== 'undefined' ? window.location.origin : '',
  nfcInstructions:
    '1. Install a standard NDEF NFC writer app (e.g., NFC Tools on iOS or Android).\n2. Select Write -> Add a Record -> URL / URI.\n3. Paste the exact Permanent Card URL (/c/<slug>) copied from this console.\n4. Hold the physical NFC business card flat against your phone NFC antenna until write confirmation completes.\n5. Test with a phone tap and QR scan; future destination updates automatically sync without reprogramming.',
  requireCustomerEmail: false,
  allowRetailerTransferRequests: true,
  allowRetailerAiReviewConfig: true,
  defaultAllowedModes: ['direct_url', 'digital_profile'],
};

function requireClient() {
  if (!supabase) {
    throw new Error('Supabase client is not configured. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.');
  }
  return supabase;
}

function buildDestSummary(
  type: 'direct_url' | 'digital_profile' | 'ai_review',
  directUrl?: string,
  profileData?: ProfileData
): string {
  if (type === 'direct_url') return (directUrl || '').slice(0, 280);
  if (type === 'ai_review') {
    const label = [profileData?.businessName, profileData?.displayName].filter(Boolean).join(' · ');
    return `AI Review Experience${label ? ` (${label})` : ''}`.slice(0, 280);
  }
  const label = [profileData?.displayName, profileData?.businessName].filter(Boolean).join(' · ');
  const links = [
    profileData?.website,
    profileData?.instagram,
    profileData?.linkedin,
    profileData?.googleReview,
  ].filter(Boolean).length;
  return `${label || 'Digital Profile'} (${links} links)`.slice(0, 280);
}

// ============================================================
// ROW MAPPERS (snake_case PostgreSQL -> camelCase UI types)
// ============================================================

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapUser(r: any): UserAccount {
  return {
    uid: r.uid,
    email: r.email,
    displayName: r.display_name,
    role: r.role,
    retailerId: r.retailer_id ?? undefined,
    inviteId: r.invite_id ?? undefined,
    invitedByUid: r.invited_by_uid ?? undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapRetailer(r: any): RetailerRecord {
  return {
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
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapInvitation(r: any): InvitationRecord {
  return {
    id: r.id,
    email: r.email,
    retailerName: r.retailer_name,
    retailerId: r.retailer_id,
    status: r.status,
    invitedByUid: r.invited_by_uid,
    acceptedUid: r.accepted_uid ?? undefined,
    expiresAt: r.expires_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapCard(r: any): CardRecord {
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
    allowedProfileFields: r.allowed_profile_fields || DEFAULT_ALLOWED_PROFILE_FIELDS,
    destinationType: r.destination_type,
    directUrl: r.direct_url || '',
    profileData: r.profile_data || {},
    activatedByUid: r.activated_by_uid ?? undefined,
    activatedByRetailerId: r.activated_by_retailer_id ?? undefined,
    printingStatus: r.printing_status ?? undefined,
    printingBatchId: r.printing_batch_id ?? undefined,
    printingBatchCode: r.printing_batch_code ?? undefined,
    printingSequence: typeof r.printing_sequence === 'number' ? r.printing_sequence : undefined,
    createdAt: r.created_at,
    assignedAt: r.assigned_at ?? undefined,
    activatedAt: r.activated_at ?? undefined,
    updatedAt: r.updated_at,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapCustomer(r: any): CustomerRecord {
  return {
    id: r.id,
    cardId: r.card_id,
    cardCode: r.card_code,
    name: r.name,
    email: r.email ?? undefined,
    businessName: r.business_name ?? undefined,
    retailerId: r.retailer_id,
    retailerUid: r.retailer_uid,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapAssignment(r: any): CardAssignmentRecord {
  return {
    id: r.id,
    cardId: r.card_id,
    cardCode: r.card_code,
    fromRetailerId: r.from_retailer_id ?? undefined,
    toRetailerId: r.to_retailer_id ?? undefined,
    toRetailerUid: r.to_retailer_uid ?? undefined,
    toRetailerName: r.to_retailer_name ?? undefined,
    actionType: r.action_type,
    wasActivated: Boolean(r.was_activated),
    destinationPreserved: Boolean(r.destination_preserved),
    note: r.note ?? undefined,
    performedByUid: r.performed_by_uid,
    createdAt: r.created_at,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapActivation(r: any): CardActivationRecord {
  return {
    id: r.id,
    cardId: r.card_id,
    cardCode: r.card_code,
    slug: r.slug,
    retailerId: r.retailer_id,
    retailerUid: r.retailer_uid,
    retailerName: r.retailer_name,
    customerId: r.customer_id,
    customerName: r.customer_name,
    destinationType: r.destination_type,
    initialDestinationSummary: r.initial_destination_summary ?? undefined,
    activatedAt: r.activated_at,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapLinkRequest(r: any): LinkChangeRequestRecord {
  return {
    id: r.id,
    cardId: r.card_id,
    cardCode: r.card_code,
    slug: r.slug,
    cardName: r.card_name,
    retailerId: r.retailer_id,
    retailerUid: r.retailer_uid,
    retailerName: r.retailer_name,
    currentDestinationType: r.current_destination_type ?? undefined,
    currentSummary: r.current_summary ?? undefined,
    proposedDestinationType: r.proposed_destination_type,
    proposedDirectUrl: r.proposed_direct_url || '',
    proposedProfileData: r.proposed_profile_data || {},
    reason: r.reason ?? undefined,
    status: r.status,
    adminNote: r.admin_note ?? undefined,
    reviewedByUid: r.reviewed_by_uid ?? undefined,
    reviewedAt: r.reviewed_at ?? undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapTransferRequest(r: any): CardTransferRequestRecord {
  return {
    id: r.id,
    cardId: r.card_id,
    cardCode: r.card_code,
    fromRetailerId: r.from_retailer_id,
    fromRetailerUid: r.from_retailer_uid,
    toRetailerId: r.to_retailer_id ?? undefined,
    reason: r.reason,
    status: r.status,
    adminNote: r.admin_note ?? undefined,
    reviewedByUid: r.reviewed_by_uid ?? undefined,
    reviewedAt: r.reviewed_at ?? undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapScanEvent(r: any): ScanEventRecord {
  return {
    id: r.id,
    slug: r.slug,
    cardCode: r.card_code,
    source: r.source,
    dateKey: r.date_key,
    monthKey: r.month_key,
    userAgentType: r.user_agent_type,
    createdAt: r.created_at,
  };
}

async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const buf = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapCommonQrBatch(r: any): CommonQrBatchRecord {
  return {
    id: r.id,
    batchCode: r.batch_code,
    retailerId: r.retailer_id,
    retailerUid: r.retailer_uid ?? undefined,
    retailerName: r.retailer_name,
    cardIds: r.card_ids || [],
    cardCodes: r.card_codes || [],
    totalCards: r.total_cards,
    configuredCount: r.configured_count,
    pendingCount: r.pending_count,
    failedCount: r.failed_count,
    status: r.status,
    commonQrTokenHash: r.common_qr_token_hash,
    commonQrToken: r.common_qr_token ?? undefined,
    commonQrUrl: r.common_qr_url ?? undefined,
    createdByUid: r.created_by_uid,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    lastActivityAt: r.last_activity_at,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapBatchCardSetup(r: any): BatchCardSetupRecord {
  return {
    id: r.id,
    batchId: r.batch_id,
    retailerUid: r.retailer_uid,
    cardId: r.card_id,
    cardCode: r.card_code,
    sequenceNumber: r.sequence_number,
    setupStatus: r.setup_status,
    reservedByUid: r.reserved_by_uid ?? undefined,
    reservedAt: r.reserved_at ?? undefined,
    reservationId: r.reservation_id ?? undefined,
    reservationExpiresAt: r.reservation_expires_at ?? undefined,
    configuredAt: r.configured_at ?? undefined,
    configuredByUid: r.configured_by_uid ?? undefined,
    failureReason: r.failure_reason ?? undefined,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapAuditLog(r: any): AuditLogRecord {
  return {
    id: r.id,
    actorUid: r.actor_uid,
    actorRole: r.actor_role,
    actionType: r.action_type,
    targetEntityType: r.target_entity_type,
    targetEntityId: r.target_entity_id,
    summary: r.summary,
    beforeSummary: r.before_summary ?? undefined,
    afterSummary: r.after_summary ?? undefined,
    referenceId: r.reference_id ?? undefined,
    createdAt: r.created_at,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapSettings(r: any): PlatformSettingsRecord {
  return {
    brandName: r.brand_name || 'QRLater Enterprise',
    canonicalDomain: r.canonical_domain || '',
    nfcInstructions: r.nfc_instructions || SUPABASE_DEFAULT_SETTINGS.nfcInstructions,
    requireCustomerEmail: Boolean(r.require_customer_email),
    allowRetailerTransferRequests: r.allow_retailer_transfer_requests ?? true,
    allowRetailerAiReviewConfig: r.allow_retailer_ai_review_config ?? true,
    defaultAllowedModes: r.default_allowed_modes || ['direct_url', 'digital_profile'],
    updatedByUid: r.updated_by_uid ?? undefined,
    updatedAt: r.updated_at,
  };
}

// ============================================================
// AUDIT & SNAPSHOT FETCHERS
// ============================================================

export async function sbAppendAuditLog(input: {
  actorUid: string;
  actorRole: 'owner' | 'retailer';
  actionType: string;
  targetEntityType: string;
  targetEntityId: string;
  summary: string;
  beforeSummary?: string;
  afterSummary?: string;
  referenceId?: string;
}): Promise<void> {
  const client = requireClient();
  const { error } = await client.from('audit_logs').insert({
    id: generateSecureId('log', 14),
    actor_uid: input.actorUid,
    actor_role: input.actorRole,
    action_type: input.actionType.slice(0, 64),
    target_entity_type: input.targetEntityType.slice(0, 48),
    target_entity_id: input.targetEntityId.slice(0, 128),
    summary: input.summary.slice(0, 400),
    before_summary: input.beforeSummary?.slice(0, 400) || null,
    after_summary: input.afterSummary?.slice(0, 400) || null,
    reference_id: input.referenceId?.slice(0, 128) || null,
  });
  if (error) throw new Error(error.message);
}

export async function sbFetchOwnerSnapshot() {
  const client = requireClient();

  const [
    usersRes,
    retailersRes,
    invitationsRes,
    cardsRes,
    customersRes,
    assignmentsRes,
    activationsRes,
    linkReqRes,
    transferReqRes,
    scanRes,
    auditRes,
    settingsRes,
    commonQrBatchesRes,
  ] = await Promise.all([
    client.from('users').select('*').order('created_at', { ascending: false }).limit(500),
    client.from('retailers').select('*').order('created_at', { ascending: false }).limit(500),
    client.from('invitations').select('*').order('created_at', { ascending: false }).limit(500),
    client.from('cards').select('*').order('created_at', { ascending: false }).limit(3000),
    client.from('customers').select('*').order('created_at', { ascending: false }).limit(2000),
    client.from('card_assignments').select('*').order('created_at', { ascending: false }).limit(1500),
    client.from('card_activations').select('*').order('activated_at', { ascending: false }).limit(1500),
    client.from('link_change_requests').select('*').order('created_at', { ascending: false }).limit(500),
    client.from('card_transfer_requests').select('*').order('created_at', { ascending: false }).limit(500),
    client.from('scan_events').select('*').order('created_at', { ascending: false }).limit(2000),
    client.from('audit_logs').select('*').order('created_at', { ascending: false }).limit(1000),
    client.from('platform_settings').select('*').eq('id', 'global').maybeSingle(),
    client.from('common_qr_batches').select('*').order('created_at', { ascending: false }).limit(500),
  ]);

  const errors = [
    usersRes.error,
    retailersRes.error,
    invitationsRes.error,
    cardsRes.error,
    customersRes.error,
    assignmentsRes.error,
    activationsRes.error,
    linkReqRes.error,
    transferReqRes.error,
    scanRes.error,
    auditRes.error,
  ].filter(Boolean);
  if (errors.length > 0) {
    throw new Error(errors[0]!.message);
  }

  return {
    users: (usersRes.data || []).map(mapUser),
    retailers: (retailersRes.data || []).map(mapRetailer),
    invitations: (invitationsRes.data || []).map(mapInvitation),
    cards: (cardsRes.data || []).map(mapCard),
    customers: (customersRes.data || []).map(mapCustomer),
    assignments: (assignmentsRes.data || []).map(mapAssignment),
    activations: (activationsRes.data || []).map(mapActivation),
    linkRequests: (linkReqRes.data || []).map(mapLinkRequest),
    transferRequests: (transferReqRes.data || []).map(mapTransferRequest),
    scanEvents: (scanRes.data || []).map(mapScanEvent),
    auditLogs: (auditRes.data || []).map(mapAuditLog),
    settings: settingsRes.data ? mapSettings(settingsRes.data) : SUPABASE_DEFAULT_SETTINGS,
    // Tolerate the Common QR migration not being applied yet so the rest of the Owner console still loads.
    commonQrBatches: commonQrBatchesRes.error ? [] : (commonQrBatchesRes.data || []).map(mapCommonQrBatch),
  };
}

export async function sbFetchRetailerSnapshot(uid: string, retailerId: string) {
  const client = requireClient();

  const [
    retailerRes,
    cardsRes,
    activationsRes,
    linkReqRes,
    transferReqRes,
    settingsRes,
  ] = await Promise.all([
    client.from('retailers').select('*').eq('id', retailerId).maybeSingle(),
    client.from('cards').select('*').eq('assigned_retailer_uid', uid).limit(1000),
    client.from('card_activations').select('*').eq('retailer_uid', uid).limit(1000),
    client.from('link_change_requests').select('*').eq('retailer_uid', uid).limit(1000),
    client.from('card_transfer_requests').select('*').eq('from_retailer_uid', uid).limit(1000),
    client.from('platform_settings').select('*').eq('id', 'global').maybeSingle(),
  ]);

  return {
    retailer: retailerRes.data ? mapRetailer(retailerRes.data) : null,
    cards: (cardsRes.data || []).map(mapCard),
    activations: (activationsRes.data || []).map(mapActivation),
    linkRequests: (linkReqRes.data || []).map(mapLinkRequest),
    transferRequests: (transferReqRes.data || []).map(mapTransferRequest),
    settings: settingsRes.data ? mapSettings(settingsRes.data) : SUPABASE_DEFAULT_SETTINGS,
  };
}

// ============================================================
// COMMON QR SEQUENTIAL CARD SETUP (Supabase RPCs)
// ============================================================

export async function sbCreateCommonQrBatchForAssignment(input: {
  ownerUid: string;
  retailer: RetailerRecord;
  cards: CardRecord[];
  baseUrl: string;
}): Promise<{ batch: CommonQrBatchRecord; commonQrToken: string; commonQrUrl: string }> {
  const client = requireClient();
  if (!input.retailer.uid) {
    throw new Error('Retailer has no active UID.');
  }
  if (input.cards.length === 0) {
    throw new Error('No cards selected for batch.');
  }

  const batchId = generateSecureId('rb', 12);
  const batchCode = `RB-${new Date().getFullYear()}-${batchId.slice(-6).toUpperCase()}`;
  const token = generateSecureId('cq', 32);
  const tokenHash = await sha256Hex(token);
  const commonQrUrl = `${input.baseUrl.replace(/\/+$/, '')}/?cq=${encodeURIComponent(token)}`;
  const auditId = generateSecureId('log', 14);

  const { data, error } = await client.rpc('create_common_qr_batch', {
    p_batch_id: batchId,
    p_batch_code: batchCode,
    p_retailer_id: input.retailer.id,
    p_card_ids: input.cards.map((c) => c.id),
    p_token_hash: tokenHash,
    p_token: token,
    p_qr_url: commonQrUrl,
    p_audit_id: auditId,
  });
  if (error) throw new Error(error.message);

  const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
  if (!row) throw new Error('Common QR batch could not be created.');

  return {
    batch: mapCommonQrBatch(row),
    commonQrToken: token,
    commonQrUrl,
  };
}

export async function sbFindBatchByCommonQrToken(token: string): Promise<CommonQrBatchRecord | null> {
  const client = requireClient();
  const hash = await sha256Hex(token.trim());
  const { data, error } = await client
    .from('common_qr_batches')
    .select('*')
    .eq('common_qr_token_hash', hash)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data ? mapCommonQrBatch(data) : null;
}

export async function sbReserveNextBatchCard(input: { tokenHash: string }): Promise<
  | { status: 'card'; batch: CommonQrBatchRecord; card: CardRecord; setup: BatchCardSetupRecord; progress: { configured: number; total: number; pending: number } }
  | { status: 'completed'; batch: CommonQrBatchRecord; progress: { configured: number; total: number; pending: number } }
  | { status: 'denied'; reason: string }
  | { status: 'busy'; reason: string }
> {
  const client = requireClient();
  const { data, error } = await client.rpc('reserve_next_batch_card', {
    p_token_hash: input.tokenHash,
  });
  if (error) throw new Error(error.message);

  const payload = (Array.isArray(data) ? data[0] : data) as {
    status?: string;
    reason?: string;
    batch?: Record<string, unknown>;
    card?: Record<string, unknown>;
    setup?: Record<string, unknown>;
  } | null;
  if (!payload || !payload.status) throw new Error('Unexpected response from Common QR reservation.');

  if (!payload.batch) {
    return { status: 'denied', reason: payload.reason || 'Invalid or unknown Common QR code.' };
  }

  const batch = mapCommonQrBatch(payload.batch);
  const progress = {
    configured: batch.configuredCount,
    total: batch.totalCards,
    pending: batch.pendingCount,
  };

  if (payload.status === 'completed') {
    return { status: 'completed', batch, progress };
  }
  if (payload.status === 'card' && payload.card && payload.setup) {
    return {
      status: 'card',
      batch,
      card: mapCard(payload.card),
      setup: mapBatchCardSetup(payload.setup),
      progress,
    };
  }
  if (payload.status === 'busy') {
    return { status: 'busy', reason: payload.reason || 'No pending cards available right now.' };
  }
  return { status: 'denied', reason: payload.reason || 'Common QR could not be used.' };
}

export async function sbCompleteBatchCardSetup(input: {
  tokenHash: string;
  cardId: string;
  reservationId: string;
}): Promise<{ ok: boolean; batch: CommonQrBatchRecord }> {
  const client = requireClient();
  const { data, error } = await client.rpc('complete_batch_card_setup', {
    p_token_hash: input.tokenHash,
    p_card_id: input.cardId,
    p_reservation_id: input.reservationId,
    p_audit_id: generateSecureId('log', 14),
  });
  if (error) throw new Error(error.message);

  const payload = (Array.isArray(data) ? data[0] : data) as {
    ok?: boolean;
    batch?: Record<string, unknown>;
  } | null;
  if (!payload?.batch) throw new Error('Batch progress could not be saved.');

  return { ok: Boolean(payload.ok), batch: mapCommonQrBatch(payload.batch) };
}

export async function sbFetchBatchCardSetups(batchId: string): Promise<BatchCardSetupRecord[]> {
  const client = requireClient();
  const { data, error } = await client
    .from('batch_card_setups')
    .select('*')
    .eq('batch_id', batchId)
    .order('sequence_number', { ascending: true });
  if (error) throw new Error(error.message);
  return (data || []).map(mapBatchCardSetup);
}

export async function sbSetCommonQrBatchStatus(input: {
  batchId: string;
  status: 'active' | 'suspended';
}): Promise<CommonQrBatchRecord> {
  const client = requireClient();
  const { data, error } = await client.rpc('set_common_qr_batch_status', {
    p_batch_id: input.batchId,
    p_status: input.status,
    p_audit_id: generateSecureId('log', 14),
  });
  if (error) throw new Error(error.message);

  const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
  if (!row) throw new Error('Batch status could not be updated.');
  return mapCommonQrBatch(row);
}

export async function sbDeleteCommonQrBatches(input: {
  ownerUid: string;
  batchIds: string[];
}): Promise<{ deletedCount: number }> {
  const ids = Array.from(
    new Set(
      (Array.isArray(input.batchIds) ? input.batchIds : [])
        .map((id) => String(id || '').trim())
        .filter((id) => /^[a-zA-Z0-9_-]{1,64}$/.test(id))
    )
  ).slice(0, 100);
  if (ids.length === 0) return { deletedCount: 0 };

  const client = requireClient();
  const { data, error } = await client.rpc('delete_common_qr_batches', {
    p_batch_ids: ids,
    p_audit_id: generateSecureId('log', 14),
  });
  if (!error) {
    const payload = (Array.isArray(data) ? data[0] : data) as { deleted_count?: number } | null;
    return { deletedCount: Number(payload?.deleted_count ?? ids.length) };
  }

  const message = String(error.message || '');
  const rpcMissing =
    error.code === 'PGRST202' || /could not find the function|function .* does not exist/i.test(message);
  if (!rpcMissing) {
    throw new Error(message || 'Unable to delete Common QR batches.');
  }

  const migrationMessage =
    'Common QR batch deletion needs database migration 008_common_qr_batch_delete.sql. Run it in the Supabase SQL editor, then retry.';

  // Fallback for databases whose RLS grants owners DELETE on the batch tables
  // directly. Batches go first so the FK cascade clears setup rows; if the
  // policy refuses, nothing has been removed yet.
  const { error: batchDeleteErr } = await client.from('common_qr_batches').delete().in('id', ids);
  if (batchDeleteErr) throw new Error(migrationMessage);

  await client.from('batch_card_setups').delete().in('batch_id', ids);

  try {
    await sbAppendAuditLog({
      actorUid: input.ownerUid,
      actorRole: 'owner',
      actionType: 'common_qr_batch_deleted',
      targetEntityType: 'common_qr_batch',
      targetEntityId: ids.length === 1 ? ids[0] : `batch_${ids.length}`,
      summary: `Deleted ${ids.length} Common QR batch${ids.length === 1 ? '' : 'es'}`,
    });
  } catch {
    // Audit logging must never fail an already-committed deletion.
  }

  return { deletedCount: ids.length };
}

export async function sbRevokeCommonQrBatch(input: { batchId: string }): Promise<void> {
  const client = requireClient();
  const { error } = await client.rpc('revoke_common_qr_batch', {
    p_batch_id: input.batchId,
    p_audit_id: generateSecureId('log', 14),
  });
  if (error) throw new Error(error.message);
}

// ============================================================
// OWNER OPERATIONS
// ============================================================

export async function sbInviteRetailerByGmail(input: {
  ownerUid: string;
  name: string;
  email: string;
  companyName?: string;
  phone?: string;
}): Promise<{ retailerId: string; inviteId: string }> {
  const client = requireClient();
  const emailCheck = validateEmail(input.email);
  if (!emailCheck.valid) throw new Error(emailCheck.error || 'Invalid email address.');
  const cleanName = input.name.trim().slice(0, 120);
  if (!cleanName) throw new Error('Retailer name is required.');

  const retailerId = generateSecureId('ret', 12);
  const inviteId = generateSecureId('inv', 18);
  const expiresAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();

  const { error: rErr } = await client.from('retailers').insert({
    id: retailerId,
    name: cleanName,
    email: emailCheck.email,
    company_name: input.companyName?.trim().slice(0, 120) || null,
    phone: input.phone?.trim().slice(0, 40) || null,
    status: 'invited',
    created_by_uid: input.ownerUid,
  });
  if (rErr) throw new Error(rErr.message);

  const { error: iErr } = await client.from('invitations').insert({
    id: inviteId,
    email: emailCheck.email,
    retailer_name: cleanName,
    retailer_id: retailerId,
    status: 'pending',
    invited_by_uid: input.ownerUid,
    expires_at: expiresAt,
  });
  if (iErr) throw new Error(iErr.message);

  await sbAppendAuditLog({
    actorUid: input.ownerUid,
    actorRole: 'owner',
    actionType: 'retailer_invited',
    targetEntityType: 'retailer',
    targetEntityId: retailerId,
    summary: `Invited retailer ${cleanName} (${emailCheck.email})`,
    referenceId: inviteId,
  });

  return { retailerId, inviteId };
}

export async function sbApprovePendingUserAsRetailer(input: {
  ownerUid: string;
  user: UserAccount;
  companyName?: string;
}): Promise<string> {
  const client = requireClient();
  const nowIso = new Date().toISOString();
  const name = input.user.displayName.slice(0, 120);
  const companyName = input.companyName?.trim().slice(0, 120) || null;

  // Reuse any retailer row already linked to this auth user (or email) so an
  // approval never fails on the unique uid/email constraints and never leaves
  // the account stuck in the pending state.
  let existingRetailerId = input.user.retailerId || null;
  if (!existingRetailerId && input.user.uid) {
    const { data: byUid } = await client
      .from('retailers')
      .select('id')
      .eq('uid', input.user.uid)
      .maybeSingle();
    existingRetailerId = (byUid?.id as string | undefined) || null;
  }
  if (!existingRetailerId && input.user.email) {
    const { data: byEmail } = await client
      .from('retailers')
      .select('id')
      .ilike('email', input.user.email)
      .maybeSingle();
    existingRetailerId = (byEmail?.id as string | undefined) || null;
  }

  const retailerId = existingRetailerId || generateSecureId('ret', 12);

  const payload = {
    id: retailerId,
    uid: input.user.uid,
    name,
    email: input.user.email,
    company_name: companyName,
    status: 'active' as const,
    created_by_uid: input.ownerUid,
    approved_by_uid: input.ownerUid,
    updated_at: nowIso,
  };

  const { error: rErr } = existingRetailerId
    ? await client.from('retailers').update(payload).eq('id', retailerId)
    : await client.from('retailers').insert(payload);
  if (rErr) throw new Error(rErr.message);

  const { error: uErr } = await client
    .from('users')
    .update({ role: 'retailer', retailer_id: retailerId, updated_at: nowIso })
    .eq('uid', input.user.uid);
  if (uErr) throw new Error(uErr.message);

  await sbAppendAuditLog({
    actorUid: input.ownerUid,
    actorRole: 'owner',
    actionType: 'retailer_approved',
    targetEntityType: 'user',
    targetEntityId: input.user.uid,
    summary: `Approved ${input.user.displayName} (${input.user.email}) as active retailer`,
    referenceId: retailerId,
  });

  return retailerId;
}

export async function sbUpdateRetailerAccessStatus(input: {
  ownerUid: string;
  retailer: RetailerRecord;
  newStatus: 'active' | 'suspended' | 'revoked';
}): Promise<void> {
  const client = requireClient();
  const nowIso = new Date().toISOString();

  const { error: rErr } = await client
    .from('retailers')
    .update({
      status: input.newStatus,
      ...(input.newStatus === 'active' ? { approved_by_uid: input.ownerUid } : {}),
      updated_at: nowIso,
    })
    .eq('id', input.retailer.id);
  if (rErr) throw new Error(rErr.message);

  if (input.retailer.uid) {
    const { error: uErr } = await client
      .from('users')
      .update({
        role: input.newStatus === 'active' ? 'retailer' : 'suspended',
        updated_at: nowIso,
      })
      .eq('uid', input.retailer.uid);
    if (uErr) throw new Error(uErr.message);
  }

  await sbAppendAuditLog({
    actorUid: input.ownerUid,
    actorRole: 'owner',
    actionType: input.newStatus === 'active' ? 'retailer_reactivated' : 'retailer_suspended',
    targetEntityType: 'retailer',
    targetEntityId: input.retailer.id,
    summary: `Updated retailer ${input.retailer.name} status from ${input.retailer.status} to ${input.newStatus}`,
    beforeSummary: input.retailer.status,
    afterSummary: input.newStatus,
  });
}

export async function sbRejectPendingSignup(input: { ownerUid: string; user: UserAccount }): Promise<void> {
  const client = requireClient();
  const { error } = await client
    .from('users')
    .update({ role: 'suspended', updated_at: new Date().toISOString() })
    .eq('uid', input.user.uid);
  if (error) throw new Error(error.message);

  await sbAppendAuditLog({
    actorUid: input.ownerUid,
    actorRole: 'owner',
    actionType: 'pending_user_rejected',
    targetEntityType: 'user',
    targetEntityId: input.user.uid,
    summary: `Rejected/suspended pending signup ${input.user.email}`,
  });
}

export async function sbCreateSingleOrBulkCards(input: {
  ownerUid: string;
  cards: Array<{
    cardCode?: string;
    name: string;
    cardType: CardType;
    slug?: string;
    allowedModes: AllowedDestinationMode[];
    allowedProfileFields?: ProfileFieldKey[];
    status: 'Created' | 'Available';
  }>;
  actionType?: 'card_created' | 'bulk_import';
  onProgress?: (createdSoFar: number, total: number) => void;
}): Promise<CardRecord[]> {
  const client = requireClient();
  const created: CardRecord[] = [];
  const CHUNK = 150;

  for (let i = 0; i < input.cards.length; i += CHUNK) {
    const slice = input.cards.slice(i, i + CHUNK);
    const cardRows = [];
    const pubRows = [];
    const chunkCreated: CardRecord[] = [];

    for (const item of slice) {
      const id = generateSecureId('card', 14);
      const cardCode = (item.cardCode?.trim().toUpperCase() || generateCardCode('NFC')).slice(0, 64);
      const slug = (item.slug?.trim() || generateSecureSlug(14)).slice(0, 64);
      const name = item.name.trim().slice(0, 120);
      const allowedModes: AllowedDestinationMode[] =
        item.allowedModes.length > 0 ? item.allowedModes : ['direct_url', 'digital_profile'];
      const allowedProfileFields =
        item.allowedProfileFields && item.allowedProfileFields.length > 0
          ? item.allowedProfileFields
          : DEFAULT_ALLOWED_PROFILE_FIELDS;

      cardRows.push({
        id,
        card_code: cardCode,
        slug,
        name,
        card_type: item.cardType,
        status: item.status,
        allowed_modes: allowedModes,
        allowed_profile_fields: allowedProfileFields,
        destination_type: 'none',
        direct_url: '',
        profile_data: {},
        printing_status: 'unbatched',
      });

      pubRows.push({
        slug,
        card_code: cardCode,
        card_name: name,
        status: item.status,
        destination_type: 'none',
        direct_url: '',
        profile_data: {},
      });

      chunkCreated.push({
        id,
        cardCode,
        slug,
        name,
        cardType: item.cardType,
        status: item.status,
        allowedModes,
        allowedProfileFields,
        destinationType: 'none',
        printingStatus: 'unbatched',
      });
    }

    const { error: cErr } = await client.from('cards').insert(cardRows);
    if (cErr) {
      if (created.length > 0) {
        throw new Error(
          `Created ${created.length} of ${input.cards.length} cards before error (${cErr.message}). Refresh before retrying remaining cards to avoid duplicates.`
        );
      }
      throw new Error(cErr.message);
    }

    const { error: pErr } = await client.from('public_cards').insert(pubRows);
    if (pErr) {
      if (created.length > 0) {
        throw new Error(
          `Created ${created.length} of ${input.cards.length} cards before public sync error (${pErr.message}).`
        );
      }
      throw new Error(pErr.message);
    }

    created.push(...chunkCreated);
    input.onProgress?.(created.length, input.cards.length);
  }

  await sbAppendAuditLog({
    actorUid: input.ownerUid,
    actorRole: 'owner',
    actionType: input.actionType || (created.length > 1 ? 'bulk_import' : 'card_created'),
    targetEntityType: 'card',
    targetEntityId: created[0]?.id || 'bulk',
    summary:
      created.length === 1
        ? `Created card ${created[0].cardCode} (${created[0].name})`
        : `Imported/created ${created.length} cards in inventory`,
    afterSummary: created.length === 1 ? created[0].cardCode : `${created.length} cards`,
  });

  return created;
}

export async function sbImportCsvCards(input: {
  ownerUid: string;
  rows: CsvImportRowInput[];
}): Promise<CardRecord[]> {
  return sbCreateSingleOrBulkCards({
    ownerUid: input.ownerUid,
    actionType: 'bulk_import',
    cards: input.rows.map((r) => ({
      cardCode: r.cardCode,
      name: r.name,
      cardType: r.cardType,
      slug: r.slug,
      allowedModes: r.allowedModes,
      allowedProfileFields: DEFAULT_ALLOWED_PROFILE_FIELDS,
      status: r.status,
    })),
  });
}

export async function sbAssignOrTransferCards(input: {
  ownerUid: string;
  cards: CardRecord[];
  targetRetailer: RetailerRecord | null;
  resetActivatedDestination?: boolean;
  note?: string;
}): Promise<void> {
  const client = requireClient();
  if (input.targetRetailer && !input.targetRetailer.uid) {
    throw new Error(
      `Retailer "${input.targetRetailer.name}" has not accepted their invitation yet and has no active UID.`
    );
  }

  const nowIso = new Date().toISOString();

  for (const card of input.cards) {
    const isActivated = card.status === 'Activated' || card.status === 'Change Requested';
    if (!input.targetRetailer && isActivated) {
      throw new Error(`Card ${card.cardCode} is already activated; transfer it or reset explicitly.`);
    }

    const actionType: 'assigned' | 'revoked' | 'transferred' = !input.targetRetailer
      ? 'revoked'
      : card.assignedRetailerId
        ? 'transferred'
        : 'assigned';

    const shouldReset = isActivated && Boolean(input.resetActivatedDestination);
    const nextStatus: CardStatus = !input.targetRetailer
      ? 'Available'
      : isActivated && !shouldReset
        ? card.status
        : 'Assigned';

    const { error: cErr } = await client
      .from('cards')
      .update({
        status: nextStatus,
        assigned_retailer_id: input.targetRetailer ? input.targetRetailer.id : null,
        assigned_retailer_uid: input.targetRetailer ? input.targetRetailer.uid : null,
        assigned_retailer_name: input.targetRetailer ? input.targetRetailer.name : null,
        ...(input.targetRetailer ? { assigned_at: nowIso } : {}),
        ...(shouldReset ? { destination_type: 'none', direct_url: '', profile_data: {} } : {}),
        updated_at: nowIso,
      })
      .eq('id', card.id);
    if (cErr) throw new Error(cErr.message);

    const { error: pErr } = await client
      .from('public_cards')
      .update({
        status: nextStatus,
        ...(shouldReset ? { destination_type: 'none', direct_url: '', profile_data: {} } : {}),
        updated_at: nowIso,
      })
      .eq('slug', card.slug);
    if (pErr) throw new Error(pErr.message);

    const assignId = generateSecureId('asg', 14);
    const { error: aErr } = await client.from('card_assignments').insert({
      id: assignId,
      card_id: card.id,
      card_code: card.cardCode,
      from_retailer_id: card.assignedRetailerId || null,
      to_retailer_id: input.targetRetailer?.id || null,
      to_retailer_uid: input.targetRetailer?.uid || null,
      to_retailer_name: input.targetRetailer?.name || null,
      action_type: actionType,
      was_activated: isActivated,
      destination_preserved: !shouldReset,
      note: input.note?.trim().slice(0, 500) || null,
      performed_by_uid: input.ownerUid,
    });
    if (aErr) throw new Error(aErr.message);

    await sbAppendAuditLog({
      actorUid: input.ownerUid,
      actorRole: 'owner',
      actionType: actionType === 'transferred' ? 'card_transferred' : actionType === 'revoked' ? 'card_revoked' : 'card_assigned',
      targetEntityType: 'card',
      targetEntityId: card.id,
      summary: input.targetRetailer
        ? `${actionType === 'transferred' ? 'Transferred' : 'Assigned'} ${card.cardCode} to ${input.targetRetailer.name}${shouldReset ? ' (destination reset)' : ''}`
        : `Revoked assignment on ${card.cardCode}`,
      beforeSummary: card.assignedRetailerName || 'Unassigned',
      afterSummary: input.targetRetailer?.name || 'Available',
      referenceId: assignId,
    });
  }
}

export async function sbUpdateCardByOwner(input: {
  ownerUid: string;
  card: CardRecord;
  name?: string;
  status?: CardStatus;
  allowedModes?: AllowedDestinationMode[];
  allowedProfileFields?: ProfileFieldKey[];
  destinationType?: 'none' | 'direct_url' | 'digital_profile' | 'ai_review';
  directUrl?: string;
  profileData?: ProfileData;
  reason?: string;
}): Promise<void> {
  const client = requireClient();
  const nextStatus = input.status ?? input.card.status;
  if (!isValidCardTransition(input.card.status, nextStatus)) {
    throw new Error(`Invalid card status transition from ${input.card.status} to ${nextStatus}.`);
  }

  const nextName = (input.name ?? input.card.name).trim().slice(0, 120);
  const nextDestType = input.destinationType ?? input.card.destinationType;
  let cleanDirectUrl = input.directUrl ?? input.card.directUrl ?? '';
  let cleanProfile = input.profileData ?? input.card.profileData ?? {};

  if (nextDestType === 'direct_url') {
    const check = validateDestinationUrl(cleanDirectUrl, nextStatus === 'Activated');
    if (!check.valid) throw new Error(check.error || 'Invalid direct URL.');
    cleanDirectUrl = check.normalizedUrl;
  } else if (nextDestType === 'digital_profile') {
    const pCheck = sanitizeProfileData(cleanProfile, input.allowedProfileFields ?? input.card.allowedProfileFields);
    if (!pCheck.valid) throw new Error(pCheck.error || 'Invalid digital profile data.');
    cleanProfile = pCheck.profileData;
    cleanDirectUrl = '';
  } else if (nextDestType === 'ai_review') {
    const pCheck = sanitizeProfileData(cleanProfile, ALL_PROFILE_FIELDS.map((f) => f.key));
    if (!pCheck.valid) throw new Error(pCheck.error || 'Invalid business profile fields.');
    cleanProfile = pCheck.profileData;
    cleanDirectUrl = '';
  } else {
    cleanDirectUrl = '';
  }

  const nowIso = new Date().toISOString();
  const { error: cErr } = await client
    .from('cards')
    .update({
      name: nextName,
      status: nextStatus,
      allowed_modes: input.allowedModes ?? input.card.allowedModes,
      allowed_profile_fields: input.allowedProfileFields ?? input.card.allowedProfileFields,
      destination_type: nextDestType,
      direct_url: cleanDirectUrl,
      profile_data: cleanProfile,
      updated_at: nowIso,
    })
    .eq('id', input.card.id);
  if (cErr) throw new Error(cErr.message);

  const { error: pErr } = await client
    .from('public_cards')
    .update({
      card_name: nextName,
      status: nextStatus,
      destination_type: nextDestType,
      direct_url: cleanDirectUrl,
      profile_data: cleanProfile,
      updated_at: nowIso,
    })
    .eq('slug', input.card.slug);
  if (pErr) throw new Error(pErr.message);

  const actionType =
    nextStatus === 'Suspended' && input.card.status !== 'Suspended'
      ? 'card_suspended'
      : input.card.status === 'Suspended' && nextStatus !== 'Suspended'
        ? 'card_reactivated'
        : 'owner_link_modified';

  await sbAppendAuditLog({
    actorUid: input.ownerUid,
    actorRole: 'owner',
    actionType,
    targetEntityType: 'card',
    targetEntityId: input.card.id,
    summary: input.reason?.trim()
      ? `Owner updated ${input.card.cardCode}: ${input.reason.trim().slice(0, 200)}`
      : `Owner updated ${input.card.cardCode} (${nextStatus}, mode: ${nextDestType})`,
    beforeSummary: `${input.card.status} / ${input.card.destinationType}`,
    afterSummary: `${nextStatus} / ${nextDestType}`,
  });
}

export async function sbDeleteCardsByOwner(ownerUid: string, cards: CardRecord[]): Promise<void> {
  const client = requireClient();
  if (cards.length === 0) return;

  const ids = Array.from(new Set(cards.map((c) => c.id)));
  const { error } = await client.from('cards').delete().in('id', ids);
  if (error) throw new Error(error.message);

  const previewCodes = cards
    .slice(0, 5)
    .map((c) => c.cardCode)
    .join(', ');
  const suffix = cards.length > 5 ? ` (+${cards.length - 5} more)` : '';

  await sbAppendAuditLog({
    actorUid: ownerUid,
    actorRole: 'owner',
    actionType: 'card_deleted',
    targetEntityType: 'card',
    targetEntityId: ids.length === 1 ? ids[0] : `batch_${ids.length}`,
    summary:
      ids.length === 1
        ? `Deleted card ${cards[0].cardCode} (${cards[0].status})`
        : `Deleted ${ids.length} cards (${previewCodes}${suffix})`,
  });
}

export async function sbDeleteSafeCardByOwner(ownerUid: string, card: CardRecord): Promise<void> {
  return sbDeleteCardsByOwner(ownerUid, [card]);
}

// ============================================================
// RETAILER OPERATIONS (RLS + ATOMIC POSTGRESQL RPC)
// ============================================================

export async function sbIdentifyScannedCardForRetailer(input: {
  rawScan: string;
  retailerUid: string;
}): Promise<{ card: CardRecord | null; errorReason?: string }> {
  const client = requireClient();
  const { slug, cardCode } = extractSlugFromScan(input.rawScan);
  if (!slug && !cardCode) {
    return { card: null, errorReason: 'Unrecognized QR payload or Card ID format.' };
  }

  let foundRow = null;
  if (slug) {
    const { data } = await client
      .from('cards')
      .select('*')
      .eq('assigned_retailer_uid', input.retailerUid)
      .eq('slug', slug)
      .maybeSingle();
    foundRow = data;
  }
  if (!foundRow && cardCode) {
    const { data } = await client
      .from('cards')
      .select('*')
      .eq('assigned_retailer_uid', input.retailerUid)
      .eq('card_code', cardCode)
      .maybeSingle();
    foundRow = data;
  }

  if (foundRow) {
    const found = mapCard(foundRow);
    if (found.status === 'Activated' || found.status === 'Change Requested') {
      return {
        card: found,
        errorReason: 'This card is already activated. To update its destination, submit a Link Change Request.',
      };
    }
    if (found.status === 'Suspended' || found.status === 'Archived') {
      return { card: found, errorReason: `This card is currently ${found.status} and cannot be activated.` };
    }
    if (found.status !== 'Assigned') {
      return { card: found, errorReason: `Card status is "${found.status}". Only Assigned cards can be activated.` };
    }
    return { card: found };
  }

  if (slug) {
    const { data: pubData } = await client.rpc('get_public_card_by_slug', { p_slug: slug });
    const row = Array.isArray(pubData) ? pubData[0] : pubData;
    if (row) {
      return { card: null, errorReason: 'This card is not assigned to your retailer account.' };
    }
  }

  return { card: null, errorReason: 'Card not found in your assigned inventory.' };
}

export async function sbActivateCardAtomicallyByRetailer(input: {
  card: CardRecord;
  customerName: string;
  customerEmail?: string;
  destinationType: AllowedDestinationMode;
  directUrl?: string;
  profileData?: ProfileData;
}): Promise<{ activationId: string }> {
  const client = requireClient();
  const customerName = input.customerName.trim().slice(0, 120);
  if (!customerName) throw new Error('Customer name is required.');

  let customerEmail = '';
  if (input.customerEmail?.trim()) {
    const eCheck = validateEmail(input.customerEmail);
    if (!eCheck.valid) throw new Error(eCheck.error || 'Invalid customer email.');
    customerEmail = eCheck.email;
  }

  if (!input.card.allowedModes.includes(input.destinationType)) {
    throw new Error(`Destination mode "${input.destinationType}" is not enabled for this card.`);
  }

  let cleanDirectUrl = '';
  let cleanProfileData: ProfileData = {};
  if (input.destinationType === 'direct_url') {
    const uCheck = validateDestinationUrl(input.directUrl || '', true);
    if (!uCheck.valid || !uCheck.normalizedUrl) {
      throw new Error(uCheck.error || 'Please enter a valid HTTP or HTTPS destination URL.');
    }
    cleanDirectUrl = uCheck.normalizedUrl;
  } else if (input.destinationType === 'ai_review') {
    const pCheck = sanitizeProfileData(input.profileData || {}, ALL_PROFILE_FIELDS.map((f) => f.key));
    if (!pCheck.valid) throw new Error(pCheck.error || 'Invalid business profile fields.');
    if (!pCheck.profileData.businessName) {
      pCheck.profileData.businessName = customerName;
    }
    cleanProfileData = pCheck.profileData;
  } else {
    const pCheck = sanitizeProfileData(input.profileData || {}, input.card.allowedProfileFields);
    if (!pCheck.valid) throw new Error(pCheck.error || 'Invalid digital profile fields.');
    if (Object.keys(pCheck.profileData).length === 0) {
      pCheck.profileData.displayName = customerName;
    }
    cleanProfileData = pCheck.profileData;
  }

  const customerId = generateSecureId('cust', 14);
  const activationId = generateSecureId('act', 14);
  const auditId = generateSecureId('log', 14);

  const { error } = await client.rpc('activate_card_atomically', {
    p_card_id: input.card.id,
    p_customer_id: customerId,
    p_customer_name: customerName,
    p_customer_email: customerEmail,
    p_destination_type: input.destinationType,
    p_direct_url: cleanDirectUrl,
    p_profile_data: cleanProfileData,
    p_activation_id: activationId,
    p_sale_id: '',
    p_commission_id: '',
    p_audit_id: auditId,
    p_destination_summary: buildDestSummary(input.destinationType, cleanDirectUrl, cleanProfileData),
  });

  if (error) throw new Error(error.message);
  return { activationId };
}

export async function sbSubmitLinkChangeRequest(input: {
  card: CardRecord;
  proposedDestinationType: AllowedDestinationMode;
  proposedDirectUrl?: string;
  proposedProfileData?: ProfileData;
  reason?: string;
}): Promise<string> {
  const client = requireClient();
  if (!input.card.allowedModes.includes(input.proposedDestinationType)) {
    throw new Error(`Destination mode "${input.proposedDestinationType}" is not allowed on this card.`);
  }

  let cleanUrl = '';
  let cleanProfile: ProfileData = {};
  if (input.proposedDestinationType === 'direct_url') {
    const uCheck = validateDestinationUrl(input.proposedDirectUrl || '', true);
    if (!uCheck.valid || !uCheck.normalizedUrl) {
      throw new Error(uCheck.error || 'Please provide a valid HTTP/HTTPS destination URL.');
    }
    cleanUrl = uCheck.normalizedUrl;
  } else if (input.proposedDestinationType === 'ai_review') {
    const pCheck = sanitizeProfileData(input.proposedProfileData || {}, ALL_PROFILE_FIELDS.map((f) => f.key));
    if (!pCheck.valid) throw new Error(pCheck.error || 'Invalid business review fields.');
    cleanProfile = pCheck.profileData;
  } else {
    const pCheck = sanitizeProfileData(input.proposedProfileData || {}, input.card.allowedProfileFields);
    if (!pCheck.valid) throw new Error(pCheck.error || 'Invalid profile fields.');
    cleanProfile = pCheck.profileData;
  }

  const reqId = generateSecureId('lcr', 14);
  const auditId = generateSecureId('log', 14);
  const currentSummary =
    input.card.destinationType !== 'none'
      ? buildDestSummary(input.card.destinationType, input.card.directUrl, input.card.profileData)
      : '';
  const afterSummary = buildDestSummary(input.proposedDestinationType, cleanUrl, cleanProfile);

  const { error } = await client.rpc('submit_link_change_request', {
    p_req_id: reqId,
    p_card_id: input.card.id,
    p_proposed_type: input.proposedDestinationType,
    p_proposed_url: cleanUrl,
    p_proposed_profile: cleanProfile,
    p_reason: input.reason?.trim().slice(0, 500) || '',
    p_current_summary: currentSummary,
    p_after_summary: afterSummary,
    p_audit_id: auditId,
  });

  if (error) throw new Error(error.message);
  return reqId;
}

export async function sbReviewLinkChangeRequestByOwner(input: {
  ownerUid: string;
  request: LinkChangeRequestRecord;
  decision: 'approved' | 'rejected';
  adminNote?: string;
}): Promise<void> {
  const client = requireClient();
  if (input.request.status !== 'pending') throw new Error('This request has already been reviewed.');

  let validatedUrl = input.request.proposedDirectUrl || '';
  if (input.decision === 'approved' && input.request.proposedDestinationType === 'direct_url') {
    const check = validateDestinationUrl(validatedUrl, true);
    if (!check.valid || !check.normalizedUrl) {
      throw new Error(check.error || 'Proposed destination URL failed re-validation.');
    }
    validatedUrl = check.normalizedUrl;
  }

  const nowIso = new Date().toISOString();
  const { error: rErr } = await client
    .from('link_change_requests')
    .update({
      status: input.decision,
      admin_note: input.adminNote?.trim().slice(0, 500) || null,
      reviewed_by_uid: input.ownerUid,
      reviewed_at: nowIso,
      updated_at: nowIso,
    })
    .eq('id', input.request.id);
  if (rErr) throw new Error(rErr.message);

  if (input.decision === 'approved') {
    await client
      .from('cards')
      .update({
        status: 'Activated',
        destination_type: input.request.proposedDestinationType,
        direct_url: validatedUrl,
        profile_data: input.request.proposedProfileData || {},
        updated_at: nowIso,
      })
      .eq('id', input.request.cardId);

    await client
      .from('public_cards')
      .update({
        status: 'Activated',
        destination_type: input.request.proposedDestinationType,
        direct_url: validatedUrl,
        profile_data: input.request.proposedProfileData || {},
        updated_at: nowIso,
      })
      .eq('slug', input.request.slug);
  } else {
    await client.from('cards').update({ status: 'Activated', updated_at: nowIso }).eq('id', input.request.cardId);
  }

  await sbAppendAuditLog({
    actorUid: input.ownerUid,
    actorRole: 'owner',
    actionType: input.decision === 'approved' ? 'link_change_approved' : 'link_change_rejected',
    targetEntityType: 'card',
    targetEntityId: input.request.cardId,
    summary: `Owner ${input.decision} link change for ${input.request.cardCode} (requested by ${input.request.retailerName})`,
    beforeSummary: input.request.currentSummary || '',
    afterSummary:
      input.decision === 'approved'
        ? buildDestSummary(
            input.request.proposedDestinationType,
            validatedUrl,
            input.request.proposedProfileData
          )
        : 'Previous destination preserved',
    referenceId: input.request.id,
  });
}

export async function sbSubmitCardTransferRequest(input: {
  card: CardRecord;
  retailer: RetailerRecord;
  retailerUid: string;
  reason: string;
}): Promise<string> {
  const client = requireClient();
  const cleanReason = input.reason.trim().slice(0, 500);
  if (!cleanReason) throw new Error('Reason is required for transfer request.');
  const id = generateSecureId('trf', 14);

  const { error } = await client.from('card_transfer_requests').insert({
    id,
    card_id: input.card.id,
    card_code: input.card.cardCode,
    from_retailer_id: input.retailer.id,
    from_retailer_uid: input.retailerUid,
    reason: cleanReason,
    status: 'pending',
  });
  if (error) throw new Error(error.message);

  await sbAppendAuditLog({
    actorUid: input.retailerUid,
    actorRole: 'retailer',
    actionType: 'transfer_requested',
    targetEntityType: 'card',
    targetEntityId: input.card.id,
    summary: `${input.retailer.name} requested reassignment/transfer for ${input.card.cardCode}`,
    referenceId: id,
  });

  return id;
}

export async function sbReviewTransferRequestByOwner(input: {
  ownerUid: string;
  request: CardTransferRequestRecord;
  decision: 'approved' | 'rejected';
  targetRetailer?: RetailerRecord | null;
  card?: CardRecord;
  adminNote?: string;
}): Promise<void> {
  const client = requireClient();
  if (input.request.status !== 'pending') throw new Error('Transfer request already reviewed.');

  if (input.decision === 'approved' && input.card && input.targetRetailer) {
    await sbAssignOrTransferCards({
      ownerUid: input.ownerUid,
      cards: [input.card],
      targetRetailer: input.targetRetailer,
      resetActivatedDestination: false,
      note: input.adminNote || `Transfer request approved (${input.request.id})`,
    });
  }

  const nowIso = new Date().toISOString();
  const { error } = await client
    .from('card_transfer_requests')
    .update({
      status: input.decision,
      to_retailer_id: input.targetRetailer?.id || null,
      admin_note: input.adminNote?.trim().slice(0, 500) || null,
      reviewed_by_uid: input.ownerUid,
      reviewed_at: nowIso,
      updated_at: nowIso,
    })
    .eq('id', input.request.id);
  if (error) throw new Error(error.message);
}

export async function sbSavePlatformSettings(input: {
  ownerUid: string;
  settings: PlatformSettingsRecord;
}): Promise<void> {
  const client = requireClient();
  const { error } = await client.from('platform_settings').upsert({
    id: 'global',
    brand_name: input.settings.brandName.trim().slice(0, 80) || 'QRLater Enterprise',
    canonical_domain: input.settings.canonicalDomain.trim().slice(0, 255),
    nfc_instructions: input.settings.nfcInstructions.trim().slice(0, 2000),
    require_customer_email: Boolean(input.settings.requireCustomerEmail),
    allow_retailer_transfer_requests: Boolean(input.settings.allowRetailerTransferRequests),
    allow_retailer_ai_review_config: input.settings.allowRetailerAiReviewConfig ?? true,
    default_allowed_modes:
      input.settings.defaultAllowedModes.length > 0
        ? input.settings.defaultAllowedModes
        : ['direct_url', 'digital_profile'],
    updated_by_uid: input.ownerUid,
    updated_at: new Date().toISOString(),
  });
  if (error) throw new Error(error.message);

  await sbAppendAuditLog({
    actorUid: input.ownerUid,
    actorRole: 'owner',
    actionType: 'platform_settings_updated',
    targetEntityType: 'platformSettings',
    targetEntityId: 'global',
    summary: `Updated platform settings (${input.settings.brandName})`,
  });
}

// ============================================================
// BULK PRINTING, WORKFLOW & INVENTORY BULK OPERATIONS (SUPABASE)
// ============================================================

function isMissingPrintingSchema(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || '').toLowerCase();
  return (
    code === 'PGRST205' ||
    code === '42P01' ||
    msg.includes('schema cache') ||
    msg.includes('could not find the table') ||
    (msg.includes('relation') && msg.includes('does not exist'))
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapPrintingBatch(r: any): PrintingBatchRecord {
  return {
    id: r.id,
    batchCode: r.batch_code,
    batchName: r.batch_name,
    printingCompanyName: r.printing_company_name || undefined,
    printingInstructions: r.printing_instructions || undefined,
    cardCount: Number(r.card_count || 0),
    workflowStage: r.workflow_stage as PrintingWorkflowStage,
    layoutConfig: r.layout_config as PrintLayoutConfig,
    isReprint: Boolean(r.is_reprint),
    parentBatchId: r.parent_batch_id ?? undefined,
    parentBatchCode: r.parent_batch_code ?? undefined,
    createdByUid: r.created_by_uid,
    filesGeneratedAt: r.files_generated_at ?? undefined,
    lastDownloadedAt: r.last_downloaded_at ?? undefined,
    sentToPrinterAt: r.sent_to_printer_at ?? undefined,
    printedAt: r.printed_at ?? undefined,
    qcCompletedAt: r.qc_completed_at ?? undefined,
    readyAt: r.ready_at ?? undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapPrintingBatchItem(r: any): PrintingBatchCardItem {
  return {
    id: r.id,
    batchId: r.batch_id,
    cardId: r.card_id,
    cardCode: r.card_code,
    slug: r.slug,
    cardName: r.card_name,
    cardType: r.card_type,
    sequenceNumber: Number(r.sequence_number),
    permanentUrl: r.permanent_url,
    nfcUrl: r.nfc_url,
    qrFilename: r.qr_filename,
    printingStatus: r.printing_status as CardPrintingStatus,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapPrintingHistory(r: any): PrintingBatchHistoryEntry {
  return {
    id: r.id,
    batchId: r.batch_id,
    eventType: r.event_type,
    stage: r.stage as PrintingWorkflowStage,
    note: r.note || undefined,
    performedByUid: r.performed_by_uid,
    createdAt: r.created_at,
  };
}

export async function sbFetchPrintingBatches(): Promise<PrintingBatchRecord[]> {
  const client = requireClient();
  const [batchesRes, itemsRes, histRes] = await Promise.all([
    client.from('printing_batches').select('*').order('created_at', { ascending: false }).limit(200),
    client.from('printing_batch_cards').select('*').order('sequence_number', { ascending: true }).limit(10000),
    client.from('printing_batch_history').select('*').order('created_at', { ascending: false }).limit(2000),
  ]);

  if (
    isMissingPrintingSchema(batchesRes.error) ||
    isMissingPrintingSchema(itemsRes.error) ||
    isMissingPrintingSchema(histRes.error)
  ) {
    return [];
  }

  const firstErr = [batchesRes.error, itemsRes.error, histRes.error].find(Boolean);
  if (firstErr) throw new Error(firstErr.message);

  const itemsByBatch = new Map<string, PrintingBatchCardItem[]>();
  for (const row of itemsRes.data || []) {
    const mapped = mapPrintingBatchItem(row);
    const arr = itemsByBatch.get(mapped.batchId) || [];
    arr.push(mapped);
    itemsByBatch.set(mapped.batchId, arr);
  }

  const historyByBatch = new Map<string, PrintingBatchHistoryEntry[]>();
  for (const row of histRes.data || []) {
    const mapped = mapPrintingHistory(row);
    const arr = historyByBatch.get(mapped.batchId) || [];
    arr.push(mapped);
    historyByBatch.set(mapped.batchId, arr);
  }

  return (batchesRes.data || []).map((row) => {
    const batch = mapPrintingBatch(row);
    batch.items = (itemsByBatch.get(batch.id) || []).sort((a, b) => a.sequenceNumber - b.sequenceNumber);
    batch.history = historyByBatch.get(batch.id) || [];
    return batch;
  });
}

export async function sbCreatePrintingBatch(input: {
  ownerUid: string;
  batchName: string;
  printingCompanyName?: string;
  printingInstructions?: string;
  cards: CardRecord[];
  baseUrl: string;
  layoutConfig: PrintLayoutConfig;
  existingBatchCodes: string[];
  isReprint?: boolean;
  parentBatchId?: string;
  parentBatchCode?: string;
}): Promise<PrintingBatchRecord> {
  const client = requireClient();

  if (!input.isReprint) {
    const alreadyBatched = input.cards.filter((c) => Boolean(c.printingBatchId));
    if (alreadyBatched.length > 0) {
      throw new Error(
        `${alreadyBatched.length} selected card(s) already belong to a printing batch (${alreadyBatched
          .slice(0, 3)
          .map((c) => `${c.cardCode} -> ${c.printingBatchCode || c.printingBatchId}`)
          .join(', ')}). Enable Reprint Batch confirmation to create an explicit reprint batch.`
      );
    }
  }

  const verification = verifyPrintingBatchCards(input.cards, input.baseUrl, input.cards.length);
  if (!verification.valid) {
    throw new Error(verification.errors[0] || 'Printing batch pre-export verification failed.');
  }

  const cleanBatchName = input.batchName.trim().slice(0, 120);
  if (!cleanBatchName) {
    throw new Error('Batch name is required.');
  }

  const batchId = generateSecureId('pbat', 14);
  const batchCode = generateNextBatchCode(input.existingBatchCodes);
  const nowIso = new Date().toISOString();

  const { data: savedBatch, error: bErr } = await client
    .from('printing_batches')
    .insert({
      id: batchId,
      batch_code: batchCode,
      batch_name: cleanBatchName,
      printing_company_name: input.printingCompanyName?.trim().slice(0, 120) || '',
      printing_instructions: input.printingInstructions?.trim().slice(0, 2000) || '',
      card_count: verification.verifiedItems.length,
      workflow_stage: 'printing_batch_created',
      layout_config: input.layoutConfig,
      is_reprint: Boolean(input.isReprint),
      parent_batch_id: input.parentBatchId || null,
      parent_batch_code: input.parentBatchCode || null,
      created_by_uid: input.ownerUid,
      created_at: nowIso,
      updated_at: nowIso,
    })
    .select('*')
    .single();

  if (bErr) {
    if (isMissingPrintingSchema(bErr)) {
      throw new Error(
        'Printing tables are not applied in Supabase yet. Run supabase/migrations/004_bulk_printing_and_ai_review_ensure.sql in Supabase SQL Editor first.'
      );
    }
    throw new Error(bErr.message);
  }

  const itemRows = verification.verifiedItems.map((item) => ({
    id: generateSecureId('pbc', 14),
    batch_id: batchId,
    card_id: item.cardId,
    card_code: item.cardCode,
    slug: item.slug,
    card_name: item.cardName,
    card_type: item.cardType,
    sequence_number: item.sequenceNumber,
    permanent_url: item.permanentUrl,
    nfc_url: item.nfcUrl,
    qr_filename: item.qrFilename,
    printing_status: 'in_batch' as CardPrintingStatus,
    created_at: nowIso,
  }));

  const CHUNK = 200;
  for (let i = 0; i < itemRows.length; i += CHUNK) {
    const { error: iErr } = await client.from('printing_batch_cards').insert(itemRows.slice(i, i + CHUNK));
    if (iErr) throw new Error(iErr.message);
  }

  // Stamp batch metadata onto selected cards (NEVER changing cardCode, slug, status, or destinations)
  for (const item of verification.verifiedItems) {
    const { error: uErr } = await client
      .from('cards')
      .update({
        printing_status: 'in_batch',
        printing_batch_id: batchId,
        printing_batch_code: batchCode,
        printing_sequence: item.sequenceNumber,
        updated_at: nowIso,
      })
      .eq('id', item.cardId);
    if (uErr) throw new Error(uErr.message);
  }

  const historyEntryId = generateSecureId('pbh', 14);
  const initialNote = input.isReprint
    ? `Created reprint batch from ${input.parentBatchCode || input.parentBatchId || 'original'} for ${itemRows.length} unique cards.`
    : `Created printing batch ${batchCode} with ${itemRows.length} unique cards.`;

  const { data: histRow } = await client
    .from('printing_batch_history')
    .insert({
      id: historyEntryId,
      batch_id: batchId,
      event_type: input.isReprint ? 'reprint_created' : 'status_change',
      stage: 'printing_batch_created',
      note: initialNote,
      performed_by_uid: input.ownerUid,
      created_at: nowIso,
    })
    .select('*')
    .single();

  await sbAppendAuditLog({
    actorUid: input.ownerUid,
    actorRole: 'owner',
    actionType: input.isReprint ? 'printing_reprint_created' : 'printing_batch_created',
    targetEntityType: 'printingBatch',
    targetEntityId: batchId,
    summary: `${batchCode} (${cleanBatchName}) created for ${itemRows.length} cards`,
    referenceId: batchCode,
  });

  const batchRecord = mapPrintingBatch(savedBatch);
  batchRecord.items = itemRows.map(mapPrintingBatchItem);
  batchRecord.history = histRow ? [mapPrintingHistory(histRow)] : [];
  return batchRecord;
}

export async function sbUpdatePrintingBatchStage(input: {
  ownerUid: string;
  batch: PrintingBatchRecord;
  stage: PrintingWorkflowStage;
  note?: string;
}): Promise<void> {
  const client = requireClient();
  const nowIso = new Date().toISOString();
  const nextCardStatus = workflowStageToCardPrintingStatus(input.stage);

  const patch: Record<string, unknown> = {
    workflow_stage: input.stage,
    updated_at: nowIso,
  };
  if (input.stage === 'print_files_generated') patch.files_generated_at = nowIso;
  if (input.stage === 'files_downloaded') patch.last_downloaded_at = nowIso;
  if (input.stage === 'sent_to_printing_company') patch.sent_to_printer_at = nowIso;
  if (input.stage === 'printing_completed') patch.printed_at = nowIso;
  if (input.stage === 'quality_check_completed') patch.qc_completed_at = nowIso;
  if (input.stage === 'cards_ready_for_distribution') patch.ready_at = nowIso;

  const { error: bErr } = await client.from('printing_batches').update(patch).eq('id', input.batch.id);
  if (bErr) throw new Error(bErr.message);

  await client
    .from('printing_batch_cards')
    .update({ printing_status: nextCardStatus })
    .eq('batch_id', input.batch.id);

  const cardIds = (input.batch.items || []).map((it) => it.cardId);
  for (let i = 0; i < cardIds.length; i += 200) {
    const slice = cardIds.slice(i, i + 200);
    await client
      .from('cards')
      .update({ printing_status: nextCardStatus, updated_at: nowIso })
      .in('id', slice);
  }

  await client.from('printing_batch_history').insert({
    id: generateSecureId('pbh', 14),
    batch_id: input.batch.id,
    event_type: input.stage === 'quality_check_completed' ? 'qc_completed' : 'status_change',
    stage: input.stage,
    note: input.note?.trim().slice(0, 500) || '',
    performed_by_uid: input.ownerUid,
    created_at: nowIso,
  });

  await sbAppendAuditLog({
    actorUid: input.ownerUid,
    actorRole: 'owner',
    actionType: 'printing_stage_updated',
    targetEntityType: 'printingBatch',
    targetEntityId: input.batch.id,
    summary: `Updated ${input.batch.batchCode} stage to ${input.stage} (${nextCardStatus})`,
    beforeSummary: input.batch.workflowStage,
    afterSummary: input.stage,
    referenceId: input.batch.batchCode,
  });
}

export async function sbRecordPrintingBatchFileEvent(input: {
  ownerUid: string;
  batch: PrintingBatchRecord;
  eventType: 'files_generated' | 'files_downloaded';
  note?: string;
}): Promise<void> {
  const client = requireClient();
  const nowIso = new Date().toISOString();

  // Downloading files NEVER marks a batch/card as Printed; only advance from early pre-vendor stages
  const earlyStages = new Set<PrintingWorkflowStage>([
    'cards_created',
    'cards_selected',
    'printing_batch_created',
    'print_files_generated',
  ]);
  const targetStage: PrintingWorkflowStage =
    input.eventType === 'files_generated' ? 'print_files_generated' : 'files_downloaded';
  const shouldAdvanceStage =
    input.eventType === 'files_generated'
      ? ['cards_created', 'cards_selected', 'printing_batch_created'].includes(input.batch.workflowStage)
      : earlyStages.has(input.batch.workflowStage);

  const patch: Record<string, unknown> = {
    updated_at: nowIso,
    ...(input.eventType === 'files_generated' ? { files_generated_at: nowIso } : { last_downloaded_at: nowIso }),
    ...(shouldAdvanceStage ? { workflow_stage: targetStage } : {}),
  };

  const { error: bErr } = await client.from('printing_batches').update(patch).eq('id', input.batch.id);
  if (bErr) throw new Error(bErr.message);

  if (shouldAdvanceStage) {
    const nextCardStatus = workflowStageToCardPrintingStatus(targetStage);
    await client
      .from('printing_batch_cards')
      .update({ printing_status: nextCardStatus })
      .eq('batch_id', input.batch.id);
    const cardIds = (input.batch.items || []).map((it) => it.cardId);
    for (let i = 0; i < cardIds.length; i += 200) {
      await client
        .from('cards')
        .update({ printing_status: nextCardStatus, updated_at: nowIso })
        .in('id', cardIds.slice(i, i + 200));
    }
  }

  await client.from('printing_batch_history').insert({
    id: generateSecureId('pbh', 14),
    batch_id: input.batch.id,
    event_type: input.eventType,
    stage: shouldAdvanceStage ? targetStage : input.batch.workflowStage,
    note: input.note?.trim().slice(0, 500) || '',
    performed_by_uid: input.ownerUid,
    created_at: nowIso,
  });

  await sbAppendAuditLog({
    actorUid: input.ownerUid,
    actorRole: 'owner',
    actionType: `printing_${input.eventType}`,
    targetEntityType: 'printingBatch',
    targetEntityId: input.batch.id,
    summary: `${input.batch.batchCode}: ${input.note || input.eventType}`,
    referenceId: input.batch.batchCode,
  });
}

export async function sbUpdateCardsPrintingStatus(input: {
  ownerUid: string;
  cards: CardRecord[];
  printingStatus: CardPrintingStatus;
  note?: string;
}): Promise<void> {
  const client = requireClient();
  if (input.cards.length === 0) return;
  const nowIso = new Date().toISOString();
  const ids = input.cards.map((c) => c.id);

  for (let i = 0; i < ids.length; i += 200) {
    const slice = ids.slice(i, i + 200);
    const { error } = await client
      .from('cards')
      .update({ printing_status: input.printingStatus, updated_at: nowIso })
      .in('id', slice);
    if (error) throw new Error(error.message);

    await client
      .from('printing_batch_cards')
      .update({ printing_status: input.printingStatus })
      .in('card_id', slice);
  }

  await sbAppendAuditLog({
    actorUid: input.ownerUid,
    actorRole: 'owner',
    actionType: 'cards_printing_status_updated',
    targetEntityType: 'card',
    targetEntityId: ids.length === 1 ? ids[0] : `bulk_${ids.length}`,
    summary: `Updated printing status to ${input.printingStatus} for ${ids.length} card(s)${input.note ? ` (${input.note})` : ''}`,
    afterSummary: input.printingStatus,
  });
}

export async function sbArchiveCardsByOwner(input: {
  ownerUid: string;
  cards: CardRecord[];
}): Promise<number> {
  const client = requireClient();
  const eligible = input.cards.filter((c) => isValidCardTransition(c.status, 'Archived') && c.status !== 'Archived');
  if (eligible.length === 0) {
    throw new Error('No selected cards are eligible to archive (Activated or Change Requested cards cannot be archived directly).');
  }
  const nowIso = new Date().toISOString();
  const ids = eligible.map((c) => c.id);
  const slugs = eligible.map((c) => c.slug);

  for (let i = 0; i < ids.length; i += 200) {
    const idSlice = ids.slice(i, i + 200);
    const slugSlice = slugs.slice(i, i + 200);
    const { error: cErr } = await client
      .from('cards')
      .update({ status: 'Archived', updated_at: nowIso })
      .in('id', idSlice);
    if (cErr) throw new Error(cErr.message);
    const { error: pErr } = await client
      .from('public_cards')
      .update({ status: 'Archived', updated_at: nowIso })
      .in('slug', slugSlice);
    if (pErr) throw new Error(pErr.message);
  }

  await sbAppendAuditLog({
    actorUid: input.ownerUid,
    actorRole: 'owner',
    actionType: 'cards_archived',
    targetEntityType: 'card',
    targetEntityId: ids.length === 1 ? ids[0] : `bulk_${ids.length}`,
    summary: `Archived ${eligible.length} eligible card(s)`,
    afterSummary: 'Archived',
  });

  return eligible.length;
}

export async function sbBulkUpdateCardsDestination(input: {
  ownerUid: string;
  updates: Array<{
    card: CardRecord;
    destinationType: AllowedDestinationMode;
    directUrl?: string;
    profileData?: ProfileData;
  }>;
  note?: string;
}): Promise<number> {
  const client = requireClient();
  if (input.updates.length === 0) return 0;

  const nowIso = new Date().toISOString();
  let updatedCount = 0;

  for (const item of input.updates) {
    const nextAllowedModes = Array.from(
      new Set([...(item.card.allowedModes || []), item.destinationType])
    ) as AllowedDestinationMode[];

    let cleanDirectUrl = '';
    let cleanProfile: ProfileData = { ...(item.card.profileData || {}), ...(item.profileData || {}) };

    if (item.destinationType === 'direct_url') {
      const check = validateDestinationUrl(item.directUrl || '', true);
      if (!check.valid || !check.normalizedUrl) {
        throw new Error(`Card ${item.card.cardCode}: ${check.error || 'Valid destination URL required.'}`);
      }
      cleanDirectUrl = check.normalizedUrl;
    } else if (item.destinationType === 'digital_profile') {
      const pCheck = sanitizeProfileData(cleanProfile, item.card.allowedProfileFields || DEFAULT_ALLOWED_PROFILE_FIELDS);
      if (!pCheck.valid) throw new Error(`Card ${item.card.cardCode}: ${pCheck.error || 'Invalid profile data.'}`);
      cleanProfile = pCheck.profileData;
    } else {
      const pCheck = sanitizeProfileData(cleanProfile, ALL_PROFILE_FIELDS.map((f) => f.key));
      if (!pCheck.valid) throw new Error(`Card ${item.card.cardCode}: ${pCheck.error || 'Invalid AI review business fields.'}`);
      cleanProfile = pCheck.profileData;
    }

    const { error: cErr } = await client
      .from('cards')
      .update({
        allowed_modes: nextAllowedModes,
        destination_type: item.destinationType,
        direct_url: cleanDirectUrl,
        profile_data: cleanProfile,
        updated_at: nowIso,
      })
      .eq('id', item.card.id);
    if (cErr) throw new Error(cErr.message);

    const { error: pErr } = await client
      .from('public_cards')
      .update({
        destination_type: item.destinationType,
        direct_url: cleanDirectUrl,
        profile_data: cleanProfile,
        updated_at: nowIso,
      })
      .eq('slug', item.card.slug);
    if (pErr) throw new Error(pErr.message);

    updatedCount++;
  }

  await sbAppendAuditLog({
    actorUid: input.ownerUid,
    actorRole: 'owner',
    actionType: 'bulk_destination_updated',
    targetEntityType: 'card',
    targetEntityId: updatedCount === 1 ? input.updates[0].card.id : `bulk_${updatedCount}`,
    summary: `Bulk updated destinations for ${updatedCount} selected card(s)${input.note ? ` (${input.note})` : ''}`,
  });

  return updatedCount;
}
