export type EvaluationStatus = 'PENDING' | 'MISSING_DATA' | 'COMPLETED' | 'INVALID';
export type LegacyEvaluationStatus = 'evaluated' | 'pending_horizon' | 'skipped_holiday';
export type StoredEvaluationStatus = EvaluationStatus | LegacyEvaluationStatus;

export type DataOrigin = 'AUTOMATIC' | 'MANUAL_CALIBRATION';
export type MarketSessionStatus = 'OPEN' | 'CLOSED' | 'UNKNOWN';
export type AssetFreshnessStatus = 'ACTIVE' | 'STALE' | 'UNAVAILABLE';
export type BackendErrorCategory = 'DB_ERROR' | 'MARKET_FEED_ERROR' | 'SCORING_ERROR';
export type OutboxStatus = 'PENDING' | 'PROCESSING' | 'SYNCED' | 'DEAD_LETTER';

export const SCORING_ALGORITHM_VERSION = 'phase1_v1';

function parsePositiveIntEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function parseDateListEnv(name: string): Set<string> {
  const raw = process.env[name];
  if (!raw) return new Set();
  const out = new Set<string>();
  for (const token of raw.split(',')) {
    const clean = token.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
      out.add(clean);
    }
  }
  return out;
}

export function getOutboxConfig() {
  return {
    leaseMs: parsePositiveIntEnv('OUTBOX_LEASE_MS', 60_000, 5_000, 10 * 60_000),
    maxRetries: parsePositiveIntEnv('OUTBOX_MAX_RETRIES', 5, 1, 20),
    baseBackoffMs: parsePositiveIntEnv('OUTBOX_BASE_BACKOFF_MS', 30_000, 1_000, 5 * 60_000),
    maxBackoffMs: parsePositiveIntEnv('OUTBOX_MAX_BACKOFF_MS', 900_000, 10_000, 60 * 60_000),
  };
}

export function getStaleThresholds() {
  return {
    bourseActiveMinutes: parsePositiveIntEnv('BOURSE_STALE_MINUTES', 20, 1, 240),
    goldFxActiveMinutes: parsePositiveIntEnv('GOLD_FX_STALE_MINUTES', 60, 1, 360),
    goldFxClosedMaxAgeHours: parsePositiveIntEnv('GOLD_FX_CLOSED_MAX_AGE_HOURS', 24, 1, 168),
  };
}

/**
 * Exponential backoff with short bounded jitter:
 * retry 1 -> ~30s, retry 2 -> ~60s, retry 3 -> ~120s, retry 4 -> ~240s, retry 5 -> ~480s (cap 900s)
 */
export function computeOutboxBackoffMs(
  retryCount: number,
  config = getOutboxConfig(),
  jitterRatio = Math.random()
): number {
  const attempt = Math.max(1, Math.floor(retryCount));
  const raw = Math.min(config.maxBackoffMs, config.baseBackoffMs * Math.pow(2, attempt - 1));
  const safeJitter = Math.max(0, Math.min(1, jitterRatio));
  const jitterMs = Math.round(raw * 0.1 * safeJitter);
  return Math.min(config.maxBackoffMs, raw + jitterMs);
}

/**
 * Normalize legacy evaluation statuses to canonical Phase 1 statuses without rewriting old DB rows.
 */
export function normalizeEvaluationStatus(raw: string | null | undefined): EvaluationStatus {
  if (raw === 'COMPLETED' || raw === 'evaluated') return 'COMPLETED';
  if (raw === 'MISSING_DATA' || raw === 'skipped_holiday') return 'MISSING_DATA';
  if (raw === 'INVALID') return 'INVALID';
  return 'PENDING';
}

export function normalizeLeadingSector(raw: string | null | undefined, maxLen = 80): string | null {
  if (!raw) return null;
  const cleaned = String(raw)
    .replace(/[<>{}\[\]\r\n\t\u0000-\u001F\u007F-\u009F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;
  if (cleaned.length <= maxLen) return cleaned;
  const slice = cleaned.slice(0, maxLen).trim();
  const lastSpace = slice.lastIndexOf(' ');
  return lastSpace >= Math.floor(maxLen * 0.6) ? slice.slice(0, lastSpace).trim() : slice;
}

export type ReturnValidationResult =
  | { kind: 'missing'; value: null }
  | { kind: 'valid'; value: number }
  | { kind: 'invalid'; value: null; reason: string };

const RETURN_BOUNDS = {
  bourse: { min: -25, max: 25 },
  goldFx: { min: -35, max: 35 },
  macro: { min: -100, max: 100 },
} as const;

export function validateReturnPct(
  raw: unknown,
  assetClass: keyof typeof RETURN_BOUNDS
): ReturnValidationResult {
  if (raw === null || raw === undefined || raw === '') {
    return { kind: 'missing', value: null };
  }
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    return { kind: 'invalid', value: null, reason: 'عدد نامعتبر یا غیرمتناهی است.' };
  }
  const bounds = RETURN_BOUNDS[assetClass];
  if (num < bounds.min || num > bounds.max) {
    return {
      kind: 'invalid',
      value: null,
      reason: `مقدار بازده خارج از محدوده منطقی (${bounds.min}% تا ${bounds.max}%) است.`,
    };
  }
  return { kind: 'valid', value: Number(num.toFixed(4)) };
}

export function isValidTimestamp(input: Date | string | null | undefined): input is Date | string {
  if (!input) return false;
  const d = input instanceof Date ? input : new Date(input);
  const ms = d.getTime();
  if (!Number.isFinite(ms)) return false;
  const year = d.getUTCFullYear();
  return year >= 2015 && year <= 2100;
}

const tehranDayFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Tehran',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const tehranPartsFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Tehran',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function getTehranDateParts(date: Date): {
  dayKey: string;
  weekdayShort: string;
  hour: number;
  minute: number;
  minutesSinceMidnight: number;
} {
  const parts = tehranPartsFmt.formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || '';
  const year = get('year');
  const month = get('month');
  const day = get('day');
  const weekdayShort = get('weekday');
  const hour = Number(get('hour')) % 24;
  const minute = Number(get('minute'));
  return {
    dayKey: `${year}-${month}-${day}`,
    weekdayShort,
    hour,
    minute,
    minutesSinceMidnight: hour * 60 + minute,
  };
}

export function toTehranDayKey(date: Date | string): string {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) {
    return tehranDayFmt.format(new Date());
  }
  return tehranDayFmt.format(d);
}

/**
 * Compute Iran Tehran Stock Exchange session status strictly independent of feed availability.
 * Missing market feed data MUST NEVER turn an open weekday into CLOSED.
 */
export function getBourseSessionCalendarStatus(
  date: Date | string,
  options?: {
    extraHolidays?: Set<string>;
    emergencyClosedDates?: Set<string>;
    unknownDates?: Set<string>;
    sessionConfirmedByRealData?: boolean;
    confirmedClosed?: boolean;
  }
): MarketSessionStatus {
  const d = date instanceof Date ? date : new Date(date);
  if (!isValidTimestamp(d)) return 'UNKNOWN';

  const { dayKey, weekdayShort } = getTehranDateParts(d);
  const extraHolidays = options?.extraHolidays ?? parseDateListEnv('BOURSE_EXTRA_HOLIDAYS');
  const emergencyClosed =
    options?.emergencyClosedDates ?? parseDateListEnv('BOURSE_EMERGENCY_CLOSED_DATES');
  const unknownDates = options?.unknownDates ?? parseDateListEnv('BOURSE_UNKNOWN_DATES');

  if (options?.sessionConfirmedByRealData) {
    return 'OPEN';
  }
  if (options?.confirmedClosed) {
    return 'CLOSED';
  }
  if (weekdayShort === 'Thu' || weekdayShort === 'Fri') {
    return 'CLOSED';
  }
  if (extraHolidays.has(dayKey) || emergencyClosed.has(dayKey)) {
    return 'CLOSED';
  }
  if (unknownDates.has(dayKey)) {
    return 'UNKNOWN';
  }
  // Base rule: Sat-Wed in Asia/Tehran is OPEN even when live feed is temporarily down.
  return 'OPEN';
}

/**
 * Compute independent Gold/FX session status (Saturday–Thursday active in Iran).
 */
export function getGoldFxSessionCalendarStatus(
  date: Date | string,
  options?: { extraHolidays?: Set<string> }
): MarketSessionStatus {
  const d = date instanceof Date ? date : new Date(date);
  if (!isValidTimestamp(d)) return 'UNKNOWN';
  const { dayKey, weekdayShort } = getTehranDateParts(d);
  const extraHolidays = options?.extraHolidays ?? parseDateListEnv('BOURSE_EXTRA_HOLIDAYS');
  if (weekdayShort === 'Fri' || extraHolidays.has(dayKey)) {
    return 'CLOSED';
  }
  return 'OPEN';
}

/**
 * Per-asset-class freshness evaluation based on real data timestamp and session state.
 */
export function assessAssetFreshness(
  assetClass: 'bourse' | 'gold_fx',
  dataTimestamp: Date | string | null | undefined,
  now: Date = new Date(),
  sessionStatus?: MarketSessionStatus,
  thresholds = getStaleThresholds()
): AssetFreshnessStatus {
  if (!isValidTimestamp(dataTimestamp)) {
    return 'UNAVAILABLE';
  }
  const dataDate = dataTimestamp instanceof Date ? dataTimestamp : new Date(dataTimestamp);
  const ageMs = Math.max(0, now.getTime() - dataDate.getTime());
  const ageMinutes = ageMs / 60_000;
  const ageHours = ageMs / 3_600_000;

  if (assetClass === 'bourse') {
    const resolvedSession = sessionStatus ?? getBourseSessionCalendarStatus(now);
    const nowParts = getTehranDateParts(now);
    const dataParts = getTehranDateParts(dataDate);
    const isActiveHours =
      resolvedSession === 'OPEN' &&
      nowParts.minutesSinceMidnight >= 9 * 60 &&
      nowParts.minutesSinceMidnight <= 12 * 60 + 30;

    if (isActiveHours) {
      return ageMinutes <= thresholds.bourseActiveMinutes ? 'ACTIVE' : 'STALE';
    }

    // Outside active session hours: data from today's completed session stays ACTIVE until next session
    if (resolvedSession === 'OPEN' && nowParts.minutesSinceMidnight > 12 * 60 + 30) {
      return dataParts.dayKey === nowParts.dayKey ? 'ACTIVE' : 'STALE';
    }

    // Before 09:00 or on closed days: accept last confirmed trading session within 72h (weekend buffer)
    return ageHours <= 96 ? 'ACTIVE' : 'STALE';
  }

  // Gold & FX
  const goldSession = sessionStatus ?? getGoldFxSessionCalendarStatus(now);
  if (goldSession === 'OPEN') {
    return ageMinutes <= thresholds.goldFxActiveMinutes ? 'ACTIVE' : 'STALE';
  }
  return ageHours <= thresholds.goldFxClosedMaxAgeHours ? 'ACTIVE' : 'STALE';
}

function addUtcDaysToDayKey(dayKey: string, deltaDays: number): string {
  const [y, m, d] = dayKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/**
 * Convert a Tehran calendar dayKey + HH:MM (IRST, UTC+03:30 — Iran abolished DST in 2022) to a UTC Date.
 */
export function tehranDayTimeToDate(dayKey: string, hour: number, minute: number): Date {
  const [y, m, d] = dayKey.split('-').map(Number);
  // Tehran is UTC+03:30
  const utcMs = Date.UTC(y, m - 1, d, hour - 3, minute - 30, 0, 0);
  return new Date(utcMs);
}

export interface BourseHorizonSchedule {
  evaluationStartedAt: Date;
  baselineDayKey: string;
  baselinePriceAt: Date;
  targetDayKey: string;
  targetSessionEndAt: Date;
  sessionDayKeys: string[];
}

/**
 * Exact Tehran Bourse trading-session horizon schedule (NEVER naive "72h after report" for 3d).
 *
 * - First valid trading session (`baselineDayKey`): same day if report published before 12:30 IRST on an OPEN day,
 *   otherwise the next OPEN trading session.
 * - `tradingDays` forward sessions counted strictly over OPEN calendar days (skipping weekends/holidays).
 * - Target price timestamp is end-of-session (12:30 IRST) on the target trading day.
 */
export function resolveBourseHorizonSchedule(
  reportTimestamp: Date,
  tradingDays: number,
  options?: {
    extraHolidays?: Set<string>;
    emergencyClosedDates?: Set<string>;
    unknownDates?: Set<string>;
    confirmedClosedDayKeys?: Set<string>;
  }
): BourseHorizonSchedule {
  const parts = getTehranDateParts(reportTimestamp);
  const isOpen = (dayKey: string): boolean => {
    if (options?.confirmedClosedDayKeys?.has(dayKey)) return false;
    const noonUtc = tehranDayTimeToDate(dayKey, 11, 0);
    return getBourseSessionCalendarStatus(noonUtc, options) === 'OPEN';
  };

  let cursor = parts.dayKey;
  if (!(isOpen(cursor) && parts.minutesSinceMidnight < 12 * 60 + 30)) {
    for (let step = 0; step < 30; step++) {
      cursor = addUtcDaysToDayKey(cursor, 1);
      if (isOpen(cursor)) break;
    }
  }

  const baselineDayKey = cursor;
  const baselinePriceAt = tehranDayTimeToDate(baselineDayKey, 12, 30);

  const sessionDayKeys: string[] = [];
  let walk = baselineDayKey;
  for (let guard = 0; guard < 60 && sessionDayKeys.length < tradingDays; guard++) {
    walk = addUtcDaysToDayKey(walk, 1);
    if (isOpen(walk)) {
      sessionDayKeys.push(walk);
    }
  }

  const targetDayKey = sessionDayKeys[sessionDayKeys.length - 1] || baselineDayKey;
  const targetSessionEndAt = tehranDayTimeToDate(targetDayKey, 12, 30);

  return {
    evaluationStartedAt: reportTimestamp,
    baselineDayKey,
    baselinePriceAt,
    targetDayKey,
    targetSessionEndAt,
    sessionDayKeys,
  };
}

export function resolveGoldFxHorizonWindow(
  reportTimestamp: Date,
  horizonHours: number
): {
  evaluationStartedAt: Date;
  baselinePriceAt: Date;
  targetEndAt: Date;
} {
  const targetEndAt = new Date(reportTimestamp.getTime() + horizonHours * 3_600_000);
  return {
    evaluationStartedAt: reportTimestamp,
    baselinePriceAt: reportTimestamp,
    targetEndAt,
  };
}

export interface ClassifiedBackendError {
  category: BackendErrorCategory;
  httpStatus: number;
  message: string;
  sqlUnavailable: boolean;
  retryable: boolean;
}

const DB_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EHOSTUNREACH',
  '57P01',
  '57P02',
  '57P03',
  '08000',
  '08001',
  '08003',
  '08004',
  '08006',
  '53300',
  '40001',
  '40P01',
]);

export function classifyBackendError(
  err: unknown,
  contextHint?: 'db' | 'market_feed' | 'scoring'
): ClassifiedBackendError {
  const anyErr = err as any;
  const explicitCat = anyErr?.errorCategory as BackendErrorCategory | undefined;
  const rawCode = String(anyErr?.code || anyErr?.cause?.code || '');
  const rawMsg = String(anyErr?.message || err || '').toLowerCase();
  const causeMsg = String(anyErr?.cause?.message || '').toLowerCase();
  const combined = `${rawMsg} ${causeMsg}`;

  if (
    explicitCat === 'DB_ERROR' ||
    DB_ERROR_CODES.has(rawCode) ||
    combined.includes('postgres') ||
    combined.includes('cloudsql') ||
    combined.includes('connection terminated') ||
    combined.includes('connect econnrefused') ||
    combined.includes('relation ') && combined.includes('does not exist') ||
    combined.includes('password authentication failed') ||
    combined.includes('too many clients')
  ) {
    return {
      category: 'DB_ERROR',
      httpStatus: 503,
      message: 'اتصال با پایگاه‌داده تحلیلی (PostgreSQL) موقتاً در دسترس نیست.',
      sqlUnavailable: true,
      retryable: true,
    };
  }

  if (
    explicitCat === 'MARKET_FEED_ERROR' ||
    contextHint === 'market_feed' ||
    combined.includes('tsetmc') ||
    combined.includes('tgju') ||
    combined.includes('shakhesban') ||
    combined.includes('fetch failed') ||
    combined.includes('aborted') ||
    combined.includes('timeout')
  ) {
    return {
      category: 'MARKET_FEED_ERROR',
      httpStatus: 502,
      message: 'دریافت داده زنده از منابع بازار موقتاً با خطا مواجه شد.',
      sqlUnavailable: false,
      retryable: true,
    };
  }

  return {
    category: 'SCORING_ERROR',
    httpStatus: 500,
    message: 'خطا در منطق محاسبه یا پردازش تحلیل تاریخی رخ داد.',
    sqlUnavailable: false,
    retryable: false,
  };
}

export function createCategorizedError(
  category: BackendErrorCategory,
  message: string,
  cause?: unknown
): Error & { errorCategory: BackendErrorCategory } {
  const err = new Error(message, cause !== undefined ? { cause } : undefined) as Error & {
    errorCategory: BackendErrorCategory;
  };
  err.errorCategory = category;
  return err;
}
