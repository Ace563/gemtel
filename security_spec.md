# Security Specification (Phase 0: Payload-First Security TDD)

## 1. Data Invariants
1. **Default Deny**: All unmatched paths are strictly denied (`allow read, write: if false;`).
2. **Verified Identity**: All mutations require `request.auth != null` and `request.auth.token.email_verified == true`.
3. **Master Gate (Relational Sync)**: Subcollections under `/users/{userId}/...` (`channels`, `messages`, `reports`) require `request.auth.uid == userId`, `incoming().ownerId == userId`, and `exists(/databases/$(database)/documents/users/$(userId))`.
4. **Strict Keys & Anti-Update-Gap**: Every `create` and `update` invokes `isValid[Entity](incoming())`, enforcing `.keys().hasAll(...)` and `.keys().hasOnly(...)`, type safety, string `.size()` boundaries, and regex ID validation.
5. **Temporal Integrity & Immutability**: `createdAt` must equal `request.time` on `create` and remain immutable on `update`. `updatedAt` must equal `request.time` on `update`. `ownerId` and `id` are immutable.
6. **Query Enforcer**: Every `allow list` rule checks `request.auth.uid == userId && resource.data.ownerId == request.auth.uid` without `get()`/`exists()` inside `list`.

## 2. The "Dirty Dozen" Payloads
1. **Unauthenticated Write**: `auth = null`, creating `/users/u1` -> `PERMISSION_DENIED`.
2. **Unverified Email Spoof**: `auth = { uid: 'u1', token: { email_verified: false } }`, creating `/users/u1` -> `PERMISSION_DENIED`.
3. **Cross-User Profile Hijack**: `auth.uid = 'attacker'`, creating `/users/victim` -> `PERMISSION_DENIED`.
4. **Shadow Field Injection on Profile**: Adding `isAdmin: true` to `/users/u1` -> `PERMISSION_DENIED`.
5. **Orphaned Subcollection Write**: Creating `/users/u1/channels/ch1` when `/users/u1` does not exist -> `PERMISSION_DENIED`.
6. **Identity Spoofing on Channel**: `auth.uid = 'u1'`, creating `/users/u1/channels/ch1` with `ownerId: 'u2'` -> `PERMISSION_DENIED`.
7. **Invalid Telegram Username Regex**: Creating `/users/u1/channels/ch1` with `username: 'not_an_at_handle'` -> `PERMISSION_DENIED`.
8. **Denial-of-Wallet Oversized String**: Creating `/users/u1/messages/m1` with `text` of 20,000 chars (> 5000 limit) -> `PERMISSION_DENIED`.
9. **Forged Client Timestamp**: Creating `/users/u1/channels/ch1` with `createdAt` != `request.time` -> `PERMISSION_DENIED`.
10. **Immutable Field Mutation**: Updating `/users/u1/channels/ch1` to change `createdAt` or `ownerId` -> `PERMISSION_DENIED`.
11. **Action-Gap Unlisted Field Update**: Updating `/users/u1/messages/m1` (messages are append-only/immutable) -> `PERMISSION_DENIED`.
12. **Unauthorized Cross-User List Query**: `auth.uid = 'attacker'` listing `/users/victim/messages` -> `PERMISSION_DENIED`.
