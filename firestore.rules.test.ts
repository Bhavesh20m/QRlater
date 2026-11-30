import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
const blueprintPath = path.resolve(process.cwd(), 'firebase-blueprint.json');
const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');

const rulesText = fs.readFileSync(rulesPath, 'utf8');
const blueprint = JSON.parse(fs.readFileSync(blueprintPath, 'utf8')) as {
  firestore: Record<string, { schema: { properties: Record<string, unknown> } }>;
};
const fbConfig = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
  projectId: string;
  apiKey: string;
  firestoreDatabaseId?: string;
};

function getMatchBlock(collectionName: string): string {
  const marker = `match /${collectionName}/`;
  const idx = rulesText.indexOf(marker);
  assert.ok(idx !== -1, `Missing rules match block for ${collectionName}`);
  const after = rulesText.slice(idx);
  const nextMatch = after.slice(marker.length).search(/\n {4}match \//);
  return nextMatch === -1 ? after : after.slice(0, marker.length + nextMatch);
}

test('Pillar 1 & 4: rules_version = 2 and global default-deny safety net present', () => {
  assert.match(rulesText, /^rules_version = '2';/m);
  assert.match(
    rulesText,
    /match \/\{document=\*\*\} \{\s*allow read, write: if false;\s*\}/
  );
});

test('All blueprint collections have explicit match rules in firestore.rules', () => {
  const paths = Object.keys(blueprint.firestore);
  assert.ok(paths.length >= 18);
  for (const p of paths) {
    const col = p.split('/')[1];
    assert.ok(rulesText.includes(`match /${col}/`), `Blueprint collection /${col} missing from firestore.rules`);
  }
});

test('Pillar 3: allow list rules NEVER call get() or exists()', () => {
  const listLines = rulesText
    .split('\n')
    .filter((line) => line.includes('allow list:') || line.includes('allow get, list:'));
  assert.ok(listLines.length >= 10);
  for (const line of listLines) {
    assert.equal(line.includes('get('), false, `Disallowed get() in list rule: ${line}`);
    assert.equal(line.includes('exists('), false, `Disallowed exists() in list rule: ${line}`);
  }
});

test('Dirty Dozen #1 & #2: users/{uid} enforces pending-only public signup and blocks self-elevation', () => {
  const usersBlock = getMatchBlock('users');
  assert.match(usersBlock, /incoming\(\)\.role == 'pending'/);
  assert.match(usersBlock, /incoming\(\)\.role == existing\(\)\.role/);
  assert.match(usersBlock, /isValidPendingInviteClaim/);
  assert.match(usersBlock, /affectedKeys\(\)\.hasOnly\(\['displayName', 'updatedAt'\]\)/);
});

test('Dirty Dozen #3: admins/{uid} & bootstrapConfig/owner enforce single-use lock and email check', () => {
  const adminsBlock = getMatchBlock('admins');
  const bootBlock = getMatchBlock('bootstrapConfig');
  assert.match(adminsBlock, /!exists\(\/databases\/\$\(database\)\/documents\/bootstrapConfig\/owner\)/);
  assert.match(adminsBlock, /existsAfter\(\/databases\/\$\(database\)\/documents\/bootstrapConfig\/owner\)/);
  assert.match(adminsBlock, /allow update: if false;/);
  assert.match(bootBlock, /allow update, delete: if false;/);
  assert.match(bootBlock, /existsAfter\(\/databases\/\$\(database\)\/documents\/admins\/\$\(request\.auth\.uid\)\)/);
});

test('Dirty Dozen #4, #5, #6, #7, #8: cards/{cardId} locks activation to assigned active retailer once', () => {
  const cardsBlock = getMatchBlock('cards');
  assert.match(cardsBlock, /existing\(\)\.assignedRetailerUid == request\.auth\.uid/);
  assert.match(cardsBlock, /existing\(\)\.status == 'Assigned'/);
  assert.match(cardsBlock, /incoming\(\)\.status == 'Activated'/);
  assert.match(cardsBlock, /incoming\(\)\.destinationType in existing\(\)\.allowedModes/);
  assert.match(cardsBlock, /affectedKeys\(\)\.hasOnly\(/);
  assert.match(cardsBlock, /existing\(\)\.status == 'Activated'[\s\S]*incoming\(\)\.status == 'Change Requested'/);
});

test('Dirty Dozen #9: publicCards/{slug} prohibits enumeration (allow list: if false) and exposes zero PII fields', () => {
  const pubBlock = getMatchBlock('publicCards');
  assert.match(pubBlock, /allow get: if isValidSlug\(slug\);/);
  assert.match(pubBlock, /allow list: if false;/);
  assert.match(rulesText, /function isValidPublicCard[\s\S]*hasOnly\(\['slug', 'cardCode', 'cardName', 'status', 'destinationType', 'directUrl', 'profileData', 'updatedAt'\]\)/);
});

test('Dirty Dozen #10 & #11: linkChangeRequests & commissionRecords restrict approval/payouts to isOwner()', () => {
  const lcrBlock = getMatchBlock('linkChangeRequests');
  const commBlock = getMatchBlock('commissionRecords');
  assert.match(lcrBlock, /allow update: if isOwner\(\)/);
  assert.match(commBlock, /allow update: if isOwner\(\)/);
  assert.match(commBlock, /incoming\(\)\.status == 'unpaid'/);
});

test('Dirty Dozen #12: server timestamps and strict key whitelists enforced across entities', () => {
  assert.match(rulesText, /incoming\(\)\.createdAt == request\.time/);
  assert.match(rulesText, /incoming\(\)\.updatedAt == request\.time/);
  assert.match(rulesText, /function isValidCard\(data, idParam\)[\s\S]*\.keys\(\)\.hasOnly\(/);
});

test('Live Cloud Firestore REST API negative security checks (unauthenticated PERMISSION_DENIED)', async () => {
  const dbId = fbConfig.firestoreDatabaseId || '(default)';
  const base = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    fbConfig.projectId
  )}/databases/${encodeURIComponent(dbId)}/documents`;

  const listBlockedCollections = [
    'publicCards',
    'users',
    'retailers',
    'invitations',
    'cards',
    'customers',
    'sales',
    'commissionRecords',
    'auditLogs',
    'bootstrapConfig',
    'admins',
  ];

  for (const col of listBlockedCollections) {
    const res = await fetch(`${base}/${col}?key=${encodeURIComponent(fbConfig.apiKey)}`);
    assert.equal(
      res.status,
      403,
      `Expected HTTP 403 PERMISSION_DENIED listing /${col} unauthenticated, got ${res.status}`
    );
  }

  // Attempting unauthenticated fake admin write must return 403
  const fakeAdminRes = await fetch(
    `${base}/admins/attacker_uid_123?key=${encodeURIComponent(fbConfig.apiKey)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          uid: { stringValue: 'attacker_uid_123' },
          email: { stringValue: 'attacker@example.com' },
          grantedBy: { stringValue: 'exploit' },
        },
      }),
    }
  );
  assert.equal(fakeAdminRes.status, 403, `Unauthenticated admin write returned ${fakeAdminRes.status}`);

  // Single get on valid slug format in publicCards must NOT return 403 (returns 404 when absent)
  const pubGetRes = await fetch(
    `${base}/publicCards/ping_health_check?key=${encodeURIComponent(fbConfig.apiKey)}`
  );
  assert.ok(
    pubGetRes.status === 404 || pubGetRes.status === 200,
    `Expected 404 or 200 on publicCards/{slug} get, got ${pubGetRes.status}`
  );
});
