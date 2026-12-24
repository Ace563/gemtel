import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { db, createPool } from '../src/db/index.ts';
import * as schema from '../src/db/schema.ts';
import {
  SCORING_ALGORITHM_VERSION,
  assessAssetFreshness,
  classifyBackendError,
  createCategorizedError,
  getBourseSessionCalendarStatus,
  getOutboxConfig,
  normalizeLeadingSector,
  resolveBourseHorizonSchedule,
  tehranDayTimeToDate,
  validateReturnPct,
} from '../server/phase1Reliability.ts';
import {
  processOutboxItemWithAdapters,
  serializeAnalyticsPayloadForOutbox,
  type OutboxRecord,
  type OutboxWorkerAdapters,
} from '../server/sqlOutboxWorker.ts';
import { recordReportAnalyticsAndStances } from '../server/reportAnalyticsHook.ts';
import { recalculateUserChannelScores } from '../server/scoringEngine.ts';
import { formatHistoricalMemoryBlockFromRows } from '../server/promptMemory.ts';

interface InMemoryOutboxStore {
  record: OutboxRecord;
  claimCalls: number;
  sqlDeliveries: number;
}

function createAtomicOutboxAdapters(
  store: InMemoryOutboxStore,
  deliverToSql: OutboxWorkerAdapters['deliverToSql']
): OutboxWorkerAdapters {
  return {
    claimLease: async (_id, workerId, leaseMs, nowMs) => {
      store.claimCalls++;
      const r = store.record;
      if (r.status === 'SYNCED' || r.status === 'DEAD_LETTER') return false;
      if (r.status === 'PROCESSING' && r.leaseUntilMs > nowMs) return false;
      if (r.status === 'PENDING' && r.nextRetryAtMs > nowMs) return false;
      r.status = 'PROCESSING';
      r.leaseOwner = workerId;
      r.leaseUntilMs = nowMs + leaseMs;
      return true;
    },
    markSynced: async (_id, workerId, syncedAtIso) => {
      store.record.status = 'SYNCED';
      store.record.leaseOwner = workerId;
      store.record.leaseUntilMs = 0;
      store.record.syncedAt = syncedAtIso;
    },
    markFailed: async (params) => {
      store.record.status = params.nextStatus;
      store.record.retryCount = params.retryCount;
      store.record.nextRetryAtMs = params.nextRetryAtMs;
      store.record.leaseOwner = params.workerId;
      store.record.leaseUntilMs = 0;
      store.record.lastErrorCategory = params.errorCategory;
      store.record.lastErrorMessage = params.errorMessage;
    },
    deliverToSql: async (payload) => {
      store.sqlDeliveries++;
      await deliverToSql(payload);
    },
  };
}

function makeOutboxRecord(userId: string, reportId: string, payloadJson: string): OutboxRecord {
  const cfg = getOutboxConfig();
  return {
    id: `outbox_${reportId}`,
    ownerId: userId,
    reportId,
    status: 'PENDING',
    retryCount: 0,
    maxRetries: cfg.maxRetries,
    nextRetryAtMs: 0,
    leaseUntilMs: 0,
    payloadJson,
  };
}

async function runTests() {
  const testUserId = `__phase1_test_${crypto.randomBytes(6).toString('hex')}`;
  const results: { scenario: string; passed: boolean; detail: string }[] = [];

  try {
    // ------------------------------------------------------------------
    // Scenario 1: Crash between report save & SQL write -> Outbox recovery
    // ------------------------------------------------------------------
    {
      const reportId = 'rep_s1_recovery';
      const ts = tehranDayTimeToDate('2026-12-14', 10, 0); // Monday IRST
      const payloadJson = serializeAnalyticsPayloadForOutbox({
        userId: testUserId,
        userEmail: 'test@phase1.local',
        reportId,
        periodLabel: '۲۳ آذر ۱۴۰۵',
        reportTimestamp: ts,
        bourseScore: 45,
        goldFxScore: -10,
        macroRiskScore: 20,
        bourseSessionStatus: 'OPEN',
        bourseDataAt: ts,
        bourseFreshness: 'ACTIVE',
        tedpixChangePct: 1.25,
        equalWeightChangePct: 0.95,
        actualSource: 'api',
        dataOrigin: 'AUTOMATIC',
        algorithmVersion: SCORING_ALGORITHM_VERSION,
        leadingSector: 'فلزات اساسی',
        memorySummary: 'SECRET_DISPLAY_ONLY_SUMMARY_DO_NOT_SEND_TO_LLM',
        channelStances: [
          {
            channelId: 'ch_alpha',
            channelTitle: 'کانال آلفا',
            messageCount: 4,
            bourseStance: 0.8,
            goldFxStance: null,
            macroStance: null,
          },
        ],
      });

      const store: InMemoryOutboxStore = {
        record: makeOutboxRecord(testUserId, reportId, payloadJson),
        claimCalls: 0,
        sqlDeliveries: 0,
      };
      const adapters = createAtomicOutboxAdapters(store, (p) =>
        recordReportAnalyticsAndStances({ ...p, rethrowOnError: true })
      );

      // Recovery worker picks up pending Outbox item after simulated crash
      const res = await processOutboxItemWithAdapters(store.record, 'worker_recovery', adapters);
      assert.equal(res.outcome, 'SYNCED');
      assert.equal(store.record.status, 'SYNCED');

      const snaps = await db
        .select()
        .from(schema.marketSnapshots)
        .where(
          and(
            eq(schema.marketSnapshots.userId, testUserId),
            eq(schema.marketSnapshots.reportId, reportId)
          )
        );
      assert.equal(snaps.length, 1);
      assert.equal(snaps[0].tedpixChangePct, 1.25);

      const evals = await db
        .select()
        .from(schema.channelEvaluations)
        .where(
          and(
            eq(schema.channelEvaluations.userId, testUserId),
            eq(schema.channelEvaluations.reportId, reportId)
          )
        );
      assert.equal(evals.length, 3); // 24h, 3d, 7d

      results.push({
        scenario: '1. Outbox recovery after crash before SQL write',
        passed: true,
        detail: 'SYNCED -> 1 snapshot, 3 horizon rows persisted cleanly',
      });
    }

    // ------------------------------------------------------------------
    // Scenario 2: Two concurrent workers racing + SQL idempotent UPSERT
    // ------------------------------------------------------------------
    {
      const reportId = 'rep_s2_race';
      const ts = tehranDayTimeToDate('2026-12-14', 11, 0);
      const payloadJson = serializeAnalyticsPayloadForOutbox({
        userId: testUserId,
        reportId,
        periodLabel: '۲۳ آذر تست همزمانی',
        reportTimestamp: ts,
        bourseScore: 30,
        goldFxScore: 10,
        macroRiskScore: 15,
        leadingSector: 'بانک‌ها',
        memorySummary: 'race test',
        channelStances: [
          {
            channelId: 'ch_alpha',
            channelTitle: 'کانال آلفا',
            messageCount: 3,
            bourseStance: 0.6,
            goldFxStance: 0.2,
            macroStance: null,
          },
        ],
      });

      const store: InMemoryOutboxStore = {
        record: makeOutboxRecord(testUserId, reportId, payloadJson),
        claimCalls: 0,
        sqlDeliveries: 0,
      };
      const adapters = createAtomicOutboxAdapters(store, async (p) => {
        await new Promise((r) => setTimeout(r, 25));
        await recordReportAnalyticsAndStances({ ...p, rethrowOnError: true });
      });

      const nowMs = Date.now();
      const [r1, r2] = await Promise.all([
        processOutboxItemWithAdapters(store.record, 'worker_A', adapters, { nowMs }),
        processOutboxItemWithAdapters(store.record, 'worker_B', adapters, { nowMs }),
      ]);

      const outcomes = [r1.outcome, r2.outcome].sort();
      assert.deepEqual(outcomes, ['LEASE_SKIPPED', 'SYNCED']);
      assert.equal(store.sqlDeliveries, 1);

      // Even if SQL delivery is called again directly (idempotency check), zero duplicates appear
      await recordReportAnalyticsAndStances({
        userId: testUserId,
        reportId,
        periodLabel: '۲۳ آذر تست همزمانی',
        reportTimestamp: ts,
        bourseScore: 30,
        goldFxScore: 10,
        macroRiskScore: 15,
        leadingSector: 'بانک‌ها',
        memorySummary: 'race test replay',
        channelStances: [
          {
            channelId: 'ch_alpha',
            channelTitle: 'کانال آلفا',
            messageCount: 3,
            bourseStance: 0.6,
            goldFxStance: 0.2,
            macroStance: null,
          },
        ],
        rethrowOnError: true,
      });

      const snaps = await db
        .select()
        .from(schema.marketSnapshots)
        .where(
          and(
            eq(schema.marketSnapshots.userId, testUserId),
            eq(schema.marketSnapshots.reportId, reportId)
          )
        );
      assert.equal(snaps.length, 1);

      const evals = await db
        .select()
        .from(schema.channelEvaluations)
        .where(
          and(
            eq(schema.channelEvaluations.userId, testUserId),
            eq(schema.channelEvaluations.reportId, reportId)
          )
        );
      assert.equal(evals.length, 3);

      results.push({
        scenario: '2. Concurrent workers lease + SQL idempotent UPSERT',
        passed: true,
        detail: '1 SYNCED, 1 LEASE_SKIPPED, 1 snapshot, 3 evaluations (zero duplicates)',
      });
    }

    // ------------------------------------------------------------------
    // Scenario 3: Re-processing a MANUAL_CALIBRATION report preserves manual data
    // ------------------------------------------------------------------
    {
      const reportId = 'rep_s3_manual';
      const ts = tehranDayTimeToDate('2026-12-15', 10, 0); // Tuesday IRST

      await recordReportAnalyticsAndStances({
        userId: testUserId,
        reportId,
        periodLabel: '۲۴ آذر دستی',
        reportTimestamp: ts,
        bourseScore: 55,
        goldFxScore: 10,
        macroRiskScore: 25,
        tedpixChangePct: 2.34,
        usdFreeChangePct: 1.11,
        bourseSessionStatus: 'OPEN',
        bourseDataAt: ts,
        bourseFreshness: 'ACTIVE',
        goldFxDataAt: ts,
        goldFxFreshness: 'ACTIVE',
        actualSource: 'manual_eod',
        dataOrigin: 'MANUAL_CALIBRATION',
        algorithmVersion: SCORING_ALGORITHM_VERSION,
        leadingSector: 'خودرو',
        memorySummary: 'manual calibrated',
        channelStances: [
          {
            channelId: 'ch_manual',
            channelTitle: 'کانال دستی',
            messageCount: 2,
            bourseStance: 0.7,
            goldFxStance: null,
            macroStance: null,
          },
        ],
        rethrowOnError: true,
      });

      // Attempt automatic overwrite with completely different values
      await recordReportAnalyticsAndStances({
        userId: testUserId,
        reportId,
        periodLabel: 'OVERWRITTEN_BAD',
        reportTimestamp: ts,
        bourseScore: -99,
        goldFxScore: -99,
        macroRiskScore: -99,
        tedpixChangePct: -4.5,
        usdFreeChangePct: -3.2,
        actualSource: 'api',
        dataOrigin: 'AUTOMATIC',
        algorithmVersion: 'phase1_v99',
        leadingSector: 'BAD_SECTOR',
        memorySummary: 'bad overwrite',
        channelStances: [
          {
            channelId: 'ch_manual',
            channelTitle: 'OVERWRITTEN_TITLE',
            messageCount: 99,
            bourseStance: -0.9,
            goldFxStance: null,
            macroStance: null,
          },
        ],
        rethrowOnError: true,
      });

      const [snap] = await db
        .select()
        .from(schema.marketSnapshots)
        .where(
          and(
            eq(schema.marketSnapshots.userId, testUserId),
            eq(schema.marketSnapshots.reportId, reportId)
          )
        );
      assert.equal(snap.dataOrigin, 'MANUAL_CALIBRATION');
      assert.equal(snap.actualSource, 'manual_eod');
      assert.equal(snap.tedpixChangePct, 2.34);
      assert.equal(snap.usdFreeChangePct, 1.11);
      assert.equal(snap.bourseScore, 55);
      assert.equal(snap.periodLabel, '۲۴ آذر دستی');

      const [ev] = await db
        .select()
        .from(schema.channelEvaluations)
        .where(
          and(
            eq(schema.channelEvaluations.userId, testUserId),
            eq(schema.channelEvaluations.reportId, reportId),
            eq(schema.channelEvaluations.channelId, 'ch_manual'),
            eq(schema.channelEvaluations.horizon, '24h')
          )
        );
      assert.equal(ev.dataOrigin, 'MANUAL_CALIBRATION');
      assert.equal(ev.bourseStance, 0.7);
      assert.equal(ev.channelTitle, 'کانال دستی');

      results.push({
        scenario: '3. Re-processing protects MANUAL_CALIBRATION rows',
        passed: true,
        detail: 'Manual returns (2.34% / 1.11%), origin, and stance preserved untouched',
      });
    }

    // ------------------------------------------------------------------
    // Scenario 4: Bourse OPEN while feed is down -> NOT CLOSED, retryable PENDING -> MISSING_DATA
    // ------------------------------------------------------------------
    {
      const reportId = 'rep_s4_feed_down';
      const ts = tehranDayTimeToDate('2026-12-06', 10, 30); // Sunday IRST (open weekday)
      const sessionStatus = getBourseSessionCalendarStatus(ts, {
        sessionConfirmedByRealData: false,
      });
      assert.equal(sessionStatus, 'OPEN');

      const bFresh = assessAssetFreshness('bourse', null, ts, sessionStatus);
      assert.equal(bFresh, 'UNAVAILABLE');

      const evalUserId = `${testUserId}_s4`;
      try {
        await recordReportAnalyticsAndStances({
          userId: evalUserId,
          reportId,
          periodLabel: '۱۵ آذر بدون فید',
          reportTimestamp: ts,
          bourseScore: 20,
          goldFxScore: 0,
          macroRiskScore: 0,
          bourseSessionStatus: sessionStatus,
          bourseFreshness: bFresh,
          tedpixChangePct: null,
          leadingSector: null,
          memorySummary: 'feed down',
          channelStances: [
            {
              channelId: 'ch_feed',
              channelTitle: 'کانال فید',
              messageCount: 1,
              bourseStance: 0.9,
              goldFxStance: null,
              macroStance: null,
            },
          ],
          rethrowOnError: true,
        });

        const afterSession = tehranDayTimeToDate('2026-12-08', 15, 0); // Past 24h target session
        await recalculateUserChannelScores(db, evalUserId, {
          now: afterSession,
          maxMissingRetries: 5,
        });

        let [ev24] = await db
          .select()
          .from(schema.channelEvaluations)
          .where(
            and(
              eq(schema.channelEvaluations.userId, evalUserId),
              eq(schema.channelEvaluations.reportId, reportId),
              eq(schema.channelEvaluations.horizon, '24h')
            )
          );
        assert.equal(ev24.evaluationStatus, 'PENDING');
        assert.equal(ev24.lastErrorCategory, 'MARKET_FEED_ERROR');
        assert.equal(ev24.periodAccuracyScore, null);
        assert.ok(ev24.retryCount >= 1);

        // Exhaust remaining retries -> transitions to MISSING_DATA (never INVALID or 0)
        for (let i = 0; i < 5; i++) {
          await recalculateUserChannelScores(db, evalUserId, {
            now: afterSession,
            maxMissingRetries: 5,
          });
        }
        [ev24] = await db
          .select()
          .from(schema.channelEvaluations)
          .where(
            and(
              eq(schema.channelEvaluations.userId, evalUserId),
              eq(schema.channelEvaluations.reportId, reportId),
              eq(schema.channelEvaluations.horizon, '24h')
            )
          );
        assert.equal(ev24.evaluationStatus, 'MISSING_DATA');
        assert.equal(ev24.periodAccuracyScore, null);
      } finally {
        await db.delete(schema.users).where(eq(schema.users.uid, evalUserId));
      }

      results.push({
        scenario: '4. Bourse OPEN with feed down -> retryable PENDING -> MISSING_DATA',
        passed: true,
        detail: 'Session remained OPEN, freshness UNAVAILABLE, zero consensus fallback',
      });
    }

    // ------------------------------------------------------------------
    // Scenario 5: Stale gold price excluded independently of fresh Bourse
    // ------------------------------------------------------------------
    {
      const evalUserId = `${testUserId}_s5`;
      try {
        const day0 = tehranDayTimeToDate('2026-12-06', 10, 0); // Sunday IRST
        const day1 = tehranDayTimeToDate('2026-12-07', 11, 30); // Monday IRST (active trading hours)
        const goldStaleAt = new Date(day1.getTime() - 3 * 60 * 60 * 1000); // 3h old (> 60m threshold)
        const bourseFreshAt = new Date(day1.getTime() - 5 * 60 * 1000); // 5m old (<= 20m threshold)

        const bFresh = assessAssetFreshness('bourse', bourseFreshAt, day1, 'OPEN');
        const gFresh = assessAssetFreshness('gold_fx', goldStaleAt, day1, 'OPEN');
        assert.equal(bFresh, 'ACTIVE');
        assert.equal(gFresh, 'STALE');

        // Report on Day 0 with both Bourse and Gold-only channels
        await recordReportAnalyticsAndStances({
          userId: evalUserId,
          reportId: 'rep_s5_day0',
          periodLabel: 'روز پایه',
          reportTimestamp: day0,
          bourseScore: 40,
          goldFxScore: 40,
          macroRiskScore: 0,
          leadingSector: null,
          memorySummary: 'base',
          channelStances: [
            {
              channelId: 'ch_bourse_only',
              channelTitle: 'فقط بورس',
              messageCount: 1,
              bourseStance: 0.9,
              goldFxStance: null,
              macroStance: null,
            },
            {
              channelId: 'ch_gold_only',
              channelTitle: 'فقط طلا',
              messageCount: 1,
              bourseStance: null,
              goldFxStance: 0.9,
              macroStance: null,
            },
          ],
          rethrowOnError: true,
        });

        // Day 1 snapshot: Bourse ACTIVE (+1.8%), Gold STALE (+5.0% should be excluded!)
        await recordReportAnalyticsAndStances({
          userId: evalUserId,
          reportId: 'rep_s5_day1',
          periodLabel: 'روز هدف',
          reportTimestamp: day1,
          bourseScore: 50,
          goldFxScore: 50,
          macroRiskScore: 0,
          bourseSessionStatus: 'OPEN',
          bourseDataAt: bourseFreshAt,
          bourseFreshness: bFresh,
          tedpixChangePct: 1.8,
          goldFxDataAt: goldStaleAt,
          goldFxFreshness: gFresh,
          gold18kChangePct: 5.0,
          actualSource: 'api',
          dataOrigin: 'AUTOMATIC',
          leadingSector: null,
          memorySummary: 'target',
          channelStances: [],
          rethrowOnError: true,
        });

        await recalculateUserChannelScores(db, evalUserId, {
          now: tehranDayTimeToDate('2026-12-07', 14, 0),
        });

        const [bEval] = await db
          .select()
          .from(schema.channelEvaluations)
          .where(
            and(
              eq(schema.channelEvaluations.userId, evalUserId),
              eq(schema.channelEvaluations.reportId, 'rep_s5_day0'),
              eq(schema.channelEvaluations.channelId, 'ch_bourse_only'),
              eq(schema.channelEvaluations.horizon, '24h')
            )
          );
        const [gEval] = await db
          .select()
          .from(schema.channelEvaluations)
          .where(
            and(
              eq(schema.channelEvaluations.userId, evalUserId),
              eq(schema.channelEvaluations.reportId, 'rep_s5_day0'),
              eq(schema.channelEvaluations.channelId, 'ch_gold_only'),
              eq(schema.channelEvaluations.horizon, '24h')
            )
          );

        assert.equal(bEval.evaluationStatus, 'COMPLETED');
        assert.equal(bEval.realizedBoursePct, 1.8);
        assert.notEqual(bEval.boursePeriodScore, null);

        assert.equal(gEval.evaluationStatus, 'PENDING');
        assert.equal(gEval.goldFxPeriodScore, null);
        assert.equal(gEval.realizedGoldFxPct, null);
      } finally {
        await db.delete(schema.users).where(eq(schema.users.uid, evalUserId));
      }

      results.push({
        scenario: '5. Stale gold excluded independently of active Bourse',
        passed: true,
        detail: 'Bourse ACTIVE scored COMPLETED (+1.8%), Gold STALE excluded (PENDING)',
      });
    }

    // ------------------------------------------------------------------
    // Scenario 6: Algorithm version change preserves v1 on completed rows, stamps v2 on new
    // ------------------------------------------------------------------
    {
      const evalUserId = `${testUserId}_s6`;
      try {
        const sun = tehranDayTimeToDate('2026-12-06', 10, 0);
        const mon = tehranDayTimeToDate('2026-12-07', 13, 0);
        const tue = tehranDayTimeToDate('2026-12-08', 13, 0);

        await recordReportAnalyticsAndStances({
          userId: evalUserId,
          reportId: 'rep_s6_v1',
          periodLabel: 'گزارش v1',
          reportTimestamp: sun,
          bourseScore: 20,
          goldFxScore: 0,
          macroRiskScore: 0,
          algorithmVersion: 'phase1_v1',
          leadingSector: null,
          memorySummary: 'v1',
          channelStances: [
            {
              channelId: 'ch_ver',
              channelTitle: 'کانال نسخه',
              messageCount: 1,
              bourseStance: 0.8,
              goldFxStance: null,
              macroStance: null,
            },
          ],
          rethrowOnError: true,
        });

        await recordReportAnalyticsAndStances({
          userId: evalUserId,
          reportId: 'rep_s6_mon',
          periodLabel: 'دوشنبه واقعی',
          reportTimestamp: mon,
          bourseScore: 40,
          goldFxScore: 0,
          macroRiskScore: 0,
          bourseSessionStatus: 'OPEN',
          bourseDataAt: mon,
          bourseFreshness: 'ACTIVE',
          tedpixChangePct: 1.5,
          algorithmVersion: 'phase1_v1',
          actualSource: 'api',
          leadingSector: null,
          memorySummary: 'mon',
          channelStances: [],
          rethrowOnError: true,
        });

        await recalculateUserChannelScores(db, evalUserId, {
          now: tehranDayTimeToDate('2026-12-07', 14, 0),
          algorithmVersion: 'phase1_v1',
        });

        // Now add a second report under phase1_v2 and settle it on Tuesday
        await recordReportAnalyticsAndStances({
          userId: evalUserId,
          reportId: 'rep_s6_v2',
          periodLabel: 'گزارش v2',
          reportTimestamp: tehranDayTimeToDate('2026-12-07', 10, 0),
          bourseScore: 30,
          goldFxScore: 0,
          macroRiskScore: 0,
          algorithmVersion: 'phase1_v2',
          leadingSector: null,
          memorySummary: 'v2',
          channelStances: [
            {
              channelId: 'ch_ver',
              channelTitle: 'کانال نسخه',
              messageCount: 1,
              bourseStance: 0.5,
              goldFxStance: null,
              macroStance: null,
            },
          ],
          rethrowOnError: true,
        });

        await recordReportAnalyticsAndStances({
          userId: evalUserId,
          reportId: 'rep_s6_tue',
          periodLabel: 'سه‌شنبه واقعی',
          reportTimestamp: tue,
          bourseScore: 50,
          goldFxScore: 0,
          macroRiskScore: 0,
          bourseSessionStatus: 'OPEN',
          bourseDataAt: tue,
          bourseFreshness: 'ACTIVE',
          tedpixChangePct: 2.0,
          algorithmVersion: 'phase1_v2',
          actualSource: 'api',
          leadingSector: null,
          memorySummary: 'tue',
          channelStances: [],
          rethrowOnError: true,
        });

        await recalculateUserChannelScores(db, evalUserId, {
          now: tehranDayTimeToDate('2026-12-08', 14, 0),
          algorithmVersion: 'phase1_v2',
        });

        const [evV1] = await db
          .select()
          .from(schema.channelEvaluations)
          .where(
            and(
              eq(schema.channelEvaluations.userId, evalUserId),
              eq(schema.channelEvaluations.reportId, 'rep_s6_v1'),
              eq(schema.channelEvaluations.horizon, '24h')
            )
          );
        const [evV2] = await db
          .select()
          .from(schema.channelEvaluations)
          .where(
            and(
              eq(schema.channelEvaluations.userId, evalUserId),
              eq(schema.channelEvaluations.reportId, 'rep_s6_v2'),
              eq(schema.channelEvaluations.horizon, '24h')
            )
          );

        assert.equal(evV1.evaluationStatus, 'COMPLETED');
        assert.equal(evV1.algorithmVersion, 'phase1_v1');
        assert.equal(evV2.evaluationStatus, 'COMPLETED');
        assert.equal(evV2.algorithmVersion, 'phase1_v2');
      } finally {
        await db.delete(schema.users).where(eq(schema.users.uid, evalUserId));
      }

      results.push({
        scenario: '6. Algorithm version change (phase1_v1 -> phase1_v2)',
        passed: true,
        detail: 'Completed v1 kept phase1_v1; new evaluation stamped phase1_v2',
      });
    }

    // ------------------------------------------------------------------
    // Scenario 7: Transient SQL error -> exponential backoff -> recovery & DEAD_LETTER
    // ------------------------------------------------------------------
    {
      const payloadJson = serializeAnalyticsPayloadForOutbox({
        userId: testUserId,
        reportId: 'rep_s7_backoff',
        periodLabel: 'تست backoff',
        reportTimestamp: new Date('2026-12-14T08:00:00Z'),
        bourseScore: 0,
        goldFxScore: 0,
        macroRiskScore: 0,
        leadingSector: null,
        memorySummary: 'backoff',
        channelStances: [],
      });

      // Subcase 7A: Exhaust 5 retries -> exponential backoff 30s, 60s, 120s, 240s -> DEAD_LETTER
      const storeDead: InMemoryOutboxStore = {
        record: makeOutboxRecord(testUserId, 'rep_s7_dead', payloadJson),
        claimCalls: 0,
        sqlDeliveries: 0,
      };
      const deadAdapters = createAtomicOutboxAdapters(storeDead, async () => {
        throw createCategorizedError('DB_ERROR', 'Postgres connection terminated');
      });

      let t = 1_700_000_000_000;
      const expectedDelays = [30_000, 60_000, 120_000, 240_000];
      for (let attempt = 1; attempt <= 5; attempt++) {
        const res = await processOutboxItemWithAdapters(storeDead.record, 'w_dead', deadAdapters, {
          nowMs: t,
          jitterRatio: 0,
        });
        if (attempt < 5) {
          assert.equal(res.outcome, 'RETRY_SCHEDULED');
          assert.equal(res.errorCategory, 'DB_ERROR');
          assert.equal(res.nextRetryAtMs! - t, expectedDelays[attempt - 1]);
          t = res.nextRetryAtMs!;
        } else {
          assert.equal(res.outcome, 'DEAD_LETTER');
          assert.equal(storeDead.record.status, 'DEAD_LETTER');
        }
      }

      // Subcase 7B: Fail twice, recover on 3rd attempt -> SYNCED
      const storeRecover: InMemoryOutboxStore = {
        record: makeOutboxRecord(testUserId, 'rep_s7_recover', payloadJson),
        claimCalls: 0,
        sqlDeliveries: 0,
      };
      let failCount = 0;
      const recoverAdapters = createAtomicOutboxAdapters(storeRecover, async () => {
        failCount++;
        if (failCount <= 2) {
          throw createCategorizedError('DB_ERROR', 'ECONNRESET');
        }
      });

      t = 1_700_000_000_000;
      let recRes = await processOutboxItemWithAdapters(
        storeRecover.record,
        'w_rec',
        recoverAdapters,
        { nowMs: t, jitterRatio: 0 }
      );
      assert.equal(recRes.outcome, 'RETRY_SCHEDULED');
      t = recRes.nextRetryAtMs!;
      recRes = await processOutboxItemWithAdapters(storeRecover.record, 'w_rec', recoverAdapters, {
        nowMs: t,
        jitterRatio: 0,
      });
      assert.equal(recRes.outcome, 'RETRY_SCHEDULED');
      t = recRes.nextRetryAtMs!;
      recRes = await processOutboxItemWithAdapters(storeRecover.record, 'w_rec', recoverAdapters, {
        nowMs: t,
        jitterRatio: 0,
      });
      assert.equal(recRes.outcome, 'SYNCED');

      results.push({
        scenario: '7. Transient SQL error backoff -> recovery & DEAD_LETTER',
        passed: true,
        detail: 'Backoff 30s->60s->120s->240s, recovery->SYNCED, 5th fail->DEAD_LETTER',
      });
    }

    // ------------------------------------------------------------------
    // Bonus Checks: Numeric-only Prompt Memory, Bounds Validation, Error Classification, Calendar
    // ------------------------------------------------------------------
    {
      const [snap] = await db
        .select()
        .from(schema.marketSnapshots)
        .where(
          and(
            eq(schema.marketSnapshots.userId, testUserId),
            eq(schema.marketSnapshots.reportId, 'rep_s1_recovery')
          )
        );
      const mem = formatHistoricalMemoryBlockFromRows([snap], [], [], []);
      assert.ok(!mem.includes('SECRET_DISPLAY_ONLY_SUMMARY_DO_NOT_SEND_TO_LLM'));
      assert.ok(mem.includes('origin=AUTOMATIC'));
      assert.ok(mem.includes(`algo=${SCORING_ALGORITHM_VERSION}`));
      assert.ok(mem.includes('ناموجود'));

      assert.equal(validateReturnPct(null, 'bourse').kind, 'missing');
      assert.equal(validateReturnPct(50, 'bourse').kind, 'invalid');
      assert.equal(validateReturnPct(-90, 'goldFx').kind, 'invalid');
      assert.equal(validateReturnPct(1.5, 'bourse').kind, 'valid');

      assert.equal(classifyBackendError({ code: 'ECONNREFUSED' }).category, 'DB_ERROR');
      assert.equal(classifyBackendError({ code: 'ECONNREFUSED' }).sqlUnavailable, true);
      assert.equal(classifyBackendError(new Error('tsetmc fetch failed')).category, 'MARKET_FEED_ERROR');
      assert.equal(classifyBackendError(new Error('tsetmc fetch failed')).sqlUnavailable, false);

      // Wednesday 13:00 IRST -> baseline next open day (Saturday!) skips Thu & Fri
      const wedAfterClose = tehranDayTimeToDate('2026-12-09', 13, 0);
      const sched = resolveBourseHorizonSchedule(wedAfterClose, 1);
      assert.equal(sched.baselineDayKey, '2026-12-12'); // Saturday
      assert.equal(sched.targetDayKey, '2026-12-13'); // Sunday

      const trimmed = normalizeLeadingSector('صنعت فلزات اساسی و معدنی بسیار طولانی برای بررسی کوتاه‌سازی تمیز در مرز کلمه');
      assert.ok(trimmed && trimmed.length <= 80);

      results.push({
        scenario: 'Bonus: Numeric memory, bounds, error classes & IRST calendar',
        passed: true,
        detail: 'memorySummary stripped from LLM prompt, bounds/errors/calendar exact',
      });
    }

    console.log('\n=== PHASE 1 ACCEPTANCE TEST RESULTS ===');
    for (const r of results) {
      console.log(`${r.passed ? 'PASS' : 'FAIL'} | ${r.scenario} — ${r.detail}`);
    }
    console.log(`TOTAL: ${results.filter((r) => r.passed).length}/${results.length} PASSED\n`);
  } finally {
    await db.delete(schema.users).where(eq(schema.users.uid, testUserId)).catch(() => {});
    await createPool().end();
  }
}

runTests().catch((err) => {
  console.error('ACCEPTANCE TEST FAILED:', err);
  process.exit(1);
});
