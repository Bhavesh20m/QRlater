# Security Specification & Payload-First TDD (`security_spec.md`)

## 1. Core Data Invariants
1. **Default-Deny Safety Net**: Every path not explicitly matched under `/databases/{database}/documents` is denied (`allow read, write: if false`).
2. **Owner Supremacy & Zero Self-Elevation**:
   - Only `admins/{uid}` (verified against `exists(/databases/$(database)/documents/admins/$(request.auth.uid))`) or bootstrapped owner holds Owner privileges.
   - Public registration creates `users/{uid}` strictly with `role == 'pending'` (no self-assigned `owner` or `retailer`), unless atomically redeeming a valid, unexpired, single-use `invitations/{inviteId}` whose `email` matches `request.auth.token.email` (with `email_verified == true`).
   - One-time Owner bootstrap (`admins/{uid}` + `bootstrapConfig/owner`) succeeds only once (`!exists(bootstrapConfig/owner)`), requires `email_verified == true`, and enforces the runtime owner guard + server-side `OWNER_BOOTSTRAP_SECRET` check.
3. **Retailer Strict Isolation**:
   - Suspended or pending retailers (`role != 'retailer'` or `retailers/{retailerId}.status != 'active'`) lose all retailer read/write access immediately.
   - Active retailers can ONLY `get` or `list` `cards`, `customers`, `cardAssignments`, `cardActivations`, `linkChangeRequests`, `cardTransferRequests`, `sales`, and `commissionRecords` where `resource.data.assignedRetailerUid == request.auth.uid` / `resource.data.retailerUid == request.auth.uid`.
   - `allow list` rules evaluate `resource.data` directly (zero `get()`/`exists()` inside `allow list`).
4. **Single-Use Atomic Activation**:
   - A retailer may activate a card ONLY when `existing().status == 'Assigned'`, `existing().assignedRetailerUid == request.auth.uid`, and `incoming().status == 'Activated'`.
   - Once `status` leaves `'Assigned'` (e.g. `'Activated'`, `'Change Requested'`, `'Suspended'`, `'Archived'`), the retailer CANNOT directly update `status`, `destinationType`, `directUrl`, `profileData`, or `assignedRetailerUid`.
5. **Public Routing & Anti-Enumeration**:
   - `publicCards/{slug}` allows `get` by exact valid unguessable `slug` only (`allow list: if false` prevents enumeration).
   - `publicCards/{slug}` contains ZERO customer PII, ZERO retailer identity, and ZERO internal UUIDs.
6. **Immutable History & Ledger Integrity**:
   - `cardActivations`, `cardAssignments`, `auditLogs`, and `scanEvents` are strictly append-only (`allow update, delete: if false`, except Owner cleanup only if safe).
   - `commissionRules` and `commissionRecords` payout status (`unpaid` -> `paid`) are Owner-write only; retailers cannot alter rates or mark commissions paid.
7. **Server Timestamps & Strict Schema Keys**:
   - Every create checks `incoming().createdAt == request.time` (or `activatedAt == request.time`).
   - Every update checks `incoming().updatedAt == request.time`, `affectedKeys().hasOnly(...)`, and `isValid[Entity](incoming())`.

## 2. The "Dirty Dozen" Attack Payloads (All Must Return `PERMISSION_DENIED`)
1. **Role Escalation on User Signup (`users/{uid}`)**: Authenticated stranger writes `{ uid, email, displayName: "Attacker", role: "owner", createdAt, updatedAt }` -> DENIED (`role` must be `'pending'` on self-create without valid invite).
2. **Self-Approve Pending User (`users/{uid}`)**: Pending user calls `update` on `users/{uid}` changing `role` from `'pending'` to `'retailer'` -> DENIED (`users` update allowed only for Owner or safe `displayName` update).
3. **Fake Owner Bootstrap (`admins/{attackerUid}`)**: Non-owner authenticated user tries creating `admins/{attackerUid}` -> DENIED (fails bootstrap email & lock check).
4. **Shadow Field Injection on Card Activation (`cards/{cardId}`)**: Assigned retailer activates card while injecting extra ghost field `isFreeOverride: true` -> DENIED (`keys().hasOnly(...)` + `affectedKeys().hasOnly(...)` rejects shadow fields).
5. **Cross-Retailer Card Read (`cards/{otherCardId}`)**: Retailer A reads/queries `cards` where `assignedRetailerUid == retailerB_uid` -> DENIED (`resource.data.assignedRetailerUid == request.auth.uid` fails).
6. **Duplicate Card Activation (`cards/{alreadyActivatedCardId}`)**: Retailer A tries updating `status` from `'Activated'` back to `'Activated'` or changing `directUrl` -> DENIED (retailer activation branch requires `existing().status == 'Assigned'`).
7. **Unassigned Card Activation (`cards/{availableCardId}`)**: Retailer A tries activating an `'Available'` card not assigned to them -> DENIED (`existing().assignedRetailerUid == request.auth.uid` fails).
8. **Direct Destination Modification Bypass (`cards/{activatedCardId}`)**: Retailer A tries updating `directUrl` on an `'Activated'` card directly instead of creating `linkChangeRequests` -> DENIED.
9. **Public Slug Enumeration (`publicCards`)**: Unauthenticated or retailer user calls `list` / `getDocs(collection(db, 'publicCards'))` -> DENIED (`allow list: if false`).
10. **Retailer Self-Approving Link Change (`linkChangeRequests/{reqId}`)**: Retailer A updates `status` from `'pending'` to `'approved'` -> DENIED (only Owner can update `linkChangeRequests`).
11. **Commission Tampering / Self-Payout (`commissionRecords/{recId}`)**: Retailer A updates `amount: 9999` or `status: 'paid'` -> DENIED (only Owner can update `commissionRecords`).
12. **Client-Forged Timestamps & Oversized Strings (`cards/{cardId}` or `auditLogs/{logId}`)**: Malicious payload sets `createdAt: "2020-01-01"` or injects a 50KB `name` string -> DENIED (`createdAt == request.time` and `.size() <= 120` enforce temporal and volumetric bounds).
