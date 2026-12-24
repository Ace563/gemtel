import { Router, type Request, type Response } from 'express';
import { and, asc, desc, eq, ilike } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import * as schema from '../src/db/schema.ts';
import { recalculateUserChannelScores, type HorizonType } from './scoringEngine.ts';
import { listReportsFromFirestore } from './pgStore.ts';
import type { FirestoreAuthContext } from './firestoreStore.ts';
import { asyncHandler } from './utils.ts';
import {
  fetchLiveMarketMacroSnapshot,
  type LiveMarketMacroSnapshot,
} from './marketRealityService.ts';
import { getTehranTimeRuleStatus } from './paperConstants.ts';
import {
  SCORING_ALGORITHM_VERSION,
  assessAssetFreshness,
  classifyBackendError,
  getBourseSessionCalendarStatus,
  isValidTimestamp,
  normalizeEvaluationStatus,
  normalizeLeadingSector,
  toTehranDayKey,
  validateReturnPct,
  type AssetFreshnessStatus,
  type MarketSessionStatus,
} from './phase1Reliability.ts';
import { flushPendingOutboxForUser } from './reportAnalyticsHook.ts';

export interface AnalyticsAuthenticatedRequest extends Request {
  authCtx?: FirestoreAuthContext;
}

const router = Router();

const HORIZONS: { key: HorizonType; weight: number }[] = [
  { key: '24h', weight: 0.5 },
  { key: '3d', weight: 0.3 },
  { key: '7d', weight: 0.2 },
];

function parseNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function sendClassifiedError(
  res: Response,
  err: unknown,
  contextHint?: 'db' | 'market_feed' | 'scoring'
) {
  const classified = classifyBackendError(err, contextHint);
  return res.status(classified.httpStatus).json({
    error: classified.message,
    errorCategory: classified.category,
    sqlUnavailable: classified.sqlUnavailable,
    retryable: classified.retryable,
  });
}

async function upsertSqlUser(uid: string, email?: string): Promise<void> {
  try {
    const safeEmail = email || `${uid}@firebase.local`;
    await db
      .insert(schema.users)
      .values({ uid, email: safeEmail })
      .onConflictDoUpdate({
        target: schema.users.uid,
        set: { email: safeEmail, updatedAt: new Date() },
      });
  } catch (error) {
    console.error('[upsertSqlUser Error]:', error);
    throw error;
  }
}

/**
 * 1. GET /api/analytics/overview
 */
router.get('/overview', asyncHandler(async (req: AnalyticsAuthenticatedRequest, res: Response) => {
  const authCtx = req.authCtx;
  if (!authCtx?.uid) {
    return res.status(401).json({ error: 'احراز هویت نامعتبر است.' });
  }

  try {
    // Non-blocking best-effort Outbox flush to heal any pending report->SQL syncs
    flushPendingOutboxForUser(authCtx, { limit: 5 }).catch((outboxErr) => {
      console.warn('[Overview Outbox Flush Warning]:', classifyBackendError(outboxErr, 'db').category);
    });

    await upsertSqlUser(authCtx.uid, authCtx.mode === 'user_token' ? authCtx.email : undefined);

    const domain = String(req.query.domain || 'all');
    const tier = String(req.query.tier || 'all');
    const search = String(req.query.search || '').trim();

    const snapshots = await db
      .select()
      .from(schema.marketSnapshots)
      .where(eq(schema.marketSnapshots.userId, authCtx.uid))
      .orderBy(desc(schema.marketSnapshots.reportTimestamp))
      .limit(15);

    const conditions = [eq(schema.channelScores.userId, authCtx.uid)];

    if (tier === 'verified') {
      if (domain === 'bourse') {
        conditions.push(eq(schema.channelScores.bourseConfidenceTier, 'verified'));
      } else if (domain === 'gold_fx') {
        conditions.push(eq(schema.channelScores.goldFxConfidenceTier, 'verified'));
      } else {
        conditions.push(eq(schema.channelScores.confidenceTier, 'verified'));
      }
    }

    if (search.length > 0) {
      conditions.push(ilike(schema.channelScores.channelTitle, `%${search}%`));
    }

    const orderColumn =
      domain === 'bourse'
        ? desc(schema.channelScores.bourseScore)
        : domain === 'gold_fx'
          ? desc(schema.channelScores.goldFxScore)
          : desc(schema.channelScores.overallScore);

    const [channels, evalStatusRows] = await Promise.all([
      db
        .select()
        .from(schema.channelScores)
        .where(and(...conditions))
        .orderBy(orderColumn),
      db
        .select({ evaluationStatus: schema.channelEvaluations.evaluationStatus })
        .from(schema.channelEvaluations)
        .where(eq(schema.channelEvaluations.userId, authCtx.uid)),
    ]);

    const evaluationStatusCounts = {
      PENDING: 0,
      MISSING_DATA: 0,
      COMPLETED: 0,
      INVALID: 0,
    };
    for (const row of evalStatusRows) {
      const canonical = normalizeEvaluationStatus(row.evaluationStatus);
      evaluationStatusCounts[canonical]++;
    }

    const latest = snapshots[0] ?? null;
    const previous = snapshots[1] ?? null;

    const trendDelta = latest
      ? {
          bourseDelta: previous ? Number((latest.bourseScore - previous.bourseScore).toFixed(1)) : 0,
          goldFxDelta: previous ? Number((latest.goldFxScore - previous.goldFxScore).toFixed(1)) : 0,
          macroRiskDelta: previous
            ? Number((latest.macroRiskScore - previous.macroRiskScore).toFixed(1))
            : 0,
          leadingSector: latest.leadingSector || 'نامشخص',
          previousLeadingSector: previous?.leadingSector || null,
        }
      : null;

    return res.json({
      isEmpty: snapshots.length === 0 && channels.length === 0,
      latestSnapshot: latest,
      trendDelta,
      snapshots,
      channels,
      evaluationStatusCounts,
    });
  } catch (err) {
    console.error('[GET /api/analytics/overview]:', err);
    return sendClassifiedError(res, err, 'db');
  }
}));

/**
 * 2. POST /api/analytics/sync (Batch Size = 5, reads from authenticated Firestore user context, never fabricates old stances)
 */
router.post('/sync', asyncHandler(async (req: AnalyticsAuthenticatedRequest, res: Response) => {
  const authCtx = req.authCtx;
  if (!authCtx?.uid) {
    return res.status(401).json({ error: 'احراز هویت نامعتبر است.' });
  }

  const BATCH_SIZE = 5;

  try {
    await upsertSqlUser(authCtx.uid, authCtx.mode === 'user_token' ? authCtx.email : undefined);

    const existingRows = await db
      .select({ reportId: schema.marketSnapshots.reportId })
      .from(schema.marketSnapshots)
      .where(eq(schema.marketSnapshots.userId, authCtx.uid));

    const syncedIds = new Set(existingRows.map((r) => r.reportId));

    const allReports = await listReportsFromFirestore(authCtx);
    const sortedAsc = [...allReports].sort(
      (a, b) => new Date(a.generatedAt || a.date).getTime() - new Date(b.generatedAt || b.date).getTime()
    );

    const unsyncedReports = sortedAsc.filter((rep) => !syncedIds.has(rep.id));
    const batchReports = unsyncedReports.slice(0, BATCH_SIZE);

    for (const report of batchReports) {
      const reportTimestamp = new Date(report.generatedAt || report.date || Date.now());
      const validTimestamp = Number.isNaN(reportTimestamp.getTime()) ? new Date() : reportTimestamp;

      let periodLabel = report.date || '';
      try {
        periodLabel = validTimestamp.toLocaleDateString('fa-IR', {
          timeZone: 'Asia/Tehran',
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        });
      } catch {
        periodLabel = report.date || validTimestamp.toISOString().slice(0, 16);
      }

      const bourseScore = clamp(Number(report.bourseSentiment?.score ?? 0), -100, 100);
      const goldFxScore = clamp(Number(report.goldSentiment?.score ?? 0), -100, 100);
      const macroRiskScore = clamp(Number(report.warRiskIndex?.score ?? 0), -100, 100);

      const bourseSessionStatus = getBourseSessionCalendarStatus(validTimestamp, {
        confirmedClosed: Boolean(report.bourseMarketStatus?.isWeekendHoliday),
      });

      await db
        .insert(schema.marketSnapshots)
        .values({
          userId: authCtx.uid,
          reportId: report.id,
          periodLabel,
          reportTimestamp: validTimestamp,
          bourseScore,
          goldFxScore,
          macroRiskScore,
          isBourseClosed: bourseSessionStatus === 'CLOSED',
          bourseSessionStatus,
          dataOrigin: 'AUTOMATIC',
          algorithmVersion: SCORING_ALGORITHM_VERSION,
          bourseFreshness: 'UNAVAILABLE',
          goldFxFreshness: 'UNAVAILABLE',
          leadingSector: normalizeLeadingSector(report.leadingIndustry?.name),
          memorySummary: String(report.executiveSummary || report.title || 'گزارش دوره‌ای بازار').slice(0, 600),
        })
        .onConflictDoNothing({
          target: [schema.marketSnapshots.userId, schema.marketSnapshots.reportId],
        });

      const explicitStances = Array.isArray(report.channelStances) ? report.channelStances : [];
      const evalRows: (typeof schema.channelEvaluations.$inferInsert)[] = [];

      for (const item of explicitStances) {
        const channelId = String(item.channelId || '').trim();
        const channelTitle = String(item.channelTitle || 'کانال ناشناس').trim();
        if (!channelId || channelId === 'unknown') continue;

        const bourseStance = parseNullableNumber(item.bourseStance);
        const goldFxStance = parseNullableNumber(item.goldFxStance);
        const macroStance = parseNullableNumber(item.macroStance);

        if (bourseStance === null && goldFxStance === null && macroStance === null) {
          continue;
        }

        const messageCount = Math.max(1, Number(item.messageCount || 1));

        for (const h of HORIZONS) {
          evalRows.push({
            userId: authCtx.uid,
            reportId: report.id,
            channelId: channelId.slice(0, 80),
            channelTitle: channelTitle.slice(0, 80),
            horizon: h.key,
            horizonWeight: h.weight,
            evaluationStatus: 'PENDING',
            dataOrigin: 'AUTOMATIC',
            algorithmVersion: SCORING_ALGORITHM_VERSION,
            retryCount: 0,
            lastErrorCategory: null,
            messageCount,
            bourseStance: bourseStance !== null ? clamp(bourseStance, -1, 1) : null,
            goldFxStance: goldFxStance !== null ? clamp(goldFxStance, -1, 1) : null,
            macroStance: macroStance !== null ? clamp(macroStance, -1, 1) : null,
            reportTimestamp: validTimestamp,
            evaluationStartedAt: validTimestamp,
          });
        }
      }

      if (evalRows.length > 0) {
        await db
          .insert(schema.channelEvaluations)
          .values(evalRows)
          .onConflictDoNothing({
            target: [
              schema.channelEvaluations.userId,
              schema.channelEvaluations.reportId,
              schema.channelEvaluations.channelId,
              schema.channelEvaluations.horizon,
            ],
          });
      }
    }

    if (batchReports.length > 0) {
      await recalculateUserChannelScores(db, authCtx.uid);
    }

    const remainingCount = Math.max(0, unsyncedReports.length - batchReports.length);

    return res.json({
      syncedCount: batchReports.length,
      remainingCount,
      totalUnsyncedBeforeBatch: unsyncedReports.length,
      done: remainingCount === 0,
    });
  } catch (err) {
    console.error('[POST /api/analytics/sync]:', err);
    return sendClassifiedError(res, err, 'db');
  }
}));

/**
 * 3. POST /api/analytics/market-reality (Manual EOD calibration — protected from automatic overwrites)
 */
router.post('/market-reality', asyncHandler(async (req: AnalyticsAuthenticatedRequest, res: Response) => {
  const authCtx = req.authCtx;
  if (!authCtx?.uid) {
    return res.status(401).json({ error: 'احراز هویت نامعتبر است.' });
  }

  try {
    await upsertSqlUser(authCtx.uid, authCtx.mode === 'user_token' ? authCtx.email : undefined);

    const { reportId } = req.body || {};
    const tedRes = validateReturnPct(req.body?.tedpixChangePct, 'bourse');
    const eqRes = validateReturnPct(req.body?.equalWeightChangePct, 'bourse');
    const usdRes = validateReturnPct(req.body?.usdFreeChangePct, 'goldFx');
    const goldRes = validateReturnPct(req.body?.gold18kChangePct, 'goldFx');

    if (tedRes.kind === 'invalid') {
      return res.status(400).json({ error: `شاخص کل نامعتبر است: ${tedRes.reason}` });
    }
    if (eqRes.kind === 'invalid') {
      return res.status(400).json({ error: `شاخص هم‌وزن نامعتبر است: ${eqRes.reason}` });
    }
    if (usdRes.kind === 'invalid') {
      return res.status(400).json({ error: `بازده دلار آزاد نامعتبر است: ${usdRes.reason}` });
    }
    if (goldRes.kind === 'invalid') {
      return res.status(400).json({ error: `بازده طلای ۱۸ عیار نامعتبر است: ${goldRes.reason}` });
    }

    const tedpixChangePct = tedRes.value;
    const equalWeightChangePct = eqRes.value;
    const usdFreeChangePct = usdRes.value;
    const gold18kChangePct = goldRes.value;

    const hasAnyValue =
      tedpixChangePct !== null ||
      equalWeightChangePct !== null ||
      usdFreeChangePct !== null ||
      gold18kChangePct !== null;

    if (!hasAnyValue && req.body?.isBourseClosed !== true) {
      return res.status(400).json({
        error: 'حداقل یکی از شاخص‌های واقعی بازار را وارد کنید یا تعطیلی بورس را مشخص نمایید.',
      });
    }

    const targetSnap = reportId
      ? await db
          .select()
          .from(schema.marketSnapshots)
          .where(
            and(
              eq(schema.marketSnapshots.userId, authCtx.uid),
              eq(schema.marketSnapshots.reportId, String(reportId))
            )
          )
          .limit(1)
      : await db
          .select()
          .from(schema.marketSnapshots)
          .where(eq(schema.marketSnapshots.userId, authCtx.uid))
          .orderBy(desc(schema.marketSnapshots.reportTimestamp))
          .limit(1);

    if (targetSnap.length === 0) {
      return res.status(404).json({
        error: 'اسنپ‌شاتی برای ثبت واقعیت بازار یافت نشد. ابتدا سوابق را همگام‌سازی کنید.',
      });
    }

    const hasBourseValues = tedpixChangePct !== null || equalWeightChangePct !== null;
    const hasGoldFxValues = usdFreeChangePct !== null || gold18kChangePct !== null;
    const explicitClosed = req.body?.isBourseClosed === true;

    const bourseSessionStatus: MarketSessionStatus = hasBourseValues
      ? 'OPEN'
      : getBourseSessionCalendarStatus(new Date(targetSnap[0].reportTimestamp), {
          confirmedClosed: explicitClosed,
        });

    const isBourseClosed = bourseSessionStatus === 'CLOSED';
    const calibrationNow = new Date();

    const [updatedSnapshot] = await db
      .update(schema.marketSnapshots)
      .set({
        tedpixChangePct: isBourseClosed ? null : tedpixChangePct,
        equalWeightChangePct: isBourseClosed ? null : equalWeightChangePct,
        isBourseClosed,
        bourseSessionStatus,
        bourseDataAt: hasBourseValues ? calibrationNow : targetSnap[0].bourseDataAt,
        bourseFreshness: hasBourseValues
          ? 'ACTIVE'
          : targetSnap[0].bourseFreshness,
        usdFreeChangePct,
        gold18kChangePct,
        goldFxDataAt: hasGoldFxValues ? calibrationNow : targetSnap[0].goldFxDataAt,
        goldFxFreshness: hasGoldFxValues
          ? 'ACTIVE'
          : targetSnap[0].goldFxFreshness,
        actualSource: 'manual_eod',
        dataOrigin: 'MANUAL_CALIBRATION',
        algorithmVersion: targetSnap[0].algorithmVersion || SCORING_ALGORITHM_VERSION,
      })
      .where(eq(schema.marketSnapshots.id, targetSnap[0].id))
      .returning();

    await recalculateUserChannelScores(db, authCtx.uid, {
      incrementRetriesOnMissing: false,
    });

    return res.json({
      snapshot: updatedSnapshot,
      recalculated: true,
    });
  } catch (err) {
    console.error('[POST /api/analytics/market-reality]:', err);
    return sendClassifiedError(res, err, 'db');
  }
}));

export async function autoCalibrateUserMarketReality(
  userId: string,
  userEmail?: string,
  options?: {
    targetReportId?: string;
    isExplicitAction?: boolean;
  }
): Promise<{
  updatedCount: number;
  snapshot: typeof schema.marketSnapshots.$inferSelect | null;
  macro: LiveMarketMacroSnapshot;
  partialWarning?: string;
  message: string;
}> {
  await upsertSqlUser(userId, userEmail);
  const macro = await fetchLiveMarketMacroSnapshot();
  const fetchNow = isValidTimestamp(macro.fetchedAt) ? new Date(macro.fetchedAt) : new Date();

  const tedRes = validateReturnPct(macro.tedpixChangePct, 'bourse');
  const eqRes = validateReturnPct(macro.equalWeightChangePct, 'bourse');
  const usdRes = validateReturnPct(macro.usdFreeChangePct, 'goldFx');
  const goldRes = validateReturnPct(macro.gold18kChangePct, 'goldFx');

  const liveTedpix = tedRes.kind === 'valid' ? tedRes.value : null;
  const liveEqualWeight = eqRes.kind === 'valid' ? eqRes.value : null;
  const liveUsd = usdRes.kind === 'valid' ? usdRes.value : null;
  const liveGold = goldRes.kind === 'valid' ? goldRes.value : null;

  const hasTsetmc = liveTedpix !== null || liveEqualWeight !== null;
  const hasGoldFx = liveUsd !== null || liveGold !== null;

  const todaySessionStatus = getBourseSessionCalendarStatus(fetchNow, {
    sessionConfirmedByRealData: hasTsetmc,
  });

  if (!hasTsetmc && !hasGoldFx && !(todaySessionStatus === 'CLOSED' && options?.isExplicitAction)) {
    return {
      updatedCount: 0,
      snapshot: null,
      macro,
      partialWarning: macro.warnings.join(' · ') || 'دریافت داده زنده بازار ناموفق بود.',
      message: 'داده زنده بازار از شبکه دریافت نشد؛ وضعیت جلسه بورس تغییر نکرد و می‌توانید مقادیر را دستی ثبت کنید.',
    };
  }

  const clock = getTehranTimeRuleStatus();

  if (todaySessionStatus === 'CLOSED' && !hasGoldFx && !options?.isExplicitAction) {
    return {
      updatedCount: 0,
      snapshot: null,
      macro,
      partialWarning: macro.warnings.join(' · ') || undefined,
      message: 'بازار سهام در تعطیلی تقویمی است و نرخ آزاد دریافت نشد.',
    };
  }

  const recentSnapshots = await db
    .select()
    .from(schema.marketSnapshots)
    .where(eq(schema.marketSnapshots.userId, userId))
    .orderBy(desc(schema.marketSnapshots.reportTimestamp))
    .limit(10);

  if (recentSnapshots.length === 0) {
    return {
      updatedCount: 0,
      snapshot: null,
      macro,
      partialWarning: macro.warnings.join(' · ') || undefined,
      message: 'اسنپ‌شاتی برای ثبت خودکار واقعیت بازار یافت نشد.',
    };
  }

  const todayKey = toTehranDayKey(fetchNow);
  let targets: Array<typeof schema.marketSnapshots.$inferSelect> = [];

  if (options?.targetReportId) {
    const matched = recentSnapshots.find((s) => s.reportId === String(options.targetReportId));
    if (matched) targets = [matched];
  } else {
    targets = recentSnapshots.filter(
      (s) =>
        s.dataOrigin !== 'MANUAL_CALIBRATION' &&
        s.actualSource === 'consensus_fallback' &&
        toTehranDayKey(new Date(s.reportTimestamp)) === todayKey
    );
    if (targets.length === 0 && options?.isExplicitAction) {
      const latestPending = recentSnapshots.find(
        (s) => s.dataOrigin !== 'MANUAL_CALIBRATION' && s.actualSource === 'consensus_fallback'
      );
      if (latestPending) targets = [latestPending];
    }
  }

  if (targets.length === 0) {
    return {
      updatedCount: 0,
      snapshot: null,
      macro,
      partialWarning: macro.warnings.join(' · ') || undefined,
      message: 'اسنپ‌شات خودکار در انتظار کالیبراسیون یافت نشد (داده‌های دستی دست‌نخورده باقی ماندند).',
    };
  }

  let updatedSnapshot: typeof schema.marketSnapshots.$inferSelect | null = null;
  let updatedCount = 0;

  for (const snap of targets) {
    // Hard protection: NEVER overwrite MANUAL_CALIBRATION rows from automatic market calibration
    if (snap.dataOrigin === 'MANUAL_CALIBRATION' || snap.actualSource === 'manual_eod') {
      continue;
    }

    const snapDate = new Date(snap.reportTimestamp);
    const snapDayKey = toTehranDayKey(snapDate);
    const allowTsetmcForSnap =
      Boolean(options?.isExplicitAction) || snapDayKey !== todayKey || clock.tehranHour >= 12;

    const effectiveTedpix = allowTsetmcForSnap ? liveTedpix : null;
    const effectiveEqualWeight = allowTsetmcForSnap ? liveEqualWeight : null;
    const hasSnapBourseData = effectiveTedpix !== null || effectiveEqualWeight !== null;

    // Session status depends strictly on calendar + confirmed real trading data, NEVER on feed failure
    const snapSessionStatus: MarketSessionStatus = getBourseSessionCalendarStatus(snapDate, {
      sessionConfirmedByRealData: hasSnapBourseData,
    });
    const nextClosed = snapSessionStatus === 'CLOSED';

    const nextTedpix = nextClosed ? null : (effectiveTedpix ?? snap.tedpixChangePct);
    const nextEqualWeight = nextClosed ? null : (effectiveEqualWeight ?? snap.equalWeightChangePct);
    const nextUsd = liveUsd ?? snap.usdFreeChangePct;
    const nextGold = liveGold ?? snap.gold18kChangePct;

    const nextBourseDataAt = hasSnapBourseData ? fetchNow : snap.bourseDataAt;
    const nextGoldFxDataAt = hasGoldFx ? fetchNow : snap.goldFxDataAt;

    const nextBourseFreshness: AssetFreshnessStatus = hasSnapBourseData
      ? assessAssetFreshness('bourse', nextBourseDataAt, fetchNow, snapSessionStatus)
      : snap.bourseDataAt
        ? assessAssetFreshness('bourse', snap.bourseDataAt, fetchNow, snapSessionStatus)
        : 'UNAVAILABLE';

    const nextGoldFxFreshness: AssetFreshnessStatus = hasGoldFx
      ? assessAssetFreshness('gold_fx', nextGoldFxDataAt, fetchNow)
      : snap.goldFxDataAt
        ? assessAssetFreshness('gold_fx', snap.goldFxDataAt, fetchNow)
        : 'UNAVAILABLE';

    const hasRealNumeric =
      nextTedpix !== null ||
      nextEqualWeight !== null ||
      nextUsd !== null ||
      nextGold !== null;

    // NEVER stamp actualSource = 'api' when NO real numeric data exists
    const nextActualSource = hasRealNumeric ? 'api' : snap.actualSource;

    const hasAnyUpdate =
      nextTedpix !== snap.tedpixChangePct ||
      nextEqualWeight !== snap.equalWeightChangePct ||
      nextUsd !== snap.usdFreeChangePct ||
      nextGold !== snap.gold18kChangePct ||
      nextClosed !== snap.isBourseClosed ||
      snapSessionStatus !== snap.bourseSessionStatus ||
      nextBourseFreshness !== snap.bourseFreshness ||
      nextGoldFxFreshness !== snap.goldFxFreshness ||
      nextActualSource !== snap.actualSource;

    if (!hasAnyUpdate) continue;

    const [saved] = await db
      .update(schema.marketSnapshots)
      .set({
        tedpixChangePct: nextTedpix,
        equalWeightChangePct: nextEqualWeight,
        isBourseClosed: nextClosed,
        bourseSessionStatus: snapSessionStatus,
        bourseDataAt: nextBourseDataAt,
        bourseFreshness: nextBourseFreshness,
        usdFreeChangePct: nextUsd,
        gold18kChangePct: nextGold,
        goldFxDataAt: nextGoldFxDataAt,
        goldFxFreshness: nextGoldFxFreshness,
        actualSource: nextActualSource,
      })
      .where(
        and(
          eq(schema.marketSnapshots.id, snap.id),
          eq(schema.marketSnapshots.dataOrigin, 'AUTOMATIC')
        )
      )
      .returning();

    if (saved) {
      updatedSnapshot = saved;
      updatedCount++;
    }
  }

  if (updatedCount > 0) {
    await recalculateUserChannelScores(db, userId, {
      incrementRetriesOnMissing: false,
    });
  }

  const partialWarning =
    macro.warnings.length > 0 ? macro.warnings.join(' · ') : undefined;

  let message = 'داده‌های واقعی بازار دریافت و با مهر زمان و تازگی ذخیره شد.';
  if (updatedCount === 0) {
    message = 'تغییر جدیدی برای ثبت روی اسنپ‌شات انتخابی وجود نداشت (مقادیر دستی حفظ شدند).';
  } else if (hasTsetmc && !hasGoldFx) {
    message =
      'شاخص‌های بورس تهران از TSETMC دریافت شد؛ نرخ دلار آزاد و طلا در دسترس نبود و قابل تکمیل دستی است.';
  } else if (!hasTsetmc && hasGoldFx) {
    message =
      'نرخ طلا و ارز دریافت شد؛ شاخص بورس در دسترس نبود و وضعیت جلسه بورس مستقل از فید باقی ماند.';
  }

  return {
    updatedCount,
    snapshot: updatedSnapshot,
    macro,
    partialWarning,
    message,
  };
}

/**
 * 3b. POST /api/analytics/auto-market-reality
 */
router.post(
  '/auto-market-reality',
  asyncHandler(async (req: AnalyticsAuthenticatedRequest, res: Response) => {
    const authCtx = req.authCtx;
    if (!authCtx?.uid) {
      return res.status(401).json({ error: 'احراز هویت نامعتبر است.' });
    }

    try {
      const targetReportId =
        typeof req.body?.reportId === 'string' && req.body.reportId.trim()
          ? req.body.reportId.trim()
          : undefined;

      const result = await autoCalibrateUserMarketReality(
        authCtx.uid,
        authCtx.mode === 'user_token' ? authCtx.email : undefined,
        {
          targetReportId,
          isExplicitAction: true,
        }
      );

      return res.json({
        success:
          result.updatedCount > 0 ||
          result.macro.tedpixChangePct !== null ||
          result.macro.gold18kChangePct !== null,
        updatedCount: result.updatedCount,
        snapshot: result.snapshot,
        macro: result.macro,
        partialWarning: result.partialWarning,
        message: result.message,
      });
    } catch (err) {
      console.error('[POST /api/analytics/auto-market-reality]:', err);
      return sendClassifiedError(res, err, 'market_feed');
    }
  })
);

/**
 * 4. POST /api/analytics/recalculate
 */
router.post('/recalculate', asyncHandler(async (req: AnalyticsAuthenticatedRequest, res: Response) => {
  const authCtx = req.authCtx;
  if (!authCtx?.uid) {
    return res.status(401).json({ error: 'احراز هویت نامعتبر است.' });
  }

  try {
    await upsertSqlUser(authCtx.uid, authCtx.mode === 'user_token' ? authCtx.email : undefined);
    await recalculateUserChannelScores(db, authCtx.uid);
    return res.json({ recalculated: true });
  } catch (err) {
    console.error('[POST /api/analytics/recalculate]:', err);
    return sendClassifiedError(res, err, 'scoring');
  }
}));

/**
 * 5. GET /api/analytics/channels/:channelId
 */
router.get('/channels/:channelId', asyncHandler(async (req: AnalyticsAuthenticatedRequest, res: Response) => {
  const authCtx = req.authCtx;
  if (!authCtx?.uid) {
    return res.status(401).json({ error: 'احراز هویت نامعتبر است.' });
  }

  const channelId = decodeURIComponent(String(req.params.channelId || '')).trim();
  if (!channelId) {
    return res.status(400).json({ error: 'شناسه کانال نامعتبر است.' });
  }

  try {
    const [scoreCard] = await db
      .select()
      .from(schema.channelScores)
      .where(
        and(
          eq(schema.channelScores.userId, authCtx.uid),
          eq(schema.channelScores.channelId, channelId)
        )
      )
      .limit(1);

    if (!scoreCard) {
      return res.status(404).json({ error: 'اطلاعاتی برای این کانال ثبت نشده است.' });
    }

    const history = await db
      .select({
        id: schema.channelEvaluations.id,
        reportId: schema.channelEvaluations.reportId,
        periodLabel: schema.marketSnapshots.periodLabel,
        horizon: schema.channelEvaluations.horizon,
        evaluationStatus: schema.channelEvaluations.evaluationStatus,
        dataOrigin: schema.channelEvaluations.dataOrigin,
        algorithmVersion: schema.channelEvaluations.algorithmVersion,
        retryCount: schema.channelEvaluations.retryCount,
        lastErrorCategory: schema.channelEvaluations.lastErrorCategory,
        evaluationStartedAt: schema.channelEvaluations.evaluationStartedAt,
        baselinePriceAt: schema.channelEvaluations.baselinePriceAt,
        targetPriceAt: schema.channelEvaluations.targetPriceAt,
        messageCount: schema.channelEvaluations.messageCount,
        bourseStance: schema.channelEvaluations.bourseStance,
        goldFxStance: schema.channelEvaluations.goldFxStance,
        macroStance: schema.channelEvaluations.macroStance,
        realizedBoursePct: schema.channelEvaluations.realizedBoursePct,
        realizedGoldFxPct: schema.channelEvaluations.realizedGoldFxPct,
        isContrarianHit: schema.channelEvaluations.isContrarianHit,
        boursePeriodScore: schema.channelEvaluations.boursePeriodScore,
        goldFxPeriodScore: schema.channelEvaluations.goldFxPeriodScore,
        macroPeriodScore: schema.channelEvaluations.macroPeriodScore,
        periodAccuracyScore: schema.channelEvaluations.periodAccuracyScore,
        actualSource: schema.marketSnapshots.actualSource,
        reportTimestamp: schema.channelEvaluations.reportTimestamp,
      })
      .from(schema.channelEvaluations)
      .leftJoin(
        schema.marketSnapshots,
        and(
          eq(schema.channelEvaluations.userId, schema.marketSnapshots.userId),
          eq(schema.channelEvaluations.reportId, schema.marketSnapshots.reportId)
        )
      )
      .where(
        and(
          eq(schema.channelEvaluations.userId, authCtx.uid),
          eq(schema.channelEvaluations.channelId, channelId)
        )
      )
      .orderBy(
        desc(schema.channelEvaluations.reportTimestamp),
        asc(schema.channelEvaluations.horizon)
      )
      .limit(60);

    return res.json({
      channel: scoreCard,
      history,
    });
  } catch (err) {
    console.error('[GET /api/analytics/channels/:channelId]:', err);
    return sendClassifiedError(res, err, 'db');
  }
}));

export default router;
