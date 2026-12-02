import { eq, asc } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from '../src/db/schema.ts';

export type HorizonType = '24h' | '3d' | '7d';

const HORIZON_CONFIG: Record<HorizonType, { tradingDays: number; weight: number }> = {
  '24h': { tradingDays: 1, weight: 0.5 },
  '3d': { tradingDays: 3, weight: 0.3 },
  '7d': { tradingDays: 7, weight: 0.2 },
};

const ASSET_PARAMS = {
  bourse: { deadzonePct: 0.25, sigmaPct: 1.5 },
  goldFx: { deadzonePct: 0.40, sigmaPct: 2.0 },
  macro: { deadzonePct: 0.35, sigmaPct: 2.0 },
};

const BAYESIAN_K = 8;
const PRIOR_NEUTRAL_SCORE = 50;
const DECAY_LAMBDA = 0.033; // 21-day half-life

const tehranDayFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Tehran',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function toTehranDayKey(date: Date | string): string {
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) {
    return tehranDayFormatter.format(new Date());
  }
  return tehranDayFormatter.format(parsed);
}

const clamp = (val: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, val));

interface DailyMarketBucket {
  dayKey: string;
  hasManualEod: boolean;
  isBourseClosed: boolean;
  tedpixChangePct: number | null;
  equalWeightChangePct: number | null;
  usdFreeChangePct: number | null;
  gold18kChangePct: number | null;
  avgBourseScore: number;
  avgGoldFxScore: number;
  avgMacroRiskScore: number;
}

/**
 * Aggregate snapshots per Tehran calendar day so multiple 12h reports on the same day
 * never double-multiply that day's realized return.
 */
function buildDailyMarketTimeline(
  sortedSnapshots: (typeof schema.marketSnapshots.$inferSelect)[]
): DailyMarketBucket[] {
  const byDay = new Map<string, (typeof schema.marketSnapshots.$inferSelect)[]>();

  for (const snap of sortedSnapshots) {
    const key = toTehranDayKey(snap.reportTimestamp);
    const list = byDay.get(key) ?? [];
    list.push(snap);
    byDay.set(key, list);
  }

  const timeline: DailyMarketBucket[] = [];

  for (const [dayKey, snaps] of byDay.entries()) {
    const manualSnaps = snaps.filter(
      (s) => s.actualSource === 'manual_eod' || s.actualSource === 'api'
    );
    const hasManualEod = manualSnaps.length > 0;

    const isBourseClosed = hasManualEod
      ? manualSnaps[manualSnaps.length - 1].isBourseClosed
      : snaps.every((s) => s.isBourseClosed);

    const lastNonNull = (
      picker: (s: (typeof snaps)[number]) => number | null
    ): number | null => {
      for (let i = snaps.length - 1; i >= 0; i--) {
        const v = picker(snaps[i]);
        if (v !== null) return v;
      }
      return null;
    };

    const avg = (picker: (s: (typeof snaps)[number]) => number): number =>
      snaps.reduce((acc, s) => acc + picker(s), 0) / snaps.length;

    timeline.push({
      dayKey,
      hasManualEod,
      isBourseClosed,
      tedpixChangePct: isBourseClosed ? null : lastNonNull((s) => s.tedpixChangePct),
      equalWeightChangePct: isBourseClosed ? null : lastNonNull((s) => s.equalWeightChangePct),
      usdFreeChangePct: lastNonNull((s) => s.usdFreeChangePct),
      gold18kChangePct: lastNonNull((s) => s.gold18kChangePct),
      avgBourseScore: avg((s) => s.bourseScore),
      avgGoldFxScore: avg((s) => s.goldFxScore),
      avgMacroRiskScore: avg((s) => s.macroRiskScore),
    });
  }

  return timeline.sort((a, b) => a.dayKey.localeCompare(b.dayKey));
}

function computeForwardHorizonOutcome(
  dailyTimeline: DailyMarketBucket[],
  reportDayIndex: number,
  horizon: HorizonType
): {
  status: 'evaluated' | 'pending_horizon';
  hasManualEod: boolean;
  bourseReturnPct: number | null;
  goldFxReturnPct: number | null;
  consensusBoursePct: number | null;
  consensusGoldFxPct: number | null;
  consensusMacroShiftPct: number | null;
} {
  const { tradingDays } = HORIZON_CONFIG[horizon];
  const reportDay = dailyTimeline[reportDayIndex];
  const futureSlice = dailyTimeline.slice(reportDayIndex + 1, reportDayIndex + 1 + tradingDays);

  if (futureSlice.length < tradingDays) {
    return {
      status: 'pending_horizon',
      hasManualEod: false,
      bourseReturnPct: null,
      goldFxReturnPct: null,
      consensusBoursePct: null,
      consensusGoldFxPct: null,
      consensusMacroShiftPct: null,
    };
  }

  let bourseFactor = 1;
  let activeBourseRealizedDays = 0;
  let consensusBourseSum = 0;
  let activeBourseConsensusDays = 0;

  let goldFxFactor = 1;
  let activeGoldFxRealizedDays = 0;
  let consensusGoldFxSum = 0;

  let macroShiftSum = 0;
  let manualEodDays = 0;

  for (const day of futureSlice) {
    if (day.hasManualEod) {
      manualEodDays++;
    }

    // Bourse only evaluates on non-closed days
    if (!day.isBourseClosed) {
      consensusBourseSum += (day.avgBourseScore / 100) * ASSET_PARAMS.bourse.sigmaPct;
      activeBourseConsensusDays++;

      if (day.tedpixChangePct !== null || day.equalWeightChangePct !== null) {
        const vals = [day.tedpixChangePct, day.equalWeightChangePct].filter(
          (v): v is number => v !== null
        );
        const dayBoursePct = vals.reduce((a, b) => a + b, 0) / vals.length;
        bourseFactor *= 1 + dayBoursePct / 100;
        activeBourseRealizedDays++;
      }
    }

    // Gold/FX operates 7 days a week
    consensusGoldFxSum += (day.avgGoldFxScore / 100) * ASSET_PARAMS.goldFx.sigmaPct;
    if (day.usdFreeChangePct !== null || day.gold18kChangePct !== null) {
      const vals = [day.usdFreeChangePct, day.gold18kChangePct].filter(
        (v): v is number => v !== null
      );
      const dayGoldFxPct = vals.reduce((a, b) => a + b, 0) / vals.length;
      goldFxFactor *= 1 + dayGoldFxPct / 100;
      activeGoldFxRealizedDays++;
    }

    // Macro risk shift relative to report day
    const macroDelta = day.avgMacroRiskScore - reportDay.avgMacroRiskScore;
    macroShiftSum += (macroDelta / 50) * ASSET_PARAMS.macro.sigmaPct;
  }

  return {
    status: 'evaluated',
    hasManualEod: manualEodDays > 0,
    bourseReturnPct:
      activeBourseRealizedDays > 0 ? (bourseFactor - 1) * 100 : null,
    goldFxReturnPct:
      activeGoldFxRealizedDays > 0 ? (goldFxFactor - 1) * 100 : null,
    consensusBoursePct:
      activeBourseConsensusDays > 0 ? consensusBourseSum / activeBourseConsensusDays : null,
    consensusGoldFxPct: consensusGoldFxSum / tradingDays,
    consensusMacroShiftPct: macroShiftSum / tradingDays,
  };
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

function evaluateDomainWithFallback(
  stance: number | null,
  realizedPct: number | null,
  consensusPct: number | null,
  hasManualEod: boolean,
  params: { deadzonePct: number; sigmaPct: number }
): {
  score: number | null;
  isDirectionalHit: boolean;
  isContrarianHit: boolean;
} {
  if (stance === null) {
    return { score: null, isDirectionalHit: false, isContrarianHit: false };
  }

  // When manual EOD is recorded and this market was closed (realizedPct === null),
  // do NOT fall back to consensus — skip evaluation so Bourse analysts aren't penalized on holidays.
  if (hasManualEod) {
    if (realizedPct === null) {
      return { score: null, isDirectionalHit: false, isContrarianHit: false };
    }

    const consensusEval =
      consensusPct !== null ? scoreSingleDomain(stance, consensusPct, params) : null;
    const realityEval = scoreSingleDomain(stance, realizedPct, params);

    let blended = consensusEval
      ? 0.75 * realityEval.score + 0.25 * consensusEval.score
      : realityEval.score;

    const isContrarianHit =
      consensusPct !== null &&
      Math.abs(stance) > 0.25 &&
      Math.abs(consensusPct) > params.deadzonePct &&
      Math.abs(realizedPct) > params.deadzonePct &&
      Math.sign(stance) !== Math.sign(consensusPct) &&
      Math.sign(stance) === Math.sign(realizedPct);

    if (isContrarianHit) {
      blended = clamp(blended + 5, 0, 100);
    }

    return {
      score: blended,
      isDirectionalHit: realityEval.isDirectionalHit,
      isContrarianHit,
    };
  }

  if (consensusPct !== null) {
    const consensusEval = scoreSingleDomain(stance, consensusPct, params);
    return {
      score: consensusEval.score,
      isDirectionalHit: consensusEval.isDirectionalHit,
      isContrarianHit: false,
    };
  }

  return { score: null, isDirectionalHit: false, isContrarianHit: false };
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

export async function recalculateUserChannelScores(
  db: NodePgDatabase<typeof schema>,
  userId: string
): Promise<void> {
  try {
    const snapshots = await db
      .select()
      .from(schema.marketSnapshots)
      .where(eq(schema.marketSnapshots.userId, userId))
      .orderBy(asc(schema.marketSnapshots.reportTimestamp));

    if (snapshots.length === 0) return;

    const dailyTimeline = buildDailyMarketTimeline(snapshots);
    const dayIndexByKey = new Map<string, number>();
    dailyTimeline.forEach((d, idx) => dayIndexByKey.set(d.dayKey, idx));

    const dayKeyByReportId = new Map<string, string>();
    snapshots.forEach((s) => dayKeyByReportId.set(s.reportId, toTehranDayKey(s.reportTimestamp)));

    const evaluations = await db
      .select()
      .from(schema.channelEvaluations)
      .where(eq(schema.channelEvaluations.userId, userId));

    if (evaluations.length === 0) return;

    const nowDate = new Date();
    type EvalUpdatePatch = {
      id: number;
      set: Partial<typeof schema.channelEvaluations.$inferInsert>;
    };

    const pendingUpdates: EvalUpdatePatch[] = [];
    const computedEvaluations = evaluations.map((ev) => ({ ...ev }));

    for (const ev of computedEvaluations) {
      const dayKey = dayKeyByReportId.get(ev.reportId);
      if (!dayKey) continue;

      const dayIdx = dayIndexByKey.get(dayKey);
      if (dayIdx === undefined) continue;

      const horizon: HorizonType =
        ev.horizon === '3d' || ev.horizon === '7d' ? ev.horizon : '24h';
      const hWeight = HORIZON_CONFIG[horizon].weight;
      const outcome = computeForwardHorizonOutcome(dailyTimeline, dayIdx, horizon);

      if (outcome.status === 'pending_horizon') {
        if (ev.evaluationStatus !== 'pending_horizon' || ev.horizonWeight !== hWeight) {
          ev.evaluationStatus = 'pending_horizon';
          ev.horizonWeight = hWeight;
          pendingUpdates.push({
            id: ev.id,
            set: { evaluationStatus: 'pending_horizon', horizonWeight: hWeight },
          });
        }
        continue;
      }

      const bourseEval = evaluateDomainWithFallback(
        ev.bourseStance,
        outcome.bourseReturnPct,
        outcome.consensusBoursePct,
        outcome.hasManualEod,
        ASSET_PARAMS.bourse
      );

      const goldFxEval = evaluateDomainWithFallback(
        ev.goldFxStance,
        outcome.goldFxReturnPct,
        outcome.consensusGoldFxPct,
        outcome.hasManualEod,
        ASSET_PARAMS.goldFx
      );

      const macroEval =
        ev.macroStance !== null && outcome.consensusMacroShiftPct !== null
          ? scoreSingleDomain(ev.macroStance, outcome.consensusMacroShiftPct, ASSET_PARAMS.macro)
          : { score: null, isDirectionalHit: false };

      if (bourseEval.score === null && goldFxEval.score === null && macroEval.score === null) {
        ev.evaluationStatus = 'skipped_holiday';
        ev.realizedBoursePct = outcome.bourseReturnPct;
        ev.realizedGoldFxPct = outcome.goldFxReturnPct;
        pendingUpdates.push({
          id: ev.id,
          set: {
            evaluationStatus: 'skipped_holiday',
            horizonWeight: hWeight,
            realizedBoursePct: outcome.bourseReturnPct,
            realizedGoldFxPct: outcome.goldFxReturnPct,
          },
        });
        continue;
      }

      const validScores = [bourseEval.score, goldFxEval.score].filter(
        (s): s is number => s !== null
      );
      const periodAccuracyScore =
        validScores.length > 0
          ? validScores.reduce((a, b) => a + b, 0) / validScores.length
          : macroEval.score;

      const isContrarian = bourseEval.isContrarianHit || goldFxEval.isContrarianHit;

      ev.evaluationStatus = 'evaluated';
      ev.horizonWeight = hWeight;
      ev.realizedBoursePct = outcome.bourseReturnPct;
      ev.realizedGoldFxPct = outcome.goldFxReturnPct;
      ev.boursePeriodScore = bourseEval.score;
      ev.goldFxPeriodScore = goldFxEval.score;
      ev.macroPeriodScore = macroEval.score;
      ev.periodAccuracyScore = periodAccuracyScore;
      ev.isContrarianHit = isContrarian;

      pendingUpdates.push({
        id: ev.id,
        set: {
          evaluationStatus: 'evaluated',
          horizonWeight: hWeight,
          realizedBoursePct: outcome.bourseReturnPct,
          realizedGoldFxPct: outcome.goldFxReturnPct,
          boursePeriodScore: bourseEval.score,
          goldFxPeriodScore: goldFxEval.score,
          macroPeriodScore: macroEval.score,
          periodAccuracyScore,
          isContrarianHit: isContrarian,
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

    const nowMs = nowDate.getTime();
    const scoreUpserts: (typeof schema.channelScores.$inferInsert)[] = [];

    for (const [channelId, rows] of byChannel.entries()) {
      rows.sort(
        (a, b) => new Date(a.reportTimestamp).getTime() - new Date(b.reportTimestamp).getTime()
      );
      const latestTitle = rows[rows.length - 1].channelTitle;
      const activeRows = rows.filter(
        (r) => r.evaluationStatus === 'evaluated' && r.periodAccuracyScore !== null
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
      const CHUNK_SIZE = 50;
      for (let i = 0; i < pendingUpdates.length; i += CHUNK_SIZE) {
        const chunk = pendingUpdates.slice(i, i + CHUNK_SIZE);
        await Promise.all(
          chunk.map((item) =>
            tx
              .update(schema.channelEvaluations)
              .set(item.set)
              .where(eq(schema.channelEvaluations.id, item.id))
          )
        );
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
