import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  CSV_TEMPLATE_CONTENT,
  DESTINATION_CSV_TEMPLATE,
  buildHonestReviewPrompt,
  buildNfcMappingCsv,
  buildPermanentCardUrl,
  buildPrintingMappingCsv,
  computeReviewAnalyticsSummary,
  extractSlugFromScan,
  generateBatchCardInputs,
  generateCardCode,
  generateNextBatchCode,
  generateSecureId,
  generateSecureSlug,
  getDeterministicQrFilename,
  isValidCardTransition,
  parseAndValidateCardsCsv,
  parseAndValidateDestinationCsv,
  resolveEffectiveAiReviewConfig,
  sanitizeAiReviewConfigInput,
  sanitizeProfileData,
  sanitizeReviewFeedbackInput,
  summarizeCardsForDeletion,
  summarizeRetailerForDeletion,
  validateConfirmPassword,
  validateDestinationUrl,
  validateEmail,
  validatePasswordStrength,
  verifyPrintingBatchCards,
  workflowStageToCardPrintingStatus,
} from './validation.ts';
import {
  buildDraftStorageKey,
  clearAllUserDrafts,
  isDraftOlderThanServer,
  isSensitiveFieldKey,
  readFormDraft,
  removeFormDraft,
  sanitizeDraftData,
  writeFormDraft,
} from '../lib/useFormDraft.ts';

test('IDs, slugs, and Card IDs are unique, URL-safe, and match required lengths', () => {
  const slugs = new Set<string>();
  const codes = new Set<string>();
  for (let i = 0; i < 200; i++) {
    const slug = generateSecureSlug(14);
    const code = generateCardCode('NFC');
    const id = generateSecureId('card', 14);
    assert.match(slug, /^[a-zA-Z0-9_-]{14}$/);
    assert.match(code, /^NFC-[A-Z0-9]{6}$/);
    assert.match(id, /^card_[a-zA-Z0-9_-]{14}$/);
    slugs.add(slug);
    codes.add(code);
  }
  assert.equal(slugs.size, 200);
  assert.equal(codes.size, 200);
});

test('Permanent Card URL builder keeps /c/:slug consistent for QR & NFC', () => {
  assert.equal(
    buildPermanentCardUrl('https://cards.acme.com/', '9kP4mR2xQv7T'),
    'https://cards.acme.com/c/9kP4mR2xQv7T'
  );
});

test('extractSlugFromScan handles QR URLs, NFC URLs with source params, relative paths, and Card IDs', () => {
  assert.deepEqual(extractSlugFromScan('https://cards.acme.com/c/AbC123xy90ZZ'), {
    slug: 'AbC123xy90ZZ',
    cardCode: null,
  });
  assert.deepEqual(extractSlugFromScan('https://cards.acme.com/c/AbC123xy90ZZ?src=nfc'), {
    slug: 'AbC123xy90ZZ',
    cardCode: null,
  });
  assert.deepEqual(extractSlugFromScan('/c/AbC123xy90ZZ?src=qr'), {
    slug: 'AbC123xy90ZZ',
    cardCode: null,
  });
  assert.deepEqual(extractSlugFromScan('nfc-2026-0042'), {
    slug: null,
    cardCode: 'NFC-2026-0042',
  });
  assert.deepEqual(extractSlugFromScan('   '), {
    slug: null,
    cardCode: null,
  });
});

test('validateDestinationUrl allows safe http/https URLs and blocks dangerous schemes', () => {
  const validHttps = validateDestinationUrl('  https://example.com/menu?table=4  ', true);
  assert.equal(validHttps.valid, true);
  assert.equal(validHttps.normalizedUrl, 'https://example.com/menu?table=4');

  const emptyOptional = validateDestinationUrl('', false);
  assert.equal(emptyOptional.valid, true);

  const emptyRequired = validateDestinationUrl('', true);
  assert.equal(emptyRequired.valid, false);

  for (const bad of [
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
    'ftp://example.com/file',
    'https://invalid domain.com',
    'not-a-url',
  ]) {
    const res = validateDestinationUrl(bad, true);
    assert.equal(res.valid, false, `Expected "${bad}" to be rejected`);
  }
});

test('validateEmail normalizes lowercase and validates format', () => {
  assert.deepEqual(validateEmail('  Retailer.Name@Gmail.com '), {
    valid: true,
    email: 'retailer.name@gmail.com',
  });
  assert.equal(validateEmail('not-an-email').valid, false);
});

test('validatePasswordStrength and validateConfirmPassword enforce length and matching requirements', () => {
  assert.equal(validatePasswordStrength('short').valid, false);
  assert.equal(validatePasswordStrength('validPass123').valid, true);
  assert.equal(validatePasswordStrength('x'.repeat(129)).valid, false);

  assert.equal(validateConfirmPassword('validPass123', 'mismatch').valid, false);
  assert.equal(validateConfirmPassword('validPass123', 'validPass123').valid, true);
});

test('sanitizeProfileData strictly filters allowed fields and validates nested URLs', () => {
  const ok = sanitizeProfileData(
    {
      displayName: '  Jordan Vance ',
      website: 'https://vance.studio',
      instagram: 'https://instagram.com/vancestudio',
      linkedin: 'https://linkedin.com/in/jvv',
      emailPublic: 'HELLO@VANCE.STUDIO',
    },
    ['displayName', 'website', 'emailPublic']
  );
  assert.equal(ok.valid, true);
  assert.equal(ok.profileData.displayName, 'Jordan Vance');
  assert.equal(ok.profileData.website, 'https://vance.studio/');
  assert.equal(ok.profileData.emailPublic, 'hello@vance.studio');
  assert.equal(ok.profileData.instagram, undefined);
  assert.equal(ok.profileData.linkedin, undefined);

  const badUrl = sanitizeProfileData(
    { website: 'javascript:alert(1)' },
    ['website']
  );
  assert.equal(badUrl.valid, false);
});

test('Card lifecycle state transitions enforce strict governance rules', () => {
  assert.equal(isValidCardTransition('Created', 'Available'), true);
  assert.equal(isValidCardTransition('Available', 'Assigned'), true);
  assert.equal(isValidCardTransition('Assigned', 'Activated'), true);
  assert.equal(isValidCardTransition('Activated', 'Change Requested'), true);
  assert.equal(isValidCardTransition('Created', 'Activated'), false);
  assert.equal(isValidCardTransition('Available', 'Activated'), false);
  assert.equal(isValidCardTransition('Archived', 'Activated'), false);
});

test('CSV bulk parser validates template rows, prevents duplicates, and handles up to 1,000 rows', () => {
  const existingCodes = new Set(['NFC-EXIST-01']);
  const existingSlugs = new Set(['ExistingSlug123']);

  const templateRes = parseAndValidateCardsCsv(CSV_TEMPLATE_CONTENT, existingCodes, existingSlugs);
  assert.equal(templateRes.validRows.length, 3);
  assert.equal(templateRes.errors.length, 0);

  const badCsv = [
    'cardCode,name,cardType,slug,allowedModes,status',
    'NFC-EXIST-01,Duplicate Existing,metal_nfc,,direct_url,Available',
    'NFC-NEW-01,Slug Collision,metal_nfc,ExistingSlug123,direct_url,Available',
    'NFC-NEW-02,Invalid Type,gold_card,,direct_url,Available',
    'NFC-NEW-03,Valid Card,qr_stand,ValidSlug0003,digital_profile,Created',
  ].join('\n');
  const badRes = parseAndValidateCardsCsv(badCsv, existingCodes, existingSlugs);
  assert.equal(badRes.validRows.length, 1);
  assert.equal(badRes.errors.length, 3);
  assert.equal(badRes.validRows[0].cardCode, 'NFC-NEW-03');
  assert.equal(badRes.validRows[0].status, 'Created');

  const lines1000 = ['cardCode,name,cardType,slug,allowedModes,status'];
  for (let i = 1; i <= 1000; i++) {
    lines1000.push(`BATCH-${String(i).padStart(4, '0')},Batch Card ${i},standard_nfc,,direct_url|digital_profile,Available`);
  }
  const bulkOk = parseAndValidateCardsCsv(lines1000.join('\n'), existingCodes, existingSlugs);
  assert.equal(bulkOk.validRows.length, 1000);
  assert.equal(bulkOk.errors.length, 0);

  lines1000.push('BATCH-1001,Over Limit,standard_nfc,,direct_url,Available');
  const bulkOver = parseAndValidateCardsCsv(lines1000.join('\n'), existingCodes, existingSlugs);
  assert.equal(bulkOver.validRows.length, 0);
  assert.equal(bulkOver.errors.length, 1);
  assert.match(bulkOver.errors[0].reason, /Maximum 1000 rows/);
});

test('Draft helpers isolate per user/form/record, strip sensitive credential keys, and detect older-than-server conflicts', () => {
  assert.equal(
    buildDraftStorageKey('user_1', 'retailer-scan-activation', 'card_9'),
    'qrlater:draft:v1:user_1:retailer-scan-activation:card_9'
  );
  assert.notEqual(
    buildDraftStorageKey('user_1', 'owner-settings', 'global'),
    buildDraftStorageKey('user_2', 'owner-settings', 'global')
  );

  assert.equal(isSensitiveFieldKey('password'), true);
  assert.equal(isSensitiveFieldKey('confirmPassword'), true);
  assert.equal(isSensitiveFieldKey('bearerToken'), true);
  assert.equal(isSensitiveFieldKey('bootstrapSecret'), true);
  assert.equal(isSensitiveFieldKey('customerName'), false);

  const sanitized = sanitizeDraftData({
    customerName: 'Jordan',
    password: 'do-not-store-password',
    nested: {
      authToken: 'secret-token',
      directUrl: 'https://example.com',
    },
  }) as Record<string, unknown>;
  assert.equal(sanitized.customerName, 'Jordan');
  assert.equal('password' in sanitized, false);
  assert.deepEqual(sanitized.nested, { directUrl: 'https://example.com' });

  const draftTs = Date.parse('2026-10-01T10:00:00Z');
  assert.equal(isDraftOlderThanServer(draftTs, '2026-10-01T10:05:00Z'), true);
  assert.equal(isDraftOlderThanServer(draftTs, '2026-10-01T09:55:00Z'), false);
  assert.equal(isDraftOlderThanServer(draftTs, null), false);

  // Mock browser localStorage for end-to-end read/write/clear tests
  const store = new Map<string, string>();
  const mockLocalStorage: Storage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k: string) => store.get(k) ?? null,
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    removeItem: (k: string) => {
      store.delete(k);
    },
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
  };
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = { localStorage: mockLocalStorage };
  try {
    const keyU1 = buildDraftStorageKey('u1', 'owner-settings', 'global');
    const keyU2 = buildDraftStorageKey('u2', 'owner-settings', 'global');
    writeFormDraft(keyU1, { brandName: 'Acme Corp', secretKey: 'should-strip' });
    writeFormDraft(keyU2, { brandName: 'Other Corp' });

    const r1 = readFormDraft<{ brandName: string; secretKey?: string }>(keyU1);
    assert.ok(r1);
    assert.equal(r1.data.brandName, 'Acme Corp');
    assert.equal(r1.data.secretKey, undefined);

    clearAllUserDrafts('u1');
    assert.equal(readFormDraft(keyU1), null);
    assert.notEqual(readFormDraft(keyU2), null);

    removeFormDraft(keyU2);
    assert.equal(readFormDraft(keyU2), null);
  } finally {
    (globalThis as { window?: unknown }).window = prevWindow;
  }
});

test('Supabase SQL migrations enforce RLS, preserve non-destructive schema updates, and lock atomic activation', () => {
  const sql001 = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/001_enterprise_nfc_qr_schema.sql'),
    'utf8'
  );
  const sql002 = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/002_remove_sales_commission_non_destructive.sql'),
    'utf8'
  );

  const tables = [
    'admins',
    'bootstrap_config',
    'users',
    'retailers',
    'invitations',
    'cards',
    'public_cards',
    'customers',
    'card_assignments',
    'card_activations',
    'link_change_requests',
    'card_transfer_requests',
    'commission_rules',
    'sales',
    'commission_records',
    'scan_events',
    'audit_logs',
    'platform_settings',
  ];

  for (const tbl of tables) {
    assert.ok(
      sql001.includes(`ALTER TABLE public.${tbl} ENABLE ROW LEVEL SECURITY;`),
      `RLS not enabled on public.${tbl}`
    );
  }

  assert.equal(sql001.includes('USING (true)'), false, 'Open public SELECT policy must not exist');
  assert.match(sql001, /CREATE OR REPLACE FUNCTION public\.get_public_card_by_slug\(p_slug TEXT\)/);
  assert.match(sql001, /CREATE OR REPLACE FUNCTION public\.bootstrap_first_owner\(/);
  assert.match(sql001, /CREATE OR REPLACE FUNCTION public\.accept_retailer_invitation\(p_invite_id TEXT\)/);
  assert.match(sql001, /CREATE OR REPLACE FUNCTION public\.activate_card_atomically\(/);
  assert.match(sql002, /CREATE OR REPLACE FUNCTION public\.activate_card_atomically\(/);
  assert.equal(/DROP\s+TABLE/i.test(sql002), false, 'Migration 002 must remain non-destructive');
});

test('AuthPages /login UI excludes self-registration and gates Retailer Portal & Owner setup', () => {
  const authPagesSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/AuthPages.tsx'), 'utf8');
  assert.equal(authPagesSrc.includes('Create Account'), false);
  assert.equal(authPagesSrc.includes('Sign Up'), false);
  assert.equal(authPagesSrc.includes('/register'), false);
  assert.equal(authPagesSrc.includes('First time? Create Owner credentials'), false);
  assert.match(authPagesSrc, /\/api\/portal\/verify-retailer-link/);
  assert.match(authPagesSrc, /ownerAlreadyExists/);
  assert.match(authPagesSrc, /retailer-restricted/);

  const landingSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/LandingPage.tsx'), 'utf8');
  assert.equal(landingSrc.includes('Bootstrap Owner'), false);
  assert.equal(landingSrc.includes('Owner Setup'), false);
  assert.equal(landingSrc.includes('Initialize First Owner'), false);
  assert.equal(landingSrc.includes('Retailer Portal'), false);

  const ownerRetailersSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/pages/owner/OwnerRetailersPage.tsx'),
    'utf8'
  );
  assert.match(ownerRetailersSrc, /id="add-retailer-email"/);
  assert.match(ownerRetailersSrc, /id="add-retailer-password"/);
  assert.match(ownerRetailersSrc, /id="create-owner-name"/);
  assert.match(ownerRetailersSrc, /id="create-owner-email"/);
  assert.match(ownerRetailersSrc, /id="create-owner-password"/);
  assert.match(ownerRetailersSrc, /id="create-owner-confirm-password"/);
  assert.match(ownerRetailersSrc, /Copy Retailer Portal Link/);
  assert.equal(ownerRetailersSrc.includes('Company Name'), false);
  assert.equal(ownerRetailersSrc.includes('Commission Rate'), false);

  const routesSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/routes.ts'), 'utf8');
  assert.match(routesSrc, /\/api\/owner\/owners/);
  assert.match(routesSrc, /\/api\/owner\/retailer-portal-link/);
  assert.match(routesSrc, /\/api\/portal\/verify-retailer-link/);
  assert.match(routesSrc, /ownerBootstrapped/);
});

test('summarizeCardsForDeletion counts active/assigned impact and OwnerInventoryPage wires row & bulk delete', () => {
  const safeOnly = summarizeCardsForDeletion([
    { cardCode: 'NFC-001', status: 'Available' },
    { cardCode: 'NFC-002', status: 'Archived' },
  ]);
  assert.equal(safeOnly.totalCount, 2);
  assert.equal(safeOnly.safeCount, 2);
  assert.equal(safeOnly.activeOrAssignedCount, 0);
  assert.equal(safeOnly.hasActiveImpact, false);
  assert.deepEqual(safeOnly.cardCodes, ['NFC-001', 'NFC-002']);

  const mixed = summarizeCardsForDeletion([
    { cardCode: 'NFC-003', status: 'Assigned' },
    { cardCode: 'NFC-004', status: 'Activated' },
    { cardCode: 'NFC-005', status: 'Created' },
  ]);
  assert.equal(mixed.totalCount, 3);
  assert.equal(mixed.activeOrAssignedCount, 2);
  assert.equal(mixed.safeCount, 1);
  assert.equal(mixed.hasActiveImpact, true);

  const inventorySrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/pages/owner/OwnerInventoryPage.tsx'),
    'utf8'
  );
  assert.match(inventorySrc, /deleteCardsByOwner/);
  assert.match(inventorySrc, /aria-label=\{`Delete \$\{c\.cardCode\}`\}/);
  assert.match(inventorySrc, /Delete \(\{selectedCards\.length\}\)/);
  assert.match(inventorySrc, /Confirm Delete/);
});

test('summarizeRetailerForDeletion calculates unactivated vs live cards and OwnerRetailersPage + routes wire DELETE retailer', () => {
  const summary = summarizeRetailerForDeletion([
    { status: 'Assigned' },
    { status: 'Assigned' },
    { status: 'Activated' },
    { status: 'Change Requested' },
    { status: 'Suspended' },
  ]);
  assert.equal(summary.totalAssignedCount, 5);
  assert.equal(summary.unactivatedAssignedCount, 2);
  assert.equal(summary.activatedOrLiveCount, 2);

  const retailersSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/pages/owner/OwnerRetailersPage.tsx'),
    'utf8'
  );
  assert.match(retailersSrc, /deleteRetailerByOwner/);
  assert.match(retailersSrc, /aria-label=\{`Delete \$\{r\.email\}`\}/);
  assert.match(retailersSrc, /Confirm Delete Retailer/);

  const routesSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/routes.ts'), 'utf8');
  assert.match(routesSrc, /app\.delete\('\/api\/owner\/retailers\/:retailerId'/);
});

test('AI Review validation sanitizes customer feedback, strips retailer Owner-only fields, and validates URLs', () => {
  const validFeedback = sanitizeReviewFeedbackInput({
    rating: 4,
    language: 'hinglish',
    selectedTags: ['Good Service', 'Fast Service', 'Good Service'],
    voiceTranscript: '  Quick   pickup\u0000 experience ',
  });
  assert.equal(validFeedback.valid, true);
  assert.equal(validFeedback.rating, 4);
  assert.equal(validFeedback.language, 'hinglish');
  assert.deepEqual(validFeedback.selectedTags, ['Good Service', 'Fast Service']);
  assert.equal(validFeedback.voiceTranscript, 'Quick pickup experience');

  assert.equal(
    sanitizeReviewFeedbackInput({ rating: 0, language: 'en' }).valid,
    false
  );
  assert.equal(
    sanitizeReviewFeedbackInput({ rating: 6, language: 'en' }).valid,
    false
  );
  assert.equal(
    sanitizeReviewFeedbackInput({ rating: 5, language: 'fr' }).valid,
    false
  );

  // Retailer cannot override owner limits or internal-review toggles
  const retailerSanitized = sanitizeAiReviewConfigInput(
    {
      businessName: '  Cafe Horizon  ',
      googleReviewUrl: 'https://g.page/r/cafe-horizon/review',
      allowInternalReviews: false,
      dailyCardLimit: 500,
      dailyGlobalLimit: 9999,
      writingStyle: 'warm',
    },
    { isRetailer: true }
  );
  assert.equal(retailerSanitized.valid, true);
  assert.equal(retailerSanitized.data.businessName, 'Cafe Horizon');
  assert.equal(retailerSanitized.data.writingStyle, 'warm');
  assert.equal('allowInternalReviews' in retailerSanitized.data, false);
  assert.equal('dailyCardLimit' in retailerSanitized.data, false);
  assert.equal('dailyGlobalLimit' in retailerSanitized.data, false);

  const ownerSanitized = sanitizeAiReviewConfigInput(
    {
      allowInternalReviews: false,
      dailyCardLimit: 40,
      dailyGlobalLimit: 800,
    },
    { isRetailer: false }
  );
  assert.equal(ownerSanitized.valid, true);
  assert.equal(ownerSanitized.data.allowInternalReviews, false);
  assert.equal(ownerSanitized.data.dailyCardLimit, 40);
  assert.equal(ownerSanitized.data.dailyGlobalLimit, 800);

  const badUrl = sanitizeAiReviewConfigInput({ googleReviewUrl: 'javascript:alert(1)' });
  assert.equal(badUrl.valid, false);
});

test('resolveEffectiveAiReviewConfig cascades global -> retailer -> card -> profile while preserving Owner locks', () => {
  const resolved = resolveEffectiveAiReviewConfig({
    globalConfig: {
      enabled: true,
      allowInternalReviews: false,
      welcomeMessage: 'Global Welcome',
      dailyCardLimit: 30,
      dailyGlobalLimit: 500,
    },
    retailerConfig: {
      enabled: true,
      allowInternalReviews: true, // Should stay false because global locked internal reviews
      businessName: 'Retailer Brand',
      welcomeMessage: 'Retailer Welcome',
    },
    cardConfig: {
      businessName: 'Card Bistro',
      dailyCardLimit: 15,
    },
    cardProfile: {
      googleReview: 'https://g.page/r/bistro/review',
    },
  });

  assert.equal(resolved.enabled, true);
  assert.equal(resolved.allowInternalReviews, false);
  assert.equal(resolved.businessName, 'Card Bistro');
  assert.equal(resolved.welcomeMessage, 'Retailer Welcome');
  assert.equal(resolved.googleReviewUrl, 'https://g.page/r/bistro/review');
  assert.equal(resolved.dailyCardLimit, 15);
  assert.equal(resolved.dailyGlobalLimit, 500);

  const disabledGlobally = resolveEffectiveAiReviewConfig({
    globalConfig: { enabled: false },
    cardConfig: { enabled: true },
  });
  assert.equal(disabledGlobally.enabled, false);
});

test('buildHonestReviewPrompt enforces strict non-fabrication across all 4 languages and CSV accepts ai_review', () => {
  for (const lang of ['en', 'hi', 'mr', 'hinglish'] as const) {
    const { systemInstruction, userPrompt } = buildHonestReviewPrompt({
      businessName: 'Metro Dental',
      language: lang,
      writingStyle: 'friendly',
      rating: 2,
      selectedTags: [],
      voiceTranscript: '',
    });
    assert.match(systemInstruction, /STRICT AUTHENTICITY RULES/);
    assert.match(systemInstruction, /NEVER invent/);
    assert.match(userPrompt, /2 out of 5/);
    assert.match(userPrompt, /\(None selected\)/);
  }

  const csvRes = parseAndValidateCardsCsv(
    'cardCode,name,cardType,slug,allowedModes,status\nNFC-AI-01,Review Stand,qr_stand,,direct_url|digital_profile|ai_review,Available',
    new Set(),
    new Set()
  );
  assert.equal(csvRes.errors.length, 0);
  assert.deepEqual(csvRes.validRows[0].allowedModes, ['direct_url', 'digital_profile', 'ai_review']);
});

test('computeReviewAnalyticsSummary computes metrics without double-counting draft ratings', () => {
  const summary = computeReviewAnalyticsSummary({
    cards: [
      {
        id: 'card_1',
        cardCode: 'NFC-REV-1',
        slug: 'slug12345678',
        name: 'Counter Stand',
        cardType: 'qr_stand',
        status: 'Activated',
        allowedModes: ['ai_review'],
        allowedProfileFields: [],
        destinationType: 'ai_review',
        profileData: { businessName: 'Cafe Uno' },
      },
    ],
    events: [
      { id: 'e1', cardId: 'card_1', cardCode: 'NFC-REV-1', slug: 'slug12345678', eventType: 'page_visit', dateKey: '2026-11-29' },
      { id: 'e2', cardId: 'card_1', cardCode: 'NFC-REV-1', slug: 'slug12345678', eventType: 'page_visit', dateKey: '2026-11-29' },
      { id: 'e3', cardId: 'card_1', cardCode: 'NFC-REV-1', slug: 'slug12345678', eventType: 'ai_generated', dateKey: '2026-11-29' },
      { id: 'e4', cardId: 'card_1', cardCode: 'NFC-REV-1', slug: 'slug12345678', eventType: 'internal_submitted', dateKey: '2026-11-29' },
      { id: 'e5', cardId: 'card_1', cardCode: 'NFC-REV-1', slug: 'slug12345678', eventType: 'google_click', dateKey: '2026-11-29' },
    ],
    drafts: [
      {
        id: 'draft_1',
        cardId: 'card_1',
        cardCode: 'NFC-REV-1',
        slug: 'slug12345678',
        language: 'en',
        rating: 5,
        selectedTags: ['Good Service'],
        generatedText: 'Great service.',
        modelName: 'gemini-4-hydrogen',
        status: 'submitted_internal',
        dateKey: '2026-11-29',
      },
    ],
    internalReviews: [
      {
        id: 'rev_1',
        draftId: 'draft_1',
        cardId: 'card_1',
        cardCode: 'NFC-REV-1',
        slug: 'slug12345678',
        businessName: 'Cafe Uno',
        language: 'en',
        rating: 5,
        selectedTags: ['Good Service'],
        reviewText: 'Great service.',
        customerConfirmedHonest: true,
      },
    ],
  });

  assert.equal(summary.totalVisits, 2);
  assert.equal(summary.totalGenerations, 1);
  assert.equal(summary.totalInternalSubmissions, 1);
  assert.equal(summary.totalGoogleClicks, 1);
  assert.equal(summary.averageRating, 5);
  assert.equal(summary.ratingDistribution[5], 1); // Not 2 (deduplicated via draftId)
  assert.equal(summary.cardBreakdown.length, 1);
  assert.equal(summary.cardBreakdown[0].businessName, 'Cafe Uno');
});

test('Migration 003 AI Review schema is non-destructive, enables RLS, and avoids public open policies', () => {
  const sql003 = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/003_ai_review_system.sql'),
    'utf8'
  );
  for (const tbl of ['ai_review_configs', 'ai_review_drafts', 'internal_reviews', 'review_events']) {
    assert.ok(
      sql003.includes(`ALTER TABLE public.${tbl} ENABLE ROW LEVEL SECURITY;`),
      `RLS not enabled on public.${tbl}`
    );
  }
  assert.equal(sql003.includes('USING (true)'), false);
  assert.equal(/DROP\s+TABLE/i.test(sql003), false);

  const publicPageSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/PublicCardPage.tsx'), 'utf8');
  assert.match(publicPageSrc, /AiReviewExperience/);

  const expSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AiReviewExperience.tsx'), 'utf8');
  assert.match(expSrc, /Continue to Google Review/);
  assert.match(expSrc, /How was your experience\?/);
});

test('generateBatchCardInputs generates 1,000 unique Card IDs and permanent slugs without collisions', () => {
  const existingCodes = new Set(['NFC-USED01']);
  const existingSlugs = new Set(['UsedSlug123456']);
  const generated = generateBatchCardInputs({
    count: 1000,
    baseName: 'PVC Enterprise',
    codePrefix: 'PVC',
    cardType: 'standard_nfc',
    allowedModes: ['direct_url', 'digital_profile', 'ai_review'],
    status: 'Available',
    existingCardCodes: existingCodes,
    existingSlugs,
  });
  assert.equal(generated.length, 1000);
  const codeSet = new Set(generated.map((c) => c.cardCode));
  const slugSet = new Set(generated.map((c) => c.slug));
  assert.equal(codeSet.size, 1000);
  assert.equal(slugSet.size, 1000);
  assert.equal(codeSet.has('NFC-USED01'), false);
  assert.equal(slugSet.has('UsedSlug123456'), false);
  assert.equal(generated[0].name, 'PVC Enterprise #0001');
  assert.equal(generated[999].name, 'PVC Enterprise #1000');
});

test('generateNextBatchCode increments sequence per year and deterministic QR filenames format cleanly', () => {
  assert.equal(generateNextBatchCode([], 2026), 'PRINT-BATCH-2026-001');
  assert.equal(
    generateNextBatchCode(['PRINT-BATCH-2026-001', 'PRINT-BATCH-2026-007', 'PRINT-BATCH-2025-099'], 2026),
    'PRINT-BATCH-2026-008'
  );
  assert.equal(getDeterministicQrFilename('nfc-2026-01', 3), '0003_NFC-2026-01.png');
});

test('workflowStageToCardPrintingStatus keeps files_downloaded distinct from printed', () => {
  assert.equal(workflowStageToCardPrintingStatus('printing_batch_created'), 'in_batch');
  assert.equal(workflowStageToCardPrintingStatus('print_files_generated'), 'print_files_generated');
  assert.equal(workflowStageToCardPrintingStatus('files_downloaded'), 'downloaded');
  assert.notEqual(workflowStageToCardPrintingStatus('files_downloaded'), 'printed');
  assert.equal(workflowStageToCardPrintingStatus('printing_completed'), 'printed');
  assert.equal(workflowStageToCardPrintingStatus('quality_check_completed'), 'qc_passed');
  assert.equal(workflowStageToCardPrintingStatus('cards_ready_for_distribution'), 'ready');
});

test('verifyPrintingBatchCards detects duplicates/mismatches and produces 1:1 QR and NFC mapping CSVs', () => {
  const cards = [
    {
      id: 'c1',
      cardCode: 'CARD-001',
      slug: 'slug00000001',
      name: 'Card 1',
      cardType: 'standard_nfc' as const,
      status: 'Available' as const,
      allowedModes: ['direct_url' as const],
      allowedProfileFields: [],
      destinationType: 'none' as const,
      printingStatus: 'unbatched' as const,
    },
    {
      id: 'c2',
      cardCode: 'CARD-002',
      slug: 'slug00000002',
      name: 'Card 2',
      cardType: 'metal_nfc' as const,
      status: 'Available' as const,
      allowedModes: ['ai_review' as const],
      allowedProfileFields: [],
      destinationType: 'none' as const,
      printingStatus: 'unbatched' as const,
    },
  ];

  const ok = verifyPrintingBatchCards(cards, 'https://cards.acme.com', 2);
  assert.equal(ok.valid, true);
  assert.equal(ok.uniqueCardCount, 2);
  assert.equal(ok.verifiedItems[0].permanentUrl, 'https://cards.acme.com/c/slug00000001');
  assert.equal(ok.verifiedItems[0].nfcUrl, 'https://cards.acme.com/c/slug00000001?src=nfc');
  assert.equal(ok.verifiedItems[1].qrFilename, '0002_CARD-002.png');

  const countMismatch = verifyPrintingBatchCards(cards, 'https://cards.acme.com', 3);
  assert.equal(countMismatch.valid, false);
  assert.match(countMismatch.errors[0], /Card count mismatch/);

  const dupSlug = verifyPrintingBatchCards(
    [
      cards[0],
      { ...cards[1], slug: 'slug00000001' },
    ],
    'https://cards.acme.com',
    2
  );
  assert.equal(dupSlug.valid, false);
  assert.match(dupSlug.errors[0], /Duplicate slug/);

  const batchItems = ok.verifiedItems.map((v) => ({ id: v.cardId, batchId: 'bat1', ...v }));
  const qrCsv = buildPrintingMappingCsv(
    { batchCode: 'PRINT-BATCH-2026-001', workflowStage: 'print_files_generated' },
    batchItems
  );
  assert.match(qrCsv, /PRINT-BATCH-2026-001,CARD-001,https:\/\/cards\.acme\.com\/c\/slug00000001/);
  assert.match(qrCsv, /qr-codes\/0002_CARD-002\.png/);

  const nfcCsv = buildNfcMappingCsv({ batchCode: 'PRINT-BATCH-2026-001' }, batchItems);
  assert.match(nfcCsv, /https:\/\/cards\.acme\.com\/c\/slug00000001\?src=nfc/);
  assert.match(nfcCsv, /Pending physical NFC NDEF programming/);
});

test('parseAndValidateDestinationCsv enforces selected-card scope, URL safety, and overwrite tracking', () => {
  const selectedMap = new Map([
    [
      'NFC-001',
      {
        id: 'c1',
        cardCode: 'NFC-001',
        slug: 'slug00000001',
        name: 'Card 1',
        cardType: 'standard_nfc' as const,
        status: 'Available' as const,
        allowedModes: ['direct_url' as const],
        allowedProfileFields: [],
        destinationType: 'direct_url' as const,
        directUrl: 'https://old.example.com',
      },
    ],
    [
      'NFC-002',
      {
        id: 'c2',
        cardCode: 'NFC-002',
        slug: 'slug00000002',
        name: 'Card 2',
        cardType: 'standard_nfc' as const,
        status: 'Available' as const,
        allowedModes: ['ai_review' as const],
        allowedProfileFields: [],
        destinationType: 'none' as const,
      },
    ],
  ]);

  const csv = [
    'cardCode,destinationType,directUrl,businessName,displayName,googleReviewUrl,website',
    'NFC-001,direct_url,https://new.example.com,,,,',
    'NFC-002,ai_review,,Cafe Uno,,https://g.page/r/cafe/review,',
    'NFC-UNSELECTED,direct_url,https://unselected.example.com,,,,',
    'NFC-002,direct_url,javascript:alert(1),,,,',
  ].join('\n');

  const res = parseAndValidateDestinationCsv(csv, selectedMap, 1000);
  assert.equal(res.validRows.length, 2);
  assert.equal(res.overwriteCount, 1);
  assert.equal(res.errors.length, 2);
  assert.match(res.errors[0].reason, /does not exist/);
  assert.match(res.errors[1].reason, /Duplicate cardCode/);
  assert.ok(DESTINATION_CSV_TEMPLATE.includes('cardCode,destinationType'));
});

test('Migration 004 enforces RLS on printing tables, keeps non-destructive DDL, and reloads PostgREST schema', () => {
  const sql004 = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/004_bulk_printing_and_ai_review_ensure.sql'),
    'utf8'
  );
  for (const tbl of [
    'ai_review_configs',
    'ai_review_drafts',
    'internal_reviews',
    'review_events',
    'printing_batches',
    'printing_batch_cards',
    'printing_batch_history',
  ]) {
    assert.ok(
      sql004.includes(`ALTER TABLE public.${tbl} ENABLE ROW LEVEL SECURITY;`),
      `RLS not enabled on public.${tbl}`
    );
  }
  assert.equal(sql004.includes('USING (true)'), false);
  assert.equal(/DROP\s+TABLE/i.test(sql004), false);
  assert.match(sql004, /NOTIFY pgrst, 'reload schema'/);
});





