# Security Specification & Hardened Rules Audit

## 1. Data Invariants
1. **User Isolation (PII Protection)**: A user document at `/users/{userId}` contains `email` (PII) and is strictly readable and writable ONLY by the authenticated owner whose `request.auth.uid == userId` and `request.auth.token.email_verified == true`.
2. **Owner-Bound Subcollection**: An export batch at `/users/{userId}/batches/{batchId}` cannot exist without its parent `/users/{userId}` document existing, and `ownerId` must equal both `userId` and `request.auth.uid`.
3. **No Secret or Binary Storage**: Firestore documents strictly enforce bounded field lengths and never permit image payloads or API key storage.
4. **Temporal & Key Integrity**: `createdAt` and `updatedAt` must equal `request.time`; `hasAll` + `hasOnly` prevents shadow fields; `isValidId` prevents path variable poisoning.

## 2. Dirty Dozen Adversarial Payloads (Expected: PERMISSION_DENIED)
1. Unauthenticated read on `/users/uid1`.
2. Unverified email (`email_verified: false`) attempting write on `/users/uid1`.
3. Cross-user read (`uid2` reading `/users/uid1`).
4. Cross-user batch creation (`uid2` writing `/users/uid1/batches/b1`).
5. Shadow field injection (`isAdmin: true`) in `/users/uid1`.
6. Shadow field injection (`extraSecret: "abc"`) in `/users/uid1/batches/b1`.
7. Spoofed `ownerId` (`ownerId: "victim"`) in `/users/uid1/batches/b1`.
8. Client-forged timestamp (`createdAt` != `request.time`).
9. Oversized `folderName` (> 200 chars) denial-of-wallet payload.
10. Unbounded `platforms` array (> 10 items) or empty array (`0` items).
11. Invalid `targetFormat` (`"exe"`) outside enum `["original", "eps", "ai", "svg", "pdf"]`.
12. Mutating immutable `createdAt` or `uid`/`ownerId` on update.
