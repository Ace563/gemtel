import { db } from '../src/db/index.ts';
import * as schema from '../src/db/schema.ts';
import { recalculateUserChannelScores, type HorizonType } from './scoringEngine.ts';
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
  leadingSector: string | null;
  memorySummary: string;
  channelStances: ExtractedChannelStance[];
}

const HORIZONS: { key: HorizonType; weight: number }[] = [
  { key: '24h', weight: 0.5 },
  { key: '3d', weight: 0.3 },
  { key: '7d', weight: 0.2 },
];

const clamp = (val: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, val));

/**
 * Non-blocking persistence hook executed right after a new Gemini report is saved to Firestore.
 */
export async function recordReportAnalyticsAndStances(
  payload: GeneratedReportAnalyticsPayload
): Promise<void> {
  try {
    const safeEmail = payload.userEmail || `${payload.userId}@firebase.local`;
    await db
      .insert(schema.users)
      .values({ uid: payload.userId, email: safeEmail })
      .onConflictDoUpdate({
        target: schema.users.uid,
        set: { email: safeEmail, updatedAt: new Date() },
      });

    await db
      .insert(schema.marketSnapshots)
      .values({
        userId: payload.userId,
        reportId: payload.reportId,
        periodLabel: payload.periodLabel,
        reportTimestamp: payload.reportTimestamp,
        bourseScore: clamp(payload.bourseScore, -100, 100),
        goldFxScore: clamp(payload.goldFxScore, -100, 100),
        macroRiskScore: clamp(payload.macroRiskScore, -100, 100),
        isBourseClosed: Boolean(payload.isBourseClosed),
        leadingSector: payload.leadingSector || null,
        memorySummary: payload.memorySummary.slice(0, 600),
      })
      .onConflictDoNothing({
        target: [schema.marketSnapshots.userId, schema.marketSnapshots.reportId],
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
          evaluationStatus: 'pending_horizon',
          messageCount: Math.max(1, ch.messageCount),
          bourseStance: ch.bourseStance !== null ? clamp(ch.bourseStance, -1, 1) : null,
          goldFxStance: ch.goldFxStance !== null ? clamp(ch.goldFxStance, -1, 1) : null,
          macroStance: ch.macroStance !== null ? clamp(ch.macroStance, -1, 1) : null,
          reportTimestamp: payload.reportTimestamp,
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

    await recalculateUserChannelScores(db, payload.userId);
  } catch (err) {
    console.error('[recordReportAnalyticsAndStances Non-Blocking Error]:', err);
  }
}
