/**
 * Firestore Security Rules Verification Spec (Dirty Dozen Test Definitions)
 */
export interface DirtyDozenTestCase {
  id: number;
  name: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  auth: { uid: string; email_verified: boolean } | null;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_TESTS: DirtyDozenTestCase[] = [
  {
    id: 1,
    name: 'Unauthenticated Write',
    operation: 'create',
    path: '/users/u1',
    auth: null,
    payload: { uid: 'u1', displayName: 'Anon' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Unverified Email Spoof',
    operation: 'create',
    path: '/users/u1',
    auth: { uid: 'u1', email_verified: false },
    payload: { uid: 'u1', displayName: 'Unverified' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Cross-User Profile Hijack',
    operation: 'create',
    path: '/users/victim',
    auth: { uid: 'attacker', email_verified: true },
    payload: { uid: 'victim', displayName: 'Hijacked' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Shadow Field Injection',
    operation: 'create',
    path: '/users/u1',
    auth: { uid: 'u1', email_verified: true },
    payload: { uid: 'u1', displayName: 'User', isAdmin: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Orphaned Subcollection Write Without Parent User',
    operation: 'create',
    path: '/users/u_nonexistent/channels/fardaname',
    auth: { uid: 'u_nonexistent', email_verified: true },
    payload: { id: 'fardaname', ownerId: 'u_nonexistent', username: '@fardaname' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Identity Spoofing on Channel ownerId',
    operation: 'create',
    path: '/users/u1/channels/fardaname',
    auth: { uid: 'u1', email_verified: true },
    payload: { id: 'fardaname', ownerId: 'u2', username: '@fardaname' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Invalid Telegram Username Pattern',
    operation: 'create',
    path: '/users/u1/channels/fardaname',
    auth: { uid: 'u1', email_verified: true },
    payload: { id: 'fardaname', ownerId: 'u1', username: 'invalid-handle' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Oversized Message Text (>5000 chars)',
    operation: 'create',
    path: '/users/u1/messages/tg_fardaname_1',
    auth: { uid: 'u1', email_verified: true },
    payload: { id: 'tg_fardaname_1', ownerId: 'u1', text: 'x'.repeat(6000) },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Forged Client Timestamp on Create',
    operation: 'create',
    path: '/users/u1/channels/fardaname',
    auth: { uid: 'u1', email_verified: true },
    payload: { id: 'fardaname', ownerId: 'u1', createdAt: '1999-01-01T00:00:00Z' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Immutable Field Mutation on Update',
    operation: 'update',
    path: '/users/u1/channels/fardaname',
    auth: { uid: 'u1', email_verified: true },
    payload: { ownerId: 'attacker' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Update on Immutable Message Record',
    operation: 'update',
    path: '/users/u1/messages/tg_fardaname_1',
    auth: { uid: 'u1', email_verified: true },
    payload: { text: 'tampered' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Cross-User List Query',
    operation: 'list',
    path: '/users/victim/messages',
    auth: { uid: 'attacker', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
];
