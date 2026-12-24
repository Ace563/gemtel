import crypto from 'crypto';
import {
  computeOutboxBackoffMs,
  getOutboxConfig,
  type BackendErrorCategory,
  type OutboxStatus,
  classifyBackendError,
} from './phase1Reliability.ts';
import type { GeneratedReportAnalyticsPayload } from './reportAnalyticsHook.ts';

export interface OutboxRecord {
  id: string;
  ownerId: string;
  reportId: string;
  status: OutboxStatus;
  retryCount: number;
  maxRetries: number;
  nextRetryAtMs: number;
  leaseOwner?: string;
  leaseUntilMs: number;
  lastErrorCategory?: BackendErrorCategory;
  lastErrorMessage?: string;
  payloadJson: string;
  syncedAt?: string;
}

export interface SerializedOutboxAnalyticsPayload {
  userId: string;
  userEmail?: string;
  reportId: string;
  periodLabel: string;
  reportTimestampIso: string;
  bourseScore: number;
  goldFxScore: number;
  macroRiskScore: number;
  isBourseClosed: boolean;
  bourseSessionStatus: 'OPEN' | 'CLOSED' | 'UNKNOWN';
  bourseDataAtIso: string | null;
  bourseFreshness: 'ACTIVE' | 'STALE' | 'UNAVAILABLE';
  goldFxDataAtIso: string | null;
  goldFxFreshness: 'ACTIVE' | 'STALE' | 'UNAVAILABLE';
  tedpixChangePct: number | null;
  equalWeightChangePct: number | null;
  usdFreeChangePct: number | null;
  gold18kChangePct: number | null;
  actualSource: 'manual_eod' | 'api' | 'consensus_fallback';
  dataOrigin: 'AUTOMATIC' | 'MANUAL_CALIBRATION';
  algorithmVersion: string;
  leadingSector: string | null;
  memorySummary: string;
  channelStances: GeneratedReportAnalyticsPayload['channelStances'];
}

export function serializeAnalyticsPayloadForOutbox(
  payload: GeneratedReportAnalyticsPayload
): string {
  const obj: SerializedOutboxAnalyticsPayload = {
    userId: payload.userId,
    userEmail: payload.userEmail,
    reportId: payload.reportId,
    periodLabel: payload.periodLabel,
    reportTimestampIso: payload.reportTimestamp.toISOString(),
    bourseScore: payload.bourseScore,
    goldFxScore: payload.goldFxScore,
    macroRiskScore: payload.macroRiskScore,
    isBourseClosed: Boolean(payload.isBourseClosed),
    bourseSessionStatus: payload.bourseSessionStatus || 'UNKNOWN',
    bourseDataAtIso: payload.bourseDataAt ? payload.bourseDataAt.toISOString() : null,
    bourseFreshness: payload.bourseFreshness || 'UNAVAILABLE',
    goldFxDataAtIso: payload.goldFxDataAt ? payload.goldFxDataAt.toISOString() : null,
    goldFxFreshness: payload.goldFxFreshness || 'UNAVAILABLE',
    tedpixChangePct: payload.tedpixChangePct ?? null,
    equalWeightChangePct: payload.equalWeightChangePct ?? null,
    usdFreeChangePct: payload.usdFreeChangePct ?? null,
    gold18kChangePct: payload.gold18kChangePct ?? null,
    actualSource: payload.actualSource || 'consensus_fallback',
    dataOrigin: payload.dataOrigin || 'AUTOMATIC',
    algorithmVersion: payload.algorithmVersion || 'phase1_v1',
    leadingSector: payload.leadingSector ?? null,
    memorySummary: payload.memorySummary.slice(0, 600),
    channelStances: Array.isArray(payload.channelStances) ? payload.channelStances : [],
  };

  let json = JSON.stringify(obj);
  if (json.length <= 59_000) return json;

  obj.channelStances = obj.channelStances.slice(0, 80);
  obj.memorySummary = obj.memorySummary.slice(0, 250);
  json = JSON.stringify(obj);
  return json.slice(0, 59_500);
}

export function deserializeAnalyticsPayloadFromOutbox(
  payloadJson: string
): GeneratedReportAnalyticsPayload {
  const raw = JSON.parse(payloadJson) as SerializedOutboxAnalyticsPayload;
  return {
    userId: String(raw.userId),
    userEmail: raw.userEmail,
    reportId: String(raw.reportId),
    periodLabel: String(raw.periodLabel || ''),
    reportTimestamp: new Date(raw.reportTimestampIso),
    bourseScore: Number(raw.bourseScore ?? 0),
    goldFxScore: Number(raw.goldFxScore ?? 0),
    macroRiskScore: Number(raw.macroRiskScore ?? 0),
    isBourseClosed: Boolean(raw.isBourseClosed),
    bourseSessionStatus: raw.bourseSessionStatus || 'UNKNOWN',
    bourseDataAt: raw.bourseDataAtIso ? new Date(raw.bourseDataAtIso) : null,
    bourseFreshness: raw.bourseFreshness || 'UNAVAILABLE',
    goldFxDataAt: raw.goldFxDataAtIso ? new Date(raw.goldFxDataAtIso) : null,
    goldFxFreshness: raw.goldFxFreshness || 'UNAVAILABLE',
    tedpixChangePct: raw.tedpixChangePct ?? null,
    equalWeightChangePct: raw.equalWeightChangePct ?? null,
    usdFreeChangePct: raw.usdFreeChangePct ?? null,
    gold18kChangePct: raw.gold18kChangePct ?? null,
    actualSource: raw.actualSource || 'consensus_fallback',
    dataOrigin: raw.dataOrigin || 'AUTOMATIC',
    algorithmVersion: raw.algorithmVersion || 'phase1_v1',
    leadingSector: raw.leadingSector ?? null,
    memorySummary: String(raw.memorySummary || ''),
    channelStances: Array.isArray(raw.channelStances) ? raw.channelStances : [],
  };
}

export interface OutboxWorkerAdapters {
  claimLease: (outboxId: string, workerId: string, leaseMs: number, nowMs: number) => Promise<boolean>;
  markSynced: (outboxId: string, workerId: string, syncedAtIso: string) => Promise<void>;
  markFailed: (params: {
    outboxId: string;
    workerId: string;
    nextStatus: 'PENDING' | 'DEAD_LETTER';
    retryCount: number;
    nextRetryAtMs: number;
    errorCategory: BackendErrorCategory;
    errorMessage: string;
  }) => Promise<void>;
  deliverToSql: (payload: GeneratedReportAnalyticsPayload) => Promise<void>;
}

export interface OutboxItemResult {
  outboxId: string;
  outcome: 'SYNCED' | 'LEASE_SKIPPED' | 'NOT_DUE' | 'RETRY_SCHEDULED' | 'DEAD_LETTER' | 'ALREADY_SYNCED';
  retryCount: number;
  nextRetryAtMs?: number;
  errorCategory?: BackendErrorCategory;
}

export async function processOutboxItemWithAdapters(
  item: OutboxRecord,
  workerId: string,
  adapters: OutboxWorkerAdapters,
  options?: {
    nowMs?: number;
    jitterRatio?: number;
  }
): Promise<OutboxItemResult> {
  const nowMs = options?.nowMs ?? Date.now();
  const cfg = getOutboxConfig();

  if (item.status === 'SYNCED') {
    return { outboxId: item.id, outcome: 'ALREADY_SYNCED', retryCount: item.retryCount };
  }
  if (item.status === 'DEAD_LETTER') {
    return { outboxId: item.id, outcome: 'DEAD_LETTER', retryCount: item.retryCount };
  }
  if (item.status === 'PENDING' && item.nextRetryAtMs > nowMs) {
    return {
      outboxId: item.id,
      outcome: 'NOT_DUE',
      retryCount: item.retryCount,
      nextRetryAtMs: item.nextRetryAtMs,
    };
  }
  if (item.status === 'PROCESSING' && item.leaseUntilMs > nowMs) {
    return { outboxId: item.id, outcome: 'LEASE_SKIPPED', retryCount: item.retryCount };
  }

  const leaseAcquired = await adapters.claimLease(item.id, workerId, cfg.leaseMs, nowMs);
  if (!leaseAcquired) {
    return { outboxId: item.id, outcome: 'LEASE_SKIPPED', retryCount: item.retryCount };
  }

  try {
    const payload = deserializeAnalyticsPayloadFromOutbox(item.payloadJson);
    await adapters.deliverToSql(payload);
    await adapters.markSynced(item.id, workerId, new Date(nowMs).toISOString());
    return { outboxId: item.id, outcome: 'SYNCED', retryCount: item.retryCount };
  } catch (err) {
    const classified = classifyBackendError(err, 'db');
    const nextRetryCount = item.retryCount + 1;
    const maxRetries = item.maxRetries || cfg.maxRetries;
    const isDeadLetter = nextRetryCount >= maxRetries;
    const backoffMs = computeOutboxBackoffMs(nextRetryCount, cfg, options?.jitterRatio);
    const nextRetryAtMs = isDeadLetter ? nowMs : nowMs + backoffMs;
    const nextStatus: 'PENDING' | 'DEAD_LETTER' = isDeadLetter ? 'DEAD_LETTER' : 'PENDING';

    await adapters.markFailed({
      outboxId: item.id,
      workerId,
      nextStatus,
      retryCount: nextRetryCount,
      nextRetryAtMs,
      errorCategory: classified.category,
      errorMessage: classified.message.slice(0, 480),
    });

    return {
      outboxId: item.id,
      outcome: isDeadLetter ? 'DEAD_LETTER' : 'RETRY_SCHEDULED',
      retryCount: nextRetryCount,
      nextRetryAtMs: isDeadLetter ? undefined : nextRetryAtMs,
      errorCategory: classified.category,
    };
  }
}

export function generateOutboxWorkerId(prefix = 'worker'): string {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}
