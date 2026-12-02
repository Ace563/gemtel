import { Router, type Request, type Response } from 'express';
import { and, asc, desc, eq, ilike } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import * as schema from '../src/db/schema.ts';
import { recalculateUserChannelScores, type HorizonType } from './scoringEngine.ts';
import {
  listReportsFromFirestore,
  type FirestoreAuthContext,
} from './firestoreStore.ts';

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
    throw new Error('خطا در همگام‌سازی پروفایل تحلیلی کاربر.', { cause: error });
  }
}

/**
 * 1. GET /api/analytics/overview
 */
router.get('/overview', async (req: AnalyticsAuthenticatedRequest, res: Response) => {
  const authCtx = req.authCtx;
  if (!authCtx?.uid) {
    return res.status(401).json({ error: 'احراز هویت نامعتبر است.' });
  }

  try {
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

    const channels = await db
      .select()
      .from(schema.channelScores)
      .where(and(...conditions))
      .orderBy(orderColumn);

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
    });
  } catch (err) {
    console.error('[GET /api/analytics/overview]:', err);
    return res.status(503).json({
      error: 'امکان دریافت داده‌های تحلیلی در حال حاضر وجود ندارد.',
      sqlUnavailable: true,
    });
  }
});

/**
 * 2. POST /api/analytics/sync (Batch Size = 5, reads from authenticated Firestore user context, never fabricates old stances)
 */
router.post('/sync', async (req: AnalyticsAuthenticatedRequest, res: Response) => {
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
          isBourseClosed: Boolean(report.bourseMarketStatus?.isWeekendHoliday),
          leadingSector: report.leadingIndustry?.name || null,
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
            evaluationStatus: 'pending_horizon',
            messageCount,
            bourseStance: bourseStance !== null ? clamp(bourseStance, -1, 1) : null,
            goldFxStance: goldFxStance !== null ? clamp(goldFxStance, -1, 1) : null,
            macroStance: macroStance !== null ? clamp(macroStance, -1, 1) : null,
            reportTimestamp: validTimestamp,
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
    return res.status(503).json({
      error: 'خطا در همگام‌سازی سوابق تحلیلی.',
      sqlUnavailable: true,
    });
  }
});

/**
 * 3. POST /api/analytics/market-reality
 */
router.post('/market-reality', async (req: AnalyticsAuthenticatedRequest, res: Response) => {
  const authCtx = req.authCtx;
  if (!authCtx?.uid) {
    return res.status(401).json({ error: 'احراز هویت نامعتبر است.' });
  }

  try {
    await upsertSqlUser(authCtx.uid, authCtx.mode === 'user_token' ? authCtx.email : undefined);

    const { reportId } = req.body || {};
    const tedpixChangePct = parseNullableNumber(req.body?.tedpixChangePct);
    const equalWeightChangePct = parseNullableNumber(req.body?.equalWeightChangePct);
    const usdFreeChangePct = parseNullableNumber(req.body?.usdFreeChangePct);
    const gold18kChangePct = parseNullableNumber(req.body?.gold18kChangePct);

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

    const isBourseClosed =
      req.body?.isBourseClosed === true ||
      (tedpixChangePct === null &&
        equalWeightChangePct === null &&
        (usdFreeChangePct !== null || gold18kChangePct !== null));

    const [updatedSnapshot] = await db
      .update(schema.marketSnapshots)
      .set({
        tedpixChangePct: isBourseClosed ? null : tedpixChangePct,
        equalWeightChangePct: isBourseClosed ? null : equalWeightChangePct,
        isBourseClosed,
        usdFreeChangePct,
        gold18kChangePct,
        actualSource: 'manual_eod',
      })
      .where(eq(schema.marketSnapshots.id, targetSnap[0].id))
      .returning();

    await recalculateUserChannelScores(db, authCtx.uid);

    return res.json({
      snapshot: updatedSnapshot,
      recalculated: true,
    });
  } catch (err) {
    console.error('[POST /api/analytics/market-reality]:', err);
    return res.status(503).json({
      error: 'ثبت واقعیت بازار ناموفق بود.',
      sqlUnavailable: true,
    });
  }
});

/**
 * 4. POST /api/analytics/recalculate
 */
router.post('/recalculate', async (req: AnalyticsAuthenticatedRequest, res: Response) => {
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
    return res.status(503).json({
      error: 'خطا در بازمحاسبه امتیاز کانال‌ها.',
      sqlUnavailable: true,
    });
  }
});

/**
 * 5. GET /api/analytics/channels/:channelId
 */
router.get('/channels/:channelId', async (req: AnalyticsAuthenticatedRequest, res: Response) => {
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
    return res.status(503).json({
      error: 'خطا در دریافت تاریخچه کانال.',
      sqlUnavailable: true,
    });
  }
});

export default router;
