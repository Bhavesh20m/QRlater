export type UserRole = 'owner' | 'retailer' | 'pending' | 'suspended';

export type RetailerStatus = 'invited' | 'pending' | 'active' | 'suspended' | 'revoked';

export type CommonQrBatchStatus = 'active' | 'completed' | 'suspended' | 'revoked';

export type CardType = 'standard_nfc' | 'metal_nfc' | 'qr_stand' | 'sticker_tag';

export type CardStatus =
  | 'Created'
  | 'Available'
  | 'Assigned'
  | 'Activated'
  | 'Change Requested'
  | 'Suspended'
  | 'Archived';

export type DestinationType = 'none' | 'direct_url' | 'digital_profile' | 'ai_review';

export type AllowedDestinationMode = 'direct_url' | 'digital_profile' | 'ai_review';

export type ReviewLanguage = 'en' | 'hi' | 'mr' | 'hinglish';

export type AiWritingStyle = 'friendly' | 'professional' | 'concise' | 'warm';

export type AiReviewConfigScope = 'global' | 'retailer' | 'card';

export type ProfileFieldKey =
  | 'displayName'
  | 'businessName'
  | 'bio'
  | 'avatarUrl'
  | 'website'
  | 'instagram'
  | 'linkedin'
  | 'whatsapp'
  | 'googleReview'
  | 'emailPublic'
  | 'phonePublic';

export interface ProfileData {
  displayName?: string;
  businessName?: string;
  bio?: string;
  avatarUrl?: string;
  website?: string;
  instagram?: string;
  linkedin?: string;
  whatsapp?: string;
  googleReview?: string;
  emailPublic?: string;
  phonePublic?: string;
}

export const ALL_PROFILE_FIELDS: Array<{ key: ProfileFieldKey; label: string; isUrl?: boolean; placeholder: string }> = [
  { key: 'displayName', label: 'Customer Display Name', placeholder: 'Alex Rivera' },
  { key: 'businessName', label: 'Business / Brand Name', placeholder: 'Rivera Studio LLC' },
  { key: 'bio', label: 'Short Description / Bio', placeholder: 'Creative Director & Brand Consultant' },
  { key: 'avatarUrl', label: 'Profile Photo URL', isUrl: true, placeholder: 'https://example.com/photo.jpg' },
  { key: 'website', label: 'Website URL', isUrl: true, placeholder: 'https://riverastudio.com' },
  { key: 'instagram', label: 'Instagram URL', isUrl: true, placeholder: 'https://instagram.com/riverastudio' },
  { key: 'linkedin', label: 'LinkedIn URL', isUrl: true, placeholder: 'https://linkedin.com/in/alexrivera' },
  { key: 'whatsapp', label: 'WhatsApp Link / Number', placeholder: 'https://wa.me/15550109988' },
  { key: 'googleReview', label: 'Google Review Link', isUrl: true, placeholder: 'https://g.page/r/...' },
  { key: 'emailPublic', label: 'Public Contact Email', placeholder: 'hello@riverastudio.com' },
  { key: 'phonePublic', label: 'Public Phone Number', placeholder: '+1 555-010-9988' },
];

export const CARD_TYPE_LABELS: Record<CardType, string> = {
  standard_nfc: 'Standard PVC NFC Card',
  metal_nfc: 'Metal NFC Business Card',
  qr_stand: 'Countertop QR + NFC Stand',
  sticker_tag: 'NFC + QR Smart Sticker',
};

export interface QrDesignSettings {
  fgColor: string;
  bgColor: string;
  transparentBg: boolean;
  size: number;
  errorCorrection: 'L' | 'M' | 'Q' | 'H';
  margin: number;
  style: 'square' | 'rounded';
  logoDataUrl: string | null;
  logoPreset: 'none' | 'link' | 'store' | 'star' | 'sparkles';
}

export const DEFAULT_QR_DESIGN: QrDesignSettings = {
  fgColor: '#0F172A',
  bgColor: '#FFFFFF',
  transparentBg: false,
  size: 512,
  errorCorrection: 'H',
  margin: 4,
  style: 'square',
  logoDataUrl: null,
  logoPreset: 'none',
};

export interface UserAccount {
  uid: string;
  email: string;
  displayName: string;
  role: UserRole;
  retailerId?: string;
  inviteId?: string;
  invitedByUid?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface RetailerRecord {
  id: string;
  uid?: string;
  name: string;
  email: string;
  phone?: string;
  companyName?: string;
  status: RetailerStatus;
  allowAiReviewConfig?: boolean;
  notes?: string;
  createdByUid: string;
  approvedByUid?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface InvitationRecord {
  id: string;
  email: string;
  retailerName: string;
  retailerId: string;
  status: 'pending' | 'accepted' | 'revoked' | 'expired';
  invitedByUid: string;
  acceptedUid?: string;
  expiresAt?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type CardPrintingStatus =
  | 'unbatched'
  | 'in_batch'
  | 'print_files_generated'
  | 'downloaded'
  | 'sent_to_printer'
  | 'printing'
  | 'printed'
  | 'qc_passed'
  | 'ready';

export type PrintingWorkflowStage =
  | 'cards_created'
  | 'cards_selected'
  | 'printing_batch_created'
  | 'print_files_generated'
  | 'files_downloaded'
  | 'sent_to_printing_company'
  | 'printing_in_progress'
  | 'printing_completed'
  | 'quality_check_completed'
  | 'cards_ready_for_distribution';

export interface CardRecord {
  id: string;
  cardCode: string;
  slug: string;
  name: string;
  cardType: CardType;
  status: CardStatus;
  printingStatus?: CardPrintingStatus;
  printingBatchId?: string;
  printingBatchCode?: string;
  printingSequence?: number;
  assignedRetailerId?: string;
  assignedRetailerUid?: string;
  assignedRetailerName?: string;
  customerId?: string;
  customerName?: string;
  allowedModes: AllowedDestinationMode[];
  allowedProfileFields: ProfileFieldKey[];
  destinationType: DestinationType;
  directUrl?: string;
  profileData?: ProfileData;
  activatedByUid?: string;
  activatedByRetailerId?: string;
  createdAt?: unknown;
  assignedAt?: unknown;
  activatedAt?: unknown;
  updatedAt?: unknown;
}

export interface PublicAiReviewConfig {
  enabled: boolean;
  businessName: string;
  logoUrl?: string;
  googleReviewUrl?: string;
  welcomeMessage: string;
  allowInternalReviews: boolean;
  allowVoiceInput: boolean;
  supportedLanguages: ReviewLanguage[];
  feedbackTags: string[];
  writingStyle: AiWritingStyle;
}

export interface PublicCardPayload {
  slug: string;
  cardCode: string;
  cardName: string;
  status: CardStatus;
  destinationType: DestinationType;
  directUrl?: string;
  profileData?: ProfileData;
  aiReviewConfig?: PublicAiReviewConfig;
}

export interface CustomerRecord {
  id: string;
  cardId: string;
  cardCode: string;
  name: string;
  email?: string;
  businessName?: string;
  retailerId: string;
  retailerUid: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface CommonQrBatchRecord {
  id: string;
  batchCode: string;
  retailerId: string;
  retailerUid?: string;
  retailerName: string;
  cardIds: string[];
  cardCodes: string[];
  totalCards: number;
  configuredCount: number;
  pendingCount: number;
  failedCount: number;
  status: CommonQrBatchStatus;
  commonQrTokenHash: string;
  // raw token only returned at creation time to owner
  commonQrToken?: string;
  commonQrUrl?: string;
  createdByUid: string;
  createdAt?: unknown;
  updatedAt?: unknown;
  lastActivityAt?: unknown;
}

export interface BatchCardSetupRecord {
  id: string;
  batchId: string;
  retailerUid: string;
  cardId: string;
  cardCode: string;
  sequenceNumber: number;
  setupStatus: 'pending' | 'in_progress' | 'configured' | 'failed';
  reservedByUid?: string;
  reservedAt?: unknown;
  reservationId?: string;
  reservationExpiresAt?: unknown;
  configuredAt?: unknown;
  configuredByUid?: string;
  failureReason?: string;
}

export interface CardAssignmentRecord {
  id: string;
  cardId: string;
  cardCode: string;
  fromRetailerId?: string;
  toRetailerId?: string;
  toRetailerUid?: string;
  toRetailerName?: string;
  actionType: 'assigned' | 'revoked' | 'transferred';
  wasActivated: boolean;
  destinationPreserved: boolean;
  note?: string;
  performedByUid: string;
  createdAt?: unknown;
}

export interface CardActivationRecord {
  id: string;
  cardId: string;
  cardCode: string;
  slug: string;
  retailerId: string;
  retailerUid: string;
  retailerName: string;
  customerId: string;
  customerName: string;
  destinationType: AllowedDestinationMode;
  initialDestinationSummary?: string;
  activatedAt?: unknown;
}

export interface LinkChangeRequestRecord {
  id: string;
  cardId: string;
  cardCode: string;
  slug: string;
  cardName: string;
  retailerId: string;
  retailerUid: string;
  retailerName: string;
  currentDestinationType?: AllowedDestinationMode;
  currentSummary?: string;
  proposedDestinationType: AllowedDestinationMode;
  proposedDirectUrl?: string;
  proposedProfileData?: ProfileData;
  reason?: string;
  status: 'pending' | 'approved' | 'rejected';
  adminNote?: string;
  reviewedByUid?: string;
  reviewedAt?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface CardTransferRequestRecord {
  id: string;
  cardId: string;
  cardCode: string;
  fromRetailerId: string;
  fromRetailerUid: string;
  toRetailerId?: string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  adminNote?: string;
  reviewedByUid?: string;
  reviewedAt?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ScanEventRecord {
  id: string;
  slug: string;
  cardCode: string;
  source: 'qr' | 'nfc' | 'direct_web' | 'unknown';
  dateKey: string;
  monthKey: string;
  userAgentType: 'mobile' | 'desktop' | 'tablet' | 'unknown';
  createdAt?: unknown;
}

export interface AuditLogRecord {
  id: string;
  actorUid: string;
  actorRole: 'owner' | 'retailer';
  actionType: string;
  targetEntityType: string;
  targetEntityId: string;
  summary: string;
  beforeSummary?: string;
  afterSummary?: string;
  referenceId?: string;
  createdAt?: unknown;
}

export interface PlatformSettingsRecord {
  brandName: string;
  canonicalDomain: string;
  nfcInstructions: string;
  requireCustomerEmail: boolean;
  allowRetailerTransferRequests: boolean;
  allowRetailerAiReviewConfig?: boolean;
  defaultAllowedModes: AllowedDestinationMode[];
  updatedByUid?: string;
  updatedAt?: unknown;
}

export interface DailyChartPoint {
  date: string;
  label: string;
  count: number;
}

export interface AiReviewConfigRecord {
  id: string;
  scopeType: AiReviewConfigScope;
  scopeId: string;
  enabled: boolean;
  businessName: string;
  logoUrl?: string;
  googleReviewUrl?: string;
  welcomeMessage: string;
  allowInternalReviews: boolean;
  allowVoiceInput: boolean;
  supportedLanguages: ReviewLanguage[];
  feedbackTags: string[];
  writingStyle: AiWritingStyle;
  dailyCardLimit: number;
  dailyGlobalLimit: number;
  retailerId?: string;
  cardId?: string;
  updatedByUid?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface AiReviewDraftRecord {
  id: string;
  cardId: string;
  cardCode: string;
  slug: string;
  retailerId?: string;
  language: ReviewLanguage;
  rating: number;
  selectedTags: string[];
  voiceTranscript?: string;
  generatedText: string;
  editedText?: string;
  modelName: string;
  status: 'draft' | 'submitted_internal' | 'clicked_google';
  dateKey: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface InternalReviewRecord {
  id: string;
  draftId?: string;
  cardId: string;
  cardCode: string;
  slug: string;
  retailerId?: string;
  businessName: string;
  language: ReviewLanguage;
  rating: number;
  selectedTags: string[];
  reviewText: string;
  customerConfirmedHonest: boolean;
  createdAt?: unknown;
}

export interface ReviewEventRecord {
  id: string;
  cardId: string;
  cardCode: string;
  slug: string;
  retailerId?: string;
  eventType: 'page_visit' | 'ai_generated' | 'internal_submitted' | 'google_click';
  rating?: number;
  language?: ReviewLanguage;
  draftId?: string;
  dateKey: string;
  createdAt?: unknown;
}

export interface CardReviewAnalyticsRow {
  cardId: string;
  cardCode: string;
  slug: string;
  businessName: string;
  visits: number;
  generations: number;
  internalSubmissions: number;
  googleClicks: number;
  averageRating: number;
  ratingCounts: Record<1 | 2 | 3 | 4 | 5, number>;
}

export interface ReviewAnalyticsSummary {
  totalVisits: number;
  totalGenerations: number;
  totalInternalSubmissions: number;
  totalGoogleClicks: number;
  averageRating: number;
  ratingDistribution: Record<1 | 2 | 3 | 4 | 5, number>;
  cardBreakdown: CardReviewAnalyticsRow[];
}

export interface PrintLayoutConfig {
  mode: 'single_per_page' | 'sheet_grid';
  cardWidthMm: number;
  cardHeightMm: number;
  rows: number;
  columns: number;
  marginMm: number;
  spacingMm: number;
  includeLogo: boolean;
  includeBrandName: boolean;
  includeCardId: boolean;
  brandTitle: string;
  accentColor: string;
  logoDataUrl?: string | null;
  qrDesign?: QrDesignSettings;
}

export const DEFAULT_PRINT_LAYOUT: PrintLayoutConfig = {
  mode: 'sheet_grid',
  cardWidthMm: 85.6,
  cardHeightMm: 54,
  rows: 4,
  columns: 2,
  marginMm: 10,
  spacingMm: 6,
  includeLogo: true,
  includeBrandName: true,
  includeCardId: true,
  brandTitle: 'QRLater Enterprise',
  accentColor: '#3730A3',
  logoDataUrl: null,
};

export interface PrintingBatchCardItem {
  id: string;
  batchId: string;
  cardId: string;
  cardCode: string;
  slug: string;
  cardName: string;
  cardType: CardType;
  sequenceNumber: number;
  permanentUrl: string;
  nfcUrl: string;
  qrFilename: string;
  printingStatus: CardPrintingStatus;
}

export interface PrintingBatchHistoryEntry {
  id: string;
  batchId: string;
  eventType: 'status_change' | 'files_generated' | 'files_downloaded' | 'reprint_created' | 'qc_completed';
  stage: PrintingWorkflowStage;
  note?: string;
  performedByUid: string;
  createdAt?: unknown;
}

export interface PrintingBatchRecord {
  id: string;
  batchCode: string;
  batchName: string;
  printingCompanyName?: string;
  printingInstructions?: string;
  cardCount: number;
  workflowStage: PrintingWorkflowStage;
  layoutConfig: PrintLayoutConfig;
  isReprint: boolean;
  parentBatchId?: string;
  parentBatchCode?: string;
  createdByUid: string;
  filesGeneratedAt?: unknown;
  lastDownloadedAt?: unknown;
  sentToPrinterAt?: unknown;
  printedAt?: unknown;
  qcCompletedAt?: unknown;
  readyAt?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
  items?: PrintingBatchCardItem[];
  history?: PrintingBatchHistoryEntry[];
}

export interface PrintingVerificationResult {
  valid: boolean;
  uniqueCardCount: number;
  errors: string[];
  verifiedItems: Array<{
    cardId: string;
    cardCode: string;
    slug: string;
    cardName: string;
    cardType: CardType;
    sequenceNumber: number;
    permanentUrl: string;
    nfcUrl: string;
    qrFilename: string;
    printingStatus: CardPrintingStatus;
  }>;
}

export interface BulkDestinationCsvRow {
  rowNumber: number;
  cardId: string;
  cardCode: string;
  destinationType: AllowedDestinationMode;
  directUrl: string;
  businessName: string;
  displayName: string;
  googleReviewUrl: string;
  website: string;
  isOverwrite: boolean;
}


