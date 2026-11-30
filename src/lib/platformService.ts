import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from './firebase.ts';
import { isSupabaseEnabled, supabase } from './supabase.ts';
import {
  sbActivateCardAtomicallyByRetailer,
  sbAppendAuditLog,
  sbApprovePendingUserAsRetailer,
  sbArchiveCardsByOwner,
  sbAssignOrTransferCards,
  sbBulkUpdateCardsDestination,
  sbCreatePrintingBatch,
  sbCompleteBatchCardSetup,
  sbCreateCommonQrBatchForAssignment,
  sbCreateSingleOrBulkCards,
  sbDeleteCardsByOwner,
  sbDeleteCommonQrBatches,
  sbFindBatchByCommonQrToken,
  sbFetchBatchCardSetups,
  sbFetchOwnerSnapshot,
  sbFetchPrintingBatches,
  sbFetchRetailerSnapshot,
  sbIdentifyScannedCardForRetailer,
  sbImportCsvCards,
  sbInviteRetailerByGmail,
  sbRecordPrintingBatchFileEvent,
  sbRejectPendingSignup,
  sbReserveNextBatchCard,
  sbRevokeCommonQrBatch,
  sbSetCommonQrBatchStatus,
  sbReviewLinkChangeRequestByOwner,
  sbReviewTransferRequestByOwner,
  sbSavePlatformSettings,
  sbSubmitCardTransferRequest,
  sbSubmitLinkChangeRequest,
  sbUpdateCardByOwner,
  sbUpdateCardsPrintingStatus,
  sbUpdatePrintingBatchStage,
  sbUpdateRetailerAccessStatus,
} from './supabaseService.ts';
import {
  ALL_PROFILE_FIELDS,
  type AiReviewConfigRecord,
  type AiReviewDraftRecord,
  type AllowedDestinationMode,
  type AuditLogRecord,
  type BatchCardSetupRecord,
  type CardActivationRecord,
  type CardAssignmentRecord,
  type CommonQrBatchRecord,
  type CommonQrBatchStatus,
  type CardPrintingStatus,
  type CardRecord,
  type CardStatus,
  type CardTransferRequestRecord,
  type CardType,
  type CustomerRecord,
  type InternalReviewRecord,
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
  type ReviewAnalyticsSummary,
  type ReviewEventRecord,
  type ReviewLanguage,
  type ScanEventRecord,
  type UserAccount,
} from '../types/platform.ts';
import {
  computeReviewAnalyticsSummary,
  DEFAULT_AI_REVIEW_CONFIG,
  extractSlugFromScan,
  generateCardCode,
  generateNextBatchCode,
  generateSecureId,
  generateSecureSlug,
  isValidCardTransition,
  resolveEffectiveAiReviewConfig,
  sanitizeAiReviewConfigInput,
  sanitizeProfileData,
  validateConfirmPassword,
  validateDestinationUrl,
  validateEmail,
  validatePasswordStrength,
  verifyPrintingBatchCards,
  workflowStageToCardPrintingStatus,
  type CsvImportRowInput,
} from '../shared/validation.ts';

export class ApiClientError extends Error {
  code?: string;
  details?: Record<string, unknown>;
  constructor(message: string, code?: string, details?: Record<string, unknown>) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

async function getActiveBearerToken(): Promise<string> {
  if (isSupabaseEnabled && supabase) {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (!token) throw new Error('Your session has expired. Please sign in again.');
    return token;
  }
  const fbUser = auth.currentUser;
  if (!fbUser) throw new Error('Your session has expired. Please sign in again.');
  return fbUser.getIdToken();
}

const DEFAULT_ALLOWED_PROFILE_FIELDS: ProfileFieldKey[] = ALL_PROFILE_FIELDS.map((f) => f.key);

export const DEFAULT_PLATFORM_SETTINGS: PlatformSettingsRecord = {
  brandName: 'QRLater Enterprise',
  canonicalDomain: typeof window !== 'undefined' ? window.location.origin : '',
  nfcInstructions:
    '1. Install a standard NDEF NFC writer app (e.g., NFC Tools on iOS or Android).\n2. Select Write -> Add a Record -> URL / URI.\n3. Paste the exact Permanent Card URL (/c/<slug>) copied from this console.\n4. Hold the physical NFC business card flat against your phone NFC antenna until write confirmation completes.\n5. Test with a phone tap and QR scan; future destination updates automatically sync without reprogramming.',
  requireCustomerEmail: false,
  allowRetailerTransferRequests: true,
  allowRetailerAiReviewConfig: true,
  defaultAllowedModes: ['direct_url', 'digital_profile'],
};

function buildDestinationSummary(
  type: 'direct_url' | 'digital_profile' | 'ai_review',
  directUrl?: string,
  profileData?: ProfileData
): string {
  if (type === 'direct_url') {
    return (directUrl || '').slice(0, 280);
  }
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
// AUDIT LOG HELPER
// ============================================================

export async function appendAuditLog(input: {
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
  if (isSupabaseEnabled) return sbAppendAuditLog(input);
  const id = generateSecureId('log', 14);
  try {
    await setDoc(doc(db, 'auditLogs', id), {
      id,
      actorUid: input.actorUid,
      actorRole: input.actorRole,
      actionType: input.actionType.slice(0, 64),
      targetEntityType: input.targetEntityType.slice(0, 48),
      targetEntityId: input.targetEntityId.slice(0, 128),
      summary: input.summary.slice(0, 400),
      ...(input.beforeSummary ? { beforeSummary: input.beforeSummary.slice(0, 400) } : {}),
      ...(input.afterSummary ? { afterSummary: input.afterSummary.slice(0, 400) } : {}),
      ...(input.referenceId ? { referenceId: input.referenceId.slice(0, 128) } : {}),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `auditLogs/${id}`);
  }
}

// ============================================================
// OWNER DATA FETCHERS
// ============================================================

export async function fetchOwnerSnapshot(): Promise<{
  users: UserAccount[];
  retailers: RetailerRecord[];
  invitations: InvitationRecord[];
  cards: CardRecord[];
  customers: CustomerRecord[];
  assignments: CardAssignmentRecord[];
  activations: CardActivationRecord[];
  linkRequests: LinkChangeRequestRecord[];
  transferRequests: CardTransferRequestRecord[];
  scanEvents: ScanEventRecord[];
  auditLogs: AuditLogRecord[];
  settings: PlatformSettingsRecord;
  commonQrBatches: CommonQrBatchRecord[];
}> {
  if (isSupabaseEnabled) return sbFetchOwnerSnapshot();
  const safeList = async <T,>(colName: string, orderField?: string, maxDocs = 1500): Promise<T[]> => {
    try {
      const ref = collection(db, colName);
      const q = orderField ? query(ref, orderBy(orderField, 'desc'), limit(maxDocs)) : query(ref, limit(maxDocs));
      const snap = await getDocs(q);
      return snap.docs.map((d) => d.data() as T);
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, colName);
    }
  };

  let settings = DEFAULT_PLATFORM_SETTINGS;
  try {
    const sSnap = await getDoc(doc(db, 'platformSettings', 'global'));
    if (sSnap.exists()) {
      settings = sSnap.data() as PlatformSettingsRecord;
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'platformSettings/global');
  }

  const [
    users,
    retailers,
    invitations,
    cards,
    customers,
    assignments,
    activations,
    linkRequests,
    transferRequests,
    scanEvents,
    auditLogs,
    commonQrBatches,
  ] = await Promise.all([
    safeList<UserAccount>('users', 'createdAt', 500),
    safeList<RetailerRecord>('retailers', 'createdAt', 500),
    safeList<InvitationRecord>('invitations', 'createdAt', 500),
    safeList<CardRecord>('cards', 'createdAt', 3000),
    safeList<CustomerRecord>('customers', 'createdAt', 2000),
    safeList<CardAssignmentRecord>('cardAssignments', 'createdAt', 1500),
    safeList<CardActivationRecord>('cardActivations', 'activatedAt', 1500),
    safeList<LinkChangeRequestRecord>('linkChangeRequests', 'createdAt', 500),
    safeList<CardTransferRequestRecord>('cardTransferRequests', 'createdAt', 500),
    safeList<ScanEventRecord>('scanEvents', 'createdAt', 2000),
    safeList<AuditLogRecord>('auditLogs', 'createdAt', 1000),
    safeList<CommonQrBatchRecord>('commonQrBatches', 'createdAt', 500),
  ]);

  return {
    users,
    retailers,
    invitations,
    cards,
    customers,
    assignments,
    activations,
    linkRequests,
    transferRequests,
    scanEvents,
    auditLogs,
    settings,
    commonQrBatches: commonQrBatches || [],
  };
}

// ============================================================
// RETAILER DATA FETCHERS (STRICTLY SCOPED TO UID)
// ============================================================

export async function fetchRetailerSnapshot(uid: string, retailerId: string): Promise<{
  retailer: RetailerRecord | null;
  cards: CardRecord[];
  activations: CardActivationRecord[];
  linkRequests: LinkChangeRequestRecord[];
  transferRequests: CardTransferRequestRecord[];
  settings: PlatformSettingsRecord;
}> {
  if (isSupabaseEnabled) return sbFetchRetailerSnapshot(uid, retailerId);
  const safeScopedList = async <T,>(colName: string, uidField: string): Promise<T[]> => {
    try {
      const q = query(collection(db, colName), where(uidField, '==', uid), limit(1000));
      const snap = await getDocs(q);
      return snap.docs.map((d) => d.data() as T);
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, colName);
    }
  };

  let retailer: RetailerRecord | null = null;
  try {
    const rSnap = await getDoc(doc(db, 'retailers', retailerId));
    if (rSnap.exists()) retailer = rSnap.data() as RetailerRecord;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `retailers/${retailerId}`);
  }

  let settings = DEFAULT_PLATFORM_SETTINGS;
  try {
    const sSnap = await getDoc(doc(db, 'platformSettings', 'global'));
    if (sSnap.exists()) settings = sSnap.data() as PlatformSettingsRecord;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'platformSettings/global');
  }

  const [cards, activations, linkRequests, transferRequests] = await Promise.all([
    safeScopedList<CardRecord>('cards', 'assignedRetailerUid'),
    safeScopedList<CardActivationRecord>('cardActivations', 'retailerUid'),
    safeScopedList<LinkChangeRequestRecord>('linkChangeRequests', 'retailerUid'),
    safeScopedList<CardTransferRequestRecord>('cardTransferRequests', 'fromRetailerUid'),
  ]);

  return {
    retailer,
    cards,
    activations,
    linkRequests,
    transferRequests,
    settings,
  };
}

// ============================================================
// OWNER: RETAILER CREATION, PASSWORD RESET & MANAGEMENT
// ============================================================

export async function createRetailerByOwner(input: {
  email: string;
  password: string;
}): Promise<{ retailerId: string; uid: string; email: string; name: string; status: 'active' }> {
  const emailCheck = validateEmail(input.email);
  if (!emailCheck.valid) {
    throw new Error(emailCheck.error || 'Please enter a valid email address.');
  }
  const passCheck = validatePasswordStrength(input.password);
  if (!passCheck.valid) {
    throw new Error(passCheck.error || 'Password must be at least 8 characters long.');
  }

  const token = await getActiveBearerToken();
  const res = await fetch('/api/owner/retailers', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      email: emailCheck.email,
      password: input.password,
    }),
  });

  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    retailer?: { retailerId: string; uid: string; email: string; name: string; status: 'active' };
  };

  if (!res.ok || !payload.retailer) {
    throw new Error(payload.error || 'Unable to create retailer account.');
  }
  return payload.retailer;
}

export async function resetRetailerPasswordByOwner(input: {
  retailerId: string;
  newPassword: string;
  confirmPassword: string;
}): Promise<{ ok: true; retailerId: string; email: string }> {
  const passCheck = validateConfirmPassword(input.newPassword, input.confirmPassword);
  if (!passCheck.valid) {
    throw new Error(passCheck.error || 'Passwords do not match or are too weak.');
  }

  const token = await getActiveBearerToken();
  const res = await fetch(`/api/owner/retailers/${encodeURIComponent(input.retailerId)}/reset-password`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      newPassword: input.newPassword,
      confirmPassword: input.confirmPassword,
    }),
  });

  const payload = (await res.json().catch(() => ({}))) as {
    ok?: true;
    retailerId?: string;
    email?: string;
    error?: string;
  };
  if (!res.ok || !payload.ok) {
    throw new Error(payload.error || 'Unable to reset retailer password.');
  }
  return {
    ok: true,
    retailerId: payload.retailerId || input.retailerId,
    email: payload.email || '',
  };
}

export async function deleteRetailerByOwner(input: {
  retailerId: string;
}): Promise<{
  ok: true;
  retailerId: string;
  email: string;
  unassignedCount: number;
  detachedActivatedCount: number;
}> {
  const token = await getActiveBearerToken();
  const res = await fetch(`/api/owner/retailers/${encodeURIComponent(input.retailerId)}`, {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  const payload = (await res.json().catch(() => ({}))) as {
    ok?: true;
    retailerId?: string;
    email?: string;
    unassignedCount?: number;
    detachedActivatedCount?: number;
    error?: string;
  };
  if (!res.ok || !payload.ok) {
    throw new Error(payload.error || 'Unable to delete retailer account.');
  }
  return {
    ok: true,
    retailerId: payload.retailerId || input.retailerId,
    email: payload.email || '',
    unassignedCount: Number(payload.unassignedCount || 0),
    detachedActivatedCount: Number(payload.detachedActivatedCount || 0),
  };
}

export async function createOwnerByOwner(input: {
  displayName: string;
  email: string;
  password: string;
  confirmPassword: string;
}): Promise<{ uid: string; email: string; displayName: string; role: 'owner' }> {
  const cleanName = input.displayName.trim().slice(0, 120);
  if (cleanName.length < 2) {
    throw new Error('Owner display name must be at least 2 characters.');
  }
  const emailCheck = validateEmail(input.email);
  if (!emailCheck.valid) {
    throw new Error(emailCheck.error || 'Please enter a valid email address.');
  }
  const passCheck = validateConfirmPassword(input.password, input.confirmPassword);
  if (!passCheck.valid) {
    throw new Error(passCheck.error || 'Passwords do not match or are too weak.');
  }

  const token = await getActiveBearerToken();
  const res = await fetch('/api/owner/owners', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      displayName: cleanName,
      email: emailCheck.email,
      password: input.password,
      confirmPassword: input.confirmPassword,
    }),
  });

  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    owner?: { uid: string; email: string; displayName: string; role: 'owner' };
  };
  if (!res.ok || !payload.owner) {
    throw new Error(payload.error || 'Unable to create Owner account.');
  }
  return payload.owner;
}

export async function fetchRetailerPortalLinkByOwner(): Promise<{
  portalPath: string;
  portalUrl: string;
}> {
  const token = await getActiveBearerToken();
  const res = await fetch('/api/owner/retailer-portal-link', {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  const payload = (await res.json().catch(() => ({}))) as {
    portalPath?: string;
    portalUrl?: string;
    error?: string;
  };
  if (!res.ok || !payload.portalUrl || !payload.portalPath) {
    throw new Error(payload.error || 'Unable to retrieve protected Retailer Portal link.');
  }
  return {
    portalPath: payload.portalPath,
    portalUrl: payload.portalUrl,
  };
}


export async function inviteRetailerByGmail(input: {
  ownerUid: string;
  name: string;
  email: string;
  companyName?: string;
  phone?: string;
}): Promise<{ retailerId: string; inviteId: string }> {
  if (isSupabaseEnabled) return sbInviteRetailerByGmail(input);
  const emailCheck = validateEmail(input.email);
  if (!emailCheck.valid) {
    throw new Error(emailCheck.error || 'Invalid email address.');
  }
  const cleanName = input.name.trim().slice(0, 120);
  if (!cleanName) throw new Error('Retailer name is required.');

  const retailerId = generateSecureId('ret', 12);
  const inviteId = generateSecureId('inv', 18);
  const expiresAt = Timestamp.fromDate(new Date(Date.now() + 14 * 24 * 60 * 60 * 1000));

  const batch = writeBatch(db);
  batch.set(doc(db, 'retailers', retailerId), {
    id: retailerId,
    name: cleanName,
    email: emailCheck.email,
    ...(input.companyName?.trim() ? { companyName: input.companyName.trim().slice(0, 120) } : {}),
    ...(input.phone?.trim() ? { phone: input.phone.trim().slice(0, 40) } : {}),
    status: 'invited',
    createdByUid: input.ownerUid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  batch.set(doc(db, 'invitations', inviteId), {
    id: inviteId,
    email: emailCheck.email,
    retailerName: cleanName,
    retailerId,
    status: 'pending',
    invitedByUid: input.ownerUid,
    expiresAt,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  const auditId = generateSecureId('log', 14);
  batch.set(doc(db, 'auditLogs', auditId), {
    id: auditId,
    actorUid: input.ownerUid,
    actorRole: 'owner',
    actionType: 'retailer_invited',
    targetEntityType: 'retailer',
    targetEntityId: retailerId,
    summary: `Invited retailer ${cleanName} (${emailCheck.email})`,
    referenceId: inviteId,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `retailers/${retailerId}`);
  }

  return { retailerId, inviteId };
}

export async function approvePendingUserAsRetailer(input: {
  ownerUid: string;
  user: UserAccount;
  companyName?: string;
}): Promise<string> {
  if (isSupabaseEnabled) return sbApprovePendingUserAsRetailer(input);
  const retailerId = input.user.retailerId || generateSecureId('ret', 12);
  const batch = writeBatch(db);

  batch.set(doc(db, 'retailers', retailerId), {
    id: retailerId,
    uid: input.user.uid,
    name: input.user.displayName.slice(0, 120),
    email: input.user.email,
    ...(input.companyName?.trim() ? { companyName: input.companyName.trim().slice(0, 120) } : {}),
    status: 'active',
    createdByUid: input.ownerUid,
    approvedByUid: input.ownerUid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  batch.update(doc(db, 'users', input.user.uid), {
    role: 'retailer',
    retailerId,
    updatedAt: serverTimestamp(),
  });

  const auditId = generateSecureId('log', 14);
  batch.set(doc(db, 'auditLogs', auditId), {
    id: auditId,
    actorUid: input.ownerUid,
    actorRole: 'owner',
    actionType: 'retailer_approved',
    targetEntityType: 'user',
    targetEntityId: input.user.uid,
    summary: `Approved ${input.user.displayName} (${input.user.email}) as active retailer`,
    referenceId: retailerId,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${input.user.uid}`);
  }

  return retailerId;
}

export async function updateRetailerAccessStatus(input: {
  ownerUid: string;
  retailer: RetailerRecord;
  newStatus: 'active' | 'suspended' | 'revoked';
}): Promise<void> {
  if (isSupabaseEnabled) return sbUpdateRetailerAccessStatus(input);
  const batch = writeBatch(db);
  batch.update(doc(db, 'retailers', input.retailer.id), {
    status: input.newStatus,
    ...(input.newStatus === 'active' ? { approvedByUid: input.ownerUid } : {}),
    updatedAt: serverTimestamp(),
  });

  if (input.retailer.uid) {
    batch.update(doc(db, 'users', input.retailer.uid), {
      role: input.newStatus === 'active' ? 'retailer' : 'suspended',
      updatedAt: serverTimestamp(),
    });
  }

  const auditId = generateSecureId('log', 14);
  batch.set(doc(db, 'auditLogs', auditId), {
    id: auditId,
    actorUid: input.ownerUid,
    actorRole: 'owner',
    actionType: input.newStatus === 'active' ? 'retailer_reactivated' : 'retailer_suspended',
    targetEntityType: 'retailer',
    targetEntityId: input.retailer.id,
    summary: `Updated retailer ${input.retailer.name} status from ${input.retailer.status} to ${input.newStatus}`,
    beforeSummary: input.retailer.status,
    afterSummary: input.newStatus,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `retailers/${input.retailer.id}`);
  }
}

export async function rejectPendingSignup(input: {
  ownerUid: string;
  user: UserAccount;
}): Promise<void> {
  if (isSupabaseEnabled) return sbRejectPendingSignup(input);
  const batch = writeBatch(db);
  batch.update(doc(db, 'users', input.user.uid), {
    role: 'suspended',
    updatedAt: serverTimestamp(),
  });
  const auditId = generateSecureId('log', 14);
  batch.set(doc(db, 'auditLogs', auditId), {
    id: auditId,
    actorUid: input.ownerUid,
    actorRole: 'owner',
    actionType: 'pending_user_rejected',
    targetEntityType: 'user',
    targetEntityId: input.user.uid,
    summary: `Rejected/suspended pending signup ${input.user.email}`,
    createdAt: serverTimestamp(),
  });
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${input.user.uid}`);
  }
}

// ============================================================
// OWNER: CARD INVENTORY & BULK CSV IMPORT
// ============================================================

export async function createSingleOrBulkCards(input: {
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
  if (isSupabaseEnabled) return sbCreateSingleOrBulkCards(input);
  const created: CardRecord[] = [];
  const CHUNK_SIZE = 110; // 110 * 3 docs = 330 ops (< 500 batch limit)

  for (let start = 0; start < input.cards.length; start += CHUNK_SIZE) {
    const slice = input.cards.slice(start, start + CHUNK_SIZE);
    const batch = writeBatch(db);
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

      const cardDoc: CardRecord = {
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
      };

      batch.set(doc(db, 'cards', id), {
        ...cardDoc,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      batch.set(doc(db, 'publicCards', slug), {
        slug,
        cardCode,
        cardName: name,
        status: item.status,
        destinationType: 'none',
        updatedAt: serverTimestamp(),
      });

      batch.set(doc(db, 'cardSlugIndex', slug), {
        slug,
        cardId: id,
        cardCode,
        updatedAt: serverTimestamp(),
      });

      chunkCreated.push(cardDoc);
    }

    try {
      await batch.commit();
      created.push(...chunkCreated);
      input.onProgress?.(created.length, input.cards.length);
    } catch (err) {
      if (created.length > 0) {
        throw new Error(
          `Created ${created.length} of ${input.cards.length} cards before error. Refresh before retrying remaining cards to avoid duplicates.`
        );
      }
      handleFirestoreError(err, OperationType.WRITE, 'cards');
    }
  }

  await appendAuditLog({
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

export async function importCsvCards(input: {
  ownerUid: string;
  rows: CsvImportRowInput[];
}): Promise<CardRecord[]> {
  if (isSupabaseEnabled) return sbImportCsvCards(input);
  return createSingleOrBulkCards({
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

export async function assignOrTransferCards(input: {
  ownerUid: string;
  cards: CardRecord[];
  targetRetailer: RetailerRecord | null; // null = revoke back to Available (only for unactivated cards)
  resetActivatedDestination?: boolean;
  note?: string;
}): Promise<void> {
  if (isSupabaseEnabled) return sbAssignOrTransferCards(input);
  if (input.targetRetailer && !input.targetRetailer.uid) {
    throw new Error(
      `Retailer "${input.targetRetailer.name}" has not accepted their invitation yet and has no active UID.`
    );
  }

  const batch = writeBatch(db);
  for (const card of input.cards) {
    const isActivated = card.status === 'Activated' || card.status === 'Change Requested';
    if (!input.targetRetailer && isActivated) {
      throw new Error(`Card ${card.cardCode} is already activated; transfer it to another retailer or reset explicitly.`);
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

    const cardUpdate: Record<string, unknown> = {
      status: nextStatus,
      updatedAt: serverTimestamp(),
    };

    if (input.targetRetailer) {
      cardUpdate.assignedRetailerId = input.targetRetailer.id;
      cardUpdate.assignedRetailerUid = input.targetRetailer.uid;
      cardUpdate.assignedRetailerName = input.targetRetailer.name;
      cardUpdate.assignedAt = serverTimestamp();
    } else {
      cardUpdate.assignedRetailerId = '';
      cardUpdate.assignedRetailerUid = '';
      cardUpdate.assignedRetailerName = '';
    }

    if (shouldReset) {
      cardUpdate.destinationType = 'none';
      cardUpdate.directUrl = '';
      cardUpdate.profileData = {};
    }

    batch.update(doc(db, 'cards', card.id), cardUpdate);

    batch.update(doc(db, 'publicCards', card.slug), {
      status: nextStatus,
      ...(shouldReset ? { destinationType: 'none', directUrl: '', profileData: {} } : {}),
      updatedAt: serverTimestamp(),
    });

    batch.update(doc(db, 'cardSlugIndex', card.slug), {
      assignedRetailerUid: input.targetRetailer?.uid || '',
      updatedAt: serverTimestamp(),
    });

    const assignId = generateSecureId('asg', 14);
    batch.set(doc(db, 'cardAssignments', assignId), {
      id: assignId,
      cardId: card.id,
      cardCode: card.cardCode,
      ...(card.assignedRetailerId ? { fromRetailerId: card.assignedRetailerId } : {}),
      ...(input.targetRetailer ? { toRetailerId: input.targetRetailer.id } : {}),
      ...(input.targetRetailer?.uid ? { toRetailerUid: input.targetRetailer.uid } : {}),
      ...(input.targetRetailer ? { toRetailerName: input.targetRetailer.name } : {}),
      actionType,
      wasActivated: isActivated,
      destinationPreserved: !shouldReset,
      ...(input.note?.trim() ? { note: input.note.trim().slice(0, 500) } : {}),
      performedByUid: input.ownerUid,
      createdAt: serverTimestamp(),
    });

    const auditId = generateSecureId('log', 14);
    batch.set(doc(db, 'auditLogs', auditId), {
      id: auditId,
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
      createdAt: serverTimestamp(),
    });
  }

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'cards');
  }
}

export async function updateCardByOwner(input: {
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
  if (isSupabaseEnabled) return sbUpdateCardByOwner(input);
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

  const batch = writeBatch(db);
  batch.update(doc(db, 'cards', input.card.id), {
    name: nextName,
    status: nextStatus,
    allowedModes: input.allowedModes ?? input.card.allowedModes,
    allowedProfileFields: input.allowedProfileFields ?? input.card.allowedProfileFields,
    destinationType: nextDestType,
    directUrl: cleanDirectUrl,
    profileData: cleanProfile,
    updatedAt: serverTimestamp(),
  });

  batch.update(doc(db, 'publicCards', input.card.slug), {
    cardName: nextName,
    status: nextStatus,
    destinationType: nextDestType,
    directUrl: cleanDirectUrl,
    profileData: cleanProfile,
    updatedAt: serverTimestamp(),
  });

  const actionType =
    nextStatus === 'Suspended' && input.card.status !== 'Suspended'
      ? 'card_suspended'
      : input.card.status === 'Suspended' && nextStatus !== 'Suspended'
        ? 'card_reactivated'
        : 'owner_link_modified';

  const auditId = generateSecureId('log', 14);
  batch.set(doc(db, 'auditLogs', auditId), {
    id: auditId,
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
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `cards/${input.card.id}`);
  }
}

export async function deleteCardsByOwner(ownerUid: string, cards: CardRecord[]): Promise<void> {
  if (cards.length === 0) return;
  if (isSupabaseEnabled) return sbDeleteCardsByOwner(ownerUid, cards);

  const blocked = cards.filter((c) => !['Created', 'Available', 'Archived'].includes(c.status));
  if (blocked.length > 0) {
    throw new Error(
      `Only Created, Available, or Archived cards can be deleted on Firebase Starter mode (${blocked
        .slice(0, 3)
        .map((c) => c.cardCode)
        .join(', ')}). Archive first or switch to Supabase.`
    );
  }
  try {
    const batch = writeBatch(db);
    for (const card of cards) {
      batch.delete(doc(db, 'cards', card.id));
      batch.delete(doc(db, 'publicCards', card.slug));
      batch.delete(doc(db, 'cardSlugIndex', card.slug));
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `cards/${cards[0].id}`);
  }
  const previewCodes = cards
    .slice(0, 5)
    .map((c) => c.cardCode)
    .join(', ');
  await appendAuditLog({
    actorUid: ownerUid,
    actorRole: 'owner',
    actionType: 'card_deleted',
    targetEntityType: 'card',
    targetEntityId: cards.length === 1 ? cards[0].id : `batch_${cards.length}`,
    summary:
      cards.length === 1
        ? `Deleted card ${cards[0].cardCode} (${cards[0].status})`
        : `Deleted ${cards.length} cards (${previewCodes}${cards.length > 5 ? ` +${cards.length - 5} more` : ''})`,
  });
}

export async function deleteSafeCardByOwner(ownerUid: string, card: CardRecord): Promise<void> {
  return deleteCardsByOwner(ownerUid, [card]);
}

// ============================================================
// RETAILER: SCAN, IDENTIFY & ATOMIC SINGLE-USE ACTIVATION
// ============================================================

export async function identifyScannedCardForRetailer(input: {
  rawScan: string;
  retailerUid: string;
}): Promise<{
  card: CardRecord | null;
  errorReason?: string;
}> {
  if (isSupabaseEnabled) return sbIdentifyScannedCardForRetailer(input);
  const { slug, cardCode } = extractSlugFromScan(input.rawScan);
  if (!slug && !cardCode) {
    return { card: null, errorReason: 'Unrecognized QR payload or Card ID format.' };
  }

  // Query ONLY the retailer's own assigned cards first (rule-safe!)
  try {
    let found: CardRecord | null = null;
    if (slug) {
      const q = query(
        collection(db, 'cards'),
        where('assignedRetailerUid', '==', input.retailerUid),
        where('slug', '==', slug),
        limit(1)
      );
      const snap = await getDocs(q);
      if (!snap.empty) {
        found = snap.docs[0].data() as CardRecord;
      }
    }
    if (!found && cardCode) {
      const q = query(
        collection(db, 'cards'),
        where('assignedRetailerUid', '==', input.retailerUid),
        where('cardCode', '==', cardCode),
        limit(1)
      );
      const snap = await getDocs(q);
      if (!snap.empty) {
        found = snap.docs[0].data() as CardRecord;
      }
    }

    if (found) {
      if (found.status === 'Activated' || found.status === 'Change Requested') {
        return {
          card: found,
          errorReason: 'This card is already activated. To update its destination, submit a Link Change Request.',
        };
      }
      if (found.status === 'Suspended' || found.status === 'Archived') {
        return {
          card: found,
          errorReason: `This card is currently ${found.status} and cannot be activated.`,
        };
      }
      if (found.status !== 'Assigned') {
        return {
          card: found,
          errorReason: `Card status is "${found.status}". Only Assigned cards can be activated.`,
        };
      }
      return { card: found };
    }

    // Check non-PII publicCards/{slug} if scanned by slug so retailer gets an accurate denial message without PII leak
    if (slug) {
      const pubSnap = await getDoc(doc(db, 'publicCards', slug));
      if (pubSnap.exists()) {
        return {
          card: null,
          errorReason: 'This card is not assigned to your retailer account.',
        };
      }
    }

    return {
      card: null,
      errorReason: 'Card not found in your assigned inventory.',
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'cards');
  }
}

export async function activateCardAtomicallyByRetailer(input: {
  card: CardRecord;
  retailer: RetailerRecord;
  retailerUid: string;
  customerName: string;
  customerEmail?: string;
  destinationType: AllowedDestinationMode;
  directUrl?: string;
  profileData?: ProfileData;
}): Promise<{ activationId: string }> {
  if (isSupabaseEnabled) return sbActivateCardAtomicallyByRetailer(input);
  const customerName = input.customerName.trim().slice(0, 120);
  if (!customerName) {
    throw new Error('Customer name is required.');
  }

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
    if (!pCheck.valid) throw new Error(pCheck.error || 'Invalid business review fields.');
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

  try {
    await runTransaction(db, async (tx) => {
      const cardRef = doc(db, 'cards', input.card.id);
      const cardSnap = await tx.get(cardRef);
      if (!cardSnap.exists()) {
        throw new Error('Card record no longer exists.');
      }
      const liveCard = cardSnap.data() as CardRecord;
      if (liveCard.assignedRetailerUid !== input.retailerUid) {
        throw new Error('This card is no longer assigned to your retailer account.');
      }
      if (liveCard.status !== 'Assigned') {
        throw new Error(`Card cannot be activated because its status is "${liveCard.status}".`);
      }

      tx.update(cardRef, {
        status: 'Activated',
        customerId,
        customerName,
        destinationType: input.destinationType,
        directUrl: cleanDirectUrl,
        profileData: cleanProfileData,
        activatedByUid: input.retailerUid,
        activatedByRetailerId: input.retailer.id,
        activatedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      tx.set(doc(db, 'publicCards', liveCard.slug), {
        slug: liveCard.slug,
        cardCode: liveCard.cardCode,
        cardName: liveCard.name,
        status: 'Activated',
        destinationType: input.destinationType,
        directUrl: cleanDirectUrl,
        profileData: cleanProfileData,
        updatedAt: serverTimestamp(),
      });

      tx.set(doc(db, 'customers', customerId), {
        id: customerId,
        cardId: liveCard.id,
        cardCode: liveCard.cardCode,
        name: customerName,
        ...(customerEmail ? { email: customerEmail } : {}),
        ...(cleanProfileData.businessName ? { businessName: cleanProfileData.businessName } : {}),
        retailerId: input.retailer.id,
        retailerUid: input.retailerUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      tx.set(doc(db, 'cardActivations', activationId), {
        id: activationId,
        cardId: liveCard.id,
        cardCode: liveCard.cardCode,
        slug: liveCard.slug,
        retailerId: input.retailer.id,
        retailerUid: input.retailerUid,
        retailerName: input.retailer.name,
        customerId,
        customerName,
        destinationType: input.destinationType,
        initialDestinationSummary: buildDestinationSummary(input.destinationType, cleanDirectUrl, cleanProfileData),
        activatedAt: serverTimestamp(),
      });

      tx.set(doc(db, 'auditLogs', auditId), {
        id: auditId,
        actorUid: input.retailerUid,
        actorRole: 'retailer',
        actionType: 'card_activated',
        targetEntityType: 'card',
        targetEntityId: liveCard.id,
        summary: `Retailer ${input.retailer.name} activated ${liveCard.cardCode} for ${customerName}`,
        afterSummary: buildDestinationSummary(input.destinationType, cleanDirectUrl, cleanProfileData),
        referenceId: activationId,
        createdAt: serverTimestamp(),
      });
    });
  } catch (err) {
    if (err instanceof Error && !err.message.includes('Missing or insufficient permissions')) {
      throw err;
    }
    handleFirestoreError(err, OperationType.WRITE, `cards/${input.card.id}`);
  }

  return { activationId };
}

// ============================================================
// LINK-CHANGE & TRANSFER REQUESTS + OWNER APPROVALS
// ============================================================

export async function submitLinkChangeRequest(input: {
  card: CardRecord;
  retailer: RetailerRecord;
  retailerUid: string;
  proposedDestinationType: AllowedDestinationMode;
  proposedDirectUrl?: string;
  proposedProfileData?: ProfileData;
  reason?: string;
}): Promise<string> {
  if (isSupabaseEnabled) return sbSubmitLinkChangeRequest(input);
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
  const batch = writeBatch(db);

  batch.set(doc(db, 'linkChangeRequests', reqId), {
    id: reqId,
    cardId: input.card.id,
    cardCode: input.card.cardCode,
    slug: input.card.slug,
    cardName: input.card.name,
    retailerId: input.retailer.id,
    retailerUid: input.retailerUid,
    retailerName: input.retailer.name,
    ...(input.card.destinationType !== 'none'
      ? {
          currentDestinationType: input.card.destinationType,
          currentSummary: buildDestinationSummary(
            input.card.destinationType,
            input.card.directUrl,
            input.card.profileData
          ),
        }
      : {}),
    proposedDestinationType: input.proposedDestinationType,
    proposedDirectUrl: cleanUrl,
    proposedProfileData: cleanProfile,
    ...(input.reason?.trim() ? { reason: input.reason.trim().slice(0, 500) } : {}),
    status: 'pending',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  // Notice: publicCards/{slug} is untouched, so active destination stays live while pending!
  if (input.card.status === 'Activated') {
    batch.update(doc(db, 'cards', input.card.id), {
      status: 'Change Requested',
      updatedAt: serverTimestamp(),
    });
  }

  batch.set(doc(db, 'auditLogs', auditId), {
    id: auditId,
    actorUid: input.retailerUid,
    actorRole: 'retailer',
    actionType: 'link_change_requested',
    targetEntityType: 'card',
    targetEntityId: input.card.id,
    summary: `${input.retailer.name} requested link change for ${input.card.cardCode}`,
    afterSummary: buildDestinationSummary(input.proposedDestinationType, cleanUrl, cleanProfile),
    referenceId: reqId,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `linkChangeRequests/${reqId}`);
  }

  return reqId;
}

export async function reviewLinkChangeRequestByOwner(input: {
  ownerUid: string;
  request: LinkChangeRequestRecord;
  decision: 'approved' | 'rejected';
  adminNote?: string;
}): Promise<void> {
  if (isSupabaseEnabled) return sbReviewLinkChangeRequestByOwner(input);
  if (input.request.status !== 'pending') {
    throw new Error('This request has already been reviewed.');
  }

  let validatedUrl = input.request.proposedDirectUrl || '';
  if (input.decision === 'approved' && input.request.proposedDestinationType === 'direct_url') {
    const check = validateDestinationUrl(validatedUrl, true);
    if (!check.valid || !check.normalizedUrl) {
      throw new Error(check.error || 'Proposed destination URL failed re-validation.');
    }
    validatedUrl = check.normalizedUrl;
  }

  const batch = writeBatch(db);
  batch.update(doc(db, 'linkChangeRequests', input.request.id), {
    status: input.decision,
    ...(input.adminNote?.trim() ? { adminNote: input.adminNote.trim().slice(0, 500) } : {}),
    reviewedByUid: input.ownerUid,
    reviewedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  if (input.decision === 'approved') {
    batch.update(doc(db, 'cards', input.request.cardId), {
      status: 'Activated',
      destinationType: input.request.proposedDestinationType,
      directUrl: validatedUrl,
      profileData: input.request.proposedProfileData || {},
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'publicCards', input.request.slug), {
      status: 'Activated',
      destinationType: input.request.proposedDestinationType,
      directUrl: validatedUrl,
      profileData: input.request.proposedProfileData || {},
      updatedAt: serverTimestamp(),
    });
  } else {
    batch.update(doc(db, 'cards', input.request.cardId), {
      status: 'Activated',
      updatedAt: serverTimestamp(),
    });
  }

  const auditId = generateSecureId('log', 14);
  batch.set(doc(db, 'auditLogs', auditId), {
    id: auditId,
    actorUid: input.ownerUid,
    actorRole: 'owner',
    actionType: input.decision === 'approved' ? 'link_change_approved' : 'link_change_rejected',
    targetEntityType: 'card',
    targetEntityId: input.request.cardId,
    summary: `Owner ${input.decision} link change for ${input.request.cardCode} (requested by ${input.request.retailerName})`,
    beforeSummary: input.request.currentSummary || '',
    afterSummary:
      input.decision === 'approved'
        ? buildDestinationSummary(
            input.request.proposedDestinationType,
            validatedUrl,
            input.request.proposedProfileData
          )
        : 'Previous destination preserved',
    referenceId: input.request.id,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `linkChangeRequests/${input.request.id}`);
  }
}

export async function submitCardTransferRequest(input: {
  card: CardRecord;
  retailer: RetailerRecord;
  retailerUid: string;
  reason: string;
}): Promise<string> {
  if (isSupabaseEnabled) return sbSubmitCardTransferRequest(input);
  const cleanReason = input.reason.trim().slice(0, 500);
  if (!cleanReason) throw new Error('Reason is required for transfer request.');
  const id = generateSecureId('trf', 14);
  const auditId = generateSecureId('log', 14);
  const batch = writeBatch(db);
  batch.set(doc(db, 'cardTransferRequests', id), {
    id,
    cardId: input.card.id,
    cardCode: input.card.cardCode,
    fromRetailerId: input.retailer.id,
    fromRetailerUid: input.retailerUid,
    reason: cleanReason,
    status: 'pending',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(db, 'auditLogs', auditId), {
    id: auditId,
    actorUid: input.retailerUid,
    actorRole: 'retailer',
    actionType: 'transfer_requested',
    targetEntityType: 'card',
    targetEntityId: input.card.id,
    summary: `${input.retailer.name} requested reassignment/transfer for ${input.card.cardCode}`,
    referenceId: id,
    createdAt: serverTimestamp(),
  });
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `cardTransferRequests/${id}`);
  }
  return id;
}

export async function reviewTransferRequestByOwner(input: {
  ownerUid: string;
  request: CardTransferRequestRecord;
  decision: 'approved' | 'rejected';
  targetRetailer?: RetailerRecord | null;
  card?: CardRecord;
  adminNote?: string;
}): Promise<void> {
  if (isSupabaseEnabled) return sbReviewTransferRequestByOwner(input);
  if (input.request.status !== 'pending') {
    throw new Error('Transfer request already reviewed.');
  }
  if (input.decision === 'approved' && input.card && input.targetRetailer) {
    await assignOrTransferCards({
      ownerUid: input.ownerUid,
      cards: [input.card],
      targetRetailer: input.targetRetailer,
      resetActivatedDestination: false,
      note: input.adminNote || `Transfer request approved (${input.request.id})`,
    });
  }
  try {
    await updateDoc(doc(db, 'cardTransferRequests', input.request.id), {
      status: input.decision,
      ...(input.targetRetailer ? { toRetailerId: input.targetRetailer.id } : {}),
      ...(input.adminNote?.trim() ? { adminNote: input.adminNote.trim().slice(0, 500) } : {}),
      reviewedByUid: input.ownerUid,
      reviewedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `cardTransferRequests/${input.request.id}`);
  }
}

// ============================================================
// OWNER: PLATFORM SETTINGS
// ============================================================

export async function savePlatformSettings(input: {
  ownerUid: string;
  settings: PlatformSettingsRecord;
}): Promise<void> {
  if (isSupabaseEnabled) return sbSavePlatformSettings(input);
  try {
    await setDoc(doc(db, 'platformSettings', 'global'), {
      brandName: input.settings.brandName.trim().slice(0, 80) || 'QRLater Enterprise',
      canonicalDomain: input.settings.canonicalDomain.trim().slice(0, 255),
      nfcInstructions: input.settings.nfcInstructions.trim().slice(0, 2000),
      requireCustomerEmail: Boolean(input.settings.requireCustomerEmail),
      allowRetailerTransferRequests: Boolean(input.settings.allowRetailerTransferRequests),
      allowRetailerAiReviewConfig: input.settings.allowRetailerAiReviewConfig ?? true,
      defaultAllowedModes:
        input.settings.defaultAllowedModes.length > 0
          ? input.settings.defaultAllowedModes
          : ['direct_url', 'digital_profile'],
      updatedByUid: input.ownerUid,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'platformSettings/global');
  }

  await appendAuditLog({
    actorUid: input.ownerUid,
    actorRole: 'owner',
    actionType: 'platform_settings_updated',
    targetEntityType: 'platformSettings',
    targetEntityId: 'global',
    summary: `Updated platform settings (${input.settings.brandName})`,
  });
}

// ============================================================
// AI REVIEW SYSTEM: PUBLIC, OWNER & RETAILER HELPERS
// ============================================================

export interface OwnerReviewsOverview {
  configs: AiReviewConfigRecord[];
  drafts: AiReviewDraftRecord[];
  internalReviews: InternalReviewRecord[];
  events: ReviewEventRecord[];
  analytics: ReviewAnalyticsSummary;
  retailers: RetailerRecord[];
  cards: CardRecord[];
  settings: PlatformSettingsRecord;
}

export interface RetailerReviewsOverview {
  canConfigure: boolean;
  globalAllows: boolean;
  retailerAllows: boolean;
  globalConfig: AiReviewConfigRecord | null;
  retailerConfig: AiReviewConfigRecord | null;
  cardConfigs: AiReviewConfigRecord[];
  cards: CardRecord[];
  internalReviews: InternalReviewRecord[];
  analytics: ReviewAnalyticsSummary;
}

export async function trackPublicReviewVisit(slug: string): Promise<void> {
  try {
    await fetch(`/api/public/reviews/${encodeURIComponent(slug)}/visit`, {
      method: 'POST',
    });
  } catch {
    // Non-fatal analytics failure
  }
}

export async function generatePublicAiReview(
  slug: string,
  input: {
    rating: number;
    language: ReviewLanguage;
    selectedTags: string[];
    voiceTranscript?: string;
    signal?: AbortSignal;
  }
): Promise<{ draftId: string; reviewText: string; modelName: string; remainingCardToday: number }> {
  const { signal, ...body } = input;
  const res = await fetch(`/api/public/reviews/${encodeURIComponent(slug)}/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  const payload = (await res.json().catch(() => ({}))) as {
    draftId?: string;
    reviewText?: string;
    modelName?: string;
    remainingCardToday?: number;
    error?: string;
  };
  if (!res.ok || !payload.reviewText) {
    throw new Error(payload.error || 'Unable to generate AI review right now.');
  }
  return {
    draftId: payload.draftId || '',
    reviewText: payload.reviewText,
    modelName: payload.modelName || 'gemini-4-hydrogen',
    remainingCardToday: Number(payload.remainingCardToday ?? 0),
  };
}

export async function submitPublicInternalReview(
  slug: string,
  input: {
    draftId?: string;
    rating: number;
    language: ReviewLanguage;
    selectedTags: string[];
    reviewText: string;
    honestyConfirmed: boolean;
  }
): Promise<{ reviewId: string }> {
  const res = await fetch(`/api/public/reviews/${encodeURIComponent(slug)}/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const payload = (await res.json().catch(() => ({}))) as { reviewId?: string; error?: string };
  if (!res.ok || !payload.reviewId) {
    throw new Error(payload.error || 'Unable to submit your review.');
  }
  return { reviewId: payload.reviewId };
}

export async function trackPublicGoogleReviewClick(
  slug: string,
  input: {
    draftId?: string;
    rating?: number;
    language?: ReviewLanguage;
  }
): Promise<void> {
  try {
    await fetch(`/api/public/reviews/${encodeURIComponent(slug)}/google-click`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
  } catch {
    // Non-fatal tracking failure
  }
}

async function syncFirebasePublicAiReviewConfigsForCards(
  cards: CardRecord[],
  configs: AiReviewConfigRecord[]
): Promise<void> {
  const globalCfg = configs.find((c) => c.scopeType === 'global') || null;
  const CHUNK = 200;
  for (let i = 0; i < cards.length; i += CHUNK) {
    const slice = cards.slice(i, i + CHUNK);
    const batch = writeBatch(db);
    for (const card of slice) {
      const retailerCfg = card.assignedRetailerId
        ? configs.find((c) => c.scopeType === 'retailer' && c.scopeId === card.assignedRetailerId) || null
        : null;
      const cardCfg = configs.find((c) => c.scopeType === 'card' && c.scopeId === card.id) || null;
      const resolved = resolveEffectiveAiReviewConfig({
        globalConfig: globalCfg,
        retailerConfig: retailerCfg,
        cardConfig: cardCfg,
        cardProfile: card.profileData,
        cardName: card.name,
      });
      batch.set(doc(db, 'publicAiReviewConfigs', card.slug), {
        slug: card.slug,
        cardId: card.id,
        ...(card.assignedRetailerId ? { retailerId: card.assignedRetailerId } : {}),
        ...(card.assignedRetailerUid ? { retailerUid: card.assignedRetailerUid } : {}),
        enabled: resolved.enabled,
        businessName: resolved.businessName,
        logoUrl: resolved.logoUrl || '',
        googleReviewUrl: resolved.googleReviewUrl || '',
        welcomeMessage: resolved.welcomeMessage,
        allowInternalReviews: resolved.allowInternalReviews,
        allowVoiceInput: resolved.allowVoiceInput,
        supportedLanguages: resolved.supportedLanguages,
        feedbackTags: resolved.feedbackTags,
        writingStyle: resolved.writingStyle,
        dailyCardLimit: resolved.dailyCardLimit,
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
  }
}

export async function checkAiReviewSchemaHealth(): Promise<{
  healthy: boolean;
  missingTables: string[];
  printingHealthy: boolean;
  missingPrintingTables: string[];
}> {
  if (!isSupabaseEnabled) {
    return { healthy: true, missingTables: [], printingHealthy: true, missingPrintingTables: [] };
  }
  const token = await getActiveBearerToken();
  const res = await fetch('/api/owner/reviews/schema-health', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const payload = (await res.json().catch(() => ({}))) as {
    healthy?: boolean;
    missingTables?: string[];
    printingHealthy?: boolean;
    missingPrintingTables?: string[];
    error?: string;
    code?: string;
    details?: Record<string, unknown>;
  };
  if (!res.ok) {
    throw new ApiClientError(
      payload.error || 'Unable to verify AI Review database schema.',
      payload.code,
      payload.details
    );
  }
  return {
    healthy: Boolean(payload.healthy),
    missingTables: payload.missingTables || [],
    printingHealthy: payload.printingHealthy ?? true,
    missingPrintingTables: payload.missingPrintingTables || [],
  };
}

export async function fetchOwnerReviewsOverview(): Promise<OwnerReviewsOverview> {
  if (isSupabaseEnabled) {
    const token = await getActiveBearerToken();
    const res = await fetch('/api/owner/reviews/overview', {
      headers: { Authorization: `Bearer ${token}` },
    });
    const payload = (await res.json().catch(() => ({}))) as OwnerReviewsOverview & {
      error?: string;
      code?: string;
      details?: Record<string, unknown>;
    };
    if (!res.ok) {
      throw new ApiClientError(
        payload.error || 'Unable to load AI review analytics.',
        payload.code,
        payload.details
      );
    }
    return payload;
  }

  const [snap, cfgSnap, draftSnap, revSnap, evtSnap] = await Promise.all([
    fetchOwnerSnapshot(),
    getDocs(query(collection(db, 'aiReviewConfigs'), limit(1000))),
    getDocs(query(collection(db, 'aiReviewDrafts'), orderBy('createdAt', 'desc'), limit(1500))),
    getDocs(query(collection(db, 'internalReviews'), orderBy('createdAt', 'desc'), limit(1500))),
    getDocs(query(collection(db, 'reviewEvents'), orderBy('createdAt', 'desc'), limit(3000))),
  ]);

  const configs = cfgSnap.docs.map((d) => d.data() as AiReviewConfigRecord);
  const drafts = draftSnap.docs.map((d) => d.data() as AiReviewDraftRecord);
  const internalReviews = revSnap.docs.map((d) => d.data() as InternalReviewRecord);
  const events = evtSnap.docs.map((d) => d.data() as ReviewEventRecord);
  const analytics = computeReviewAnalyticsSummary({
    events,
    drafts,
    internalReviews,
    cards: snap.cards,
  });

  return {
    configs,
    drafts,
    internalReviews,
    events,
    analytics,
    retailers: snap.retailers,
    cards: snap.cards,
    settings: snap.settings,
  };
}

export async function saveOwnerAiReviewConfig(input: {
  ownerUid: string;
  scopeType: 'global' | 'retailer' | 'card';
  scopeId: string;
  config: Partial<AiReviewConfigRecord>;
}): Promise<AiReviewConfigRecord> {
  if (isSupabaseEnabled) {
    const token = await getActiveBearerToken();
    const res = await fetch('/api/owner/reviews/config', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        scopeType: input.scopeType,
        scopeId: input.scopeId,
        config: input.config,
      }),
    });
    const payload = (await res.json().catch(() => ({}))) as {
      config?: AiReviewConfigRecord;
      error?: string;
      code?: string;
      details?: Record<string, unknown>;
    };
    if (!res.ok || !payload.config) {
      throw new ApiClientError(
        payload.error || 'Unable to save AI review configuration.',
        payload.code,
        payload.details
      );
    }
    return payload.config;
  }

  const sanitized = sanitizeAiReviewConfigInput(input.config, { isRetailer: false });
  if (!sanitized.valid) throw new Error(sanitized.error || 'Invalid AI review configuration.');

  const cleanScopeId = input.scopeType === 'global' ? 'global' : input.scopeId.trim();
  const docId = input.scopeType === 'global' ? 'global' : `${input.scopeType}_${cleanScopeId}`;
  const existingSnap = await getDoc(doc(db, 'aiReviewConfigs', docId));
  const existing = existingSnap.exists() ? (existingSnap.data() as AiReviewConfigRecord) : null;

  let retailerUid: string | undefined;
  let retailerId: string | undefined;
  let cardId: string | undefined;
  if (input.scopeType === 'retailer') {
    retailerId = cleanScopeId;
    const rSnap = await getDoc(doc(db, 'retailers', cleanScopeId));
    if (rSnap.exists()) retailerUid = (rSnap.data() as RetailerRecord).uid;
  } else if (input.scopeType === 'card') {
    cardId = cleanScopeId;
    const cSnap = await getDoc(doc(db, 'cards', cleanScopeId));
    if (cSnap.exists()) {
      const card = cSnap.data() as CardRecord;
      retailerId = card.assignedRetailerId;
      retailerUid = card.assignedRetailerUid;
    }
  }

  const nextDoc: Record<string, unknown> = {
    id: docId,
    scopeType: input.scopeType,
    scopeId: cleanScopeId,
    enabled: sanitized.data.enabled ?? existing?.enabled ?? true,
    businessName: sanitized.data.businessName ?? existing?.businessName ?? '',
    logoUrl: sanitized.data.logoUrl ?? existing?.logoUrl ?? '',
    googleReviewUrl: sanitized.data.googleReviewUrl ?? existing?.googleReviewUrl ?? '',
    welcomeMessage: sanitized.data.welcomeMessage ?? existing?.welcomeMessage ?? DEFAULT_AI_REVIEW_CONFIG.welcomeMessage,
    allowInternalReviews: sanitized.data.allowInternalReviews ?? existing?.allowInternalReviews ?? true,
    allowVoiceInput: sanitized.data.allowVoiceInput ?? existing?.allowVoiceInput ?? true,
    supportedLanguages: sanitized.data.supportedLanguages ?? existing?.supportedLanguages ?? DEFAULT_AI_REVIEW_CONFIG.supportedLanguages,
    feedbackTags: sanitized.data.feedbackTags ?? existing?.feedbackTags ?? DEFAULT_AI_REVIEW_CONFIG.feedbackTags,
    writingStyle: sanitized.data.writingStyle ?? existing?.writingStyle ?? 'friendly',
    dailyCardLimit: sanitized.data.dailyCardLimit ?? existing?.dailyCardLimit ?? DEFAULT_AI_REVIEW_CONFIG.dailyCardLimit,
    dailyGlobalLimit: sanitized.data.dailyGlobalLimit ?? existing?.dailyGlobalLimit ?? DEFAULT_AI_REVIEW_CONFIG.dailyGlobalLimit,
    ...(retailerId ? { retailerId } : {}),
    ...(retailerUid ? { retailerUid } : {}),
    ...(cardId ? { cardId } : {}),
    updatedByUid: input.ownerUid,
    createdAt: existing?.createdAt || serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  await setDoc(doc(db, 'aiReviewConfigs', docId), nextDoc);

  // Sync public non-PII mirror for affected cards
  const [cfgSnap, cardSnap] = await Promise.all([
    getDocs(query(collection(db, 'aiReviewConfigs'), limit(1000))),
    input.scopeType === 'card' && cardId
      ? getDocs(query(collection(db, 'cards'), where('id', '==', cardId), limit(1)))
      : input.scopeType === 'retailer' && retailerId
        ? getDocs(query(collection(db, 'cards'), where('assignedRetailerId', '==', retailerId), limit(500)))
        : getDocs(query(collection(db, 'cards'), limit(1000))),
  ]);
  await syncFirebasePublicAiReviewConfigsForCards(
    cardSnap.docs.map((d) => d.data() as CardRecord),
    cfgSnap.docs.map((d) => d.data() as AiReviewConfigRecord)
  );

  await appendAuditLog({
    actorUid: input.ownerUid,
    actorRole: 'owner',
    actionType: 'ai_review_config_updated',
    targetEntityType: 'aiReviewConfig',
    targetEntityId: docId,
    summary: `Owner updated AI Review configuration (${input.scopeType}: ${cleanScopeId})`,
  });

  return nextDoc as unknown as AiReviewConfigRecord;
}

export async function updateRetailerAiReviewPermission(input: {
  ownerUid: string;
  retailerId: string;
  allowAiReviewConfig: boolean;
}): Promise<void> {
  if (isSupabaseEnabled) {
    const token = await getActiveBearerToken();
    const res = await fetch(
      `/api/owner/retailers/${encodeURIComponent(input.retailerId)}/review-permission`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ allowAiReviewConfig: input.allowAiReviewConfig }),
      }
    );
    const payload = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) throw new Error(payload.error || 'Unable to update retailer permission.');
    return;
  }

  await updateDoc(doc(db, 'retailers', input.retailerId), {
    allowAiReviewConfig: Boolean(input.allowAiReviewConfig),
    updatedAt: serverTimestamp(),
  });

  await appendAuditLog({
    actorUid: input.ownerUid,
    actorRole: 'owner',
    actionType: 'retailer_review_permission_updated',
    targetEntityType: 'retailer',
    targetEntityId: input.retailerId,
    summary: `${input.allowAiReviewConfig ? 'Enabled' : 'Disabled'} AI Review self-configuration for retailer ${input.retailerId}`,
  });
}

export async function fetchRetailerReviewsOverview(
  retailerUid: string,
  retailerId: string
): Promise<RetailerReviewsOverview> {
  if (isSupabaseEnabled) {
    const token = await getActiveBearerToken();
    const res = await fetch('/api/retailer/reviews/overview', {
      headers: { Authorization: `Bearer ${token}` },
    });
    const payload = (await res.json().catch(() => ({}))) as RetailerReviewsOverview & { error?: string };
    if (!res.ok) {
      throw new Error(payload.error || 'Unable to load retailer AI Review overview.');
    }
    return payload;
  }

  const [snap, globalSnap, cfgSnap, revSnap, evtSnap, draftSnap] = await Promise.all([
    fetchRetailerSnapshot(retailerUid, retailerId),
    getDoc(doc(db, 'aiReviewConfigs', 'global')),
    getDocs(query(collection(db, 'aiReviewConfigs'), where('retailerUid', '==', retailerUid), limit(500))),
    getDocs(query(collection(db, 'internalReviews'), where('retailerUid', '==', retailerUid), limit(500))),
    getDocs(query(collection(db, 'reviewEvents'), where('retailerUid', '==', retailerUid), limit(1500))),
    getDocs(query(collection(db, 'aiReviewDrafts'), where('retailerUid', '==', retailerUid), limit(500))),
  ]);

  const globalConfig = globalSnap.exists() ? (globalSnap.data() as AiReviewConfigRecord) : null;
  const scopedConfigs = cfgSnap.docs.map((d) => d.data() as AiReviewConfigRecord);
  const retailerConfig = scopedConfigs.find((c) => c.scopeType === 'retailer') || null;
  const cardConfigs = scopedConfigs.filter((c) => c.scopeType === 'card');
  const internalReviews = revSnap.docs.map((d) => d.data() as InternalReviewRecord);
  const events = evtSnap.docs.map((d) => d.data() as ReviewEventRecord);
  const drafts = draftSnap.docs.map((d) => d.data() as AiReviewDraftRecord);

  const globalAllows = snap.settings.allowRetailerAiReviewConfig ?? true;
  const retailerAllows = snap.retailer?.allowAiReviewConfig ?? true;
  const canConfigure = Boolean(globalAllows && retailerAllows);
  const analytics = computeReviewAnalyticsSummary({
    events,
    drafts,
    internalReviews,
    cards: snap.cards,
  });

  return {
    canConfigure,
    globalAllows,
    retailerAllows,
    globalConfig,
    retailerConfig,
    cardConfigs,
    cards: snap.cards,
    internalReviews,
    analytics,
  };
}

export async function saveRetailerCardReviewConfig(input: {
  retailerUid: string;
  retailerId: string;
  card: CardRecord;
  config: Partial<AiReviewConfigRecord>;
}): Promise<AiReviewConfigRecord> {
  if (isSupabaseEnabled) {
    const token = await getActiveBearerToken();
    const res = await fetch(`/api/retailer/cards/${encodeURIComponent(input.card.id)}/review-config`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(input.config),
    });
    const payload = (await res.json().catch(() => ({}))) as {
      config?: AiReviewConfigRecord;
      error?: string;
    };
    if (!res.ok || !payload.config) {
      throw new Error(payload.error || 'Unable to save card AI review settings.');
    }
    return payload.config;
  }

  const sanitized = sanitizeAiReviewConfigInput(input.config, { isRetailer: true });
  if (!sanitized.valid) throw new Error(sanitized.error || 'Invalid AI review settings.');

  const docId = `card_${input.card.id}`;
  const [globalSnap, retCfgSnap, existingSnap] = await Promise.all([
    getDoc(doc(db, 'aiReviewConfigs', 'global')),
    getDoc(doc(db, 'aiReviewConfigs', `retailer_${input.retailerId}`)),
    getDoc(doc(db, 'aiReviewConfigs', docId)),
  ]);
  const existing = existingSnap.exists() ? (existingSnap.data() as AiReviewConfigRecord) : null;
  const globalCfg = globalSnap.exists() ? (globalSnap.data() as AiReviewConfigRecord) : null;
  const retCfg = retCfgSnap.exists() ? (retCfgSnap.data() as AiReviewConfigRecord) : null;

  const nextDoc: Record<string, unknown> = {
    id: docId,
    scopeType: 'card',
    scopeId: input.card.id,
    enabled: sanitized.data.enabled ?? existing?.enabled ?? true,
    businessName: sanitized.data.businessName ?? existing?.businessName ?? '',
    logoUrl: sanitized.data.logoUrl ?? existing?.logoUrl ?? '',
    googleReviewUrl: sanitized.data.googleReviewUrl ?? existing?.googleReviewUrl ?? '',
    welcomeMessage: sanitized.data.welcomeMessage ?? existing?.welcomeMessage ?? DEFAULT_AI_REVIEW_CONFIG.welcomeMessage,
    allowInternalReviews: existing?.allowInternalReviews ?? true,
    allowVoiceInput: sanitized.data.allowVoiceInput ?? existing?.allowVoiceInput ?? true,
    supportedLanguages: sanitized.data.supportedLanguages ?? existing?.supportedLanguages ?? DEFAULT_AI_REVIEW_CONFIG.supportedLanguages,
    feedbackTags: sanitized.data.feedbackTags ?? existing?.feedbackTags ?? DEFAULT_AI_REVIEW_CONFIG.feedbackTags,
    writingStyle: sanitized.data.writingStyle ?? existing?.writingStyle ?? 'friendly',
    dailyCardLimit: existing?.dailyCardLimit ?? DEFAULT_AI_REVIEW_CONFIG.dailyCardLimit,
    dailyGlobalLimit: existing?.dailyGlobalLimit ?? DEFAULT_AI_REVIEW_CONFIG.dailyGlobalLimit,
    retailerId: input.retailerId,
    retailerUid: input.retailerUid,
    cardId: input.card.id,
    updatedByUid: input.retailerUid,
    createdAt: existing?.createdAt || serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  await setDoc(doc(db, 'aiReviewConfigs', docId), nextDoc);
  const resolved = resolveEffectiveAiReviewConfig({
    globalConfig: globalCfg,
    retailerConfig: retCfg,
    cardConfig: nextDoc as Partial<AiReviewConfigRecord>,
    cardProfile: input.card.profileData,
    cardName: input.card.name,
  });
  await setDoc(doc(db, 'publicAiReviewConfigs', input.card.slug), {
    slug: input.card.slug,
    cardId: input.card.id,
    retailerId: input.retailerId,
    retailerUid: input.retailerUid,
    enabled: resolved.enabled,
    businessName: resolved.businessName,
    logoUrl: resolved.logoUrl || '',
    googleReviewUrl: resolved.googleReviewUrl || '',
    welcomeMessage: resolved.welcomeMessage,
    allowInternalReviews: resolved.allowInternalReviews,
    allowVoiceInput: resolved.allowVoiceInput,
    supportedLanguages: resolved.supportedLanguages,
    feedbackTags: resolved.feedbackTags,
    writingStyle: resolved.writingStyle,
    dailyCardLimit: resolved.dailyCardLimit,
    updatedAt: serverTimestamp(),
  });

  await appendAuditLog({
    actorUid: input.retailerUid,
    actorRole: 'retailer',
    actionType: 'ai_review_config_updated',
    targetEntityType: 'card',
    targetEntityId: input.card.id,
    summary: `Retailer updated AI Review config on ${input.card.cardCode}`,
  });

  return nextDoc as unknown as AiReviewConfigRecord;
}

// ============================================================
// BULK PRINTING, WORKFLOW & INVENTORY BULK OPERATIONS (DUAL)
// ============================================================

export async function fetchPrintingBatches(): Promise<PrintingBatchRecord[]> {
  if (isSupabaseEnabled) return sbFetchPrintingBatches();

  try {
    const [batchesSnap, itemsSnap, histSnap] = await Promise.all([
      getDocs(query(collection(db, 'printingBatches'), orderBy('createdAt', 'desc'), limit(200))),
      getDocs(query(collection(db, 'printingBatchCards'), limit(5000))),
      getDocs(query(collection(db, 'printingBatchHistory'), orderBy('createdAt', 'desc'), limit(2000))),
    ]);

    const itemsByBatch = new Map<string, PrintingBatchCardItem[]>();
    for (const d of itemsSnap.docs) {
      const it = d.data() as PrintingBatchCardItem;
      const arr = itemsByBatch.get(it.batchId) || [];
      arr.push(it);
      itemsByBatch.set(it.batchId, arr);
    }

    const histByBatch = new Map<string, PrintingBatchHistoryEntry[]>();
    for (const d of histSnap.docs) {
      const h = d.data() as PrintingBatchHistoryEntry;
      const arr = histByBatch.get(h.batchId) || [];
      arr.push(h);
      histByBatch.set(h.batchId, arr);
    }

    return batchesSnap.docs.map((d) => {
      const b = d.data() as PrintingBatchRecord;
      return {
        ...b,
        items: (itemsByBatch.get(b.id) || []).sort((a, x) => a.sequenceNumber - x.sequenceNumber),
        history: histByBatch.get(b.id) || [],
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'printingBatches');
  }
}

export async function createPrintingBatch(input: {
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
  if (isSupabaseEnabled) return sbCreatePrintingBatch(input);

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
  if (!cleanBatchName) throw new Error('Batch name is required.');

  const batchId = generateSecureId('pbat', 14);
  const batchCode = generateNextBatchCode(input.existingBatchCodes);

  const batchDoc: Record<string, unknown> = {
    id: batchId,
    batchCode,
    batchName: cleanBatchName,
    ...(input.printingCompanyName?.trim()
      ? { printingCompanyName: input.printingCompanyName.trim().slice(0, 120) }
      : {}),
    ...(input.printingInstructions?.trim()
      ? { printingInstructions: input.printingInstructions.trim().slice(0, 2000) }
      : {}),
    cardCount: verification.verifiedItems.length,
    workflowStage: 'printing_batch_created',
    layoutConfig: input.layoutConfig,
    isReprint: Boolean(input.isReprint),
    ...(input.parentBatchId ? { parentBatchId: input.parentBatchId } : {}),
    ...(input.parentBatchCode ? { parentBatchCode: input.parentBatchCode } : {}),
    createdByUid: input.ownerUid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'printingBatches', batchId), batchDoc);

    const createdItems: PrintingBatchCardItem[] = [];
    const CHUNK = 180; // 180 * 2 writes = 360 ops (< 500)
    for (let i = 0; i < verification.verifiedItems.length; i += CHUNK) {
      const slice = verification.verifiedItems.slice(i, i + CHUNK);
      const wb = writeBatch(db);
      for (const item of slice) {
        const itemId = generateSecureId('pbc', 14);
        const itemDoc: PrintingBatchCardItem = {
          id: itemId,
          batchId,
          cardId: item.cardId,
          cardCode: item.cardCode,
          slug: item.slug,
          cardName: item.cardName,
          cardType: item.cardType,
          sequenceNumber: item.sequenceNumber,
          permanentUrl: item.permanentUrl,
          nfcUrl: item.nfcUrl,
          qrFilename: item.qrFilename,
          printingStatus: 'in_batch',
        };
        wb.set(doc(db, 'printingBatchCards', itemId), {
          ...itemDoc,
          createdAt: serverTimestamp(),
        });
        wb.update(doc(db, 'cards', item.cardId), {
          printingStatus: 'in_batch',
          printingBatchId: batchId,
          printingBatchCode: batchCode,
          printingSequence: item.sequenceNumber,
          updatedAt: serverTimestamp(),
        });
        createdItems.push(itemDoc);
      }
      await wb.commit();
    }

    const histId = generateSecureId('pbh', 14);
    const note = input.isReprint
      ? `Created reprint batch from ${input.parentBatchCode || input.parentBatchId || 'original'} for ${createdItems.length} unique cards.`
      : `Created printing batch ${batchCode} with ${createdItems.length} unique cards.`;

    await setDoc(doc(db, 'printingBatchHistory', histId), {
      id: histId,
      batchId,
      eventType: input.isReprint ? 'reprint_created' : 'status_change',
      stage: 'printing_batch_created',
      note,
      performedByUid: input.ownerUid,
      createdAt: serverTimestamp(),
    });

    await appendAuditLog({
      actorUid: input.ownerUid,
      actorRole: 'owner',
      actionType: input.isReprint ? 'printing_reprint_created' : 'printing_batch_created',
      targetEntityType: 'printingBatch',
      targetEntityId: batchId,
      summary: `${batchCode} (${cleanBatchName}) created for ${createdItems.length} cards`,
      referenceId: batchCode,
    });

    return {
      id: batchId,
      batchCode,
      batchName: cleanBatchName,
      printingCompanyName: input.printingCompanyName?.trim().slice(0, 120) || undefined,
      printingInstructions: input.printingInstructions?.trim().slice(0, 2000) || undefined,
      cardCount: createdItems.length,
      workflowStage: 'printing_batch_created',
      layoutConfig: input.layoutConfig,
      isReprint: Boolean(input.isReprint),
      parentBatchId: input.parentBatchId,
      parentBatchCode: input.parentBatchCode,
      createdByUid: input.ownerUid,
      items: createdItems,
      history: [
        {
          id: histId,
          batchId,
          eventType: input.isReprint ? 'reprint_created' : 'status_change',
          stage: 'printing_batch_created',
          note,
          performedByUid: input.ownerUid,
        },
      ],
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `printingBatches/${batchId}`);
  }
}

export async function updatePrintingBatchStage(input: {
  ownerUid: string;
  batch: PrintingBatchRecord;
  stage: PrintingWorkflowStage;
  note?: string;
}): Promise<void> {
  if (isSupabaseEnabled) return sbUpdatePrintingBatchStage(input);

  const nextCardStatus = workflowStageToCardPrintingStatus(input.stage);
  const milestonePatch: Record<string, unknown> = {
    workflowStage: input.stage,
    updatedAt: serverTimestamp(),
  };
  if (input.stage === 'print_files_generated') milestonePatch.filesGeneratedAt = serverTimestamp();
  if (input.stage === 'files_downloaded') milestonePatch.lastDownloadedAt = serverTimestamp();
  if (input.stage === 'sent_to_printing_company') milestonePatch.sentToPrinterAt = serverTimestamp();
  if (input.stage === 'printing_completed') milestonePatch.printedAt = serverTimestamp();
  if (input.stage === 'quality_check_completed') milestonePatch.qcCompletedAt = serverTimestamp();
  if (input.stage === 'cards_ready_for_distribution') milestonePatch.readyAt = serverTimestamp();

  try {
    await updateDoc(doc(db, 'printingBatches', input.batch.id), milestonePatch);

    const items = input.batch.items || [];
    const CHUNK = 180;
    for (let i = 0; i < items.length; i += CHUNK) {
      const slice = items.slice(i, i + CHUNK);
      const wb = writeBatch(db);
      for (const it of slice) {
        wb.update(doc(db, 'printingBatchCards', it.id), { printingStatus: nextCardStatus });
        wb.update(doc(db, 'cards', it.cardId), {
          printingStatus: nextCardStatus,
          updatedAt: serverTimestamp(),
        });
      }
      await wb.commit();
    }

    const histId = generateSecureId('pbh', 14);
    await setDoc(doc(db, 'printingBatchHistory', histId), {
      id: histId,
      batchId: input.batch.id,
      eventType: input.stage === 'quality_check_completed' ? 'qc_completed' : 'status_change',
      stage: input.stage,
      ...(input.note?.trim() ? { note: input.note.trim().slice(0, 500) } : {}),
      performedByUid: input.ownerUid,
      createdAt: serverTimestamp(),
    });

    await appendAuditLog({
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
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `printingBatches/${input.batch.id}`);
  }
}

export async function recordPrintingBatchFileEvent(input: {
  ownerUid: string;
  batch: PrintingBatchRecord;
  eventType: 'files_generated' | 'files_downloaded';
  note?: string;
}): Promise<void> {
  if (isSupabaseEnabled) return sbRecordPrintingBatchFileEvent(input);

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

  try {
    await updateDoc(doc(db, 'printingBatches', input.batch.id), {
      updatedAt: serverTimestamp(),
      ...(input.eventType === 'files_generated'
        ? { filesGeneratedAt: serverTimestamp() }
        : { lastDownloadedAt: serverTimestamp() }),
      ...(shouldAdvanceStage ? { workflowStage: targetStage } : {}),
    });

    if (shouldAdvanceStage) {
      const nextCardStatus = workflowStageToCardPrintingStatus(targetStage);
      const items = input.batch.items || [];
      const CHUNK = 180;
      for (let i = 0; i < items.length; i += CHUNK) {
        const wb = writeBatch(db);
        for (const it of items.slice(i, i + CHUNK)) {
          wb.update(doc(db, 'printingBatchCards', it.id), { printingStatus: nextCardStatus });
          wb.update(doc(db, 'cards', it.cardId), {
            printingStatus: nextCardStatus,
            updatedAt: serverTimestamp(),
          });
        }
        await wb.commit();
      }
    }

    const histId = generateSecureId('pbh', 14);
    await setDoc(doc(db, 'printingBatchHistory', histId), {
      id: histId,
      batchId: input.batch.id,
      eventType: input.eventType,
      stage: shouldAdvanceStage ? targetStage : input.batch.workflowStage,
      ...(input.note?.trim() ? { note: input.note.trim().slice(0, 500) } : {}),
      performedByUid: input.ownerUid,
      createdAt: serverTimestamp(),
    });

    await appendAuditLog({
      actorUid: input.ownerUid,
      actorRole: 'owner',
      actionType: `printing_${input.eventType}`,
      targetEntityType: 'printingBatch',
      targetEntityId: input.batch.id,
      summary: `${input.batch.batchCode}: ${input.note || input.eventType}`,
      referenceId: input.batch.batchCode,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `printingBatches/${input.batch.id}`);
  }
}

export async function updateCardsPrintingStatus(input: {
  ownerUid: string;
  cards: CardRecord[];
  printingStatus: CardPrintingStatus;
  note?: string;
}): Promise<void> {
  if (isSupabaseEnabled) return sbUpdateCardsPrintingStatus(input);
  if (input.cards.length === 0) return;

  try {
    const CHUNK = 300;
    for (let i = 0; i < input.cards.length; i += CHUNK) {
      const wb = writeBatch(db);
      for (const c of input.cards.slice(i, i + CHUNK)) {
        wb.update(doc(db, 'cards', c.id), {
          printingStatus: input.printingStatus,
          updatedAt: serverTimestamp(),
        });
      }
      await wb.commit();
    }

    await appendAuditLog({
      actorUid: input.ownerUid,
      actorRole: 'owner',
      actionType: 'cards_printing_status_updated',
      targetEntityType: 'card',
      targetEntityId: input.cards.length === 1 ? input.cards[0].id : `bulk_${input.cards.length}`,
      summary: `Updated printing status to ${input.printingStatus} for ${input.cards.length} card(s)${
        input.note ? ` (${input.note})` : ''
      }`,
      afterSummary: input.printingStatus,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, 'cards');
  }
}

export async function archiveCardsByOwner(input: {
  ownerUid: string;
  cards: CardRecord[];
}): Promise<number> {
  if (isSupabaseEnabled) return sbArchiveCardsByOwner(input);

  const eligible = input.cards.filter(
    (c) => isValidCardTransition(c.status, 'Archived') && c.status !== 'Archived'
  );
  if (eligible.length === 0) {
    throw new Error(
      'No selected cards are eligible to archive (Activated or Change Requested cards cannot be archived directly).'
    );
  }

  try {
    const CHUNK = 180;
    for (let i = 0; i < eligible.length; i += CHUNK) {
      const wb = writeBatch(db);
      for (const c of eligible.slice(i, i + CHUNK)) {
        wb.update(doc(db, 'cards', c.id), { status: 'Archived', updatedAt: serverTimestamp() });
        wb.update(doc(db, 'publicCards', c.slug), { status: 'Archived', updatedAt: serverTimestamp() });
      }
      await wb.commit();
    }

    await appendAuditLog({
      actorUid: input.ownerUid,
      actorRole: 'owner',
      actionType: 'cards_archived',
      targetEntityType: 'card',
      targetEntityId: eligible.length === 1 ? eligible[0].id : `bulk_${eligible.length}`,
      summary: `Archived ${eligible.length} eligible card(s)`,
      afterSummary: 'Archived',
    });

    return eligible.length;
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, 'cards');
  }
}

export async function bulkUpdateCardsDestination(input: {
  ownerUid: string;
  updates: Array<{
    card: CardRecord;
    destinationType: AllowedDestinationMode;
    directUrl?: string;
    profileData?: ProfileData;
  }>;
  note?: string;
}): Promise<number> {
  if (isSupabaseEnabled) return sbBulkUpdateCardsDestination(input);
  if (input.updates.length === 0) return 0;

  try {
    const CHUNK = 180;
    let updatedCount = 0;
    for (let i = 0; i < input.updates.length; i += CHUNK) {
      const wb = writeBatch(db);
      for (const item of input.updates.slice(i, i + CHUNK)) {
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
          const pCheck = sanitizeProfileData(
            cleanProfile,
            item.card.allowedProfileFields || DEFAULT_ALLOWED_PROFILE_FIELDS
          );
          if (!pCheck.valid) throw new Error(`Card ${item.card.cardCode}: ${pCheck.error || 'Invalid profile data.'}`);
          cleanProfile = pCheck.profileData;
        } else {
          const pCheck = sanitizeProfileData(cleanProfile, ALL_PROFILE_FIELDS.map((f) => f.key));
          if (!pCheck.valid) {
            throw new Error(`Card ${item.card.cardCode}: ${pCheck.error || 'Invalid AI review business fields.'}`);
          }
          cleanProfile = pCheck.profileData;
        }

        wb.update(doc(db, 'cards', item.card.id), {
          allowedModes: nextAllowedModes,
          destinationType: item.destinationType,
          directUrl: cleanDirectUrl,
          profileData: cleanProfile,
          updatedAt: serverTimestamp(),
        });
        wb.update(doc(db, 'publicCards', item.card.slug), {
          destinationType: item.destinationType,
          directUrl: cleanDirectUrl,
          profileData: cleanProfile,
          updatedAt: serverTimestamp(),
        });
        updatedCount++;
      }
      await wb.commit();
    }

    await appendAuditLog({
      actorUid: input.ownerUid,
      actorRole: 'owner',
      actionType: 'bulk_destination_updated',
      targetEntityType: 'card',
      targetEntityId: input.updates.length === 1 ? input.updates[0].card.id : `bulk_${input.updates.length}`,
      summary: `Bulk updated destinations for ${updatedCount} selected card(s)${input.note ? ` (${input.note})` : ''}`,
    });

    return updatedCount;
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, 'cards');
  }
}


// ============================================================
// COMMON QR-BASED SEQUENTIAL RETAILER CARD ACTIVATION
// ============================================================

async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const buf = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function generateCommonQrToken(): string {
  return generateSecureId('cq', 32);
}

export async function createCommonQrBatchForAssignment(input: {
  ownerUid: string;
  retailer: RetailerRecord;
  cards: CardRecord[];
  baseUrl: string;
}): Promise<{ batch: CommonQrBatchRecord; commonQrToken: string; commonQrUrl: string }> {
  if (isSupabaseEnabled) return sbCreateCommonQrBatchForAssignment(input);
  if (!input.retailer.uid) {
    throw new Error('Retailer has no active UID.');
  }
  if (input.cards.length === 0) {
    throw new Error('No cards selected for batch.');
  }

  const batchId = generateSecureId('rb', 12);
  const batchCode = `RB-${new Date().getFullYear()}-${batchId.slice(-6).toUpperCase()}`;
  const token = generateCommonQrToken();
  const tokenHash = await sha256Hex(token);
  const now = serverTimestamp();

  const batchDoc: CommonQrBatchRecord = {
    id: batchId,
    batchCode,
    retailerId: input.retailer.id,
    retailerUid: input.retailer.uid,
    retailerName: input.retailer.name,
    cardIds: input.cards.map((c) => c.id),
    cardCodes: input.cards.map((c) => c.cardCode),
    totalCards: input.cards.length,
    configuredCount: 0,
    pendingCount: input.cards.length,
    failedCount: 0,
    status: 'active',
    commonQrTokenHash: tokenHash,
    commonQrToken: token,
    commonQrUrl: `${input.baseUrl.replace(/\/+$/, '')}/?cq=${encodeURIComponent(token)}`,
    createdByUid: input.ownerUid,
  };

  const batch = writeBatch(db);
  batch.set(doc(db, 'commonQrBatches', batchId), {
    ...batchDoc,
    createdAt: now,
    updatedAt: now,
    lastActivityAt: now,
  });

      for (let i = 0; i < input.cards.length; i++) {
    const c = input.cards[i];
    const setupId = generateSecureId('bcs', 14);
    batch.set(doc(db, 'batchCardSetups', setupId), {
      id: setupId,
      batchId,
      retailerUid: input.retailer.uid,
      cardId: c.id,
      cardCode: c.cardCode,
      sequenceNumber: i + 1,
      setupStatus: 'pending',
      createdAt: now,
      updatedAt: now,
    });
  }

  const auditId = generateSecureId('log', 14);
  batch.set(doc(db, 'auditLogs', auditId), {
    id: auditId,
    actorUid: input.ownerUid,
    actorRole: 'owner',
    actionType: 'common_qr_batch_created',
    targetEntityType: 'common_qr_batch',
    targetEntityId: batchId,
    summary: `Created Common QR batch ${batchCode} for ${input.retailer.name} with ${input.cards.length} cards`,
    createdAt: now,
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `commonQrBatches/${batchId}`);
  }

  return { batch: batchDoc, commonQrToken: token, commonQrUrl: batchDoc.commonQrUrl! };
}

export async function findBatchByCommonQrToken(
  token: string,
  retailerUid?: string
): Promise<CommonQrBatchRecord | null> {
  if (isSupabaseEnabled) return sbFindBatchByCommonQrToken(token);
  const hash = await sha256Hex(token.trim());
  // Retailer lookups are pre-filtered by retailerUid so Firestore security rules can
  // prove the query is scoped to the signed-in retailer's own batches.
  const q = retailerUid
    ? query(
        collection(db, 'commonQrBatches'),
        where('retailerUid', '==', retailerUid),
        where('commonQrTokenHash', '==', hash),
        limit(1)
      )
    : query(collection(db, 'commonQrBatches'), where('commonQrTokenHash', '==', hash), limit(1));
  const snap = await getDocs(q);
  if (snap.empty) return null;
  return snap.docs[0].data() as CommonQrBatchRecord;
}

export async function reserveNextBatchCard(input: {
  token: string;
  retailerUid: string;
  retailerId: string;
}): Promise<
  | { status: 'card'; batch: CommonQrBatchRecord; card: CardRecord; setup: BatchCardSetupRecord; progress: { configured: number; total: number; pending: number } }
  | { status: 'completed'; batch: CommonQrBatchRecord; progress: { configured: number; total: number; pending: number } }
  | { status: 'denied'; reason: string }
  | { status: 'busy'; reason: string }
> {
  if (isSupabaseEnabled) {
    return sbReserveNextBatchCard({ tokenHash: await sha256Hex(input.token.trim()) });
  }

  const batch = await findBatchByCommonQrToken(input.token, input.retailerUid);
  if (!batch) return { status: 'denied', reason: 'Invalid or unknown Common QR code.' };
  if (batch.retailerUid !== input.retailerUid) {
    return { status: 'denied', reason: 'This Common QR does not belong to your retailer account.' };
  }
  if (batch.status !== 'active') {
    if (batch.status === 'completed') {
      return { status: 'completed', batch, progress: { configured: batch.configuredCount, total: batch.totalCards, pending: batch.pendingCount } };
    }
    return { status: 'denied', reason: `Batch is ${batch.status} and cannot be used.` };
  }

  const RESERVATION_TTL_MS = 15 * 60 * 1000;

  // First: try to resume an in-progress setup for this retailer
  try {
    const inProgQ = query(
      collection(db, 'batchCardSetups'),
      where('batchId', '==', batch.id),
      where('retailerUid', '==', input.retailerUid),
      where('setupStatus', '==', 'in_progress'),
      where('reservedByUid', '==', input.retailerUid)
    );
    const inProgSnap = await getDocs(inProgQ);
    for (const d of inProgSnap.docs) {
      const setup = d.data() as BatchCardSetupRecord;
      const expiresMs = setup.reservationExpiresAt
        ? (setup.reservationExpiresAt as { toDate?: () => Date; seconds?: number }).toDate?.()?.getTime() ??
          (setup.reservationExpiresAt as { seconds?: number }).seconds! * 1000
        : 0;
      if (!expiresMs || Date.now() < expiresMs) {
        // resume
        const cardSnap = await getDoc(doc(db, 'cards', setup.cardId));
        if (cardSnap.exists()) {
          const card = cardSnap.data() as CardRecord;
          return {
            status: 'card',
            batch,
            card,
            setup,
            progress: { configured: batch.configuredCount, total: batch.totalCards, pending: batch.pendingCount },
          };
        }
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'batchCardSetups');
  }

  // Release holds that expired without being saved, so the queue can continue.
  try {
    const staleQ = query(
      collection(db, 'batchCardSetups'),
      where('batchId', '==', batch.id),
      where('retailerUid', '==', input.retailerUid),
      where('setupStatus', '==', 'in_progress')
    );
    const staleSnap = await getDocs(staleQ);
    for (const d of staleSnap.docs) {
      const setup = d.data() as BatchCardSetupRecord;
      const exp = setup.reservationExpiresAt as { toDate?: () => Date; seconds?: number } | null | undefined;
      const expMs = exp?.toDate?.()?.getTime() ?? (typeof exp?.seconds === 'number' ? exp.seconds * 1000 : 0);
      if (expMs && Date.now() >= expMs) {
        await updateDoc(doc(db, 'batchCardSetups', setup.id), {
          setupStatus: 'pending',
          reservedByUid: null,
          reservationId: null,
          reservationExpiresAt: null,
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'batchCardSetups');
  }

  // Reserve the next pending card. Candidates are listed outside the transaction,
  // but every claim re-reads the setup document inside the transaction, so two
  // tabs racing for the same card can never both win: Firestore retries the
  // transaction and the loser sees setupStatus !== 'pending'.
  let reservedSetup: BatchCardSetupRecord | null = null;
  let reservedCard: CardRecord | null = null;

  try {
    const pendingSnap = await getDocs(
      query(
        collection(db, 'batchCardSetups'),
        where('batchId', '==', batch.id),
        where('retailerUid', '==', input.retailerUid),
        where('setupStatus', '==', 'pending')
      )
    );
    const candidates = pendingSnap.docs
      .map((d) => d.data() as BatchCardSetupRecord)
      .sort((a, b) => a.sequenceNumber - b.sequenceNumber);

    for (const candidate of candidates) {
      if (reservedSetup) break;
      const picked = await runTransaction(db, async (tx) => {
        const setupRef = doc(db, 'batchCardSetups', candidate.id);
        const setupSnap = await tx.get(setupRef);
        if (!setupSnap.exists()) return null;
        const live = setupSnap.data() as BatchCardSetupRecord;
        if (live.setupStatus !== 'pending') return null;

        const cardRef = doc(db, 'cards', live.cardId);
        const cardSnap = await tx.get(cardRef);
        if (!cardSnap.exists()) return null;
        const card = cardSnap.data() as CardRecord;
        if (card.assignedRetailerId !== batch.retailerId) return null;

        const reservationId = generateSecureId('res', 14);
        const expiresAt = Timestamp.fromDate(new Date(Date.now() + RESERVATION_TTL_MS));

        tx.update(setupRef, {
          setupStatus: 'in_progress',
          reservedByUid: input.retailerUid,
          reservedAt: serverTimestamp(),
          reservationId,
          reservationExpiresAt: expiresAt,
          updatedAt: serverTimestamp(),
        });

        return {
          card,
          setup: {
            ...live,
            setupStatus: 'in_progress' as const,
            reservedByUid: input.retailerUid,
            reservationId,
            reservationExpiresAt: expiresAt,
          },
        };
      });
      if (picked) {
        reservedCard = picked.card;
        reservedSetup = picked.setup;
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'batchCardSetups');
  }

  if (reservedSetup && reservedCard) {
    return {
      status: 'card',
      batch,
      card: reservedCard,
      setup: reservedSetup,
      progress: { configured: batch.configuredCount, total: batch.totalCards, pending: batch.pendingCount },
    };
  }

  // No pending found — check if all configured
  const allSetupsSnap = await getDocs(
    query(
      collection(db, 'batchCardSetups'),
      where('batchId', '==', batch.id),
      where('retailerUid', '==', input.retailerUid)
    )
  );
  const allSetups = allSetupsSnap.docs.map((d) => d.data() as BatchCardSetupRecord);
  const allConfigured = allSetups.length > 0 && allSetups.every((s) => s.setupStatus === 'configured');
  if (allConfigured) {
    // mark batch completed
    await updateDoc(doc(db, 'commonQrBatches', batch.id), {
      status: 'completed',
      configuredCount: batch.totalCards,
      pendingCount: 0,
      updatedAt: serverTimestamp(),
      lastActivityAt: serverTimestamp(),
    });
    const updatedBatch = { ...batch, status: 'completed' as CommonQrBatchStatus, configuredCount: batch.totalCards, pendingCount: 0 };
    return { status: 'completed', batch: updatedBatch, progress: { configured: batch.totalCards, total: batch.totalCards, pending: 0 } };
  }

  return { status: 'busy', reason: 'No pending cards available right now. Please try again shortly.' };
}

export async function completeBatchCardSetup(input: {
  token: string;
  retailerUid: string;
  cardId: string;
  reservationId: string;
}): Promise<{ ok: boolean; batch: CommonQrBatchRecord }> {
  if (isSupabaseEnabled) {
    return sbCompleteBatchCardSetup({
      tokenHash: await sha256Hex(input.token.trim()),
      cardId: input.cardId,
      reservationId: input.reservationId,
    });
  }

  const batch = await findBatchByCommonQrToken(input.token, input.retailerUid);
  if (!batch) throw new Error('Invalid Common QR.');
  if (batch.retailerUid !== input.retailerUid) throw new Error('Unauthorized.');

  // find setup
  const setupsSnap = await getDocs(
    query(
      collection(db, 'batchCardSetups'),
      where('batchId', '==', batch.id),
      where('retailerUid', '==', input.retailerUid),
      where('cardId', '==', input.cardId)
    )
  );
  if (setupsSnap.empty) throw new Error('Setup record not found.');
  const setupDoc = setupsSnap.docs[0];
  const setup = setupDoc.data() as BatchCardSetupRecord;
  if (setup.reservationId !== input.reservationId) {
    throw new Error('Reservation mismatch. Please rescan the Common QR.');
  }
  if (setup.setupStatus !== 'in_progress') {
    // already configured? idempotent
    if (setup.setupStatus === 'configured') {
      return { ok: true, batch };
    }
    throw new Error('Card is not in progress.');
  }

  await runTransaction(db, async (tx) => {
    tx.update(doc(db, 'batchCardSetups', setup.id), {
      setupStatus: 'configured',
      configuredAt: serverTimestamp(),
      configuredByUid: input.retailerUid,
      updatedAt: serverTimestamp(),
    });

    const batchRef = doc(db, 'commonQrBatches', batch.id);
    const batchSnap = await tx.get(batchRef);
    const live = batchSnap.data() as CommonQrBatchRecord;
    const newConfigured = (live.configuredCount || 0) + 1;
    const newPending = Math.max(0, (live.pendingCount || 0) - 1);
    const completed = newConfigured >= live.totalCards;
    tx.update(batchRef, {
      configuredCount: newConfigured,
      pendingCount: newPending,
      status: completed ? 'completed' : 'active',
      updatedAt: serverTimestamp(),
      lastActivityAt: serverTimestamp(),
    });
  });

  const refreshed = (await findBatchByCommonQrToken(input.token, input.retailerUid)) || batch;
  try {
    await appendAuditLog({
      actorUid: input.retailerUid,
      actorRole: 'retailer',
      actionType: 'common_qr_card_configured',
      targetEntityType: 'common_qr_batch',
      targetEntityId: batch.id,
      summary: `Card ${setup.cardCode} configured via Common QR batch ${batch.batchCode}`,
      referenceId: setup.cardId,
    });
  } catch {
    // Audit logging must never roll back an already-saved card configuration.
  }
  return { ok: true, batch: refreshed };
}

export async function fetchBatchCardSetups(batchId: string): Promise<BatchCardSetupRecord[]> {
  if (isSupabaseEnabled) return sbFetchBatchCardSetups(batchId);
  const snap = await getDocs(
    query(
      collection(db, 'batchCardSetups'),
      where('batchId', '==', batchId),
      orderBy('sequenceNumber', 'asc')
    )
  );
  return snap.docs.map((d) => d.data() as BatchCardSetupRecord);
}

export async function setCommonQrBatchStatus(input: {
  ownerUid: string;
  batchId: string;
  status: 'active' | 'suspended';
}): Promise<CommonQrBatchRecord> {
  if (isSupabaseEnabled) {
    return sbSetCommonQrBatchStatus({ batchId: input.batchId, status: input.status });
  }
  const ref = doc(db, 'commonQrBatches', input.batchId);
  await updateDoc(ref, {
    status: input.status,
    updatedAt: serverTimestamp(),
    lastActivityAt: serverTimestamp(),
  });
  await appendAuditLog({
    actorUid: input.ownerUid,
    actorRole: 'owner',
    actionType: input.status === 'suspended' ? 'common_qr_batch_suspended' : 'common_qr_batch_reactivated',
    targetEntityType: 'common_qr_batch',
    targetEntityId: input.batchId,
    summary: `${input.status === 'suspended' ? 'Suspended' : 'Reactivated'} Common QR batch ${input.batchId}`,
  });
  const snap = await getDoc(ref);
  return snap.data() as CommonQrBatchRecord;
}

export async function deleteCommonQrBatches(input: {
  ownerUid: string;
  batches: CommonQrBatchRecord[];
}): Promise<{ deletedCount: number }> {
  if (input.batches.length === 0) return { deletedCount: 0 };

  if (isSupabaseEnabled) {
    return sbDeleteCommonQrBatches({
      ownerUid: input.ownerUid,
      batchIds: input.batches.map((b) => b.id),
    });
  }

  const firestoreBatch = writeBatch(db);
  for (const target of input.batches) {
    firestoreBatch.delete(doc(db, 'commonQrBatches', target.id));
    const setups = await getDocs(
      query(collection(db, 'batchCardSetups'), where('batchId', '==', target.id))
    );
    for (const setupDoc of setups.docs) firestoreBatch.delete(setupDoc.ref);
  }
  await firestoreBatch.commit();

  for (const target of input.batches) {
    await appendAuditLog({
      actorUid: input.ownerUid,
      actorRole: 'owner',
      actionType: 'common_qr_batch_deleted',
      targetEntityType: 'common_qr_batch',
      targetEntityId: target.id,
      summary: `Deleted Common QR batch ${target.batchCode} (${target.retailerName}, ${target.totalCards} cards)`,
    });
  }

  return { deletedCount: input.batches.length };
}

export async function revokeCommonQrBatch(input: {
  ownerUid: string;
  batchId: string;
}): Promise<void> {
  if (isSupabaseEnabled) return sbRevokeCommonQrBatch({ batchId: input.batchId });
  await updateDoc(doc(db, 'commonQrBatches', input.batchId), {
    status: 'revoked',
    updatedAt: serverTimestamp(),
    lastActivityAt: serverTimestamp(),
  });
  const auditId = generateSecureId('log', 14);
  await setDoc(doc(db, 'auditLogs', auditId), {
    id: auditId,
    actorUid: input.ownerUid,
    actorRole: 'owner',
    actionType: 'common_qr_batch_revoked',
    targetEntityType: 'common_qr_batch',
    targetEntityId: input.batchId,
    summary: `Revoked Common QR batch ${input.batchId}`,
    createdAt: serverTimestamp(),
  });
}
