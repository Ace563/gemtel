import { eq, asc } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from '../src/db/schema.ts';
import {
  SCORING_ALGORITHM_VERSION,
  getOutboxConfig,
  isValidTimestamp,
  normalizeEvaluationStatus,
  resolveBourseHorizonSchedule,
  resolveGoldFxHorizonWindow,
  toTehranDayKey,
  validateReturnPct,
  type BackendErrorCategory,
  type EvaluationStatus,
} from './phase1Reliability.ts';

export type HorizonType = '24h' | '3d' | '7d';

const HORIZON_CONFIG: Record<HorizonType, { tradingDays: number; hours: number; weight: number }> = {
  '24h': { tradingDays: 1, hours: 24, weight: 0.5 },
  '3d': { tradingDays: 3, hours: 72, weight: 0.3 },
  '7d': { tradingDays: 7, hours: 168, weight: 0.2 },
};

const ASSET_PARAMS = {
  bourse: { deadzonePct: 0.25, sigmaPct: 1.5 },
  goldFx: { deadzonePct: 0.40, sigmaPct: 2.0 },
  macro: { deadzonePct: 0.35, sigmaPct: 2.0 },
};

const BAYESIAN_K = 8;
const PRIOR_NEUTRAL_SCORE = 50;
const DECAY_LAMBDA = 0.033; // 21-day half-life

const clamp = (val: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, val));

interface DailyRealizedBucket {
  dayKey: string;
  isBourseConfirmedClosed: boolean;
  hasValidBourseReturn: boolean;
  hasStaleBourseOnly: boolean;
  hasInvalidBourseReturn: boolean;
  tedpixChangePct: number | null;
  equalWeightChangePct: number | null;
  bourseDataAt: Date | null;
  hasValidGoldFxReturn: boolean;
  hasStaleGoldFxOnly: boolean;
  hasInvalidGoldFxReturn: boolean;
  usdFreeChangePct: number | null;
  gold18kChangePct: number | null;
  goldFxDataAt: Date | null;
}

function buildDailyRealizedBuckets(
  sortedSnapshots: (typeof schema.marketSnapshots.$inferSelect)[]
): Map<string, DailyRealizedBucket> {
  const byDay = new Map<string, (typeof schema.marketSnapshots.$inferSelect)[]>();

  for (const snap of sortedSnapshots) {
    if (!isValidTimestamp(snap.reportTimestamp)) continue;
    const key = toTehranDayKey(snap.reportTimestamp);
    const list = byDay.get(key) ?? [];
    list.push(snap);
    byDay.set(key, list);
  }

  const buckets = new Map<string, DailyRealizedBucket>();

  for (const [dayKey, snaps] of byDay.entries()) {
    const manualSnaps = snaps.filter((s) => s.dataOrigin === 'MANUAL_CALIBRATION');
    const ordered = [...snaps].sort((a, b) => {
      const aManual = a.dataOrigin === 'MANUAL_CALIBRATION' ? 1 : 0;
      const bManual = b.dataOrigin === 'MANUAL_CALIBRATION' ? 1 : 0;
      if (aManual !== bManual) return aManual - bManual;
      return new Date(a.reportTimestamp).getTime() - new Date(b.reportTimestamp).getTime();
    });

    const isBourseConfirmedClosed =
      manualSnaps.length > 0
        ? manualSnaps[manualSnaps.length - 1].bourseSessionStatus === 'CLOSED' ||
          manualSnaps[manualSnaps.length - 1].isBourseClosed
        : snaps.some((s) => s.bourseSessionStatus === 'CLOSED');

    let tedpixChangePct: number | null = null;
    let equalWeightChangePct: number | null = null;
    let bourseDataAt: Date | null = null;
    let hasStaleBourse = false;
    let hasInvalidBourse = false;

    let usdFreeChangePct: number | null = null;
    let gold18kChangePct: number | null = null;
    let goldFxDataAt: Date | null = null;
    let hasStaleGoldFx = false;
    let hasInvalidGoldFx = false;

    for (const s of ordered) {
      const isManual = s.dataOrigin === 'MANUAL_CALIBRATION';

      // Bourse realized returns — NEVER trust STALE or invalid readings
      if (!isBourseConfirmedClosed) {
        const bFresh = isManual
          ? s.bourseFreshness !== 'STALE'
          : s.bourseFreshness === 'ACTIVE';
        const tedRes = validateReturnPct(s.tedpixChangePct, 'bourse');
        const eqRes = validateReturnPct(s.equalWeightChangePct, 'bourse');

        if (tedRes.kind === 'invalid' || eqRes.kind === 'invalid') {
          hasInvalidBourse = true;
        } else if (tedRes.kind === 'valid' || eqRes.kind === 'valid') {
          if (bFresh) {
            if (tedRes.kind === 'valid') tedpixChangePct = tedRes.value;
            if (eqRes.kind === 'valid') equalWeightChangePct = eqRes.value;
            bourseDataAt = isValidTimestamp(s.bourseDataAt)
              ? new Date(s.bourseDataAt)
              : new Date(s.reportTimestamp);
          } else if (s.bourseFreshness === 'STALE') {
            hasStaleBourse = true;
          }
        }
      }

      // Gold/FX realized returns — independent freshness check
      const gFresh = isManual
        ? s.goldFxFreshness !== 'STALE'
        : s.goldFxFreshness === 'ACTIVE';
      const usdRes = validateReturnPct(s.usdFreeChangePct, 'goldFx');
      const goldRes = validateReturnPct(s.gold18kChangePct, 'goldFx');

      if (usdRes.kind === 'invalid' || goldRes.kind === 'invalid') {
        hasInvalidGoldFx = true;
      } else if (usdRes.kind === 'valid' || goldRes.kind === 'valid') {
        if (gFresh) {
          if (usdRes.kind === 'valid') usdFreeChangePct = usdRes.value;
          if (goldRes.kind === 'valid') gold18kChangePct = goldRes.value;
          goldFxDataAt = isValidTimestamp(s.goldFxDataAt)
            ? new Date(s.goldFxDataAt)
            : new Date(s.reportTimestamp);
        } else if (s.goldFxFreshness === 'STALE') {
          hasStaleGoldFx = true;
        }
      }
    }

    const hasValidBourseReturn =
      !isBourseConfirmedClosed && (tedpixChangePct !== null || equalWeightChangePct !== null);
    const hasValidGoldFxReturn = usdFreeChangePct !== null || gold18kChangePct !== null;

    buckets.set(dayKey, {
      dayKey,
      isBourseConfirmedClosed,
      hasValidBourseReturn,
      hasStaleBourseOnly: !hasValidBourseReturn && hasStaleBourse,
      hasInvalidBourseReturn: !hasValidBourseReturn && hasInvalidBourse,
      tedpixChangePct,
      equalWeightChangePct,
      bourseDataAt,
      hasValidGoldFxReturn,
      hasStaleGoldFxOnly: !hasValidGoldFxReturn && hasStaleGoldFx,
      hasInvalidGoldFxReturn: !hasValidGoldFxReturn && hasInvalidGoldFx,
      usdFreeChangePct,
      gold18kChangePct,
      goldFxDataAt,
    });
  }

  return buckets;
}

function scoreSingleDomain(
  stance: number,
  realizedPct: number,
  params: { deadzonePct: number; sigmaPct: number }
): { score: number; isDirectionalHit: boolean } {
  const absMove = Math.abs(realizedPct);
  const absStance = Math.abs(stance);

  if (absMove <= params.deadzonePct) {
    if (absStance <= 0.2) {
      const neutralScore = 85 + 15 * (1 - absStance / 0.2);
      return { score: clamp(neutralScore, 0, 100), isDirectionalHit: true };
    }
    const overconfidencePenalty = 55 - 25 * absStance;
    return { score: clamp(overconfidencePenalty, 0, 100), isDirectionalHit: false };
  }

  const rawScore = 50 + 50 * stance * Math.tanh(realizedPct / params.sigmaPct);
  const isDirectionalHit =
    absStance > 0.15 && Math.sign(stance) === Math.sign(realizedPct);

  return { score: clamp(rawScore, 0, 100), isDirectionalHit };
}

function isValidStance(value: number | null): value is number {
  return value !== null && Number.isFinite(value) && value >= -1 && value <= 1;
}

function computePromptWeight(
  adjustedScore: number,
  effectiveSignals: number
): { tier: 'provisional' | 'verified'; weight: number } {
  if (effectiveSignals < BAYESIAN_K) {
    const weight = 0.85 + (clamp(adjustedScore, 0, 100) / 100) * 0.15;
    return { tier: 'provisional', weight: Number(weight.toFixed(3)) };
  }

  const weight = 0.2 + (clamp(adjustedScore, 0, 100) / 100) * 1.3;
  return { tier: 'verified', weight: Number(weight.toFixed(3)) };
}

export interface RecalculateScoresOptions {
  now?: Date;
  algorithmVersion?: string;
  maxMissingRetries?: number;
  incrementRetriesOnMissing?: boolean;
  forceRecomputeCompleted?: boolean;
}

export async function recalculateUserChannelScores(
  db: NodePgDatabase<typeof schema>,
  userId: string,
  options?: RecalculateScoresOptions
): Promise<void> {
  try {
    const snapshots = await db
      .select()
      .from(schema.marketSnapshots)
      .where(eq(schema.marketSnapshots.userId, userId))
      .orderBy(asc(schema.marketSnapshots.reportTimestamp));

    if (snapshots.length === 0) return;

    const dailyBuckets = buildDailyRealizedBuckets(snapshots);
    const confirmedClosedDayKeys = new Set<string>();
    for (const [dayKey, bucket] of dailyBuckets.entries()) {
      if (bucket.isBourseConfirmedClosed) confirmedClosedDayKeys.add(dayKey);
    }

    const evaluations = await db
      .select()
      .from(schema.channelEvaluations)
      .where(eq(schema.channelEvaluations.userId, userId));

    if (evaluations.length === 0) return;

    const nowDate = options?.now ?? new Date();
    const nowMs = nowDate.getTime();
    const algoVersion = options?.algorithmVersion?.trim() || SCORING_ALGORITHM_VERSION;
    const maxMissingRetries = options?.maxMissingRetries ?? getOutboxConfig().maxRetries;
    const incrementRetriesOnMissing = options?.incrementRetriesOnMissing ?? true;

    type EvalUpdatePatch = {
      id: number;
      set: Partial<typeof schema.channelEvaluations.$inferInsert>;
    };

    const pendingUpdates: EvalUpdatePatch[] = [];
    const computedEvaluations = evaluations.map((ev) => ({ ...ev }));

    for (const ev of computedEvaluations) {
      const normalizedStatus = normalizeEvaluationStatus(ev.evaluationStatus);

      // Protect already-COMPLETED evaluations and MANUAL_CALIBRATION rows so their algorithmVersion
      // and historical realized metrics are never silently rewritten by newer algorithm versions.
      if (
        (normalizedStatus === 'COMPLETED' && !options?.forceRecomputeCompleted) ||
        ev.dataOrigin === 'MANUAL_CALIBRATION'
      ) {
        continue;
      }

      if (!isValidTimestamp(ev.reportTimestamp)) {
        ev.evaluationStatus = 'INVALID';
        ev.lastErrorCategory = 'SCORING_ERROR';
        pendingUpdates.push({
          id: ev.id,
          set: {
            evaluationStatus: 'INVALID',
            lastErrorCategory: 'SCORING_ERROR',
          },
        });
        continue;
      }

      // Check for invalid stance bounds
      const invalidBourseStance = ev.bourseStance !== null && !isValidStance(ev.bourseStance);
      const invalidGoldStance = ev.goldFxStance !== null && !isValidStance(ev.goldFxStance);
      const invalidMacroStance = ev.macroStance !== null && !isValidStance(ev.macroStance);
      if (invalidBourseStance || invalidGoldStance || invalidMacroStance) {
        ev.evaluationStatus = 'INVALID';
        ev.lastErrorCategory = 'SCORING_ERROR';
        pendingUpdates.push({
          id: ev.id,
          set: {
            evaluationStatus: 'INVALID',
            lastErrorCategory: 'SCORING_ERROR',
          },
        });
        continue;
      }

      const reportTs = new Date(ev.reportTimestamp);
      const horizon: HorizonType =
        ev.horizon === '3d' || ev.horizon === '7d' ? ev.horizon : '24h';
      const hCfg = HORIZON_CONFIG[horizon];
      const hWeight = hCfg.weight;

      const bourseSchedule = resolveBourseHorizonSchedule(reportTs, hCfg.tradingDays, {
        confirmedClosedDayKeys,
      });
      const goldWindow = resolveGoldFxHorizonWindow(reportTs, hCfg.hours);

      const hasBourseStance = ev.bourseStance !== null;
      const hasGoldFxStance = ev.goldFxStance !== null;

      // Determine whether each applicable domain's target window has completed
      const bourseWindowReady = nowMs >= bourseSchedule.targetSessionEndAt.getTime();
      const goldWindowReady = nowMs >= goldWindow.targetEndAt.getTime();

      const anyApplicableWindowReady =
        (hasBourseStance && bourseWindowReady) || (hasGoldFxStance && goldWindowReady);

      const evalStartedAt = reportTs;
      const baselinePriceAt = hasBourseStance
        ? bourseSchedule.baselinePriceAt
        : goldWindow.baselinePriceAt;
      const targetPriceAt = hasBourseStance
        ? bourseSchedule.targetSessionEndAt
        : goldWindow.targetEndAt;

      if (!anyApplicableWindowReady) {
        const nextStatus: EvaluationStatus = 'PENDING';
        if (
          ev.evaluationStatus !== nextStatus ||
          ev.horizonWeight !== hWeight ||
          !ev.baselinePriceAt ||
          !ev.targetPriceAt
        ) {
          ev.evaluationStatus = nextStatus;
          ev.horizonWeight = hWeight;
          ev.evaluationStartedAt = evalStartedAt;
          ev.baselinePriceAt = baselinePriceAt;
          ev.targetPriceAt = targetPriceAt;
          pendingUpdates.push({
            id: ev.id,
            set: {
              evaluationStatus: nextStatus,
              horizonWeight: hWeight,
              evaluationStartedAt: evalStartedAt,
              baselinePriceAt,
              targetPriceAt,
            },
          });
        }
        continue;
      }

      // Compute realized Bourse return strictly from real, fresh, non-closed scheduled sessions
      let bourseReturnPct: number | null = null;
      let bourseHasInvalid = false;
      if (hasBourseStance && bourseWindowReady) {
        let factor = 1;
        let usedDays = 0;
        for (const dayKey of bourseSchedule.sessionDayKeys) {
          const bucket = dailyBuckets.get(dayKey);
          if (!bucket) continue;
          if (bucket.hasInvalidBourseReturn) {
            bourseHasInvalid = true;
            continue;
          }
          if (!bucket.hasValidBourseReturn) continue;
          const vals = [bucket.tedpixChangePct, bucket.equalWeightChangePct].filter(
            (v): v is number => v !== null
          );
          if (vals.length === 0) continue;
          const dayPct = vals.reduce((a, b) => a + b, 0) / vals.length;
          factor *= 1 + dayPct / 100;
          usedDays++;
        }
        if (usedDays === bourseSchedule.sessionDayKeys.length && usedDays > 0) {
          bourseReturnPct = Number(((factor - 1) * 100).toFixed(4));
        }
      }

      // Compute realized Gold/FX return strictly from real, fresh snapshots inside the horizon window
      let goldFxReturnPct: number | null = null;
      let goldFxHasInvalid = false;
      if (hasGoldFxStance && goldWindowReady) {
        const startDayKey = toTehranDayKey(goldWindow.baselinePriceAt);
        const endDayKey = toTehranDayKey(goldWindow.targetEndAt);
        let factor = 1;
        let usedDays = 0;

        const matchingDays = [...dailyBuckets.values()]
          .filter((b) => b.dayKey > startDayKey && b.dayKey <= endDayKey)
          .sort((a, b) => a.dayKey.localeCompare(b.dayKey));

        for (const bucket of matchingDays) {
          if (bucket.hasInvalidGoldFxReturn) {
            goldFxHasInvalid = true;
            continue;
          }
          if (!bucket.hasValidGoldFxReturn) continue;
          const vals = [bucket.usdFreeChangePct, bucket.gold18kChangePct].filter(
            (v): v is number => v !== null
          );
          if (vals.length === 0) continue;
          const dayPct = vals.reduce((a, b) => a + b, 0) / vals.length;
          factor *= 1 + dayPct / 100;
          usedDays++;
        }

        if (usedDays > 0) {
          goldFxReturnPct = Number(((factor - 1) * 100).toFixed(4));
        }
      }

      // NO consensus fallback scoring — only score domains with genuine non-stale market returns
      const bourseEval =
        hasBourseStance && bourseReturnPct !== null
          ? scoreSingleDomain(ev.bourseStance!, bourseReturnPct, ASSET_PARAMS.bourse)
          : null;

      const goldFxEval =
        hasGoldFxStance && goldFxReturnPct !== null
          ? scoreSingleDomain(ev.goldFxStance!, goldFxReturnPct, ASSET_PARAMS.goldFx)
          : null;

      if (!bourseEval && !goldFxEval) {
        // Explicit invalid market return when no valid fallback exists
        if (bourseHasInvalid || goldFxHasInvalid) {
          ev.evaluationStatus = 'INVALID';
          ev.lastErrorCategory = 'SCORING_ERROR';
          pendingUpdates.push({
            id: ev.id,
            set: {
              evaluationStatus: 'INVALID',
              horizonWeight: hWeight,
              lastErrorCategory: 'SCORING_ERROR',
              evaluationStartedAt: evalStartedAt,
              baselinePriceAt,
              targetPriceAt,
            },
          });
          continue;
        }

        // Wait for real data: stay retryable PENDING until retry exhaustion, then MISSING_DATA
        const nextRetryCount = incrementRetriesOnMissing
          ? (ev.retryCount ?? 0) + 1
          : (ev.retryCount ?? 0);
        const exhausted = nextRetryCount >= maxMissingRetries;
        const nextStatus: EvaluationStatus = exhausted ? 'MISSING_DATA' : 'PENDING';
        const errCat: BackendErrorCategory = 'MARKET_FEED_ERROR';

        ev.evaluationStatus = nextStatus;
        ev.retryCount = nextRetryCount;
        ev.lastErrorCategory = errCat;
        ev.horizonWeight = hWeight;
        ev.evaluationStartedAt = evalStartedAt;
        ev.baselinePriceAt = baselinePriceAt;
        ev.targetPriceAt = targetPriceAt;

        pendingUpdates.push({
          id: ev.id,
          set: {
            evaluationStatus: nextStatus,
            retryCount: nextRetryCount,
            lastErrorCategory: errCat,
            horizonWeight: hWeight,
            realizedBoursePct: bourseReturnPct,
            realizedGoldFxPct: goldFxReturnPct,
            evaluationStartedAt: evalStartedAt,
            baselinePriceAt,
            targetPriceAt,
          },
        });
        continue;
      }

      const validScores = [bourseEval?.score ?? null, goldFxEval?.score ?? null].filter(
        (s): s is number => s !== null
      );
      const periodAccuracyScore =
        validScores.length > 0
          ? validScores.reduce((a, b) => a + b, 0) / validScores.length
          : null;

      ev.evaluationStatus = 'COMPLETED';
      ev.algorithmVersion = algoVersion;
      ev.lastErrorCategory = null;
      ev.horizonWeight = hWeight;
      ev.realizedBoursePct = bourseReturnPct;
      ev.realizedGoldFxPct = goldFxReturnPct;
      ev.boursePeriodScore = bourseEval?.score ?? null;
      ev.goldFxPeriodScore = goldFxEval?.score ?? null;
      ev.macroPeriodScore = null; // No real numeric macro benchmark in Phase 1 (no consensus fallback)
      ev.periodAccuracyScore = periodAccuracyScore;
      ev.isContrarianHit = false;
      ev.evaluationStartedAt = evalStartedAt;
      ev.baselinePriceAt = baselinePriceAt;
      ev.targetPriceAt = targetPriceAt;

      pendingUpdates.push({
        id: ev.id,
        set: {
          evaluationStatus: 'COMPLETED',
          algorithmVersion: algoVersion,
          lastErrorCategory: null,
          horizonWeight: hWeight,
          realizedBoursePct: bourseReturnPct,
          realizedGoldFxPct: goldFxReturnPct,
          boursePeriodScore: bourseEval?.score ?? null,
          goldFxPeriodScore: goldFxEval?.score ?? null,
          macroPeriodScore: null,
          periodAccuracyScore,
          isContrarianHit: false,
          evaluationStartedAt: evalStartedAt,
          baselinePriceAt,
          targetPriceAt,
          evaluatedAt: nowDate,
        },
      });
    }

    const existingScores = await db
      .select()
      .from(schema.channelScores)
      .where(eq(schema.channelScores.userId, userId));

    const prevRowMap = new Map<string, typeof schema.channelScores.$inferSelect>();
    existingScores.forEach((row) => prevRowMap.set(row.channelId, row));

    const byChannel = new Map<string, typeof computedEvaluations>();
    for (const ev of computedEvaluations) {
      const list = byChannel.get(ev.channelId) ?? [];
      list.push(ev);
      byChannel.set(ev.channelId, list);
    }

    const scoreUpserts: (typeof schema.channelScores.$inferInsert)[] = [];

    for (const [channelId, rows] of byChannel.entries()) {
      rows.sort(
        (a, b) => new Date(a.reportTimestamp).getTime() - new Date(b.reportTimestamp).getTime()
      );
      const latestTitle = rows[rows.length - 1].channelTitle;
      const activeRows = rows.filter(
        (r) =>
          normalizeEvaluationStatus(r.evaluationStatus) === 'COMPLETED' &&
          r.periodAccuracyScore !== null
      );

      let overallWeightedSum = 0;
      let overallWeightTotal = 0;
      let effectiveSignals = 0;

      let bourseWeightedSum = 0;
      let bourseWeightTotal = 0;
      let effectiveBourseSignals = 0;

      let goldFxWeightedSum = 0;
      let goldFxWeightTotal = 0;
      let effectiveGoldFxSignals = 0;

      let macroWeightedSum = 0;
      let macroWeightTotal = 0;

      let hitWeightSum = 0;
      let biasWeightedSum = 0;
      let biasWeightTotal = 0;

      for (const r of activeRows) {
        const deltaDays = Math.max(
          0,
          (nowMs - new Date(r.reportTimestamp).getTime()) / (1000 * 60 * 60 * 24)
        );
        const timeDecay = Math.exp(-DECAY_LAMBDA * deltaDays);
        const hWeight = r.horizonWeight;
        const w = timeDecay * hWeight;

        if (r.periodAccuracyScore !== null) {
          overallWeightedSum += w * r.periodAccuracyScore;
          overallWeightTotal += w;
          effectiveSignals += hWeight;

          if (r.periodAccuracyScore >= 55) {
            hitWeightSum += w;
          }
        }

        if (r.boursePeriodScore !== null) {
          bourseWeightedSum += w * r.boursePeriodScore;
          bourseWeightTotal += w;
          effectiveBourseSignals += hWeight;
        }

        if (r.goldFxPeriodScore !== null) {
          goldFxWeightedSum += w * r.goldFxPeriodScore;
          goldFxWeightTotal += w;
          effectiveGoldFxSignals += hWeight;
        }

        if (r.macroPeriodScore !== null) {
          macroWeightedSum += w * r.macroPeriodScore;
          macroWeightTotal += w;
        }

        const stances = [r.bourseStance, r.goldFxStance].filter(
          (s): s is number => s !== null
        );
        if (stances.length > 0) {
          const avgStance = stances.reduce((a, b) => a + b, 0) / stances.length;
          biasWeightedSum += w * avgStance;
          biasWeightTotal += w;
        }
      }

      const overallScore = Number(
        (
          (overallWeightedSum + BAYESIAN_K * PRIOR_NEUTRAL_SCORE) /
          (overallWeightTotal + BAYESIAN_K)
        ).toFixed(1)
      );

      const bourseScore = Number(
        (
          (bourseWeightedSum + BAYESIAN_K * PRIOR_NEUTRAL_SCORE) /
          (bourseWeightTotal + BAYESIAN_K)
        ).toFixed(1)
      );

      const goldFxScore = Number(
        (
          (goldFxWeightedSum + BAYESIAN_K * PRIOR_NEUTRAL_SCORE) /
          (goldFxWeightTotal + BAYESIAN_K)
        ).toFixed(1)
      );

      const macroScore = Number(
        (
          (macroWeightedSum + BAYESIAN_K * PRIOR_NEUTRAL_SCORE) /
          (macroWeightTotal + BAYESIAN_K)
        ).toFixed(1)
      );

      const directionalHitRate = Number(
        (overallWeightTotal > 0 ? (hitWeightSum / overallWeightTotal) * 100 : 50).toFixed(1)
      );

      const avgBias = biasWeightTotal > 0 ? biasWeightedSum / biasWeightTotal : 0;
      const dominantBias: 'bullish' | 'bearish' | 'neutral' =
        avgBias > 0.15 ? 'bullish' : avgBias < -0.15 ? 'bearish' : 'neutral';

      const overallPrompt = computePromptWeight(overallScore, effectiveSignals);
      const boursePrompt = computePromptWeight(bourseScore, effectiveBourseSignals);
      const goldFxPrompt = computePromptWeight(goldFxScore, effectiveGoldFxSignals);

      const prevRow = prevRowMap.get(channelId);
      const previousOverallScore =
        prevRow && Math.abs(overallScore - prevRow.overallScore) >= 0.05
          ? prevRow.overallScore
          : (prevRow?.previousOverallScore ?? null);

      scoreUpserts.push({
        userId,
        channelId,
        channelTitle: latestTitle,
        overallScore,
        previousOverallScore,
        bourseScore,
        goldFxScore,
        macroScore,
        directionalHitRate,
        evaluatedSignals: Number(effectiveSignals.toFixed(1)),
        bourseSignals: Number(effectiveBourseSignals.toFixed(1)),
        goldFxSignals: Number(effectiveGoldFxSignals.toFixed(1)),
        confidenceTier: overallPrompt.tier,
        bourseConfidenceTier: boursePrompt.tier,
        goldFxConfidenceTier: goldFxPrompt.tier,
        dominantBias,
        promptWeight: overallPrompt.weight,
        boursePromptWeight: boursePrompt.weight,
        goldFxPromptWeight: goldFxPrompt.weight,
        lastEvaluatedAt: nowDate,
      });
    }

    await db.transaction(async (tx) => {
      for (const item of pendingUpdates) {
        await tx
          .update(schema.channelEvaluations)
          .set(item.set)
          .where(eq(schema.channelEvaluations.id, item.id));
      }

      for (const row of scoreUpserts) {
        await tx
          .insert(schema.channelScores)
          .values(row)
          .onConflictDoUpdate({
            target: [schema.channelScores.userId, schema.channelScores.channelId],
            set: {
              channelTitle: row.channelTitle,
              overallScore: row.overallScore,
              previousOverallScore: row.previousOverallScore,
              bourseScore: row.bourseScore,
              goldFxScore: row.goldFxScore,
              macroScore: row.macroScore,
              directionalHitRate: row.directionalHitRate,
              evaluatedSignals: row.evaluatedSignals,
              bourseSignals: row.bourseSignals,
              goldFxSignals: row.goldFxSignals,
              confidenceTier: row.confidenceTier,
              bourseConfidenceTier: row.bourseConfidenceTier,
              goldFxConfidenceTier: row.goldFxConfidenceTier,
              dominantBias: row.dominantBias,
              promptWeight: row.promptWeight,
              boursePromptWeight: row.boursePromptWeight,
              goldFxPromptWeight: row.goldFxPromptWeight,
              lastEvaluatedAt: row.lastEvaluatedAt,
            },
          });
      }
    });
  } catch (error) {
    console.error('[recalculateUserChannelScores Error]:', error);
    throw new Error('خطا در بازمحاسبه امتیاز کانال‌ها.', { cause: error });
  }
}
