import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { initializeApp, getApps, getApp } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import { getFirestore as getAdminFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { OAuth2Client } from 'google-auth-library';
import type {
  CodalCategory,
  CodalFreshness,
  CodalLetterItem,
  CodalWatchSymbolItem,
  DailyReport,
  MarketCategory,
  SchedulerJobState,
  SignalInsightWithEvidence,
  TelegramMessage,
  TrackedChannel,
  WebArticle,
  WebArticleAnalysis,
  WebSource,
  YouTubeChannel,
  YouTubeMarketRelevance,
  YouTubeVideo,
  YouTubeVideoAnalysis,
} from '../src/types/index.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface FirebaseProjectConfig {
  projectId: string;
  firestoreDatabaseId: string;
  oAuthClientId?: string;
}

export function loadFirebaseProjectConfig(): FirebaseProjectConfig {
  const candidates = [
    path.join(process.cwd(), 'firebase-applet-config.json'),
    path.resolve(__dirname, '..', 'firebase-applet-config.json'),
  ];

  const cfgPath = candidates.find((p) => fs.existsSync(p));
  if (!cfgPath) {
    throw new Error(
      `فایل پیکربندی Firebase یافت نشد. مسیرهای بررسی‌شده: ${candidates.join(', ')}`
    );
  }

  let parsed: any;
  try {
    parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
  } catch (err: any) {
    throw new Error(
      `فایل پیکربندی Firebase نامعتبر است (${cfgPath}): ${err?.message || 'parse_error'}`
    );
  }

  const projectId = typeof parsed?.projectId === 'string' ? parsed.projectId.trim() : '';
  const firestoreDatabaseId =
    typeof parsed?.firestoreDatabaseId === 'string' ? parsed.firestoreDatabaseId.trim() : '';

  if (!projectId || !firestoreDatabaseId) {
    throw new Error(
      `پیکربندی Firebase ناقص است (${cfgPath}): projectId یا firestoreDatabaseId مقداردهی نشده است.`
    );
  }

  return {
    projectId,
    firestoreDatabaseId,
    oAuthClientId: typeof parsed.oAuthClientId === 'string' ? parsed.oAuthClientId : undefined,
  };
}

export const firebaseProjectConfig = loadFirebaseProjectConfig();

const adminApp = getApps().length
  ? getApp()
  : initializeApp({ projectId: firebaseProjectConfig.projectId });

const adminAuth = getAuth(adminApp);
const oidcClient = new OAuth2Client();

export type FirestoreAuthContext =
  | { mode: 'user_token'; uid: string; email?: string; displayName?: string; idToken: string }
  | { mode: 'admin_adc'; uid: string };

/**
 * Verifies a real Firebase ID Token using firebase-admin/auth.
 * Requires email_verified === true to match firestore.rules isVerifiedUser().
 * No fake tokens, cookies, or structural JWT bypasses are permitted.
 */
export async function verifyFirebaseBearerToken(authHeader: string | undefined): Promise<{
  uid: string;
  email?: string;
  displayName?: string;
  idToken: string;
}> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new Error('توکن احراز هویت Firebase در هدر Authorization ارسال نشده است.');
  }
  const idToken = authHeader.slice(7).trim();
  if (!idToken) {
    throw new Error('توکن Firebase خالی است.');
  }

  let decoded: DecodedIdToken;
  try {
    decoded = await adminAuth.verifyIdToken(idToken);
  } catch (err: any) {
    throw new Error(`توکن Firebase نامعتبر یا منقضی شده است: ${err?.code || err?.message || 'unauthorized'}`);
  }

  if (!decoded.uid) {
    throw new Error('شناسه کاربر (UID) در توکن Firebase یافت نشد.');
  }
  if (decoded.email_verified !== true) {
    throw new Error('ایمیل حساب گوگل شما تایید (Verified) نشده است.');
  }

  return {
    uid: decoded.uid,
    email: decoded.email,
    displayName: typeof decoded.name === 'string' ? decoded.name : undefined,
    idToken,
  };
}

/**
 * Verifies unattended Cloud Scheduler requests using either:
 * 1) X-Scheduler-Secret header matching CRON_SECRET via timing-safe comparison, OR
 * 2) Google Cloud Scheduler OIDC Bearer JWT matching expected audience / service account.
 */
export async function verifyCloudSchedulerRequest(
  headers: Record<string, string | string[] | undefined>,
  cronSecret: string
): Promise<{ valid: boolean; method?: 'secret' | 'oidc'; principal?: string; error?: string }> {
  const rawSecret = headers['x-scheduler-secret'];
  const providedSecret = Array.isArray(rawSecret) ? rawSecret[0] : rawSecret;

  if (providedSecret && cronSecret) {
    const a = Buffer.from(providedSecret, 'utf8');
    const b = Buffer.from(cronSecret, 'utf8');
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return { valid: true, method: 'secret', principal: 'cloud-scheduler-secret' };
    }
    return { valid: false, error: 'کلید X-Scheduler-Secret نامعتبر است.' };
  }

  const rawAuth = headers['authorization'];
  const authHeader = Array.isArray(rawAuth) ? rawAuth[0] : rawAuth;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const allowedSa = process.env.SCHEDULER_SERVICE_ACCOUNT_EMAIL?.trim();
    const appUrl = process.env.APP_URL?.trim();
    if (!allowedSa || !appUrl) {
      return {
        valid: false,
        error:
          'احراز هویت OIDC زمان‌بند پیکربندی نشده است (هر دو متغیر SCHEDULER_SERVICE_ACCOUNT_EMAIL و APP_URL الزامی هستند).',
      };
    }

    const token = authHeader.slice(7).trim();
    try {
      const baseAppUrl = appUrl.replace(/\/+$/, '');
      const allowedAudiences = [
        `${baseAppUrl}/api/jobs/scheduled-12h`,
        `${baseAppUrl}/api/jobs/auto/run`,
      ];
      const ticket = await oidcClient.verifyIdToken({
        idToken: token,
        audience: allowedAudiences,
      });
      const payload = ticket.getPayload();
      if (!payload || !payload.email || payload.email_verified !== true) {
        return { valid: false, error: 'توکن OIDC فاقد ایمیل تاییدشده سرویس‌اکانت است.' };
      }
      if (payload.email.toLowerCase() !== allowedSa.toLowerCase()) {
        return { valid: false, error: 'سرویس‌اکانت توکن OIDC با SCHEDULER_SERVICE_ACCOUNT_EMAIL مطابقت ندارد.' };
      }
      return { valid: true, method: 'oidc', principal: payload.email };
    } catch (err: any) {
      return { valid: false, error: `اعتبارسنجی توکن Scheduler ناموفق بود: ${err?.message || 'invalid_oidc'}` };
    }
  }

  return { valid: false, error: 'احراز هویت Cloud Scheduler انجام نشد.' };
}

// ---------------- FIRESTORE REST VALUE HELPERS ----------------

function getFirestoreBaseUrl(): string {
  const dbId = encodeURIComponent(firebaseProjectConfig.firestoreDatabaseId || '(default)');
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(firebaseProjectConfig.projectId)}/databases/${dbId}`;
}

function getDocFullName(relativePath: string): string {
  const dbId = firebaseProjectConfig.firestoreDatabaseId || '(default)';
  return `projects/${firebaseProjectConfig.projectId}/databases/${dbId}/documents/${relativePath}`;
}

function toFirestoreValue(val: unknown): any {
  if (val === null || val === undefined) return undefined;
  if (typeof val === 'string') return { stringValue: val };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (Number.isInteger(val)) return { integerValue: String(val) };
    return { doubleValue: val };
  }
  if (Array.isArray(val)) {
    return {
      arrayValue: {
        values: val.map((item) => toFirestoreValue(item)).filter((v) => v !== undefined),
      },
    };
  }
  if (typeof val === 'object') {
    const fields: Record<string, any> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      const converted = toFirestoreValue(v);
      if (converted !== undefined) fields[k] = converted;
    }
    return { mapValue: { fields } };
  }
  return undefined;
}

function toFirestoreFields(obj: Record<string, unknown>): Record<string, any> {
  const fields: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    const converted = toFirestoreValue(v);
    if (converted !== undefined) {
      fields[k] = converted;
    }
  }
  return fields;
}

function fromFirestoreValue(v: any): any {
  if (!v || typeof v !== 'object') return undefined;
  if ('stringValue' in v) return String(v.stringValue);
  if ('booleanValue' in v) return Boolean(v.booleanValue);
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('timestampValue' in v) return String(v.timestampValue);
  if ('nullValue' in v) return null;
  if ('arrayValue' in v) {
    const vals = Array.isArray(v.arrayValue?.values) ? v.arrayValue.values : [];
    return vals.map(fromFirestoreValue);
  }
  if ('mapValue' in v) {
    const out: Record<string, any> = {};
    const fields = v.mapValue?.fields || {};
    for (const [k, fv] of Object.entries(fields)) {
      out[k] = fromFirestoreValue(fv);
    }
    return out;
  }
  return undefined;
}

function fromFirestoreDoc(doc: any): Record<string, any> {
  const out: Record<string, any> = {};
  const fields = doc?.fields || {};
  for (const [k, v] of Object.entries(fields)) {
    out[k] = fromFirestoreValue(v);
  }
  if (doc?.updateTime) out.__updateTime = doc.updateTime;
  return out;
}

function getAdminDb() {
  const dbId = firebaseProjectConfig.firestoreDatabaseId;
  return dbId && dbId !== '(default)' ? getAdminFirestore(adminApp, dbId) : getAdminFirestore(adminApp);
}

function normalizeAdminData(data: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v instanceof Timestamp) {
      out[k] = v.toDate().toISOString();
    } else {
      out[k] = v;
    }
  }
  return out;
}

// ---------------- LOW-LEVEL FIRESTORE CRUD, CACHE, AGGREGATION & BATCHING ----------------

const USER_READ_CACHE_TTL_MS = 3 * 60 * 1000;
const USER_READ_STALE_TTL_MS = 30 * 60 * 1000;
const userReadCache = new Map<string, { expiresAt: number; staleUntil: number; value: unknown }>();
const inFlightUserReads = new Map<string, Promise<unknown>>();
const warnedMissingIndexCollections = new Set<string>();
const warnedStaleQuotaKeys = new Set<string>();

function getCachedUserValue<T>(uid: string, key: string): T | undefined {
  const fullKey = `${uid}:${key}`;
  const entry = userReadCache.get(fullKey);
  if (!entry) return undefined;
  const now = Date.now();
  if (entry.expiresAt <= now) {
    if (entry.staleUntil <= now) {
      userReadCache.delete(fullKey);
    }
    return undefined;
  }
  return entry.value as T;
}

function getStaleUserValue<T>(uid: string, key: string): T | undefined {
  const fullKey = `${uid}:${key}`;
  const entry = userReadCache.get(fullKey);
  if (!entry) return undefined;
  if (entry.staleUntil <= Date.now()) {
    userReadCache.delete(fullKey);
    return undefined;
  }
  return entry.value as T;
}

function setCachedUserValue<T>(uid: string, key: string, value: T, ttlMs = USER_READ_CACHE_TTL_MS): T {
  const now = Date.now();
  userReadCache.set(`${uid}:${key}`, {
    expiresAt: now + ttlMs,
    staleUntil: now + Math.max(ttlMs, USER_READ_STALE_TTL_MS),
    value,
  });
  return value;
}

export function invalidateUserCache(uid: string, keys?: string[]): void {
  if (Array.isArray(keys) && keys.length > 0) {
    for (const key of keys) {
      const fullKey = `${uid}:${key}`;
      const entry = userReadCache.get(fullKey);
      if (entry) {
        entry.expiresAt = 0;
      }
      inFlightUserReads.delete(fullKey);
    }
    return;
  }
  const prefix = `${uid}:`;
  for (const [k, entry] of userReadCache.entries()) {
    if (k.startsWith(prefix)) {
      entry.expiresAt = 0;
    }
  }
  for (const k of inFlightUserReads.keys()) {
    if (k.startsWith(prefix)) {
      inFlightUserReads.delete(k);
    }
  }
}

export function isFirestoreQuotaError(err: unknown): boolean {
  if (!err) return false;
  const obj = err as { status?: unknown; httpStatus?: unknown; code?: unknown; isQuotaExceeded?: unknown; message?: unknown };
  if (obj.isQuotaExceeded === true) return true;
  if (Number(obj.status) === 429 || Number(obj.httpStatus) === 429 || Number(obj.code) === 8) return true;
  const msg = String(obj.message || err).toLowerCase();
  return (
    msg.includes('quota exceeded') ||
    msg.includes('resource_exhausted') ||
    msg.includes('failed (429)') ||
    msg.includes('http 429')
  );
}

const QUOTA_CIRCUIT_COOLDOWN_MS = 5 * 60 * 1000;
let quotaCircuitOpenUntilMs = 0;
let quotaCircuitUpgradeUrl: string | undefined;
let quotaCircuitDetail = '';

function tripFirestoreQuotaCircuit(detail: string, upgradeUrl?: string): void {
  const now = Date.now();
  const wasOpen = quotaCircuitOpenUntilMs > now;
  quotaCircuitOpenUntilMs = now + QUOTA_CIRCUIT_COOLDOWN_MS;
  quotaCircuitDetail = detail;
  if (upgradeUrl) quotaCircuitUpgradeUrl = upgradeUrl;
  if (!wasOpen) {
    console.warn(
      `[Firestore Circuit Breaker] Daily quota exhausted; pausing live Firestore requests for ${Math.round(
        QUOTA_CIRCUIT_COOLDOWN_MS / 60000
      )} minutes to prevent error storms.`
    );
  }
}

function buildQuotaCircuitOpenError(context: string): Error & {
  status: number;
  isQuotaExceeded: boolean;
  isQuotaCircuitOpen: boolean;
  upgradeUrl?: string;
} {
  const err = new Error(
    `Firestore ${context} skipped (429): ${quotaCircuitDetail || 'Daily free-tier read quota temporarily paused.'}`
  ) as Error & {
    status: number;
    isQuotaExceeded: boolean;
    isQuotaCircuitOpen: boolean;
    upgradeUrl?: string;
  };
  err.status = 429;
  err.isQuotaExceeded = true;
  err.isQuotaCircuitOpen = true;
  if (quotaCircuitUpgradeUrl) err.upgradeUrl = quotaCircuitUpgradeUrl;
  return err;
}

function assertFirestoreQuotaAvailable(context: string): void {
  if (quotaCircuitOpenUntilMs > Date.now()) {
    throw buildQuotaCircuitOpenError(context);
  }
}

function createFirestoreHttpError(
  context: string,
  status: number,
  rawBody: string
): Error & { status: number; isQuotaExceeded: boolean; isQuotaCircuitOpen?: boolean; upgradeUrl?: string } {
  let detail = rawBody.replace(/\s+/g, ' ').trim();
  try {
    const parsed = JSON.parse(rawBody);
    const first = Array.isArray(parsed) ? parsed[0] : parsed;
    const msg = first?.error?.message;
    if (typeof msg === 'string' && msg.trim()) {
      detail = msg.replace(/\s+/g, ' ').trim();
    }
  } catch {
    // Keep flattened raw text when response isn't valid JSON
  }
  const isQuota =
    status === 429 ||
    detail.toLowerCase().includes('quota exceeded') ||
    detail.toLowerCase().includes('resource_exhausted');
  const isFreeDailyQuota = detail.includes('Free daily ');
  const upgradeUrl = isFreeDailyQuota
    ? `https://console.firebase.google.com/project/${firebaseProjectConfig.projectId}/firestore/databases/${firebaseProjectConfig.firestoreDatabaseId}/data?openUpgradeDialog=true`
    : undefined;
  if (isQuota && isFreeDailyQuota) {
    tripFirestoreQuotaCircuit(detail.slice(0, 220), upgradeUrl);
  }
  const err = new Error(
    `Firestore ${context} failed (${status}): ${detail.slice(0, 220)}`
  ) as Error & { status: number; isQuotaExceeded: boolean; isQuotaCircuitOpen?: boolean; upgradeUrl?: string };
  err.status = isQuota ? 429 : status;
  err.isQuotaExceeded = isQuota;
  if (upgradeUrl) err.upgradeUrl = upgradeUrl;
  return err;
}

async function loadCachedUserValue<T>(
  uid: string,
  key: string,
  loader: () => Promise<T>,
  ttlMs = USER_READ_CACHE_TTL_MS
): Promise<T> {
  const cached = getCachedUserValue<T>(uid, key);
  if (cached !== undefined) return cached;

  const fullKey = `${uid}:${key}`;
  const inFlight = inFlightUserReads.get(fullKey) as Promise<T> | undefined;
  if (inFlight) return inFlight;

  let promise!: Promise<T>;
  promise = (async () => {
    try {
      const value = await loader();
      return setCachedUserValue(uid, key, value, ttlMs);
    } catch (err) {
      if (isFirestoreQuotaError(err)) {
        const stale = getStaleUserValue<T>(uid, key);
        if (stale !== undefined) {
          if (!warnedStaleQuotaKeys.has(fullKey)) {
            warnedStaleQuotaKeys.add(fullKey);
            console.warn(
              `[Firestore Quota Fallback] Serving cached '${key}' for user ${uid} after 429 quota limit.`
            );
          }
          return stale;
        }
      }
      throw err;
    } finally {
      if (inFlightUserReads.get(fullKey) === promise) {
        inFlightUserReads.delete(fullKey);
      }
    }
  })();

  inFlightUserReads.set(fullKey, promise);
  return promise;
}

function isMissingIndexError(errOrText: unknown): boolean {
  const code = (errOrText as any)?.code;
  const msg =
    typeof errOrText === 'string'
      ? errOrText
      : String((errOrText as any)?.message || '');
  return (
    code === 9 ||
    msg.includes('FAILED_PRECONDITION') ||
    msg.toLowerCase().includes('requires an index')
  );
}

async function firestoreGetDoc(relativePath: string, authCtx: FirestoreAuthContext): Promise<Record<string, any> | null> {
  if (authCtx.mode === 'admin_adc') {
    const snap = await getAdminDb().doc(relativePath).get();
    if (!snap.exists) return null;
    const out = normalizeAdminData(snap.data() || {});
    if (snap.updateTime) out.__updateTime = snap.updateTime.toDate().toISOString();
    return out;
  }

  assertFirestoreQuotaAvailable(`GET ${relativePath}`);
  const url = `${getFirestoreBaseUrl()}/documents/${relativePath}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${authCtx.idToken}` },
    signal: AbortSignal.timeout(10000),
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw createFirestoreHttpError(`GET ${relativePath}`, res.status, errText);
  }
  const doc = await res.json();
  return fromFirestoreDoc(doc);
}

interface FirestoreListOptions {
  limit?: number;
  orderByField?: string;
  orderDirection?: 'ASCENDING' | 'DESCENDING';
}

async function firestoreListUserCollection(
  collectionName: string,
  authCtx: FirestoreAuthContext,
  limitOrOptions: number | FirestoreListOptions = 500
): Promise<Record<string, any>[]> {
  const opts: FirestoreListOptions =
    typeof limitOrOptions === 'number' ? { limit: limitOrOptions } : limitOrOptions;
  const limit = opts.limit ?? 500;
  const orderByField = opts.orderByField;
  const orderDirection = opts.orderDirection || 'DESCENDING';

  if (authCtx.mode === 'admin_adc') {
    const baseQuery = getAdminDb()
      .collection(`users/${authCtx.uid}/${collectionName}`)
      .where('ownerId', '==', authCtx.uid);

    if (orderByField) {
      try {
        const snap = await baseQuery
          .orderBy(orderByField, orderDirection === 'ASCENDING' ? 'asc' : 'desc')
          .limit(limit)
          .get();
        return snap.docs.map((d) => normalizeAdminData(d.data()));
      } catch (err) {
        if (!isMissingIndexError(err)) throw err;
        if (!warnedMissingIndexCollections.has(collectionName)) {
          warnedMissingIndexCollections.add(collectionName);
          console.warn(
            `[Firestore Index Fallback] Composite index missing for '${collectionName}' (ownerId + ${orderByField}). Falling back to unordered query. Deploy firestore.indexes.json to enable indexed reads.`
          );
        }
      }
    }

    const snap = await baseQuery.limit(limit).get();
    return snap.docs.map((d) => normalizeAdminData(d.data()));
  }

  const runRestQuery = async (withOrderBy: boolean) => {
    assertFirestoreQuotaAvailable(`list ${collectionName}`);
    const url = `${getFirestoreBaseUrl()}/documents/users/${encodeURIComponent(authCtx.uid)}:runQuery`;
    const structuredQuery: any = {
      from: [{ collectionId: collectionName }],
      where: {
        fieldFilter: {
          field: { fieldPath: 'ownerId' },
          op: 'EQUAL',
          value: { stringValue: authCtx.uid },
        },
      },
      limit,
    };
    if (withOrderBy && orderByField) {
      structuredQuery.orderBy = [
        { field: { fieldPath: orderByField }, direction: orderDirection },
      ];
    }

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${authCtx.idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ structuredQuery }),
      signal: AbortSignal.timeout(20000),
    });
    return res;
  };

  let res = await runRestQuery(Boolean(orderByField));
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    if (orderByField && isMissingIndexError(errText)) {
      if (!warnedMissingIndexCollections.has(collectionName)) {
        warnedMissingIndexCollections.add(collectionName);
        console.warn(
          `[Firestore Index Fallback] Composite index missing for '${collectionName}' (ownerId + ${orderByField}). Falling back to unordered query. Deploy firestore.indexes.json to enable indexed reads.`
        );
      }
      res = await runRestQuery(false);
      if (!res.ok) {
        const retryText = await res.text().catch(() => '');
        throw createFirestoreHttpError(`list ${collectionName}`, res.status, retryText);
      }
    } else {
      throw createFirestoreHttpError(`list ${collectionName}`, res.status, errText);
    }
  }

  const rows = (await res.json()) as Array<{ document?: any }>;
  const docs: Record<string, any>[] = [];
  for (const row of rows) {
    if (row.document) {
      docs.push(fromFirestoreDoc(row.document));
    }
  }
  return docs;
}

export async function firestoreCountUserCollection(
  collectionName: string,
  authCtx: FirestoreAuthContext
): Promise<number> {
  if (authCtx.mode === 'admin_adc') {
    const snap = await getAdminDb()
      .collection(`users/${authCtx.uid}/${collectionName}`)
      .where('ownerId', '==', authCtx.uid)
      .count()
      .get();
    return Number(snap.data().count || 0);
  }

  assertFirestoreQuotaAvailable(`count ${collectionName}`);
  const url = `${getFirestoreBaseUrl()}/documents/users/${encodeURIComponent(authCtx.uid)}:runAggregationQuery`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${authCtx.idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        structuredAggregationQuery: {
          structuredQuery: {
            from: [{ collectionId: collectionName }],
            where: {
              fieldFilter: {
                field: { fieldPath: 'ownerId' },
                op: 'EQUAL',
                value: { stringValue: authCtx.uid },
              },
            },
          },
          aggregations: [{ alias: 'totalCount', count: {} }],
        },
      }),
      signal: AbortSignal.timeout(12000),
    });

    if (res.ok) {
      const rows = (await res.json()) as Array<{
        result?: { aggregateFields?: { totalCount?: { integerValue?: string | number } } };
      }>;
      const rawVal = rows?.[0]?.result?.aggregateFields?.totalCount?.integerValue;
      if (rawVal !== undefined) {
        return Number(rawVal) || 0;
      }
    } else if (res.status === 429) {
      const errText = await res.text().catch(() => '');
      throw createFirestoreHttpError(`count ${collectionName}`, res.status, errText);
    }
  } catch (err) {
    if (isFirestoreQuotaError(err)) {
      throw err;
    }
    // Fall back to cached or bounded list count below if aggregation is unsupported
  }

  const cachedList = getCachedUserValue<unknown[]>(authCtx.uid, collectionName);
  if (Array.isArray(cachedList)) {
    return cachedList.length;
  }
  const docs = await firestoreListUserCollection(collectionName, authCtx, 250);
  return docs.length;
}

async function firestoreCommitWrite(
  relativePath: string,
  data: Record<string, unknown>,
  options: {
    mode: 'create' | 'update';
    updateFieldPaths?: string[];
    includeCreatedAtTransform?: boolean;
    includeUpdatedAtTransform?: boolean;
    preconditionUpdateTime?: string;
  },
  authCtx: FirestoreAuthContext
): Promise<void> {
  if (authCtx.mode === 'admin_adc') {
    const ref = getAdminDb().doc(relativePath);
    const payload: Record<string, any> = { ...data };
    if (options.includeCreatedAtTransform) payload.createdAt = FieldValue.serverTimestamp();
    if (options.includeUpdatedAtTransform) payload.updatedAt = FieldValue.serverTimestamp();

    if (options.mode === 'create') {
      await ref.create(payload);
    } else if (options.preconditionUpdateTime) {
      await getAdminDb().runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) {
          const err: any = new Error(`FAILED_PRECONDITION: Document ${relativePath} does not exist`);
          err.httpStatus = 412;
          throw err;
        }
        const actualUpdateIso = snap.updateTime ? snap.updateTime.toDate().toISOString() : '';
        if (actualUpdateIso !== options.preconditionUpdateTime) {
          const err: any = new Error('FAILED_PRECONDITION: Document updateTime mismatch');
          err.httpStatus = 412;
          throw err;
        }
        tx.update(ref, payload);
      });
    } else {
      await ref.update(payload);
    }
    return;
  }

  const fieldTransforms: Array<{ fieldPath: string; setToServerValue: 'REQUEST_TIME' }> = [];
  if (options.includeCreatedAtTransform) {
    fieldTransforms.push({ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' });
  }
  if (options.includeUpdatedAtTransform) {
    fieldTransforms.push({ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' });
  }

  const writeObj: any = {
    update: {
      name: getDocFullName(relativePath),
      fields: toFirestoreFields(data),
    },
  };

  if (options.mode === 'update' && options.updateFieldPaths && options.updateFieldPaths.length > 0) {
    writeObj.updateMask = { fieldPaths: options.updateFieldPaths };
  }

  if (options.mode === 'create') {
    writeObj.currentDocument = { exists: false };
  } else if (options.preconditionUpdateTime) {
    writeObj.currentDocument = { updateTime: options.preconditionUpdateTime };
  } else {
    writeObj.currentDocument = { exists: true };
  }

  if (fieldTransforms.length > 0) {
    writeObj.updateTransforms = fieldTransforms;
  }

  const url = `${getFirestoreBaseUrl()}/documents:commit`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${authCtx.idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ writes: [writeObj] }),
    signal: AbortSignal.timeout(12000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const err: any = new Error(`Firestore commit ${relativePath} failed (${res.status}): ${errText.slice(0, 300)}`);
    err.httpStatus = res.status;
    throw err;
  }
}

async function firestoreBatchCreateDocs(
  items: Array<{ relativePath: string; data: Record<string, unknown>; includeUpdatedAt?: boolean }>,
  authCtx: FirestoreAuthContext
): Promise<{ createdCount: number; duplicateCount: number }> {
  if (items.length === 0) return { createdCount: 0, duplicateCount: 0 };

  let createdCount = 0;
  let duplicateCount = 0;
  const CHUNK_SIZE = 50;

  for (let i = 0; i < items.length; i += CHUNK_SIZE) {
    const chunk = items.slice(i, i + CHUNK_SIZE);

    if (authCtx.mode === 'admin_adc') {
      const batch = getAdminDb().batch();
      for (const item of chunk) {
        const ref = getAdminDb().doc(item.relativePath);
        const payload: Record<string, any> = {
          ...item.data,
          createdAt: FieldValue.serverTimestamp(),
        };
        if (item.includeUpdatedAt) payload.updatedAt = FieldValue.serverTimestamp();
        batch.create(ref, payload);
      }
      try {
        await batch.commit();
        createdCount += chunk.length;
        continue;
      } catch {
        // Fall back to individual creates to isolate already-existing docs cleanly
      }
    } else {
      const writes = chunk.map((item) => {
        const transforms: Array<{ fieldPath: string; setToServerValue: 'REQUEST_TIME' }> = [
          { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
        ];
        if (item.includeUpdatedAt) {
          transforms.push({ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' });
        }
        return {
          update: {
            name: getDocFullName(item.relativePath),
            fields: toFirestoreFields(item.data),
          },
          currentDocument: { exists: false },
          updateTransforms: transforms,
        };
      });

      const url = `${getFirestoreBaseUrl()}/documents:commit`;
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${authCtx.idToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ writes }),
        signal: AbortSignal.timeout(20000),
      });

      if (res.ok) {
        createdCount += chunk.length;
        continue;
      }
      if (res.status !== 409) {
        const errText = await res.text().catch(() => '');
        if (!errText.includes('ALREADY_EXISTS')) {
          throw new Error(`Firestore batch create failed (${res.status}): ${errText.slice(0, 260)}`);
        }
      }
    }

    // Fallback for chunks containing partial duplicates (409 ALREADY_EXISTS)
    for (const item of chunk) {
      try {
        await firestoreCommitWrite(
          item.relativePath,
          item.data,
          {
            mode: 'create',
            includeCreatedAtTransform: true,
            includeUpdatedAtTransform: Boolean(item.includeUpdatedAt),
          },
          authCtx
        );
        createdCount++;
      } catch (err: any) {
        if (err?.httpStatus === 409 || String(err?.message || '').includes('ALREADY_EXISTS')) {
          duplicateCount++;
        } else {
          throw err;
        }
      }
    }
  }

  return { createdCount, duplicateCount };
}

async function firestoreDeleteDoc(relativePath: string, authCtx: FirestoreAuthContext): Promise<void> {
  if (authCtx.mode === 'admin_adc') {
    await getAdminDb().doc(relativePath).delete();
    return;
  }

  const url = `${getFirestoreBaseUrl()}/documents/${relativePath}`;
  const res = await fetch(url, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${authCtx.idToken}` },
    signal: AbortSignal.timeout(10000),
  });
  if (res.status === 404) return;
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Firestore delete ${relativePath} failed (${res.status}): ${errText.slice(0, 220)}`);
  }
}

// ---------------- SANITIZATION & ID GUARDS ----------------

export function sanitizeFirestoreId(raw: string, prefix = ''): string {
  const base = `${prefix}${raw}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  return base || `doc_${Date.now()}`;
}

const ensuredProfileCache = new Map<string, number>();
const inFlightProfileEnsure = new Map<string, Promise<void>>();
const PROFILE_CACHE_TTL_MS = 30 * 60 * 1000;

export async function ensureUserProfileDoc(authCtx: FirestoreAuthContext): Promise<void> {
  const cachedUntil = ensuredProfileCache.get(authCtx.uid);
  if (cachedUntil && cachedUntil > Date.now()) return;

  const existingPromise = inFlightProfileEnsure.get(authCtx.uid);
  if (existingPromise) return existingPromise;

  const task = (async () => {
    const relPath = `users/${authCtx.uid}`;
    const existing = await firestoreGetDoc(relPath, authCtx);
    if (existing) {
      ensuredProfileCache.set(authCtx.uid, Date.now() + PROFILE_CACHE_TTL_MS);
      setCachedUserValue(
        authCtx.uid,
        'dismissedDefaultWebSource',
        Boolean(existing.dismissedDefaultWebSource),
        PROFILE_CACHE_TTL_MS
      );
      return;
    }

    const displayName =
      authCtx.mode === 'user_token'
        ? (authCtx.displayName || authCtx.email?.split('@')[0] || 'کاربر داشبورد').slice(0, 120)
        : 'کاربر داشبورد';

    try {
      await firestoreCommitWrite(
        relPath,
        {
          uid: authCtx.uid.slice(0, 128),
          displayName,
        },
        {
          mode: 'create',
          includeCreatedAtTransform: true,
          includeUpdatedAtTransform: true,
        },
        authCtx
      );
      ensuredProfileCache.set(authCtx.uid, Date.now() + PROFILE_CACHE_TTL_MS);
    } catch (err: any) {
      if (err?.httpStatus === 409 || String(err?.message || '').includes('ALREADY_EXISTS')) {
        ensuredProfileCache.set(authCtx.uid, Date.now() + PROFILE_CACHE_TTL_MS);
        return;
      }
      throw err;
    }
  })();

  inFlightProfileEnsure.set(authCtx.uid, task);
  try {
    await task;
  } finally {
    inFlightProfileEnsure.delete(authCtx.uid);
  }
}

export async function getUserDefaultWebSourceDismissed(authCtx: FirestoreAuthContext): Promise<boolean> {
  return loadCachedUserValue(authCtx.uid, 'dismissedDefaultWebSource', async () => {
    await ensureUserProfileDoc(authCtx);
    const doc = await firestoreGetDoc(`users/${authCtx.uid}`, authCtx);
    return Boolean(doc?.dismissedDefaultWebSource);
  });
}

export async function setUserDefaultWebSourceDismissed(
  dismissed: boolean,
  authCtx: FirestoreAuthContext
): Promise<void> {
  await ensureUserProfileDoc(authCtx);
  await firestoreCommitWrite(
    `users/${authCtx.uid}`,
    { dismissedDefaultWebSource: Boolean(dismissed) },
    {
      mode: 'update',
      updateFieldPaths: ['dismissedDefaultWebSource'],
      includeUpdatedAtTransform: true,
    },
    authCtx
  );
  invalidateUserCache(authCtx.uid, ['dismissedDefaultWebSource']);
}

// ---------------- CHANNELS REPOSITORY ----------------

export async function listChannelsFromFirestore(authCtx: FirestoreAuthContext): Promise<TrackedChannel[]> {
  return loadCachedUserValue(authCtx.uid, 'channels', async () => {
    await ensureUserProfileDoc(authCtx);
    const docs = await firestoreListUserCollection('channels', authCtx, 200);
    return docs.map((d) => ({
      id: String(d.id),
      username: String(d.username),
      title: String(d.title || d.username),
      category: (d.category || 'BOURSE') as TrackedChannel['category'],
      description: d.description ? String(d.description) : undefined,
      enabled: Boolean(d.enabled),
      messagesCount: Number(d.messagesCount || 0),
      status: (d.status || 'idle') as TrackedChannel['status'],
      errorMessage: d.errorMessage ? String(d.errorMessage) : undefined,
      lastFetchedAt: d.lastFetchedAt ? String(d.lastFetchedAt) : undefined,
      lastSync: d.lastFetchedAt ? String(d.lastFetchedAt) : undefined,
    }));
  });
}

export async function upsertChannelInFirestore(
  channel: TrackedChannel,
  authCtx: FirestoreAuthContext
): Promise<void> {
  await ensureUserProfileDoc(authCtx);
  const cleanId = sanitizeFirestoreId(channel.id);
  const relPath = `users/${authCtx.uid}/channels/${cleanId}`;
  const existing = await firestoreGetDoc(relPath, authCtx);

  if (!existing) {
    const payload: Record<string, unknown> = {
      id: cleanId,
      ownerId: authCtx.uid,
      username: (channel.username.startsWith('@') ? channel.username : `@${channel.username}`).slice(0, 68),
      title: (channel.title || channel.username).slice(0, 200),
      category: ['BOURSE', 'GOLD_CURRENCY', 'POLITICAL_MACRO', 'COMMODITIES'].includes(channel.category)
        ? channel.category
        : 'BOURSE',
      enabled: Boolean(channel.enabled),
      messagesCount: Math.max(0, Math.min(1000000, Math.floor(channel.messagesCount || 0))),
      status: ['idle', 'syncing', 'success', 'error'].includes(channel.status) ? channel.status : 'idle',
      errorMessage: (channel.errorMessage || '').slice(0, 500),
    };
    if (channel.description) payload.description = channel.description.slice(0, 500);
    if (channel.lastFetchedAt || channel.lastSync) {
      payload.lastFetchedAt = String(channel.lastFetchedAt || channel.lastSync).slice(0, 64);
    }

    await firestoreCommitWrite(
      relPath,
      payload,
      {
        mode: 'create',
        includeCreatedAtTransform: true,
        includeUpdatedAtTransform: true,
      },
      authCtx
    );
  } else {
    const updatePayload: Record<string, unknown> = {
      title: (channel.title || channel.username).slice(0, 200),
      messagesCount: Math.max(0, Math.min(1000000, Math.floor(channel.messagesCount || 0))),
      status: ['idle', 'syncing', 'success', 'error'].includes(channel.status) ? channel.status : 'idle',
      errorMessage: (channel.errorMessage || '').slice(0, 500),
      lastFetchedAt: String(channel.lastFetchedAt || channel.lastSync || new Date().toISOString()).slice(0, 64),
    };
    await firestoreCommitWrite(
      relPath,
      updatePayload,
      {
        mode: 'update',
        updateFieldPaths: ['title', 'messagesCount', 'status', 'errorMessage', 'lastFetchedAt'],
        includeUpdatedAtTransform: true,
      },
      authCtx
    );
  }
  invalidateUserCache(authCtx.uid, ['channels', 'statsSummary']);
}

export async function toggleChannelEnabledInFirestore(
  channelId: string,
  enabled: boolean,
  authCtx: FirestoreAuthContext
): Promise<void> {
  const cleanId = sanitizeFirestoreId(channelId);
  const relPath = `users/${authCtx.uid}/channels/${cleanId}`;
  await firestoreCommitWrite(
    relPath,
    { enabled: Boolean(enabled) },
    {
      mode: 'update',
      updateFieldPaths: ['enabled'],
      includeUpdatedAtTransform: true,
    },
    authCtx
  );
  invalidateUserCache(authCtx.uid, ['channels', 'statsSummary']);
}

export async function deleteChannelInFirestore(channelId: string, authCtx: FirestoreAuthContext): Promise<void> {
  const cleanId = sanitizeFirestoreId(channelId);
  await firestoreDeleteDoc(`users/${authCtx.uid}/channels/${cleanId}`, authCtx);
  invalidateUserCache(authCtx.uid, ['channels', 'statsSummary']);
}

// ---------------- MESSAGES REPOSITORY ----------------

function mapDocToTelegramMessage(d: Record<string, any>): TelegramMessage {
  let details: any = {};
  if (typeof d.analysisDetailsJson === 'string' && d.analysisDetailsJson) {
    try {
      details = JSON.parse(d.analysisDetailsJson);
    } catch {}
  }

  const hasAnalysis = Boolean(d.analysisSentiment || d.analysisSummary);
  const analysis = hasAnalysis
    ? {
        sentiment: (d.analysisSentiment || 'NEUTRAL') as any,
        sentimentScore: Number(d.analysisScore ?? 0),
        category: (d.analysisCategory || 'BOURSE') as any,
        summary: String(d.analysisSummary || ''),
        actionableSignal: d.analysisSignal as any,
        riskLevel: (d.analysisRiskLevel || 'MEDIUM') as any,
        industryFocus: d.analysisIndustryFocus ? String(d.analysisIndustryFocus) : undefined,
        analyzedAt: d.analyzedAt ? String(d.analyzedAt) : String(d.fetchedAt),
        tickers: Array.isArray(details.tickers) ? details.tickers : [],
        keyPoints: Array.isArray(details.keyPoints) ? details.keyPoints : [],
        politicalImpact: details.politicalImpact,
        marketClosureNotice: details.marketClosureNotice,
        validityConfidence: Number(details.validityConfidence ?? 80),
      }
    : undefined;

  return {
    id: String(d.id),
    sourceId: String(d.sourceId),
    channelUsername: String(d.channelUsername),
    channelTitle: String(d.channelTitle || d.channelUsername),
    externalMessageId: String(d.externalMessageId),
    text: String(d.text || ''),
    publishedAt: String(d.publishedAt),
    fetchedAt: String(d.fetchedAt),
    postUrl: String(d.postUrl),
    contentHash: String(d.contentHash),
    sourceType: d.sourceType === 'manual' ? 'manual' : 'public_telegram',
    channel: String(d.channelUsername),
    timestamp: String(d.publishedAt),
    url: String(d.postUrl),
    sender: String(d.channelTitle || d.channelUsername),
    mediaType: d.mediaType || 'text',
    views: d.views ? String(d.views) : undefined,
    analysis,
  };
}

export async function listMessagesFromFirestore(authCtx: FirestoreAuthContext): Promise<TelegramMessage[]> {
  return loadCachedUserValue(authCtx.uid, 'messages', async () => {
    await ensureUserProfileDoc(authCtx);
    const docs = await firestoreListUserCollection('messages', authCtx, {
      limit: 250,
      orderByField: 'publishedAt',
      orderDirection: 'DESCENDING',
    });
    const messages = docs.map(mapDocToTelegramMessage);
    messages.sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime());
    return messages;
  });
}

function buildMessageCreatePayload(msg: TelegramMessage, uid: string): {
  relPath: string;
  payload: Record<string, unknown>;
} {
  const cleanId = sanitizeFirestoreId(msg.id);
  const relPath = `users/${uid}/messages/${cleanId}`;
  const cleanSourceId = sanitizeFirestoreId(msg.sourceId || msg.channelUsername.replace(/^@/, '').toLowerCase());

  const payload: Record<string, unknown> = {
    id: cleanId,
    ownerId: uid,
    sourceId: cleanSourceId,
    channelUsername: (msg.channelUsername.startsWith('@') ? msg.channelUsername : `@${msg.channelUsername}`).slice(0, 68),
    channelTitle: (msg.channelTitle || msg.channelUsername).slice(0, 200),
    externalMessageId: sanitizeFirestoreId(String(msg.externalMessageId || '1')).slice(0, 64),
    text: (msg.text || '').slice(0, 25000),
    publishedAt: String(msg.publishedAt).slice(0, 64),
    fetchedAt: String(msg.fetchedAt).slice(0, 64),
    postUrl: String(msg.postUrl).slice(0, 256),
    contentHash: String(msg.contentHash).slice(0, 64),
    sourceType: msg.sourceType === 'manual' ? 'manual' : 'public_telegram',
  };

  if (msg.mediaType && ['text', 'photo', 'document'].includes(msg.mediaType)) {
    payload.mediaType = msg.mediaType;
  }
  if (msg.views) payload.views = String(msg.views).slice(0, 64);

  if (msg.analysis) {
    const validSignals = ['BUY', 'SELL', 'HOLD', 'WATCH', 'ALERT'];
    const validSentiments = ['BULLISH', 'BEARISH', 'NEUTRAL', 'MIXED'];
    const validCategories = ['BOURSE', 'GOLD_CURRENCY', 'POLITICAL_MACRO', 'COMMODITIES'];
    const validRisks = ['LOW', 'MEDIUM', 'HIGH'];
    payload.analysisSentiment = validSentiments.includes(msg.analysis.sentiment)
      ? msg.analysis.sentiment
      : 'NEUTRAL';
    payload.analysisScore = Math.max(-100, Math.min(100, Math.round(msg.analysis.sentimentScore || 0)));
    payload.analysisCategory = validCategories.includes(msg.analysis.category)
      ? msg.analysis.category
      : 'BOURSE';
    payload.analysisSummary = (msg.analysis.summary || '').slice(0, 1500);
    if (msg.analysis.actionableSignal && validSignals.includes(msg.analysis.actionableSignal)) {
      payload.analysisSignal = msg.analysis.actionableSignal;
    }
    payload.analysisRiskLevel = validRisks.includes(msg.analysis.riskLevel)
      ? msg.analysis.riskLevel
      : 'MEDIUM';
    if (msg.analysis.industryFocus) payload.analysisIndustryFocus = msg.analysis.industryFocus.slice(0, 200);
    payload.analyzedAt = String(msg.analysis.analyzedAt || new Date().toISOString()).slice(0, 64);
    payload.analysisDetailsJson = JSON.stringify({
      tickers: msg.analysis.tickers || [],
      keyPoints: msg.analysis.keyPoints || [],
      politicalImpact: msg.analysis.politicalImpact,
      marketClosureNotice: msg.analysis.marketClosureNotice,
      validityConfidence: msg.analysis.validityConfidence ?? 80,
    }).slice(0, 4000);
  }

  return { relPath, payload };
}

export async function createMessageInFirestore(
  msg: TelegramMessage,
  authCtx: FirestoreAuthContext
): Promise<boolean> {
  const { relPath, payload } = buildMessageCreatePayload(msg, authCtx.uid);

  try {
    await firestoreCommitWrite(
      relPath,
      payload,
      {
        mode: 'create',
        includeCreatedAtTransform: true,
        includeUpdatedAtTransform: true,
      },
      authCtx
    );
    invalidateUserCache(authCtx.uid, ['messages', 'statsSummary']);
    return true;
  } catch (err: any) {
    if (err?.httpStatus === 409 || String(err?.message || '').includes('ALREADY_EXISTS')) {
      return false; // Deterministic duplicate skipped atomically
    }
    throw err;
  }
}

export async function createMessagesBatchInFirestore(
  messages: TelegramMessage[],
  authCtx: FirestoreAuthContext
): Promise<{ newCount: number; duplicateCount: number }> {
  if (messages.length === 0) return { newCount: 0, duplicateCount: 0 };
  const items = messages.map((msg) => {
    const { relPath, payload } = buildMessageCreatePayload(msg, authCtx.uid);
    return { relativePath: relPath, data: payload, includeUpdatedAt: true };
  });
  const res = await firestoreBatchCreateDocs(items, authCtx);
  if (res.createdCount > 0) invalidateUserCache(authCtx.uid, ['messages', 'statsSummary']);
  return { newCount: res.createdCount, duplicateCount: res.duplicateCount };
}

export async function updateMessageAnalysisInFirestore(
  messageId: string,
  analysis: NonNullable<TelegramMessage['analysis']>,
  authCtx: FirestoreAuthContext
): Promise<void> {
  const cleanId = sanitizeFirestoreId(messageId);
  const relPath = `users/${authCtx.uid}/messages/${cleanId}`;
  const validSignals = ['BUY', 'SELL', 'HOLD', 'WATCH', 'ALERT'];
  const validSentiments = ['BULLISH', 'BEARISH', 'NEUTRAL', 'MIXED'];
  const validCategories = ['BOURSE', 'GOLD_CURRENCY', 'POLITICAL_MACRO', 'COMMODITIES'];
  const validRisks = ['LOW', 'MEDIUM', 'HIGH'];
  const updatePayload: Record<string, unknown> = {
    analysisSentiment: validSentiments.includes(analysis.sentiment) ? analysis.sentiment : 'NEUTRAL',
    analysisScore: Math.max(-100, Math.min(100, Math.round(analysis.sentimentScore || 0))),
    analysisCategory: validCategories.includes(analysis.category) ? analysis.category : 'BOURSE',
    analysisSummary: (analysis.summary || '').slice(0, 1500),
    analysisSignal:
      analysis.actionableSignal && validSignals.includes(analysis.actionableSignal)
        ? analysis.actionableSignal
        : 'WATCH',
    analysisRiskLevel: validRisks.includes(analysis.riskLevel) ? analysis.riskLevel : 'MEDIUM',
    analysisIndustryFocus: (analysis.industryFocus || '').slice(0, 200),
    analyzedAt: String(analysis.analyzedAt || new Date().toISOString()).slice(0, 64),
    analysisDetailsJson: JSON.stringify({
      tickers: analysis.tickers || [],
      keyPoints: analysis.keyPoints || [],
      politicalImpact: analysis.politicalImpact,
      marketClosureNotice: analysis.marketClosureNotice,
      validityConfidence: analysis.validityConfidence ?? 80,
    }).slice(0, 4000),
  };

  await firestoreCommitWrite(
    relPath,
    updatePayload,
    {
      mode: 'update',
      updateFieldPaths: [
        'analysisSentiment',
        'analysisScore',
        'analysisCategory',
        'analysisSummary',
        'analysisSignal',
        'analysisRiskLevel',
        'analysisIndustryFocus',
        'analyzedAt',
        'analysisDetailsJson',
      ],
      includeUpdatedAtTransform: true,
    },
    authCtx
  );
  invalidateUserCache(authCtx.uid, ['messages']);
}

export async function deleteMessageInFirestore(messageId: string, authCtx: FirestoreAuthContext): Promise<void> {
  const cleanId = sanitizeFirestoreId(messageId);
  await firestoreDeleteDoc(`users/${authCtx.uid}/messages/${cleanId}`, authCtx);
  invalidateUserCache(authCtx.uid, ['messages', 'statsSummary']);
}

// ---------------- REPORTS & SIGNALS REPOSITORY ----------------

function mapDocToDailyReport(
  d: Record<string, any>,
  signalsByReport?: Map<string, SignalInsightWithEvidence[]>
): DailyReport {
  let extra: any = {};
  if (typeof d.payloadJson === 'string' && d.payloadJson) {
    try {
      extra = JSON.parse(d.payloadJson);
    } catch {}
  }

  const repSignals =
    Array.isArray(extra.signalsAndInsights) && extra.signalsAndInsights.length > 0
      ? extra.signalsAndInsights
      : signalsByReport?.get(String(d.id)) || [];

  return {
    id: String(d.id),
    date: String(d.date),
    period: extra.period || 'DAILY',
    timeRange: (d.timeRange || '24H') as any,
    title: String(d.title),
    totalMessagesAnalyzed: Number(d.totalMessagesAnalyzed || 0),
    totalVideosAnalyzed: Number(d.totalVideosAnalyzed || 0),
    totalWebArticlesAnalyzed: Number(d.totalWebArticlesAnalyzed || 0),
    inputSignature: String(d.inputSignature || ''),
    cached: Boolean(extra.cached),
    stagedSummarizationUsed: Boolean(extra.stagedSummarizationUsed),
    bourseMarketStatus: extra.bourseMarketStatus || {
      isOpen: true,
      isWeekendHoliday: false,
      dayOfWeek: '',
      statusLabel: 'وضعیت بازار',
      tradingContext: '',
    },
    leadingIndustry: extra.leadingIndustry || {
      name: String(d.leadingIndustryName || 'عمومی'),
      reason: String(d.leadingIndustryReason || ''),
      sentiment: 'NEUTRAL',
      inflowStatus: '',
      keyTickers: [],
      saturdayOutlook: '',
    },
    bourseSentiment: {
      sentiment: (d.bourseSentiment || 'NEUTRAL') as any,
      score: Number(d.bourseScore ?? 0),
    },
    goldSentiment: {
      sentiment: (d.goldSentiment || 'NEUTRAL') as any,
      score: Number(d.goldScore ?? 0),
    },
    warRiskIndex: extra.warRiskIndex || {
      level: (d.warRiskLevel || 'MODERATE') as any,
      score: Number(d.warRiskScore ?? 40),
      statusText: String(d.warRiskStatusText || ''),
      impactOnBourse: '',
      impactOnGold: '',
    },
    executiveSummary: String(d.executiveSummary || ''),
    marketBreakdown: {
      bourseSummary: String(d.bourseSummary || ''),
      goldCurrencySummary: String(d.goldCurrencySummary || ''),
      politicalEconomySummary: String(d.politicalEconomySummary || ''),
    },
    signalsAndInsights: repSignals,
    hotTickers: Array.isArray(extra.hotTickers) ? extra.hotTickers : [],
    signalsSummary: extra.signalsSummary || {
      bourseBullishCount: 0,
      bourseBearishCount: 0,
      goldBullishCount: 0,
      goldBearishCount: 0,
    },
    geopoliticalRisks: Array.isArray(extra.geopoliticalRisks) ? extra.geopoliticalRisks : [],
    topOpportunities: Array.isArray(extra.topOpportunities) ? extra.topOpportunities : [],
    tomorrowWatchlist: Array.isArray(extra.tomorrowWatchlist) ? extra.tomorrowWatchlist : [],
    actionableStrategy: String(d.actionableStrategy || ''),
    youtubeSourcesAnalyzed: Array.isArray(extra.youtubeSourcesAnalyzed) ? extra.youtubeSourcesAnalyzed : [],
    webSourcesAnalyzed: Array.isArray(extra.webSourcesAnalyzed) ? extra.webSourcesAnalyzed : [],
    channelStances: Array.isArray(extra.channelStances) ? extra.channelStances : undefined,
    marketComparison:
      extra.marketComparison && typeof extra.marketComparison === 'object'
        ? extra.marketComparison
        : undefined,
    generatedAt: String(d.generatedAt || new Date().toISOString()),
  };
}

export async function listReportsFromFirestore(authCtx: FirestoreAuthContext): Promise<DailyReport[]> {
  return loadCachedUserValue(authCtx.uid, 'reports', async () => {
    await ensureUserProfileDoc(authCtx);
    const [reportDocs, signalDocs] = await Promise.all([
      firestoreListUserCollection('reports', authCtx, {
        limit: 25,
        orderByField: 'generatedAt',
        orderDirection: 'DESCENDING',
      }),
      firestoreListUserCollection('signals', authCtx, {
        limit: 120,
        orderByField: 'createdAt',
        orderDirection: 'DESCENDING',
      }),
    ]);

    const signalsByReport = new Map<string, SignalInsightWithEvidence[]>();
    for (const s of signalDocs) {
      const rId = String(s.reportId || '');
      if (!rId) continue;
      const list = signalsByReport.get(rId) || [];
      list.push({
        id: String(s.id),
        insight: String(s.insight || ''),
        category: (s.category || 'BOURSE') as any,
        signalType: (s.signalType || 'WATCH') as any,
        independentSourcesCount: Number(s.independentSourcesCount || 1),
        evidence: [
          {
            messageDocId: String(s.primaryMessageDocId),
            externalMessageId: String(s.primaryExternalMessageId),
            channelUsername: String(s.primaryChannelUsername),
            channelTitle: String(s.primaryChannelTitle),
            postUrl: String(s.primaryPostUrl),
            publishedAt: String(s.primaryPublishedAt),
            excerpt: String(s.primaryExcerpt || ''),
          },
        ],
      });
      signalsByReport.set(rId, list);
    }

    const reports = reportDocs.map((d) => mapDocToDailyReport(d, signalsByReport));
    reports.sort((a, b) => new Date(b.generatedAt).getTime() - new Date(a.generatedAt).getTime());
    return reports;
  });
}

export async function getUserStatsSummaryFromFirestore(authCtx: FirestoreAuthContext): Promise<{
  totalChannels: number;
  totalMessages: number;
  totalReports: number;
  latestReport: DailyReport | null;
}> {
  return loadCachedUserValue(authCtx.uid, 'statsSummary', async () => {
    await ensureUserProfileDoc(authCtx);

    const cachedReports = getCachedUserValue<DailyReport[]>(authCtx.uid, 'reports');
    const [totalChannels, totalMessages, totalReports, latestReportDocs] = await Promise.all([
      firestoreCountUserCollection('channels', authCtx),
      firestoreCountUserCollection('messages', authCtx),
      firestoreCountUserCollection('reports', authCtx),
      cachedReports
        ? Promise.resolve([])
        : firestoreListUserCollection('reports', authCtx, {
            limit: 3,
            orderByField: 'generatedAt',
            orderDirection: 'DESCENDING',
          }),
    ]);

    let latestReport: DailyReport | null = null;
    if (cachedReports) {
      latestReport = cachedReports[0] || null;
    } else if (latestReportDocs.length > 0) {
      const mapped = latestReportDocs.map((d) => mapDocToDailyReport(d));
      mapped.sort((a, b) => new Date(b.generatedAt).getTime() - new Date(a.generatedAt).getTime());
      latestReport = mapped[0] || null;
    }

    return {
      totalChannels,
      totalMessages,
      totalReports,
      latestReport,
    };
  });
}

function serializeReportPayloadJson(report: DailyReport, safeWarRiskLevel: string): string {
  const safeWarRisk = {
    level: safeWarRiskLevel,
    score: Number(report.warRiskIndex?.score ?? 40),
    statusText: String(report.warRiskIndex?.statusText || ''),
    impactOnBourse: String(report.warRiskIndex?.impactOnBourse || ''),
    impactOnGold: String(report.warRiskIndex?.impactOnGold || ''),
  };

  const fullPayload = {
    period: report.period,
    stagedSummarizationUsed: Boolean(report.stagedSummarizationUsed),
    bourseMarketStatus: report.bourseMarketStatus,
    leadingIndustry: report.leadingIndustry,
    warRiskIndex: safeWarRisk,
    signalsAndInsights: Array.isArray(report.signalsAndInsights) ? report.signalsAndInsights : [],
    hotTickers: Array.isArray(report.hotTickers) ? report.hotTickers : [],
    signalsSummary: report.signalsSummary,
    geopoliticalRisks: Array.isArray(report.geopoliticalRisks) ? report.geopoliticalRisks : [],
    topOpportunities: Array.isArray(report.topOpportunities) ? report.topOpportunities : [],
    tomorrowWatchlist: Array.isArray(report.tomorrowWatchlist) ? report.tomorrowWatchlist : [],
    youtubeSourcesAnalyzed: Array.isArray(report.youtubeSourcesAnalyzed)
      ? report.youtubeSourcesAnalyzed
      : [],
    webSourcesAnalyzed: Array.isArray(report.webSourcesAnalyzed) ? report.webSourcesAnalyzed : [],
    channelStances: Array.isArray(report.channelStances) ? report.channelStances : undefined,
    marketComparison: report.marketComparison || undefined,
  };

  let serialized = JSON.stringify(fullPayload);
  if (serialized.length <= 59000) {
    return serialized;
  }

  const trimmedSignals = fullPayload.signalsAndInsights.slice(0, 12).map((sig) => ({
    ...sig,
    evidence: Array.isArray(sig.evidence)
      ? sig.evidence.slice(0, 3).map((ev) => ({ ...ev, excerpt: '' }))
      : [],
  }));
  const trimmedHotTickers = fullPayload.hotTickers.slice(0, 12).map((ht) => ({
    ...ht,
    sources: Array.isArray(ht.sources)
      ? ht.sources.slice(0, 2).map((s) => ({ ...s, excerpt: '' }))
      : [],
  }));

  serialized = JSON.stringify({
    ...fullPayload,
    signalsAndInsights: trimmedSignals,
    hotTickers: trimmedHotTickers,
    youtubeSourcesAnalyzed: fullPayload.youtubeSourcesAnalyzed.slice(0, 10),
    webSourcesAnalyzed: fullPayload.webSourcesAnalyzed.slice(0, 10),
    marketComparison: fullPayload.marketComparison
      ? {
          ...fullPayload.marketComparison,
          tickerComparisons: Array.isArray(fullPayload.marketComparison.tickerComparisons)
            ? fullPayload.marketComparison.tickerComparisons.slice(0, 12)
            : [],
        }
      : undefined,
  });

  if (serialized.length <= 59500) {
    return serialized;
  }

  return JSON.stringify({
    period: fullPayload.period,
    stagedSummarizationUsed: fullPayload.stagedSummarizationUsed,
    bourseMarketStatus: fullPayload.bourseMarketStatus,
    leadingIndustry: fullPayload.leadingIndustry,
    warRiskIndex: fullPayload.warRiskIndex,
    signalsAndInsights: trimmedSignals.slice(0, 6),
    hotTickers: trimmedHotTickers.slice(0, 8),
    signalsSummary: fullPayload.signalsSummary,
    geopoliticalRisks: fullPayload.geopoliticalRisks.slice(0, 5),
    topOpportunities: fullPayload.topOpportunities.slice(0, 5),
    tomorrowWatchlist: fullPayload.tomorrowWatchlist.slice(0, 5),
    channelStances: fullPayload.channelStances,
    marketComparison: fullPayload.marketComparison
      ? {
          ...fullPayload.marketComparison,
          tickerComparisons: Array.isArray(fullPayload.marketComparison.tickerComparisons)
            ? fullPayload.marketComparison.tickerComparisons.slice(0, 8)
            : [],
        }
      : undefined,
  });
}

export async function updateReportMarketComparisonInFirestore(
  report: DailyReport,
  authCtx: FirestoreAuthContext
): Promise<void> {
  await ensureUserProfileDoc(authCtx);
  const cleanReportId = sanitizeFirestoreId(report.id);
  const relPath = `users/${authCtx.uid}/reports/${cleanReportId}`;
  const validWarRiskLevels = ['LOW', 'MODERATE', 'HIGH', 'CRITICAL'];
  const safeWarRiskLevel = validWarRiskLevels.includes(report.warRiskIndex?.level)
    ? report.warRiskIndex.level
    : 'MODERATE';

  const payloadJson = serializeReportPayloadJson(report, safeWarRiskLevel);

  await firestoreCommitWrite(
    relPath,
    {
      payloadJson,
    },
    {
      mode: 'update',
      updateFieldPaths: ['payloadJson'],
    },
    authCtx
  );
  invalidateUserCache(authCtx.uid, ['reports', 'statsSummary']);
}

export async function saveReportWithOutboxAndSignalsToFirestore(
  report: DailyReport,
  outboxPayloadJson: string,
  maxRetries: number,
  authCtx: FirestoreAuthContext
): Promise<{ reportId: string; outboxId: string }> {
  await ensureUserProfileDoc(authCtx);
  const cleanReportId = sanitizeFirestoreId(report.id);
  const outboxId = sanitizeFirestoreId(`outbox_${cleanReportId}`);
  const relPath = `users/${authCtx.uid}/reports/${cleanReportId}`;
  const outboxRelPath = `users/${authCtx.uid}/sql_outbox/${outboxId}`;

  const validReportSentiments = ['STRONG_BULLISH', 'BULLISH', 'NEUTRAL', 'BEARISH', 'STRONG_BEARISH'];
  const validWarRiskLevels = ['LOW', 'MODERATE', 'HIGH', 'CRITICAL'];
  const validSignalCategories = ['BOURSE', 'GOLD_CURRENCY', 'POLITICAL_MACRO', 'COMMODITIES'];
  const validSignalTypes = ['BULLISH', 'BEARISH', 'NEUTRAL', 'WATCH'];

  const safeBourseSentiment = validReportSentiments.includes(report.bourseSentiment?.sentiment)
    ? report.bourseSentiment.sentiment
    : 'NEUTRAL';
  const safeGoldSentiment = validReportSentiments.includes(report.goldSentiment?.sentiment)
    ? report.goldSentiment.sentiment
    : 'NEUTRAL';
  const safeWarRiskLevel = validWarRiskLevels.includes(report.warRiskIndex?.level)
    ? report.warRiskIndex.level
    : 'MODERATE';

  const payloadJson = serializeReportPayloadJson(report, safeWarRiskLevel);

  const reportDocData: Record<string, unknown> = {
    id: cleanReportId,
    ownerId: authCtx.uid,
    date: String(report.date).slice(0, 32),
    timeRange: report.timeRange,
    title: (report.title || 'گزارش بازار').slice(0, 300),
    totalMessagesAnalyzed: Math.max(0, Math.min(10000, Math.floor(report.totalMessagesAnalyzed || 0))),
    totalVideosAnalyzed: Math.max(0, Math.min(1000, Math.floor(report.totalVideosAnalyzed || 0))),
    totalWebArticlesAnalyzed: Math.max(0, Math.min(1000, Math.floor(report.totalWebArticlesAnalyzed || 0))),
    executiveSummary: (report.executiveSummary || '-').slice(0, 10000),
    actionableStrategy: (report.actionableStrategy || '-').slice(0, 5000),
    bourseSentiment: safeBourseSentiment,
    bourseScore: Math.max(-100, Math.min(100, Math.round(report.bourseSentiment.score || 0))),
    goldSentiment: safeGoldSentiment,
    goldScore: Math.max(-100, Math.min(100, Math.round(report.goldSentiment.score || 0))),
    warRiskLevel: safeWarRiskLevel,
    warRiskScore: Math.max(0, Math.min(100, Math.round(report.warRiskIndex.score || 0))),
    warRiskStatusText: (report.warRiskIndex.statusText || '').slice(0, 1000),
    leadingIndustryName: (report.leadingIndustry.name || '').slice(0, 200),
    leadingIndustryReason: (report.leadingIndustry.reason || '').slice(0, 1500),
    bourseSummary: (report.marketBreakdown.bourseSummary || '').slice(0, 4000),
    goldCurrencySummary: (report.marketBreakdown.goldCurrencySummary || '').slice(0, 4000),
    politicalEconomySummary: (report.marketBreakdown.politicalEconomySummary || '').slice(0, 4000),
    payloadJson,
    inputSignature: String(report.inputSignature || '').slice(0, 64),
    generatedAt: String(report.generatedAt).slice(0, 64),
  };

  const outboxDocData: Record<string, unknown> = {
    id: outboxId,
    ownerId: authCtx.uid,
    reportId: cleanReportId,
    status: 'PENDING',
    retryCount: 0,
    maxRetries: Math.max(1, Math.min(20, Math.floor(maxRetries))),
    nextRetryAtMs: 0,
    leaseUntilMs: 0,
    payloadJson: outboxPayloadJson.slice(0, 59_500),
  };

  // Atomic Firestore Write Batch: report doc AND outbox doc committed together (no read dependency).
  if (authCtx.mode === 'admin_adc') {
    const batch = getAdminDb().batch();
    batch.create(getAdminDb().doc(relPath), {
      ...reportDocData,
      createdAt: FieldValue.serverTimestamp(),
    });
    batch.create(getAdminDb().doc(outboxRelPath), {
      ...outboxDocData,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    await batch.commit();
  } else {
    const writes = [
      {
        update: {
          name: getDocFullName(relPath),
          fields: toFirestoreFields(reportDocData),
        },
        currentDocument: { exists: false },
        updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
      },
      {
        update: {
          name: getDocFullName(outboxRelPath),
          fields: toFirestoreFields(outboxDocData),
        },
        currentDocument: { exists: false },
        updateTransforms: [
          { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
          { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
        ],
      },
    ];

    const url = `${getFirestoreBaseUrl()}/documents:commit`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${authCtx.idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ writes }),
      signal: AbortSignal.timeout(15000),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const err: any = new Error(`Atomic report+outbox batch failed (${res.status}): ${errText.slice(0, 300)}`);
      err.httpStatus = res.status;
      throw err;
    }
  }

  // Batch persist every verified MarketSignal strictly linked to its real TelegramMessage document
  const signalItems: Array<{ relativePath: string; data: Record<string, unknown> }> = [];
  for (let idx = 0; idx < report.signalsAndInsights.length; idx++) {
    const sig = report.signalsAndInsights[idx];
    const primary = sig.evidence[0];
    if (!primary || primary.sourceKind === 'web' || !primary.messageDocId || !primary.externalMessageId) continue;

    const sigId = sanitizeFirestoreId(`sig_${cleanReportId}_${idx}`);
    signalItems.push({
      relativePath: `users/${authCtx.uid}/signals/${sigId}`,
      data: {
        id: sigId,
        ownerId: authCtx.uid,
        reportId: cleanReportId,
        timeRange: report.timeRange,
        insight: sig.insight.slice(0, 2000),
        category: validSignalCategories.includes(sig.category) ? sig.category : 'BOURSE',
        signalType: validSignalTypes.includes(sig.signalType) ? sig.signalType : 'WATCH',
        independentSourcesCount: Math.max(1, Math.min(100, Math.floor(sig.independentSourcesCount || 1))),
        primaryMessageDocId: sanitizeFirestoreId(primary.messageDocId),
        primaryChannelUsername: (primary.channelUsername.startsWith('@')
          ? primary.channelUsername
          : `@${primary.channelUsername}`
        ).slice(0, 68),
        primaryChannelTitle: (primary.channelTitle || primary.channelUsername).slice(0, 200),
        primaryExternalMessageId: sanitizeFirestoreId(primary.externalMessageId).slice(0, 64),
        primaryPostUrl: primary.postUrl.slice(0, 256),
        primaryPublishedAt: primary.publishedAt.slice(0, 64),
        primaryExcerpt: (primary.excerpt || sig.insight).slice(0, 500),
      },
    });
  }

  if (signalItems.length > 0) {
    try {
      await firestoreBatchCreateDocs(signalItems, authCtx);
    } catch (sigErr) {
      console.error('Signal persist warning:', sigErr instanceof Error ? sigErr.message : String(sigErr));
    }
  }
  invalidateUserCache(authCtx.uid, ['reports', 'statsSummary']);
  return { reportId: cleanReportId, outboxId };
}

export async function saveReportAndSignalsToFirestore(
  report: DailyReport,
  authCtx: FirestoreAuthContext
): Promise<void> {
  const minimalOutbox = JSON.stringify({
    userId: authCtx.uid,
    userEmail: authCtx.mode === 'user_token' ? authCtx.email : undefined,
    reportId: sanitizeFirestoreId(report.id),
    periodLabel: report.date || '',
    reportTimestampIso: report.generatedAt || new Date().toISOString(),
    bourseScore: Number(report.bourseSentiment?.score ?? 0),
    goldFxScore: Number(report.goldSentiment?.score ?? 0),
    macroRiskScore: Number(report.warRiskIndex?.score ?? 0),
    isBourseClosed: Boolean(report.bourseMarketStatus?.isWeekendHoliday),
    bourseSessionStatus: report.bourseMarketStatus?.isWeekendHoliday ? 'CLOSED' : 'OPEN',
    bourseDataAtIso: null,
    bourseFreshness: 'UNAVAILABLE',
    goldFxDataAtIso: null,
    goldFxFreshness: 'UNAVAILABLE',
    tedpixChangePct: null,
    equalWeightChangePct: null,
    usdFreeChangePct: null,
    gold18kChangePct: null,
    actualSource: 'consensus_fallback',
    dataOrigin: 'AUTOMATIC',
    algorithmVersion: 'phase1_v1',
    leadingSector: report.leadingIndustry?.name || null,
    memorySummary: String(report.executiveSummary || report.title || '').slice(0, 600),
    channelStances: Array.isArray(report.channelStances) ? report.channelStances : [],
  });
  await saveReportWithOutboxAndSignalsToFirestore(report, minimalOutbox, 5, authCtx);
}

// ---------------- YOUTUBE CHANNELS & VIDEOS REPOSITORY ----------------

export async function listYTChannelsFromFirestore(authCtx: FirestoreAuthContext): Promise<YouTubeChannel[]> {
  return loadCachedUserValue(authCtx.uid, 'yt_channels', async () => {
    await ensureUserProfileDoc(authCtx);
    const docs = await firestoreListUserCollection('yt_channels', authCtx, 100);
    return docs.map((d) => ({
      id: String(d.id),
      handle: String(d.handle),
      channelId: d.channelId ? String(d.channelId) : undefined,
      title: String(d.title || d.handle),
      url: String(d.url),
      enabled: Boolean(d.enabled),
      videosCount: Number(d.videosCount || 0),
      status: (d.status || 'idle') as YouTubeChannel['status'],
      errorMessage: d.errorMessage ? String(d.errorMessage) : undefined,
      lastSync: d.lastSync ? String(d.lastSync) : undefined,
    }));
  });
}

export async function upsertYTChannelInFirestore(
  ch: YouTubeChannel,
  authCtx: FirestoreAuthContext
): Promise<void> {
  await ensureUserProfileDoc(authCtx);
  const cleanId = sanitizeFirestoreId(ch.id);
  const relPath = `users/${authCtx.uid}/yt_channels/${cleanId}`;
  const existing = await firestoreGetDoc(relPath, authCtx);

  if (!existing) {
    const payload: Record<string, unknown> = {
      id: cleanId,
      ownerId: authCtx.uid,
      handle: (ch.handle.startsWith('@') ? ch.handle : `@${ch.handle}`).slice(0, 80),
      title: (ch.title || ch.handle).slice(0, 200),
      url: String(ch.url).slice(0, 256),
      enabled: Boolean(ch.enabled),
      videosCount: Math.max(0, Math.min(100000, Math.floor(ch.videosCount || 0))),
      status: ['idle', 'syncing', 'success', 'error'].includes(ch.status) ? ch.status : 'idle',
      errorMessage: (ch.errorMessage || '').slice(0, 500),
    };
    if (ch.channelId) payload.channelId = ch.channelId.slice(0, 64);
    if (ch.lastSync) payload.lastSync = ch.lastSync.slice(0, 64);

    await firestoreCommitWrite(
      relPath,
      payload,
      {
        mode: 'create',
        includeCreatedAtTransform: true,
        includeUpdatedAtTransform: true,
      },
      authCtx
    );
  } else {
    const updatePayload: Record<string, unknown> = {
      channelId: (ch.channelId || existing.channelId || '').slice(0, 64),
      title: (ch.title || ch.handle).slice(0, 200),
      videosCount: Math.max(0, Math.min(100000, Math.floor(ch.videosCount || 0))),
      status: ['idle', 'syncing', 'success', 'error'].includes(ch.status) ? ch.status : 'idle',
      errorMessage: (ch.errorMessage || '').slice(0, 500),
      lastSync: String(ch.lastSync || new Date().toISOString()).slice(0, 64),
      enabled: Boolean(ch.enabled),
    };
    await firestoreCommitWrite(
      relPath,
      updatePayload,
      {
        mode: 'update',
        updateFieldPaths: ['channelId', 'title', 'videosCount', 'status', 'errorMessage', 'lastSync', 'enabled'],
        includeUpdatedAtTransform: true,
      },
      authCtx
    );
  }
  invalidateUserCache(authCtx.uid, ['yt_channels']);
}

export async function deleteYTChannelInFirestore(channelId: string, authCtx: FirestoreAuthContext): Promise<void> {
  const cleanId = sanitizeFirestoreId(channelId);
  await firestoreDeleteDoc(`users/${authCtx.uid}/yt_channels/${cleanId}`, authCtx);
  invalidateUserCache(authCtx.uid, ['yt_channels']);
}

function mapDocToYouTubeVideo(d: Record<string, any>): YouTubeVideo {
  let details: any = {};
  if (typeof d.analysisDetailsJson === 'string' && d.analysisDetailsJson) {
    try {
      details = JSON.parse(d.analysisDetailsJson);
    } catch {}
  }

  const hasAnalysis = Boolean(d.analysisSummary || d.bourseSentiment);
  const analysis: YouTubeVideoAnalysis | undefined = hasAnalysis
    ? {
        bourseSentiment: (d.bourseSentiment || 'NEUTRAL') as any,
        bourseScore: Number(d.bourseScore ?? 0),
        goldSentiment: (d.goldSentiment || 'NEUTRAL') as any,
        goldScore: Number(d.goldScore ?? 0),
        warRiskLevel: (d.warRiskLevel || 'MODERATE') as any,
        warRiskSummary: String(details.warRiskSummary || ''),
        summary: String(d.analysisSummary || ''),
        keyForecasts: Array.isArray(details.keyForecasts) ? details.keyForecasts : [],
        mentionedTickers: Array.isArray(details.mentionedTickers) ? details.mentionedTickers : [],
        focusedIndustry: details.focusedIndustry,
        analyzedAt: String(details.analyzedAt || d.updatedAt || new Date().toISOString()),
      }
    : undefined;

  const publishedIso =
    typeof d.publishedIso === 'string' && d.publishedIso
      ? d.publishedIso
      : typeof d.createdAt === 'string' && d.createdAt
        ? d.createdAt
        : undefined;
  const refMs = publishedIso ? Date.parse(publishedIso) : NaN;
  const computedDaysAgo = Number.isFinite(refMs)
    ? Math.max(0, Math.floor((Date.now() - refMs) / (24 * 60 * 60 * 1000)))
    : Number(d.daysAgo ?? 0);

  const relevanceVal =
    d.marketRelevance === 'relevant' || d.marketRelevance === 'irrelevant' || d.marketRelevance === 'pending'
      ? (d.marketRelevance as YouTubeMarketRelevance)
      : undefined;

  return {
    id: String(d.id),
    sourceChannelId: d.sourceChannelId ? String(d.sourceChannelId) : undefined,
    channelHandle: String(d.channelHandle),
    channelTitle: String(d.channelTitle),
    title: String(d.title),
    url: String(d.url),
    publishedAt: String(d.publishedAt),
    publishedIso,
    daysAgo: computedDaysAgo,
    thumbnailUrl: d.thumbnailUrl ? String(d.thumbnailUrl) : `https://i.ytimg.com/vi/${d.id}/hqdefault.jpg`,
    hasTranscript: Boolean(d.hasTranscript),
    transcriptStatus:
      d.transcriptStatus === 'verified_transcript' ? 'verified_transcript' : 'transcript_unavailable',
    transcriptText: d.transcriptText ? String(d.transcriptText) : undefined,
    marketRelevance: relevanceVal,
    relevanceReason: d.relevanceReason ? String(d.relevanceReason) : undefined,
    analysisSource: d.analysisSource as any,
    analysis,
  };
}

export async function listYTVideosFromFirestore(authCtx: FirestoreAuthContext): Promise<YouTubeVideo[]> {
  return loadCachedUserValue(authCtx.uid, 'yt_videos', async () => {
    await ensureUserProfileDoc(authCtx);
    const docs = await firestoreListUserCollection('yt_videos', authCtx, {
      limit: 120,
      orderByField: 'createdAt',
      orderDirection: 'DESCENDING',
    });
    const videos = docs.map(mapDocToYouTubeVideo);
    videos.sort((a, b) => (a.daysAgo ?? 0) - (b.daysAgo ?? 0));
    return videos;
  });
}

export async function createYTVideoInFirestore(
  video: YouTubeVideo,
  sourceChannelId: string,
  authCtx: FirestoreAuthContext
): Promise<boolean> {
  const cleanId = sanitizeFirestoreId(video.id);
  const cleanSourceChId = sanitizeFirestoreId(sourceChannelId);
  const relPath = `users/${authCtx.uid}/yt_videos/${cleanId}`;

  const hasVerifiedTranscript =
    video.transcriptStatus === 'verified_transcript' &&
    video.hasTranscript === true &&
    typeof video.transcriptText === 'string' &&
    video.transcriptText.trim().length >= 40;

  const estimatedPublishedIso =
    video.publishedIso ||
    (Number.isFinite(Date.parse(String(video.publishedAt || '')))
      ? new Date(Date.parse(String(video.publishedAt))).toISOString()
      : new Date(Date.now() - Math.max(0, Math.floor(video.daysAgo ?? 0)) * 24 * 60 * 60 * 1000).toISOString());

  const payload: Record<string, unknown> = {
    id: cleanId,
    ownerId: authCtx.uid,
    sourceChannelId: cleanSourceChId,
    channelHandle: (video.channelHandle.startsWith('@') ? video.channelHandle : `@${video.channelHandle}`).slice(0, 80),
    channelTitle: (video.channelTitle || video.channelHandle).slice(0, 200),
    title: (video.title || 'ویدیوی یوتیوب').slice(0, 300),
    url: String(video.url).slice(0, 256),
    publishedAt: String(video.publishedAt || 'اخیر').slice(0, 64),
    publishedIso: estimatedPublishedIso.slice(0, 64),
    daysAgo: Math.max(0, Math.min(3650, Math.floor(video.daysAgo ?? 0))),
    hasTranscript: hasVerifiedTranscript,
    transcriptStatus: hasVerifiedTranscript ? 'verified_transcript' : 'transcript_unavailable',
  };

  if (video.thumbnailUrl) payload.thumbnailUrl = video.thumbnailUrl.slice(0, 256);
  if (video.marketRelevance && ['relevant', 'irrelevant', 'pending'].includes(video.marketRelevance)) {
    payload.marketRelevance = video.marketRelevance;
  }
  if (video.relevanceReason && video.relevanceReason.trim().length > 0) {
    payload.relevanceReason = video.relevanceReason.trim().slice(0, 500);
  }
  if (hasVerifiedTranscript && video.transcriptText) {
    payload.transcriptText = video.transcriptText.slice(0, 120000);
  }

  // Only persist analysis if transcript is verified OR analysis came from direct Gemini video URL
  if (video.analysis && (hasVerifiedTranscript || video.analysisSource === 'gemini_video_url')) {
    payload.bourseSentiment = video.analysis.bourseSentiment;
    payload.bourseScore = Math.max(-100, Math.min(100, Math.round(video.analysis.bourseScore || 0)));
    payload.goldSentiment = video.analysis.goldSentiment;
    payload.goldScore = Math.max(-100, Math.min(100, Math.round(video.analysis.goldScore || 0)));
    payload.warRiskLevel = video.analysis.warRiskLevel;
    payload.analysisSummary = (video.analysis.summary || '').slice(0, 2000);
    payload.analysisSource = video.analysisSource || (hasVerifiedTranscript ? 'captions' : 'gemini_video_url');
    payload.analysisDetailsJson = JSON.stringify({
      warRiskSummary: video.analysis.warRiskSummary || '',
      keyForecasts: video.analysis.keyForecasts || [],
      mentionedTickers: video.analysis.mentionedTickers || [],
      focusedIndustry: video.analysis.focusedIndustry,
      analyzedAt: video.analysis.analyzedAt,
    }).slice(0, 4000);
  }

  try {
    await firestoreCommitWrite(
      relPath,
      payload,
      {
        mode: 'create',
        includeCreatedAtTransform: true,
        includeUpdatedAtTransform: true,
      },
      authCtx
    );
    invalidateUserCache(authCtx.uid, ['yt_videos']);
    return true;
  } catch (err: any) {
    if (err?.httpStatus === 409 || String(err?.message || '').includes('ALREADY_EXISTS')) {
      return false;
    }
    throw err;
  }
}

export async function updateYTVideoAnalysisInFirestore(
  videoId: string,
  analysis: YouTubeVideoAnalysis,
  analysisSource: 'captions' | 'gemini_video_url' | 'manual',
  authCtx: FirestoreAuthContext,
  relevance?: { marketRelevance: YouTubeMarketRelevance; relevanceReason?: string }
): Promise<void> {
  const cleanId = sanitizeFirestoreId(videoId);
  const relPath = `users/${authCtx.uid}/yt_videos/${cleanId}`;

  const data: Record<string, unknown> = {
    bourseSentiment: analysis.bourseSentiment,
    bourseScore: Math.max(-100, Math.min(100, Math.round(analysis.bourseScore || 0))),
    goldSentiment: analysis.goldSentiment,
    goldScore: Math.max(-100, Math.min(100, Math.round(analysis.goldScore || 0))),
    warRiskLevel: analysis.warRiskLevel,
    analysisSummary: (analysis.summary || '').slice(0, 2000),
    analysisSource,
    analysisDetailsJson: JSON.stringify({
      warRiskSummary: analysis.warRiskSummary || '',
      keyForecasts: analysis.keyForecasts || [],
      mentionedTickers: analysis.mentionedTickers || [],
      focusedIndustry: analysis.focusedIndustry,
      analyzedAt: analysis.analyzedAt,
    }).slice(0, 4000),
  };

  const updateFieldPaths = [
    'bourseSentiment',
    'bourseScore',
    'goldSentiment',
    'goldScore',
    'warRiskLevel',
    'analysisSummary',
    'analysisSource',
    'analysisDetailsJson',
  ];

  if (relevance?.marketRelevance) {
    data.marketRelevance = relevance.marketRelevance;
    updateFieldPaths.push('marketRelevance');
  }
  if (relevance?.relevanceReason && relevance.relevanceReason.trim().length > 0) {
    data.relevanceReason = relevance.relevanceReason.trim().slice(0, 500);
    updateFieldPaths.push('relevanceReason');
  }

  await firestoreCommitWrite(
    relPath,
    data,
    {
      mode: 'update',
      updateFieldPaths,
      includeUpdatedAtTransform: true,
    },
    authCtx
  );
  invalidateUserCache(authCtx.uid, ['yt_videos']);
}

export async function upgradeYTVideoTranscriptInFirestore(
  videoId: string,
  transcriptText: string,
  authCtx: FirestoreAuthContext,
  relevance?: { marketRelevance?: YouTubeMarketRelevance; relevanceReason?: string }
): Promise<void> {
  const cleanTranscript = String(transcriptText || '').trim().slice(0, 120000);
  if (cleanTranscript.length < 40) {
    throw new Error('متن زیرنویس برای ثبت رسمی باید حداقل ۴۰ کاراکتر باشد.');
  }
  const cleanId = sanitizeFirestoreId(videoId);
  const relPath = `users/${authCtx.uid}/yt_videos/${cleanId}`;

  const data: Record<string, unknown> = {
    hasTranscript: true,
    transcriptStatus: 'verified_transcript',
    transcriptText: cleanTranscript,
  };
  const updateFieldPaths = ['hasTranscript', 'transcriptStatus', 'transcriptText'];

  if (relevance?.marketRelevance) {
    data.marketRelevance = relevance.marketRelevance;
    updateFieldPaths.push('marketRelevance');
  }
  if (relevance?.relevanceReason && relevance.relevanceReason.trim().length > 0) {
    data.relevanceReason = relevance.relevanceReason.trim().slice(0, 500);
    updateFieldPaths.push('relevanceReason');
  }

  await firestoreCommitWrite(
    relPath,
    data,
    {
      mode: 'update',
      updateFieldPaths,
      includeUpdatedAtTransform: true,
    },
    authCtx
  );
  invalidateUserCache(authCtx.uid, ['yt_videos']);
}

export async function updateYTVideoRelevanceInFirestore(
  videoId: string,
  marketRelevance: YouTubeMarketRelevance,
  relevanceReason: string,
  authCtx: FirestoreAuthContext
): Promise<void> {
  const cleanId = sanitizeFirestoreId(videoId);
  const relPath = `users/${authCtx.uid}/yt_videos/${cleanId}`;

  const data: Record<string, unknown> = {
    marketRelevance,
    relevanceReason: (relevanceReason || '').trim().slice(0, 500) || 'بررسی موضوعی انجام شد.',
  };

  await firestoreCommitWrite(
    relPath,
    data,
    {
      mode: 'update',
      updateFieldPaths: ['marketRelevance', 'relevanceReason'],
      includeUpdatedAtTransform: true,
    },
    authCtx
  );
  invalidateUserCache(authCtx.uid, ['yt_videos']);
}

// ---------------- SCHEDULER JOB STATE & ATOMIC DISTRIBUTED LOCK ----------------

const JOB_DOC_ID = 'scheduled_12h';

export async function getSchedulerJobState(authCtx: FirestoreAuthContext): Promise<SchedulerJobState> {
  return loadCachedUserValue(authCtx.uid, 'jobState', async () => {
    await ensureUserProfileDoc(authCtx);
    const relPath = `users/${authCtx.uid}/jobs/${JOB_DOC_ID}`;
    const doc = await firestoreGetDoc(relPath, authCtx);
    if (!doc) {
      return {
        id: JOB_DOC_ID,
        jobType: 'SCHEDULED_12H',
        status: 'idle',
        lockedUntilMs: 0,
        newMessagesCount: 0,
        duplicateMessagesCount: 0,
      };
    }
    return {
      id: String(doc.id || JOB_DOC_ID),
      jobType: 'SCHEDULED_12H',
      status: (doc.status || 'idle') as SchedulerJobState['status'],
      lockOwner: doc.lockOwner ? String(doc.lockOwner) : undefined,
      lockedUntilMs: Number(doc.lockedUntilMs || 0),
      lastRunId: doc.lastRunId ? String(doc.lastRunId) : undefined,
      lastStartedAt: doc.lastStartedAt ? String(doc.lastStartedAt) : undefined,
      lastFinishedAt: doc.lastFinishedAt ? String(doc.lastFinishedAt) : undefined,
      newMessagesCount: Number(doc.newMessagesCount || 0),
      duplicateMessagesCount: Number(doc.duplicateMessagesCount || 0),
      lastReportId: doc.lastReportId ? String(doc.lastReportId) : undefined,
      lastError: doc.lastError ? String(doc.lastError) : undefined,
    };
  });
}

export async function acquireSchedulerLock(
  runId: string,
  leaseMs: number,
  authCtx: FirestoreAuthContext
): Promise<{ acquired: boolean; reason?: string; state: SchedulerJobState }> {
  await ensureUserProfileDoc(authCtx);
  const relPath = `users/${authCtx.uid}/jobs/${JOB_DOC_ID}`;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const lockedUntilMs = nowMs + leaseMs;

  if (authCtx.mode === 'admin_adc') {
    const db = getAdminDb();
    const ref = db.doc(relPath);
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const data = snap.exists ? normalizeAdminData(snap.data() || {}) : null;
      if (data && data.status === 'running' && Number(data.lockedUntilMs || 0) > nowMs) {
        return {
          acquired: false,
          reason: 'یک اجرای همزمان از جاب ۱۲ ساعته در حال اجراست.',
          state: {
            id: JOB_DOC_ID,
            jobType: 'SCHEDULED_12H',
            status: 'running',
            lockOwner: String(data.lockOwner || ''),
            lockedUntilMs: Number(data.lockedUntilMs || 0),
            lastRunId: data.lastRunId,
            lastStartedAt: data.lastStartedAt,
            lastFinishedAt: data.lastFinishedAt,
            newMessagesCount: Number(data.newMessagesCount || 0),
            duplicateMessagesCount: Number(data.duplicateMessagesCount || 0),
            lastReportId: data.lastReportId,
            lastError: data.lastError,
          },
        };
      }

      if (!snap.exists) {
        tx.create(ref, {
          id: JOB_DOC_ID,
          ownerId: authCtx.uid,
          jobType: 'SCHEDULED_12H',
          status: 'running',
          lockOwner: runId,
          lockedUntilMs,
          lastRunId: runId,
          lastStartedAt: nowIso,
          newMessagesCount: 0,
          duplicateMessagesCount: 0,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });
      } else {
        tx.update(ref, {
          status: 'running',
          lockOwner: runId,
          lockedUntilMs,
          lastRunId: runId,
          lastStartedAt: nowIso,
          lastError: '',
          updatedAt: FieldValue.serverTimestamp(),
        });
      }

      return {
        acquired: true,
        state: {
          id: JOB_DOC_ID,
          jobType: 'SCHEDULED_12H',
          status: 'running',
          lockOwner: runId,
          lockedUntilMs,
          lastRunId: runId,
          lastStartedAt: nowIso,
          newMessagesCount: 0,
          duplicateMessagesCount: 0,
        },
      };
    });
  }

  // Optimistic concurrency via Firestore REST updateTime precondition
  const existing = await firestoreGetDoc(relPath, authCtx);
  if (existing && existing.status === 'running' && Number(existing.lockedUntilMs || 0) > nowMs) {
    return {
      acquired: false,
      reason: 'یک اجرای همزمان از جاب ۱۲ ساعته در حال اجراست.',
      state: {
        id: JOB_DOC_ID,
        jobType: 'SCHEDULED_12H',
        status: 'running',
        lockOwner: String(existing.lockOwner || ''),
        lockedUntilMs: Number(existing.lockedUntilMs || 0),
        lastRunId: existing.lastRunId,
        lastStartedAt: existing.lastStartedAt,
        lastFinishedAt: existing.lastFinishedAt,
        newMessagesCount: Number(existing.newMessagesCount || 0),
        duplicateMessagesCount: Number(existing.duplicateMessagesCount || 0),
        lastReportId: existing.lastReportId,
        lastError: existing.lastError,
      },
    };
  }

  try {
    if (!existing) {
      await firestoreCommitWrite(
        relPath,
        {
          id: JOB_DOC_ID,
          ownerId: authCtx.uid,
          jobType: 'SCHEDULED_12H',
          status: 'running',
          lockOwner: runId,
          lockedUntilMs,
          lastRunId: runId,
          lastStartedAt: nowIso,
          newMessagesCount: 0,
          duplicateMessagesCount: 0,
        },
        {
          mode: 'create',
          includeCreatedAtTransform: true,
          includeUpdatedAtTransform: true,
        },
        authCtx
      );
    } else {
      await firestoreCommitWrite(
        relPath,
        {
          status: 'running',
          lockOwner: runId,
          lockedUntilMs,
          lastRunId: runId,
          lastStartedAt: nowIso,
          lastError: '',
        },
        {
          mode: 'update',
          updateFieldPaths: ['status', 'lockOwner', 'lockedUntilMs', 'lastRunId', 'lastStartedAt', 'lastError'],
          includeUpdatedAtTransform: true,
          preconditionUpdateTime: existing.__updateTime,
        },
        authCtx
      );
    }
  } catch (err: any) {
    if (err?.httpStatus === 409 || err?.httpStatus === 412 || String(err?.message || '').includes('FAILED_PRECONDITION')) {
      const current = await getSchedulerJobState(authCtx);
      return {
        acquired: false,
        reason: 'قفل اجرای همزمان توسط درخواست دیگری گرفته شد.',
        state: current,
      };
    }
    throw err;
  }

  return {
    acquired: true,
    state: {
      id: JOB_DOC_ID,
      jobType: 'SCHEDULED_12H',
      status: 'running',
      lockOwner: runId,
      lockedUntilMs,
      lastRunId: runId,
      lastStartedAt: nowIso,
      newMessagesCount: 0,
      duplicateMessagesCount: 0,
    },
  };
}

export async function releaseSchedulerLock(
  runId: string,
  outcome: {
    status: 'completed' | 'failed';
    newMessagesCount: number;
    duplicateMessagesCount: number;
    lastReportId?: string;
    lastError?: string;
  },
  authCtx: FirestoreAuthContext
): Promise<void> {
  const relPath = `users/${authCtx.uid}/jobs/${JOB_DOC_ID}`;
  const finishedAt = new Date().toISOString();
  const basePayload: Record<string, unknown> = {
    status: outcome.status,
    lockOwner: runId,
    lockedUntilMs: 0,
    lastFinishedAt: finishedAt,
    newMessagesCount: Math.max(0, Math.floor(outcome.newMessagesCount)),
    duplicateMessagesCount: Math.max(0, Math.floor(outcome.duplicateMessagesCount)),
    lastError: (outcome.lastError || '').slice(0, 500),
  };
  if (outcome.lastReportId !== undefined) {
    basePayload.lastReportId = outcome.lastReportId.slice(0, 128);
  }

  if (authCtx.mode === 'admin_adc') {
    const ref = getAdminDb().doc(relPath);
    await getAdminDb().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return;
      const currentOwner = String(snap.data()?.lockOwner || '');
      if (currentOwner !== runId) {
        console.warn(`[SchedulerLock] Skipping release: lockOwner mismatch (${currentOwner} !== ${runId})`);
        return;
      }
      tx.update(ref, {
        ...basePayload,
        updatedAt: FieldValue.serverTimestamp(),
      });
    });
    return;
  }

  const existing = await firestoreGetDoc(relPath, authCtx);
  if (!existing) return;
  if (String(existing.lockOwner || '') !== runId) {
    console.warn(`[SchedulerLock] Skipping release: lockOwner mismatch (${existing.lockOwner} !== ${runId})`);
    return;
  }

  const updateFieldPaths = [
    'status',
    'lockOwner',
    'lockedUntilMs',
    'lastFinishedAt',
    'newMessagesCount',
    'duplicateMessagesCount',
    ...(outcome.lastReportId !== undefined ? ['lastReportId'] : []),
    'lastError',
  ];

  try {
    await firestoreCommitWrite(
      relPath,
      basePayload,
      {
        mode: 'update',
        updateFieldPaths,
        includeUpdatedAtTransform: true,
        preconditionUpdateTime: existing.__updateTime,
      },
      authCtx
    );
    invalidateUserCache(authCtx.uid, ['jobState']);
  } catch (err: any) {
    if (err?.httpStatus === 412 || String(err?.message || '').includes('FAILED_PRECONDITION')) {
      console.warn('[SchedulerLock] Concurrent update detected during release; preserving newer lock owner.');
      return;
    }
    throw err;
  }
}

// ---------------- ANALYTICAL WEBSITES & WEB ARTICLES REPOSITORY ----------------

export async function listWebSourcesFromFirestore(authCtx: FirestoreAuthContext): Promise<WebSource[]> {
  return loadCachedUserValue(authCtx.uid, 'web_sources', async () => {
    await ensureUserProfileDoc(authCtx);
    const docs = await firestoreListUserCollection('web_sources', authCtx, 100);
    return docs.map((d) => ({
      id: String(d.id),
      url: String(d.url),
      domain: String(d.domain),
      title: String(d.title || d.domain),
      category: (d.category || 'BOURSE') as MarketCategory,
      feedUrl: d.feedUrl ? String(d.feedUrl) : undefined,
      wpCategoryId: d.wpCategoryId ? String(d.wpCategoryId) : undefined,
      extractorType: (d.extractorType || 'html_auto') as WebSource['extractorType'],
      enabled: Boolean(d.enabled),
      articlesCount: Number(d.articlesCount || 0),
      status: (d.status || 'idle') as WebSource['status'],
      errorMessage: d.errorMessage ? String(d.errorMessage) : undefined,
      lastSync: d.lastSync ? String(d.lastSync) : undefined,
    }));
  });
}

export async function upsertWebSourceInFirestore(
  src: WebSource,
  authCtx: FirestoreAuthContext
): Promise<void> {
  await ensureUserProfileDoc(authCtx);
  const cleanId = sanitizeFirestoreId(src.id);
  const relPath = `users/${authCtx.uid}/web_sources/${cleanId}`;
  const existing = await firestoreGetDoc(relPath, authCtx);

  const safeCategory: MarketCategory = ['BOURSE', 'GOLD_CURRENCY', 'POLITICAL_MACRO', 'COMMODITIES'].includes(
    src.category
  )
    ? src.category
    : 'BOURSE';
  const safeExtractor = ['rss', 'wp_json', 'html_auto'].includes(src.extractorType)
    ? src.extractorType
    : 'html_auto';
  const safeStatus = ['idle', 'syncing', 'success', 'error'].includes(src.status) ? src.status : 'idle';

  if (!existing) {
    const payload: Record<string, unknown> = {
      id: cleanId,
      ownerId: authCtx.uid,
      url: String(src.url).slice(0, 512),
      domain: String(src.domain).slice(0, 128),
      title: (src.title || src.domain).slice(0, 200),
      category: safeCategory,
      extractorType: safeExtractor,
      enabled: Boolean(src.enabled),
      articlesCount: Math.max(0, Math.min(100000, Math.floor(src.articlesCount || 0))),
      status: safeStatus,
      errorMessage: (src.errorMessage || '').slice(0, 500),
    };
    if (src.feedUrl) payload.feedUrl = src.feedUrl.slice(0, 512);
    if (src.wpCategoryId) payload.wpCategoryId = src.wpCategoryId.slice(0, 64);
    if (src.lastSync) payload.lastSync = src.lastSync.slice(0, 64);

    await firestoreCommitWrite(
      relPath,
      payload,
      {
        mode: 'create',
        includeCreatedAtTransform: true,
        includeUpdatedAtTransform: true,
      },
      authCtx
    );
  } else {
    const updatePayload: Record<string, unknown> = {
      title: (src.title || existing.title || src.domain).slice(0, 200),
      feedUrl: (src.feedUrl || existing.feedUrl || '').slice(0, 512),
      wpCategoryId: (src.wpCategoryId || existing.wpCategoryId || '').slice(0, 64),
      extractorType: safeExtractor,
      articlesCount: Math.max(0, Math.min(100000, Math.floor(src.articlesCount || 0))),
      status: safeStatus,
      errorMessage: (src.errorMessage || '').slice(0, 500),
      lastSync: String(src.lastSync || existing.lastSync || new Date().toISOString()).slice(0, 64),
    };

    await firestoreCommitWrite(
      relPath,
      updatePayload,
      {
        mode: 'update',
        updateFieldPaths: [
          'title',
          'feedUrl',
          'wpCategoryId',
          'extractorType',
          'articlesCount',
          'status',
          'errorMessage',
          'lastSync',
        ],
        includeUpdatedAtTransform: true,
      },
      authCtx
    );
  }
  invalidateUserCache(authCtx.uid, ['web_sources']);
}

export async function toggleWebSourceInFirestore(
  sourceId: string,
  enabled: boolean,
  authCtx: FirestoreAuthContext
): Promise<void> {
  const cleanId = sanitizeFirestoreId(sourceId);
  const relPath = `users/${authCtx.uid}/web_sources/${cleanId}`;
  await firestoreCommitWrite(
    relPath,
    { enabled: Boolean(enabled) },
    {
      mode: 'update',
      updateFieldPaths: ['enabled'],
      includeUpdatedAtTransform: true,
    },
    authCtx
  );
  invalidateUserCache(authCtx.uid, ['web_sources']);
}

export async function deleteWebSourceInFirestore(
  sourceId: string,
  authCtx: FirestoreAuthContext
): Promise<void> {
  const cleanId = sanitizeFirestoreId(sourceId);
  await firestoreDeleteDoc(`users/${authCtx.uid}/web_sources/${cleanId}`, authCtx);
  invalidateUserCache(authCtx.uid, ['web_sources']);
}

function mapDocToWebArticle(d: Record<string, any>): WebArticle {
  let details: any = {};
  if (typeof d.analysisDetailsJson === 'string' && d.analysisDetailsJson) {
    try {
      details = JSON.parse(d.analysisDetailsJson);
    } catch {}
  }

  const hasAnalysis = Boolean(d.analysisSummary || d.bourseSentiment);
  const analysis: WebArticleAnalysis | undefined = hasAnalysis
    ? {
        bourseSentiment: (d.bourseSentiment || 'NEUTRAL') as any,
        bourseScore: Number(d.bourseScore ?? 0),
        goldSentiment: (d.goldSentiment || 'NEUTRAL') as any,
        goldScore: Number(d.goldScore ?? 0),
        warRiskLevel: (d.warRiskLevel || 'MODERATE') as any,
        warRiskSummary: String(details.warRiskSummary || ''),
        summary: String(d.analysisSummary || ''),
        keyForecasts: Array.isArray(details.keyForecasts) ? details.keyForecasts : [],
        mentionedTickers: Array.isArray(details.mentionedTickers) ? details.mentionedTickers : [],
        focusedIndustry: details.focusedIndustry ? String(details.focusedIndustry) : undefined,
        analyzedAt: String(details.analyzedAt || d.updatedAt || new Date().toISOString()),
      }
    : undefined;

  const publishedAt = String(d.publishedAt || new Date().toISOString());
  const pubMs = Date.parse(publishedAt);
  const computedDaysAgo = Number.isFinite(pubMs)
    ? Math.max(0, Math.floor((Date.now() - pubMs) / (24 * 60 * 60 * 1000)))
    : Number(d.daysAgo ?? 0);

  return {
    id: String(d.id),
    sourceId: String(d.sourceId),
    sourceDomain: String(d.sourceDomain),
    sourceTitle: String(d.sourceTitle),
    title: String(d.title),
    url: String(d.url),
    publishedAt,
    daysAgo: computedDaysAgo,
    fetchedAt: String(d.fetchedAt || publishedAt),
    contentText: String(d.contentText || ''),
    contentHash: String(d.contentHash || ''),
    extractionMethod: (d.extractionMethod || 'html') as WebArticle['extractionMethod'],
    analysis,
  };
}

export async function listWebArticlesFromFirestore(authCtx: FirestoreAuthContext): Promise<WebArticle[]> {
  return loadCachedUserValue(authCtx.uid, 'web_articles', async () => {
    await ensureUserProfileDoc(authCtx);
    const docs = await firestoreListUserCollection('web_articles', authCtx, {
      limit: 120,
      orderByField: 'publishedAt',
      orderDirection: 'DESCENDING',
    });
    const articles = docs.map(mapDocToWebArticle);
    articles.sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime());
    return articles;
  });
}

export async function createWebArticleInFirestore(
  article: WebArticle,
  authCtx: FirestoreAuthContext
): Promise<boolean> {
  const cleanId = sanitizeFirestoreId(article.id);
  const cleanSourceId = sanitizeFirestoreId(article.sourceId);
  const relPath = `users/${authCtx.uid}/web_articles/${cleanId}`;

  const cleanContent = String(article.contentText || '').trim();
  if (cleanContent.length < 40) return false;

  const validMethods = ['rss', 'wp_json', 'html', 'manual_url'];
  const safeMethod = validMethods.includes(article.extractionMethod) ? article.extractionMethod : 'html';

  const payload: Record<string, unknown> = {
    id: cleanId,
    ownerId: authCtx.uid,
    sourceId: cleanSourceId,
    sourceDomain: String(article.sourceDomain || 'web').slice(0, 128),
    sourceTitle: String(article.sourceTitle || article.sourceDomain || 'سایت تحلیلی').slice(0, 200),
    title: String(article.title || 'مقاله تحلیلی').slice(0, 350),
    url: String(article.url).slice(0, 512),
    publishedAt: String(article.publishedAt || new Date().toISOString()).slice(0, 64),
    daysAgo: Math.max(0, Math.min(3650, Math.floor(article.daysAgo ?? 0))),
    fetchedAt: String(article.fetchedAt || new Date().toISOString()).slice(0, 64),
    contentText: cleanContent.slice(0, 20000),
    contentHash: String(article.contentHash).slice(0, 128),
    extractionMethod: safeMethod,
  };

  if (article.analysis) {
    payload.bourseSentiment = article.analysis.bourseSentiment;
    payload.bourseScore = Math.max(-100, Math.min(100, Math.round(article.analysis.bourseScore || 0)));
    payload.goldSentiment = article.analysis.goldSentiment;
    payload.goldScore = Math.max(-100, Math.min(100, Math.round(article.analysis.goldScore || 0)));
    payload.warRiskLevel = article.analysis.warRiskLevel;
    payload.analysisSummary = (article.analysis.summary || '').slice(0, 2500);
    payload.analysisDetailsJson = JSON.stringify({
      warRiskSummary: article.analysis.warRiskSummary || '',
      keyForecasts: article.analysis.keyForecasts || [],
      mentionedTickers: article.analysis.mentionedTickers || [],
      focusedIndustry: article.analysis.focusedIndustry,
      analyzedAt: article.analysis.analyzedAt,
    }).slice(0, 4500);
  }

  try {
    await firestoreCommitWrite(
      relPath,
      payload,
      {
        mode: 'create',
        includeCreatedAtTransform: true,
        includeUpdatedAtTransform: true,
      },
      authCtx
    );
    invalidateUserCache(authCtx.uid, ['web_articles']);
    return true;
  } catch (err: any) {
    if (err?.httpStatus === 409 || String(err?.message || '').includes('ALREADY_EXISTS')) {
      return false;
    }
    throw err;
  }
}

export async function updateWebArticleAnalysisInFirestore(
  articleId: string,
  analysis: WebArticleAnalysis,
  authCtx: FirestoreAuthContext
): Promise<void> {
  const cleanId = sanitizeFirestoreId(articleId);
  const relPath = `users/${authCtx.uid}/web_articles/${cleanId}`;

  await firestoreCommitWrite(
    relPath,
    {
      bourseSentiment: analysis.bourseSentiment,
      bourseScore: Math.max(-100, Math.min(100, Math.round(analysis.bourseScore || 0))),
      goldSentiment: analysis.goldSentiment,
      goldScore: Math.max(-100, Math.min(100, Math.round(analysis.goldScore || 0))),
      warRiskLevel: analysis.warRiskLevel,
      analysisSummary: (analysis.summary || '').slice(0, 2500),
      analysisDetailsJson: JSON.stringify({
        warRiskSummary: analysis.warRiskSummary || '',
        keyForecasts: analysis.keyForecasts || [],
        mentionedTickers: analysis.mentionedTickers || [],
        focusedIndustry: analysis.focusedIndustry,
        analyzedAt: analysis.analyzedAt,
      }).slice(0, 4500),
    },
    {
      mode: 'update',
      updateFieldPaths: [
        'bourseSentiment',
        'bourseScore',
        'goldSentiment',
        'goldScore',
        'warRiskLevel',
        'analysisSummary',
        'analysisDetailsJson',
      ],
      includeUpdatedAtTransform: true,
    },
    authCtx
  );
  invalidateUserCache(authCtx.uid, ['web_articles']);
}

// ---------------- SQL OUTBOX REPOSITORY (Transaction Lease / Retry / Dead Letter) ----------------

export interface FirestoreOutboxDoc {
  id: string;
  ownerId: string;
  reportId: string;
  status: 'PENDING' | 'PROCESSING' | 'SYNCED' | 'DEAD_LETTER';
  retryCount: number;
  maxRetries: number;
  nextRetryAtMs: number;
  leaseOwner?: string;
  leaseUntilMs: number;
  lastErrorCategory?: 'DB_ERROR' | 'MARKET_FEED_ERROR' | 'SCORING_ERROR';
  lastErrorMessage?: string;
  payloadJson: string;
  syncedAt?: string;
}

export async function listPendingOutboxItemsFromFirestore(
  authCtx: FirestoreAuthContext,
  limit = 20
): Promise<FirestoreOutboxDoc[]> {
  await ensureUserProfileDoc(authCtx);
  const docs = await firestoreListUserCollection('sql_outbox', authCtx, limit);
  const out: FirestoreOutboxDoc[] = [];
  for (const d of docs) {
    const status = String(d.status || 'PENDING');
    if (status === 'SYNCED' || status === 'DEAD_LETTER') continue;
    out.push({
      id: String(d.id),
      ownerId: String(d.ownerId),
      reportId: String(d.reportId),
      status: status === 'PROCESSING' ? 'PROCESSING' : 'PENDING',
      retryCount: Number(d.retryCount || 0),
      maxRetries: Number(d.maxRetries || 5),
      nextRetryAtMs: Number(d.nextRetryAtMs || 0),
      leaseOwner: d.leaseOwner ? String(d.leaseOwner) : undefined,
      leaseUntilMs: Number(d.leaseUntilMs || 0),
      lastErrorCategory: d.lastErrorCategory as FirestoreOutboxDoc['lastErrorCategory'],
      lastErrorMessage: d.lastErrorMessage ? String(d.lastErrorMessage) : undefined,
      payloadJson: String(d.payloadJson || '{}'),
      syncedAt: d.syncedAt ? String(d.syncedAt) : undefined,
    });
  }
  return out;
}

export async function claimOutboxLeaseInFirestore(
  outboxId: string,
  workerId: string,
  leaseMs: number,
  nowMs: number,
  authCtx: FirestoreAuthContext
): Promise<boolean> {
  const cleanId = sanitizeFirestoreId(outboxId);
  const relPath = `users/${authCtx.uid}/sql_outbox/${cleanId}`;
  const leaseUntilMs = nowMs + leaseMs;

  if (authCtx.mode === 'admin_adc') {
    const db = getAdminDb();
    const ref = db.doc(relPath);
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return false;
      const data = normalizeAdminData(snap.data() || {});
      if (data.status === 'SYNCED' || data.status === 'DEAD_LETTER') return false;
      if (data.status === 'PROCESSING' && Number(data.leaseUntilMs || 0) > nowMs) {
        return false;
      }
      if (data.status === 'PENDING' && Number(data.nextRetryAtMs || 0) > nowMs) {
        return false;
      }
      tx.update(ref, {
        status: 'PROCESSING',
        leaseOwner: workerId.slice(0, 128),
        leaseUntilMs,
        updatedAt: FieldValue.serverTimestamp(),
      });
      return true;
    });
  }

  // REST optimistic transaction using updateTime precondition
  const existing = await firestoreGetDoc(relPath, authCtx);
  if (!existing) return false;
  if (existing.status === 'SYNCED' || existing.status === 'DEAD_LETTER') return false;
  if (existing.status === 'PROCESSING' && Number(existing.leaseUntilMs || 0) > nowMs) {
    return false;
  }
  if (existing.status === 'PENDING' && Number(existing.nextRetryAtMs || 0) > nowMs) {
    return false;
  }
  try {
    await firestoreCommitWrite(
      relPath,
      {
        status: 'PROCESSING',
        leaseOwner: workerId.slice(0, 128),
        leaseUntilMs,
      },
      {
        mode: 'update',
        updateFieldPaths: ['status', 'leaseOwner', 'leaseUntilMs'],
        includeUpdatedAtTransform: true,
        preconditionUpdateTime: existing.__updateTime,
      },
      authCtx
    );
    return true;
  } catch (err: any) {
    if (err?.httpStatus === 412 || err?.httpStatus === 409) {
      return false; // Another concurrent worker won the lease
    }
    throw err;
  }
}

export async function markOutboxSyncedInFirestore(
  outboxId: string,
  workerId: string,
  syncedAtIso: string,
  authCtx: FirestoreAuthContext
): Promise<void> {
  const cleanId = sanitizeFirestoreId(outboxId);
  const relPath = `users/${authCtx.uid}/sql_outbox/${cleanId}`;
  await firestoreCommitWrite(
    relPath,
    {
      status: 'SYNCED',
      leaseOwner: workerId.slice(0, 128),
      leaseUntilMs: 0,
      syncedAt: syncedAtIso.slice(0, 64),
      lastErrorMessage: '',
    },
    {
      mode: 'update',
      updateFieldPaths: ['status', 'leaseOwner', 'leaseUntilMs', 'syncedAt', 'lastErrorMessage'],
      includeUpdatedAtTransform: true,
    },
    authCtx
  );
}

export async function markOutboxFailedInFirestore(
  params: {
    outboxId: string;
    workerId: string;
    nextStatus: 'PENDING' | 'DEAD_LETTER';
    retryCount: number;
    nextRetryAtMs: number;
    errorCategory: 'DB_ERROR' | 'MARKET_FEED_ERROR' | 'SCORING_ERROR';
    errorMessage: string;
  },
  authCtx: FirestoreAuthContext
): Promise<void> {
  const cleanId = sanitizeFirestoreId(params.outboxId);
  const relPath = `users/${authCtx.uid}/sql_outbox/${cleanId}`;
  await firestoreCommitWrite(
    relPath,
    {
      status: params.nextStatus,
      retryCount: Math.max(0, Math.min(100, Math.floor(params.retryCount))),
      nextRetryAtMs: Math.max(0, Math.floor(params.nextRetryAtMs)),
      leaseOwner: params.workerId.slice(0, 128),
      leaseUntilMs: 0,
      lastErrorCategory: params.errorCategory,
      lastErrorMessage: params.errorMessage.slice(0, 500),
    },
    {
      mode: 'update',
      updateFieldPaths: [
        'status',
        'retryCount',
        'nextRetryAtMs',
        'leaseOwner',
        'leaseUntilMs',
        'lastErrorCategory',
        'lastErrorMessage',
      ],
      includeUpdatedAtTransform: true,
    },
    authCtx
  );
}

// ---------------- CODAL WATCHLIST & OFFICIAL LETTERS REPOSITORY ----------------

function mapDocToCodalWatchSymbol(d: Record<string, any>): CodalWatchSymbolItem {
  const validSources = ['manual', 'auto_channel', 'paper_portfolio'];
  const validStatuses = ['idle', 'success', 'unavailable', 'error'];
  return {
    id: String(d.id),
    symbol: String(d.symbol || ''),
    ...(typeof d.companyName === 'string' && d.companyName ? { companyName: d.companyName } : {}),
    source: (validSources.includes(d.source) ? d.source : 'manual') as CodalWatchSymbolItem['source'],
    enabled: Boolean(d.enabled),
    ...(typeof d.lastSyncedAt === 'string' && d.lastSyncedAt ? { lastSyncedAt: d.lastSyncedAt } : {}),
    lastSyncStatus: (validStatuses.includes(d.lastSyncStatus)
      ? d.lastSyncStatus
      : 'idle') as CodalWatchSymbolItem['lastSyncStatus'],
    ...(typeof d.lastError === 'string' && d.lastError ? { lastError: d.lastError } : {}),
    lettersCount: Math.max(0, Math.floor(Number(d.lettersCount || 0))),
    ...(typeof d.createdAt === 'string' ? { createdAt: d.createdAt } : {}),
    ...(typeof d.updatedAt === 'string' ? { updatedAt: d.updatedAt } : {}),
  };
}

export async function listCodalWatchlistFromFirestore(
  authCtx: FirestoreAuthContext
): Promise<CodalWatchSymbolItem[]> {
  await ensureUserProfileDoc(authCtx);
  const docs = await firestoreListUserCollection('codal_watchlist', authCtx, { limit: 100 });
  const items = docs.map(mapDocToCodalWatchSymbol);
  items.sort((a, b) => a.symbol.localeCompare(b.symbol, 'fa'));
  return items;
}

export async function upsertCodalWatchSymbolInFirestore(
  item: CodalWatchSymbolItem,
  authCtx: FirestoreAuthContext
): Promise<void> {
  await ensureUserProfileDoc(authCtx);
  const cleanId = sanitizeFirestoreId(item.id);
  const relPath = `users/${authCtx.uid}/codal_watchlist/${cleanId}`;
  const existing = await firestoreGetDoc(relPath, authCtx);

  const validSources = ['manual', 'auto_channel', 'paper_portfolio'];
  const validStatuses = ['idle', 'success', 'unavailable', 'error'];
  const safeSource = validSources.includes(item.source) ? item.source : 'manual';
  const safeStatus = validStatuses.includes(item.lastSyncStatus) ? item.lastSyncStatus : 'idle';
  const safeLettersCount = Math.max(0, Math.min(100000, Math.floor(item.lettersCount || 0)));

  if (!existing) {
    const payload: Record<string, unknown> = {
      id: cleanId,
      ownerId: authCtx.uid,
      symbol: String(item.symbol || '').slice(0, 40),
      source: safeSource,
      enabled: Boolean(item.enabled),
      lastSyncStatus: safeStatus,
      lettersCount: safeLettersCount,
    };
    if (item.companyName) payload.companyName = item.companyName.slice(0, 200);
    if (item.lastSyncedAt) payload.lastSyncedAt = item.lastSyncedAt.slice(0, 64);
    if (item.lastError) payload.lastError = item.lastError.slice(0, 400);

    await firestoreCommitWrite(
      relPath,
      payload,
      {
        mode: 'create',
        includeCreatedAtTransform: true,
        includeUpdatedAtTransform: true,
      },
      authCtx
    );
  } else {
    const updatePayload: Record<string, unknown> = {
      companyName: String(item.companyName ?? existing.companyName ?? '').slice(0, 200),
      enabled: Boolean(item.enabled),
      lastSyncedAt: String(item.lastSyncedAt ?? existing.lastSyncedAt ?? '').slice(0, 64),
      lastSyncStatus: safeStatus,
      lastError: String(item.lastError ?? '').slice(0, 400),
      lettersCount: safeLettersCount,
    };

    await firestoreCommitWrite(
      relPath,
      updatePayload,
      {
        mode: 'update',
        updateFieldPaths: [
          'companyName',
          'enabled',
          'lastSyncedAt',
          'lastSyncStatus',
          'lastError',
          'lettersCount',
        ],
        includeUpdatedAtTransform: true,
      },
      authCtx
    );
  }
  invalidateUserCache(authCtx.uid, ['codal_watchlist']);
}

export async function deleteCodalWatchSymbolInFirestore(
  symbolId: string,
  authCtx: FirestoreAuthContext
): Promise<void> {
  const cleanId = sanitizeFirestoreId(symbolId);
  await firestoreDeleteDoc(`users/${authCtx.uid}/codal_watchlist/${cleanId}`, authCtx);
  invalidateUserCache(authCtx.uid, ['codal_watchlist']);
}

function mapDocToCodalLetter(d: Record<string, any>): CodalLetterItem {
  const validCategories: CodalCategory[] = [
    'material_disclosure',
    'monthly_activity',
    'financial_statement',
    'assembly_capital',
  ];
  const validFreshness: CodalFreshness[] = ['ACTIVE', 'STALE', 'UNAVAILABLE'];
  const category: CodalCategory = validCategories.includes(d.category)
    ? d.category
    : 'material_disclosure';
  const freshness: CodalFreshness = validFreshness.includes(d.freshness)
    ? d.freshness
    : 'ACTIVE';
  const disclosureGroup =
    d.disclosureGroup === 'A' || d.disclosureGroup === 'B' ? d.disclosureGroup : undefined;

  return {
    id: String(d.id),
    tracingNo: Math.max(1, Math.floor(Number(d.tracingNo || 1))),
    symbol: String(d.symbol || ''),
    ...(typeof d.companyName === 'string' && d.companyName ? { companyName: d.companyName } : {}),
    title: String(d.title || ''),
    ...(typeof d.letterCode === 'string' && d.letterCode ? { letterCode: d.letterCode } : {}),
    category,
    ...(disclosureGroup ? { disclosureGroup } : {}),
    ...(typeof d.publishedAtJalali === 'string' && d.publishedAtJalali
      ? { publishedAtJalali: d.publishedAtJalali }
      : {}),
    ...(typeof d.publishedAtIso === 'string' && d.publishedAtIso
      ? { publishedAtIso: d.publishedAtIso }
      : {}),
    isAudited: Boolean(d.isAudited),
    hasPdf: Boolean(d.hasPdf),
    hasExcel: Boolean(d.hasExcel),
    codalUrl: String(d.codalUrl || ''),
    ...(typeof d.pdfUrl === 'string' && d.pdfUrl ? { pdfUrl: d.pdfUrl } : {}),
    ...(typeof d.excelUrl === 'string' && d.excelUrl ? { excelUrl: d.excelUrl } : {}),
    dataOrigin: d.dataOrigin === 'MANUAL_CALIBRATION' ? 'MANUAL_CALIBRATION' : 'AUTOMATIC',
    freshness,
    fetchedAt: String(d.fetchedAt || new Date().toISOString()),
    ...(typeof d.aiSummary === 'string' && d.aiSummary ? { aiSummary: d.aiSummary } : {}),
    metrics: null,
  };
}

export async function listCodalLettersFromFirestore(
  authCtx: FirestoreAuthContext,
  limitCount = 250
): Promise<CodalLetterItem[]> {
  await ensureUserProfileDoc(authCtx);
  const docs = await firestoreListUserCollection('codal_letters', authCtx, {
    limit: Math.max(1, Math.min(400, limitCount)),
  });
  const letters = docs.map(mapDocToCodalLetter);
  letters.sort((a, b) => {
    const ta = a.publishedAtIso ? Date.parse(a.publishedAtIso) : Date.parse(a.fetchedAt);
    const tb = b.publishedAtIso ? Date.parse(b.publishedAtIso) : Date.parse(b.fetchedAt);
    return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
  });
  return letters;
}

export async function upsertCodalLetterInFirestore(
  letter: CodalLetterItem,
  authCtx: FirestoreAuthContext
): Promise<'created' | 'updated'> {
  await ensureUserProfileDoc(authCtx);
  const cleanId = sanitizeFirestoreId(letter.id);
  const relPath = `users/${authCtx.uid}/codal_letters/${cleanId}`;
  const existing = await firestoreGetDoc(relPath, authCtx);

  const safeTracingNo = Math.max(1, Math.floor(letter.tracingNo));
  const safeCodalUrl = String(letter.codalUrl || '').slice(0, 512);
  const safeFetchedAt = String(letter.fetchedAt || new Date().toISOString()).slice(0, 64);

  if (!existing) {
    const payload: Record<string, unknown> = {
      id: cleanId,
      ownerId: authCtx.uid,
      tracingNo: safeTracingNo,
      symbol: String(letter.symbol || '').slice(0, 40),
      title: String(letter.title || '').slice(0, 500),
      category: letter.category,
      isAudited: Boolean(letter.isAudited),
      hasPdf: Boolean(letter.hasPdf),
      hasExcel: Boolean(letter.hasExcel),
      codalUrl: safeCodalUrl,
      dataOrigin: letter.dataOrigin === 'MANUAL_CALIBRATION' ? 'MANUAL_CALIBRATION' : 'AUTOMATIC',
      freshness: letter.freshness || 'ACTIVE',
      fetchedAt: safeFetchedAt,
    };
    if (letter.companyName) payload.companyName = letter.companyName.slice(0, 200);
    if (letter.letterCode) payload.letterCode = letter.letterCode.slice(0, 24);
    if (letter.disclosureGroup === 'A' || letter.disclosureGroup === 'B') {
      payload.disclosureGroup = letter.disclosureGroup;
    }
    if (letter.publishedAtJalali) payload.publishedAtJalali = letter.publishedAtJalali.slice(0, 64);
    if (letter.publishedAtIso) payload.publishedAtIso = letter.publishedAtIso.slice(0, 64);
    if (letter.pdfUrl) payload.pdfUrl = letter.pdfUrl.slice(0, 512);
    if (letter.excelUrl) payload.excelUrl = letter.excelUrl.slice(0, 512);
    if (letter.aiSummary) payload.aiSummary = letter.aiSummary.slice(0, 3500);

    await firestoreCommitWrite(
      relPath,
      payload,
      {
        mode: 'create',
        includeCreatedAtTransform: true,
        includeUpdatedAtTransform: true,
      },
      authCtx
    );
    invalidateUserCache(authCtx.uid, ['codal_letters']);
    return 'created';
  }

  const updatePayload: Record<string, unknown> = {
    companyName: String(letter.companyName ?? existing.companyName ?? '').slice(0, 200),
    title: String(letter.title || existing.title || '').slice(0, 500),
    letterCode: String(letter.letterCode ?? existing.letterCode ?? '').slice(0, 24),
    category: letter.category,
    publishedAtJalali: String(letter.publishedAtJalali ?? existing.publishedAtJalali ?? '').slice(0, 64),
    publishedAtIso: String(letter.publishedAtIso ?? existing.publishedAtIso ?? '').slice(0, 64),
    isAudited: Boolean(letter.isAudited),
    hasPdf: Boolean(letter.hasPdf),
    hasExcel: Boolean(letter.hasExcel),
    codalUrl: safeCodalUrl,
    pdfUrl: String(letter.pdfUrl ?? existing.pdfUrl ?? '').slice(0, 512),
    excelUrl: String(letter.excelUrl ?? existing.excelUrl ?? '').slice(0, 512),
    freshness: letter.freshness || 'ACTIVE',
    fetchedAt: safeFetchedAt,
  };
  const updateFieldPaths = [
    'companyName',
    'title',
    'letterCode',
    'category',
    'publishedAtJalali',
    'publishedAtIso',
    'isAudited',
    'hasPdf',
    'hasExcel',
    'codalUrl',
    'pdfUrl',
    'excelUrl',
    'freshness',
    'fetchedAt',
  ];
  if (letter.disclosureGroup === 'A' || letter.disclosureGroup === 'B') {
    updatePayload.disclosureGroup = letter.disclosureGroup;
    updateFieldPaths.push('disclosureGroup');
  }

  await firestoreCommitWrite(
    relPath,
    updatePayload,
    {
      mode: 'update',
      updateFieldPaths,
      includeUpdatedAtTransform: true,
    },
    authCtx
  );
  invalidateUserCache(authCtx.uid, ['codal_letters']);
  return 'updated';
}

export async function updateCodalLetterAiSummaryInFirestore(
  letterId: string,
  aiSummary: string,
  authCtx: FirestoreAuthContext
): Promise<void> {
  const cleanId = sanitizeFirestoreId(letterId);
  const relPath = `users/${authCtx.uid}/codal_letters/${cleanId}`;
  await firestoreCommitWrite(
    relPath,
    { aiSummary: String(aiSummary || '').slice(0, 3500) },
    {
      mode: 'update',
      updateFieldPaths: ['aiSummary'],
      includeUpdatedAtTransform: true,
    },
    authCtx
  );
  invalidateUserCache(authCtx.uid, ['reports', 'statsSummary']);
}

export async function updateReportCodalVerificationInFirestore(
  report: DailyReport,
  authCtx: FirestoreAuthContext
): Promise<void> {
  await updateReportMarketComparisonInFirestore(report, authCtx);
}
