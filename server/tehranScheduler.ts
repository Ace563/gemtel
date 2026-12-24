import { and, desc, eq } from 'drizzle-orm';
import { db, withDbRetry } from '../src/db/index.ts';
import * as schema from '../src/db/schema.ts';
import type {
  AutoScheduleConfig,
  AutoScheduleOverview,
  AutoScheduleRunItem,
  AutoScheduleTriggerSource,
  AutoScheduleType,
  ReportTimeRange,
} from '../src/types/index.ts';

export interface TehranCalendarSnapshot {
  tehranHour: number;
  tehranMinute: number;
  tehranTimeLabel: string;
  gregorianDateKey: string; // YYYY-MM-DD in Asia/Tehran
  yesterdayDateKey: string; // YYYY-MM-DD (yesterday in Asia/Tehran)
  weekdayIndex: number; // 0=Sun..5=Fri..6=Sat
  weekdayLabelFa: string;
  jalaliYear: number;
  jalaliMonth: number;
  jalaliDay: number;
  jalaliDateLabel: string;
  dailyPeriodKey: string;
  weeklyPeriodKey: string;
  monthlyPeriodKey: string;
}

const WEEKDAY_MAP: Record<string, { index: number; fa: string }> = {
  Sun: { index: 0, fa: 'یکشنبه' },
  Mon: { index: 1, fa: 'دوشنبه' },
  Tue: { index: 2, fa: 'سه‌شنبه' },
  Wed: { index: 3, fa: 'چهارشنبه' },
  Thu: { index: 4, fa: 'پنج‌شنبه' },
  Fri: { index: 5, fa: 'جمعه' },
  Sat: { index: 6, fa: 'شنبه' },
};

function toLatinDigits(str: string): string {
  return str.replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
}

export function normalizeNewsSyncInterval(raw: unknown): number {
  const n = Number(raw);
  if (n === 1 || n === 2 || n === 3 || n === 6) return n;
  return 3;
}

export function getTehranCalendarSnapshot(now: Date = new Date()): TehranCalendarSnapshot {
  const gregParts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Tehran',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);

  const getPart = (parts: Intl.DateTimeFormatPart[], t: string) =>
    parts.find((p) => p.type === t)?.value || '';

  const yearStr = getPart(gregParts, 'year');
  const monthStr = getPart(gregParts, 'month');
  const dayStr = getPart(gregParts, 'day');
  const wdShort = getPart(gregParts, 'weekday');
  const hourNum = Number(getPart(gregParts, 'hour')) % 24;
  const minNum = Number(getPart(gregParts, 'minute'));

  const pad2 = (n: number) => String(n).padStart(2, '0');
  const gregorianDateKey = `${yearStr}-${monthStr}-${dayStr}`;
  const weekdayInfo = WEEKDAY_MAP[wdShort] || { index: 6, fa: 'شنبه' };

  const baseDateUtc = new Date(Date.UTC(Number(yearStr), Number(monthStr) - 1, Number(dayStr)));
  const yesterdayUtc = new Date(baseDateUtc.getTime() - 86_400_000);
  const yesterdayDateKey = `${yesterdayUtc.getUTCFullYear()}-${pad2(yesterdayUtc.getUTCMonth() + 1)}-${pad2(yesterdayUtc.getUTCDate())}`;

  const persianParts = new Intl.DateTimeFormat('en-US-u-ca-persian', {
    timeZone: 'Asia/Tehran',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  }).formatToParts(now);

  const jalaliYear = Number(toLatinDigits(getPart(persianParts, 'year').replace(/[^\d]/g, ''))) || 1405;
  const jalaliMonth = Number(toLatinDigits(getPart(persianParts, 'month').replace(/[^\d]/g, ''))) || 1;
  const jalaliDay = Number(toLatinDigits(getPart(persianParts, 'day').replace(/[^\d]/g, ''))) || 1;

  const jalaliDateLabel = new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
    timeZone: 'Asia/Tehran',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(now);

  // Weekly period key anchors to Saturday-through-Friday week in Tehran (Saturday=day 0 of Iranian week)
  const iranDayOffset = (weekdayInfo.index + 1) % 7; // Sat=0, Sun=1, ..., Fri=6
  const fridayUtc = new Date(baseDateUtc.getTime() + (6 - iranDayOffset) * 86_400_000);
  const weeklyPeriodKey = `${fridayUtc.getUTCFullYear()}-${pad2(fridayUtc.getUTCMonth() + 1)}-${pad2(fridayUtc.getUTCDate())}`;

  return {
    tehranHour: hourNum,
    tehranMinute: minNum,
    tehranTimeLabel: `${pad2(hourNum)}:${pad2(minNum)}`,
    gregorianDateKey,
    yesterdayDateKey,
    weekdayIndex: weekdayInfo.index,
    weekdayLabelFa: weekdayInfo.fa,
    jalaliYear,
    jalaliMonth,
    jalaliDay,
    jalaliDateLabel,
    dailyPeriodKey: gregorianDateKey,
    weeklyPeriodKey,
    monthlyPeriodKey: `${jalaliYear}-${pad2(jalaliMonth)}`,
  };
}

export function getNewsSyncPeriodKey(
  snap: TehranCalendarSnapshot,
  intervalHours = 3
): string {
  const safeInterval = normalizeNewsSyncInterval(intervalHours);
  const bucketHour = Math.floor(snap.tehranHour / safeInterval) * safeInterval;
  return `${snap.gregorianDateKey}_H${String(bucketHour).padStart(2, '0')}`;
}

export function scheduleTypeToTimeRange(type: AutoScheduleType): ReportTimeRange {
  if (type === 'weekly') return '7D';
  if (type === 'monthly') return '30D';
  return '24H';
}

function serializeConfig(row: typeof schema.autoScheduleConfigs.$inferSelect): AutoScheduleConfig {
  return {
    id: row.id,
    userId: row.userId,
    newsSyncEnabled: row.newsSyncEnabled,
    newsSyncIntervalHours: normalizeNewsSyncInterval(row.newsSyncIntervalHours),
    dailyEnabled: row.dailyEnabled,
    dailyHour: row.dailyHour,
    dailyMinute: row.dailyMinute,
    weeklyEnabled: row.weeklyEnabled,
    weeklyWeekday: row.weeklyWeekday,
    weeklyHour: row.weeklyHour,
    weeklyMinute: row.weeklyMinute,
    monthlyEnabled: row.monthlyEnabled,
    monthlyJalaliDay: row.monthlyJalaliDay,
    monthlyHour: row.monthlyHour,
    monthlyMinute: row.monthlyMinute,
    syncSources: row.syncSources,
    runPaperTrading: row.runPaperTrading,
    lastCheckedAt: row.lastCheckedAt ? row.lastCheckedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function serializeRun(row: typeof schema.autoScheduleRuns.$inferSelect): AutoScheduleRunItem {
  return {
    id: row.id,
    userId: row.userId,
    scheduleType: row.scheduleType as AutoScheduleType,
    periodKey: row.periodKey,
    timeRange: row.timeRange as ReportTimeRange,
    triggerSource: row.triggerSource as AutoScheduleTriggerSource,
    status: row.status as AutoScheduleRunItem['status'],
    reportId: row.reportId ?? null,
    newMessagesCount: row.newMessagesCount,
    newWebArticlesCount: row.newWebArticlesCount,
    paperSummary: row.paperSummary ?? null,
    errorMessage: row.errorMessage ?? null,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
  };
}

export async function ensureAutoScheduleUser(userId: string, email?: string): Promise<void> {
  const safeEmail = email || `${userId}@firebase.local`;
  await db
    .insert(schema.users)
    .values({ uid: userId, email: safeEmail })
    .onConflictDoUpdate({
      target: schema.users.uid,
      set: { email: safeEmail, updatedAt: new Date() },
    });
}

export async function getOrCreateAutoScheduleConfig(
  userId: string,
  email?: string
): Promise<AutoScheduleConfig> {
  await ensureAutoScheduleUser(userId, email);

  const existing = await db
    .select()
    .from(schema.autoScheduleConfigs)
    .where(eq(schema.autoScheduleConfigs.userId, userId))
    .limit(1);

  if (existing.length > 0) {
    return serializeConfig(existing[0]);
  }

  const [created] = await db
    .insert(schema.autoScheduleConfigs)
    .values({
      userId,
      newsSyncEnabled: true,
      newsSyncIntervalHours: 3,
      dailyEnabled: true,
      dailyHour: 22,
      dailyMinute: 0,
      weeklyEnabled: true,
      weeklyWeekday: 5, // Friday
      weeklyHour: 22,
      weeklyMinute: 15,
      monthlyEnabled: true,
      monthlyJalaliDay: 1,
      monthlyHour: 22,
      monthlyMinute: 30,
      syncSources: true,
      runPaperTrading: true,
    })
    .returning();

  return serializeConfig(created);
}

export async function listAllEnabledAutoScheduleConfigs(): Promise<AutoScheduleConfig[]> {
  const rows = await withDbRetry(() => db.select().from(schema.autoScheduleConfigs), {
    retries: 3,
    baseDelayMs: 1000,
  });
  return rows.map(serializeConfig);
}

export async function updateAutoScheduleConfig(
  userId: string,
  email: string | undefined,
  patch: Partial<{
    newsSyncEnabled: boolean;
    newsSyncIntervalHours: number;
    dailyEnabled: boolean;
    dailyHour: number;
    dailyMinute: number;
    weeklyEnabled: boolean;
    weeklyWeekday: number;
    weeklyHour: number;
    weeklyMinute: number;
    monthlyEnabled: boolean;
    monthlyJalaliDay: number;
    monthlyHour: number;
    monthlyMinute: number;
    syncSources: boolean;
    runPaperTrading: boolean;
  }>
): Promise<AutoScheduleConfig> {
  const current = await getOrCreateAutoScheduleConfig(userId, email);
  const clampInt = (v: unknown, fb: number, min: number, max: number) => {
    const n = Number(v);
    return Number.isInteger(n) ? Math.max(min, Math.min(max, n)) : fb;
  };

  const [updated] = await db
    .update(schema.autoScheduleConfigs)
    .set({
      newsSyncEnabled:
        typeof patch.newsSyncEnabled === 'boolean' ? patch.newsSyncEnabled : current.newsSyncEnabled,
      newsSyncIntervalHours:
        patch.newsSyncIntervalHours !== undefined
          ? normalizeNewsSyncInterval(patch.newsSyncIntervalHours)
          : current.newsSyncIntervalHours,
      dailyEnabled: typeof patch.dailyEnabled === 'boolean' ? patch.dailyEnabled : current.dailyEnabled,
      dailyHour: clampInt(patch.dailyHour, current.dailyHour, 0, 23),
      dailyMinute: clampInt(patch.dailyMinute, current.dailyMinute, 0, 59),
      weeklyEnabled: typeof patch.weeklyEnabled === 'boolean' ? patch.weeklyEnabled : current.weeklyEnabled,
      weeklyWeekday: clampInt(patch.weeklyWeekday, current.weeklyWeekday, 0, 6),
      weeklyHour: clampInt(patch.weeklyHour, current.weeklyHour, 0, 23),
      weeklyMinute: clampInt(patch.weeklyMinute, current.weeklyMinute, 0, 59),
      monthlyEnabled: typeof patch.monthlyEnabled === 'boolean' ? patch.monthlyEnabled : current.monthlyEnabled,
      monthlyJalaliDay: clampInt(patch.monthlyJalaliDay, current.monthlyJalaliDay, 1, 31),
      monthlyHour: clampInt(patch.monthlyHour, current.monthlyHour, 0, 23),
      monthlyMinute: clampInt(patch.monthlyMinute, current.monthlyMinute, 0, 59),
      syncSources: typeof patch.syncSources === 'boolean' ? patch.syncSources : current.syncSources,
      runPaperTrading: typeof patch.runPaperTrading === 'boolean' ? patch.runPaperTrading : current.runPaperTrading,
      updatedAt: new Date(),
    })
    .where(eq(schema.autoScheduleConfigs.userId, userId))
    .returning();

  return serializeConfig(updated);
}

export async function touchAutoScheduleLastChecked(userId: string): Promise<void> {
  await db
    .update(schema.autoScheduleConfigs)
    .set({ lastCheckedAt: new Date() })
    .where(eq(schema.autoScheduleConfigs.userId, userId));
}

export function getDueSchedulesAtTime(
  config: AutoScheduleConfig,
  snap: TehranCalendarSnapshot,
  options?: { includeMissedYesterdayDaily?: boolean }
): Array<{ scheduleType: AutoScheduleType; periodKey: string; timeRange: ReportTimeRange }> {
  const due: Array<{ scheduleType: AutoScheduleType; periodKey: string; timeRange: ReportTimeRange }> = [];
  const currentMinutes = snap.tehranHour * 60 + snap.tehranMinute;

  if (config.newsSyncEnabled) {
    due.push({
      scheduleType: 'news_sync',
      periodKey: getNewsSyncPeriodKey(snap, config.newsSyncIntervalHours),
      timeRange: '24H',
    });
  }

  if (config.dailyEnabled) {
    if (options?.includeMissedYesterdayDaily && snap.yesterdayDateKey) {
      due.push({
        scheduleType: 'daily',
        periodKey: snap.yesterdayDateKey,
        timeRange: '24H',
      });
    }
    const targetMinutes = config.dailyHour * 60 + config.dailyMinute;
    if (currentMinutes >= targetMinutes) {
      due.push({
        scheduleType: 'daily',
        periodKey: snap.dailyPeriodKey,
        timeRange: '24H',
      });
    }
  }

  if (config.weeklyEnabled && snap.weekdayIndex === config.weeklyWeekday) {
    const targetMinutes = config.weeklyHour * 60 + config.weeklyMinute;
    if (currentMinutes >= targetMinutes) {
      due.push({
        scheduleType: 'weekly',
        periodKey: snap.weeklyPeriodKey,
        timeRange: '7D',
      });
    }
  }

  if (config.monthlyEnabled && snap.jalaliDay === config.monthlyJalaliDay) {
    const targetMinutes = config.monthlyHour * 60 + config.monthlyMinute;
    if (currentMinutes >= targetMinutes) {
      due.push({
        scheduleType: 'monthly',
        periodKey: snap.monthlyPeriodKey,
        timeRange: '30D',
      });
    }
  }

  return due;
}

export async function claimAutoScheduleRun(params: {
  userId: string;
  scheduleType: AutoScheduleType;
  periodKey: string;
  timeRange: ReportTimeRange;
  triggerSource: AutoScheduleTriggerSource;
  allowRetryFailed?: boolean;
}): Promise<{ claimed: boolean; runId?: number }> {
  const now = new Date();
  const staleCutoffMs = 10 * 60 * 1000;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await db.transaction(async (tx) => {
        const existing = await tx
          .select()
          .from(schema.autoScheduleRuns)
          .where(
            and(
              eq(schema.autoScheduleRuns.userId, params.userId),
              eq(schema.autoScheduleRuns.scheduleType, params.scheduleType),
              eq(schema.autoScheduleRuns.periodKey, params.periodKey)
            )
          )
          .for('update');

        if (existing.length === 0) {
          const [inserted] = await tx
            .insert(schema.autoScheduleRuns)
            .values({
              userId: params.userId,
              scheduleType: params.scheduleType,
              periodKey: params.periodKey,
              timeRange: params.timeRange,
              triggerSource: params.triggerSource,
              status: 'running',
              startedAt: now,
            })
            .returning();
          return { claimed: true, runId: inserted.id };
        }

        const row = existing[0];
        const isStaleRunning =
          row.status === 'running' && now.getTime() - row.startedAt.getTime() > staleCutoffMs;
        const canRetryFailed = Boolean(params.allowRetryFailed && row.status === 'failed');

        if (isStaleRunning || canRetryFailed || params.triggerSource === 'manual') {
          const [updated] = await tx
            .update(schema.autoScheduleRuns)
            .set({
              triggerSource: params.triggerSource,
              status: 'running',
              errorMessage: null,
              startedAt: now,
              finishedAt: null,
            })
            .where(eq(schema.autoScheduleRuns.id, row.id))
            .returning();
          return { claimed: true, runId: updated.id };
        }

        return { claimed: false };
      });
    } catch (err: any) {
      const code = err?.code || err?.cause?.code;
      if (code === '23505' && attempt === 0) {
        continue;
      }
      throw err;
    }
  }

  return { claimed: false };
}

export async function finishAutoScheduleRun(
  runId: number,
  outcome: {
    status: 'completed' | 'failed';
    reportId?: string | null;
    newMessagesCount?: number;
    newWebArticlesCount?: number;
    paperSummary?: string | null;
    errorMessage?: string | null;
  }
): Promise<void> {
  await db
    .update(schema.autoScheduleRuns)
    .set({
      status: outcome.status,
      reportId: outcome.reportId ?? null,
      newMessagesCount: outcome.newMessagesCount ?? 0,
      newWebArticlesCount: outcome.newWebArticlesCount ?? 0,
      paperSummary: outcome.paperSummary ?? null,
      errorMessage: outcome.errorMessage ? outcome.errorMessage.slice(0, 500) : null,
      finishedAt: new Date(),
    })
    .where(eq(schema.autoScheduleRuns.id, runId));
}

export async function getAutoScheduleOverview(
  userId: string,
  email?: string
): Promise<AutoScheduleOverview> {
  const config = await getOrCreateAutoScheduleConfig(userId, email);
  const runsRows = await db
    .select()
    .from(schema.autoScheduleRuns)
    .where(eq(schema.autoScheduleRuns.userId, userId))
    .orderBy(desc(schema.autoScheduleRuns.startedAt))
    .limit(20);

  const snap = getTehranCalendarSnapshot();
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const nowMinutes = snap.tehranHour * 60 + snap.tehranMinute;

  const safeInterval = normalizeNewsSyncInterval(config.newsSyncIntervalHours);
  const nextBucketHour = (Math.floor(snap.tehranHour / safeInterval) + 1) * safeInterval;
  const newsSyncLabel = !config.newsSyncEnabled
    ? 'غیرفعال'
    : nextBucketHour < 24
      ? `امروز ساعت ${pad2(nextBucketHour)}:00`
      : 'فردا ساعت 00:00';

  const dailyLabel = !config.dailyEnabled
    ? 'غیرفعال'
    : nowMinutes < config.dailyHour * 60 + config.dailyMinute
      ? `امروز ساعت ${pad2(config.dailyHour)}:${pad2(config.dailyMinute)}`
      : `فردا ساعت ${pad2(config.dailyHour)}:${pad2(config.dailyMinute)}`;

  const weeklyTargetTime = `${pad2(config.weeklyHour)}:${pad2(config.weeklyMinute)}`;
  const weeklyLabel = !config.weeklyEnabled
    ? 'غیرفعال'
    : snap.weekdayIndex === config.weeklyWeekday &&
        nowMinutes < config.weeklyHour * 60 + config.weeklyMinute
      ? `امروز (جمعه) ساعت ${weeklyTargetTime}`
      : `جمعه بعدی ساعت ${weeklyTargetTime}`;

  const monthlyTargetTime = `${pad2(config.monthlyHour)}:${pad2(config.monthlyMinute)}`;
  const monthlyLabel = !config.monthlyEnabled
    ? 'غیرفعال'
    : snap.jalaliDay === config.monthlyJalaliDay &&
        nowMinutes < config.monthlyHour * 60 + config.monthlyMinute
      ? `امروز (اول ماه شمسی) ساعت ${monthlyTargetTime}`
      : `یکم ماه شمسی بعدی ساعت ${monthlyTargetTime}`;

  return {
    config,
    runs: runsRows.map(serializeRun),
    tehranNow: {
      tehranTimeLabel: snap.tehranTimeLabel,
      jalaliDateLabel: snap.jalaliDateLabel,
      jalaliYear: snap.jalaliYear,
      jalaliMonth: snap.jalaliMonth,
      jalaliDay: snap.jalaliDay,
      weekdayIndex: snap.weekdayIndex,
      weekdayLabelFa: snap.weekdayLabelFa,
    },
    nextRuns: {
      newsSync: newsSyncLabel,
      daily: dailyLabel,
      weekly: weeklyLabel,
      monthly: monthlyLabel,
    },
  };
}
