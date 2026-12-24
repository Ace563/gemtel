import { sql } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import * as schema from '../src/db/schema.ts';
import { recalculateUserChannelScores, type HorizonType } from './scoringEngine.ts';
import {
  SCORING_ALGORITHM_VERSION,
  assessAssetFreshness,
  getBourseSessionCalendarStatus,
  isValidTimestamp,
  normalizeLeadingSector,
  validateReturnPct,
  type AssetFreshnessStatus,
  type DataOrigin,
  type MarketSessionStatus,
} from './phase1Reliability.ts';
import {
  generateOutboxWorkerId,
  processOutboxItemWithAdapters,
  type OutboxItemResult,
} from './sqlOutboxWorker.ts';
import {
  claimOutboxLeaseInFirestore,
  listPendingOutboxItemsFromFirestore,
  markOutboxFailedInFirestore,
  markOutboxSyncedInFirestore,
} from './pgStore.ts';
import type { FirestoreAuthContext } from './firestoreStore.ts';
import type { ExtractedChannelStance } from '../src/types/index.ts';

export interface GeneratedReportAnalyticsPayload {
  userId: string;
  userEmail?: string;
  reportId: string;
  periodLabel: string;
  reportTimestamp: Date;
  bourseScore: number;
  goldFxScore: number;
  macroRiskScore: number;
  isBourseClosed?: boolean;
  bourseSessionStatus?: MarketSessionStatus;
  bourseDataAt?: Date | null;
  bourseFreshness?: AssetFreshnessStatus;
  goldFxDataAt?: Date | null;
  goldFxFreshness?: AssetFreshnessStatus;
  tedpixChangePct?: number | null;
  equalWeightChangePct?: number | null;
  usdFreeChangePct?: number | null;
  gold18kChangePct?: number | null;
  actualSource?: 'manual_eod' | 'api' | 'consensus_fallback';
  dataOrigin?: DataOrigin;
  algorithmVersion?: string;
  leadingSector: string | null;
  memorySummary: string;
  channelStances: ExtractedChannelStance[];
  rethrowOnError?: boolean;
}

const HORIZONS: { key: HorizonType; weight: number }[] = [
  { key: '24h', weight: 0.5 },
  { key: '3d', weight: 0.3 },
  { key: '7d', weight: 0.2 },
];

const clamp = (val: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, val));

function sanitizeValidatedReturn(
  raw: number | null | undefined,
  assetClass: 'bourse' | 'goldFx'
): number | null {
  const res = validateReturnPct(raw, assetClass);
  return res.kind === 'valid' ? res.value : null;
}

/**
 * Origin-aware, idempotent persistence hook executed when saving a generated report
 * or replaying an item from the Firestore SQL Outbox.
 *
 * Guarantees:
 * - Repeating the same reportId never duplicates snapshots or evaluations.
 * - Rows with dataOrigin = 'MANUAL_CALIBRATION' are never overwritten by automatic runs.
 * - Completed evaluations keep their original algorithmVersion and realized metrics.
 * - Missing market metrics remain null (never coerced to 0).
 */
export async function recordReportAnalyticsAndStances(
  payload: GeneratedReportAnalyticsPayload
): Promise<void> {
  try {
    const safeEmail = payload.userEmail || `${payload.userId}@firebase.local`;
    const reportTimestamp = isValidTimestamp(payload.reportTimestamp)
      ? new Date(payload.reportTimestamp)
      : new Date();

    const tedpixChangePct = sanitizeValidatedReturn(payload.tedpixChangePct, 'bourse');
    const equalWeightChangePct = sanitizeValidatedReturn(payload.equalWeightChangePct, 'bourse');
    const usdFreeChangePct = sanitizeValidatedReturn(payload.usdFreeChangePct, 'goldFx');
    const gold18kChangePct = sanitizeValidatedReturn(payload.gold18kChangePct, 'goldFx');

    const hasRealBourseData = tedpixChangePct !== null || equalWeightChangePct !== null;
    const hasRealGoldFxData = usdFreeChangePct !== null || gold18kChangePct !== null;

    const bourseSessionStatus: MarketSessionStatus =
      payload.bourseSessionStatus ??
      getBourseSessionCalendarStatus(reportTimestamp, {
        sessionConfirmedByRealData: hasRealBourseData,
        confirmedClosed: payload.isBourseClosed === true && !hasRealBourseData,
      });

    const isBourseClosed = bourseSessionStatus === 'CLOSED';

    const bourseDataAt =
      payload.bourseDataAt && isValidTimestamp(payload.bourseDataAt)
        ? new Date(payload.bourseDataAt)
        : null;
    const goldFxDataAt =
      payload.goldFxDataAt && isValidTimestamp(payload.goldFxDataAt)
        ? new Date(payload.goldFxDataAt)
        : null;

    const bourseFreshness: AssetFreshnessStatus =
      payload.bourseFreshness ??
      (hasRealBourseData && bourseDataAt
        ? assessAssetFreshness('bourse', bourseDataAt, reportTimestamp, bourseSessionStatus)
        : 'UNAVAILABLE');

    const goldFxFreshness: AssetFreshnessStatus =
      payload.goldFxFreshness ??
      (hasRealGoldFxData && goldFxDataAt
        ? assessAssetFreshness('gold_fx', goldFxDataAt, reportTimestamp)
        : 'UNAVAILABLE');

    const dataOrigin: DataOrigin = payload.dataOrigin ?? 'AUTOMATIC';
    const algorithmVersion = payload.algorithmVersion?.trim() || SCORING_ALGORITHM_VERSION;
    const actualSource: 'manual_eod' | 'api' | 'consensus_fallback' =
      payload.actualSource ??
      (dataOrigin === 'MANUAL_CALIBRATION'
        ? 'manual_eod'
        : hasRealBourseData || hasRealGoldFxData
          ? 'api'
          : 'consensus_fallback');

    const normalizedLeadingSector = normalizeLeadingSector(payload.leadingSector);

    await db
      .insert(schema.users)
      .values({ uid: payload.userId, email: safeEmail })
      .onConflictDoUpdate({
        target: schema.users.uid,
        set: { email: safeEmail, updatedAt: new Date() },
      });

    const snapshotUpdateSet: Partial<typeof schema.marketSnapshots.$inferInsert> = {
      periodLabel: payload.periodLabel,
      reportTimestamp,
      bourseScore: clamp(Number(payload.bourseScore || 0), -100, 100),
      goldFxScore: clamp(Number(payload.goldFxScore || 0), -100, 100),
      macroRiskScore: clamp(Number(payload.macroRiskScore || 0), -100, 100),
      leadingSector: normalizedLeadingSector,
      memorySummary: String(payload.memorySummary || '').slice(0, 600),
      isBourseClosed,
      bourseSessionStatus,
    };

    if (!isBourseClosed && tedpixChangePct !== null) {
      snapshotUpdateSet.tedpixChangePct = tedpixChangePct;
    }
    if (!isBourseClosed && equalWeightChangePct !== null) {
      snapshotUpdateSet.equalWeightChangePct = equalWeightChangePct;
    }
    if (usdFreeChangePct !== null) {
      snapshotUpdateSet.usdFreeChangePct = usdFreeChangePct;
    }
    if (gold18kChangePct !== null) {
      snapshotUpdateSet.gold18kChangePct = gold18kChangePct;
    }
    if (hasRealBourseData) {
      if (bourseDataAt) snapshotUpdateSet.bourseDataAt = bourseDataAt;
      snapshotUpdateSet.bourseFreshness = bourseFreshness;
    }
    if (hasRealGoldFxData) {
      if (goldFxDataAt) snapshotUpdateSet.goldFxDataAt = goldFxDataAt;
      snapshotUpdateSet.goldFxFreshness = goldFxFreshness;
    }
    if (hasRealBourseData || hasRealGoldFxData) {
      snapshotUpdateSet.actualSource = actualSource;
    }

    await db
      .insert(schema.marketSnapshots)
      .values({
        userId: payload.userId,
        reportId: payload.reportId,
        periodLabel: payload.periodLabel,
        reportTimestamp,
        bourseScore: clamp(Number(payload.bourseScore || 0), -100, 100),
        goldFxScore: clamp(Number(payload.goldFxScore || 0), -100, 100),
        macroRiskScore: clamp(Number(payload.macroRiskScore || 0), -100, 100),
        tedpixChangePct: isBourseClosed ? null : tedpixChangePct,
        equalWeightChangePct: isBourseClosed ? null : equalWeightChangePct,
        isBourseClosed,
        usdFreeChangePct,
        gold18kChangePct,
        actualSource,
        dataOrigin,
        algorithmVersion,
        bourseSessionStatus,
        bourseDataAt,
        bourseFreshness,
        goldFxDataAt,
        goldFxFreshness,
        leadingSector: normalizedLeadingSector,
        memorySummary: String(payload.memorySummary || '').slice(0, 600),
      })
      .onConflictDoUpdate({
        target: [schema.marketSnapshots.userId, schema.marketSnapshots.reportId],
        set: snapshotUpdateSet,
        setWhere: sql`${schema.marketSnapshots.dataOrigin} <> 'MANUAL_CALIBRATION'`,
      });

    const evalRows: (typeof schema.channelEvaluations.$inferInsert)[] = [];

    for (const ch of payload.channelStances) {
      if (!ch.channelId || ch.channelId === 'unknown') continue;
      if (ch.bourseStance === null && ch.goldFxStance === null && ch.macroStance === null) {
        continue;
      }

      for (const h of HORIZONS) {
        evalRows.push({
          userId: payload.userId,
          reportId: payload.reportId,
          channelId: ch.channelId.slice(0, 80),
          channelTitle: ch.channelTitle.slice(0, 80),
          horizon: h.key,
          horizonWeight: h.weight,
          evaluationStatus: 'PENDING',
          dataOrigin,
          algorithmVersion,
          retryCount: 0,
          lastErrorCategory: null,
          messageCount: Math.max(1, ch.messageCount),
          bourseStance:
            ch.bourseStance !== null && Number.isFinite(ch.bourseStance)
              ? clamp(ch.bourseStance, -1, 1)
              : null,
          goldFxStance:
            ch.goldFxStance !== null && Number.isFinite(ch.goldFxStance)
              ? clamp(ch.goldFxStance, -1, 1)
              : null,
          macroStance:
            ch.macroStance !== null && Number.isFinite(ch.macroStance)
              ? clamp(ch.macroStance, -1, 1)
              : null,
          reportTimestamp,
          evaluationStartedAt: reportTimestamp,
        });
      }
    }

    if (evalRows.length > 0) {
      for (const row of evalRows) {
        await db
          .insert(schema.channelEvaluations)
          .values(row)
          .onConflictDoUpdate({
            target: [
              schema.channelEvaluations.userId,
              schema.channelEvaluations.reportId,
              schema.channelEvaluations.channelId,
              schema.channelEvaluations.horizon,
            ],
            set: {
              channelTitle: row.channelTitle,
              messageCount: row.messageCount,
              bourseStance: row.bourseStance,
              goldFxStance: row.goldFxStance,
              macroStance: row.macroStance,
              reportTimestamp: row.reportTimestamp,
            },
            setWhere: sql`${schema.channelEvaluations.dataOrigin} <> 'MANUAL_CALIBRATION' AND ${schema.channelEvaluations.evaluationStatus} NOT IN ('COMPLETED', 'evaluated')`,
          });
      }
    }

    await recalculateUserChannelScores(db, payload.userId, { algorithmVersion });
  } catch (err) {
    console.error('[recordReportAnalyticsAndStances Error]:', err);
    if (payload.rethrowOnError) {
      throw err;
    }
  }
}

/**
 * Flush due SQL Outbox items for an authenticated user using atomic Firestore lease locking.
 */
export async function flushPendingOutboxForUser(
  authCtx: FirestoreAuthContext,
  options?: { limit?: number; workerId?: string }
): Promise<OutboxItemResult[]> {
  const limit = options?.limit ?? 10;
  const workerId = options?.workerId ?? generateOutboxWorkerId('api');
  const items = await listPendingOutboxItemsFromFirestore(authCtx, limit);
  if (items.length === 0) return [];

  const results: OutboxItemResult[] = [];
  for (const item of items) {
    const res = await processOutboxItemWithAdapters(item, workerId, {
      claimLease: (outboxId, wId, leaseMs, nowMs) =>
        claimOutboxLeaseInFirestore(outboxId, wId, leaseMs, nowMs, authCtx),
      markSynced: (outboxId, wId, syncedAtIso) =>
        markOutboxSyncedInFirestore(outboxId, wId, syncedAtIso, authCtx),
      markFailed: (params) => markOutboxFailedInFirestore(params, authCtx),
      deliverToSql: (payload) =>
        recordReportAnalyticsAndStances({ ...payload, rethrowOnError: true }),
    });
    results.push(res);
  }
  return results;
}
