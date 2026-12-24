import crypto from 'crypto';
import { and, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import * as schema from '../src/db/schema.ts';
import type {
  BrsApiCandle,
  BrsApiCandlestickData,
  BrsApiCodalSyncCheckpoint,
  BrsApiHistoryData,
  BrsApiHistoryRow,
  BrsApiServiceId,
  BrsApiServiceQuotaStatus,
  BrsApiStatusSnapshot,
  BrsApiSymbolDetailData,
  BrsApiSymbolListItem,
  CodalLetterItem,
  PaperMarketTick,
} from '../src/types/index.ts';
import {
  normalizePersianSymbol,
  normalizePersianText,
  parseCodalSearchLetters,
} from './codalService.ts';

// Verified live endpoints on Api.BrsApi.ir (note: BrsApi.ir/Api/... returns 404)
const BRSAPI_INDEX_URL = 'https://Api.BrsApi.ir/Tsetmc/Index.php';
const BRSAPI_ALL_SYMBOLS_URL = 'https://Api.BrsApi.ir/Tsetmc/AllSymbols.php';
const BRSAPI_CODAL_V2_URL = 'https://api.brsapi.ir/Codal/v2/Announcement.php';
const BRSAPI_SYMBOL_URL = 'https://Api.BrsApi.ir/Tsetmc/Symbol.php';
const BRSAPI_HISTORY_URL = 'https://Api.BrsApi.ir/Tsetmc/History.php';
const BRSAPI_CANDLESTICK_URL = 'https://Api.BrsApi.ir/Tsetmc/Candlestick.php';

// Confirmed from brsapi.ir documentation:
// - Account-wide 5-min limit defaults to 300 req / 5 min (shared across key)
// - Minimum spacing between consecutive requests is 300ms for normal accounts
// - Using 400ms conservative server-side pacing to prevent key blocking
export const BRSAPI_MIN_SPACING_MS = 400;
export const BRSAPI_5MIN_WINDOW_MS = 5 * 60 * 1000;
export const BRSAPI_DEFAULT_5MIN_LIMIT = 300;
export const BRSAPI_DAILY_RESET_POLICY = '00:00 به وقت تهران (Asia/Tehran) — مجزا از تاریخ انقضای سرویس';
const CODAL_BASE_AUTO_INTERVAL_MS = 2 * 60 * 60 * 1000; // 2 hours base interval

export interface BrsApiRegistrySeed {
  serviceId: BrsApiServiceId;
  displayNameFa: string;
  dailyLimit: number;
  reservedManual: number;
  enabled: boolean;
  phase: number;
  cacheTtlMarketMs: number;
  cacheTtlOffHoursMs: number;
  policyNote: string;
}

/**
 * Initial backend-configurable registry reflecting the 15 services observed
 * in the real BrsApi.ir account panel. Limits are stored in PostgreSQL and
 * can be updated on the backend without frontend hardcoding.
 */
export const DEFAULT_BRSAPI_REGISTRY: BrsApiRegistrySeed[] = [
  {
    serviceId: 'TSETMC_AllSymbols',
    displayNameFa: 'همه نمادهای بورس',
    dailyLimit: 100,
    reservedManual: 0,
    enabled: true,
    phase: 2,
    cacheTtlMarketMs: 15 * 60 * 1000,
    cacheTtlOffHoursMs: 6 * 60 * 60 * 1000,
    policyNote: 'منبع اصلی قیمت، پایانی، حجم، آستانه مجاز و EPS همه نمادها با ۱ درخواست.',
  },
  {
    serviceId: 'TSETMC_Index',
    displayNameFa: 'شاخص‌های بورس',
    dailyLimit: 100,
    reservedManual: 0,
    enabled: true,
    phase: 2,
    cacheTtlMarketMs: 15 * 60 * 1000,
    cacheTtlOffHoursMs: 6 * 60 * 60 * 1000,
    policyNote: 'شاخص کل، هم‌وزن، ارزش معاملات و وضعیت بازار با کش هوشمند.',
  },
  {
    serviceId: 'CODAL_Announcement',
    displayNameFa: 'اطلاعیه‌های کدال',
    dailyLimit: 20,
    reservedManual: 3,
    enabled: true,
    phase: 2,
    cacheTtlMarketMs: CODAL_BASE_AUTO_INTERVAL_MS,
    cacheTtlOffHoursMs: CODAL_BASE_AUTO_INTERVAL_MS,
    policyNote: 'حداقل ۳ درخواست روزانه به‌صورت اتمیک برای استعلام دستی/ضروری رزرو می‌شود.',
  },
  {
    serviceId: 'TSETMC_Symbol',
    displayNameFa: 'دیتای جامع نماد بورسی',
    dailyLimit: 20,
    reservedManual: 3,
    enabled: true,
    phase: 3,
    cacheTtlMarketMs: 60 * 60 * 1000,
    cacheTtlOffHoursMs: 6 * 60 * 60 * 1000,
    policyNote: 'فاز ۴ فعال — ۱۷ درخواست خودکار روزانه (EOD) و ۳ درخواست رزروشده دستی مستقل.',
  },
  {
    serviceId: 'TSETMC_Nav',
    displayNameFa: 'Nav صندوق‌های ETF بورس',
    dailyLimit: 20,
    reservedManual: 0,
    enabled: false,
    phase: 3,
    cacheTtlMarketMs: 60 * 60 * 1000,
    cacheTtlOffHoursMs: 6 * 60 * 60 * 1000,
    policyNote: 'ثبت‌شده در رجیستری — تا تأیید فازهای بعدی درخواست خودکار ارسال نمی‌شود.',
  },
  {
    serviceId: 'TSETMC_Transaction',
    displayNameFa: 'ریزمعاملات بورس',
    dailyLimit: 20,
    reservedManual: 0,
    enabled: false,
    phase: 3,
    cacheTtlMarketMs: 60 * 60 * 1000,
    cacheTtlOffHoursMs: 6 * 60 * 60 * 1000,
    policyNote: 'ثبت‌شده در رجیستری — تا تأیید فازهای بعدی غیرفعال است.',
  },
  {
    serviceId: 'TSETMC_History',
    displayNameFa: 'دیتای تاریخی بورس',
    dailyLimit: 20,
    reservedManual: 3,
    enabled: true,
    phase: 3,
    cacheTtlMarketMs: 6 * 60 * 60 * 1000,
    cacheTtlOffHoursMs: 24 * 60 * 60 * 1000,
    policyNote: 'فاز ۴ فعال — ۱۷ خودکار (EOD) / ۳ دستی؛ محاسبه میانگین حجم فقط از ۲۰ جلسه تکمیل‌شده.',
  },
  {
    serviceId: 'TSETMC_Candlestick',
    displayNameFa: 'کندل‌استیک بورس',
    dailyLimit: 20,
    reservedManual: 3,
    enabled: true,
    phase: 3,
    cacheTtlMarketMs: 6 * 60 * 60 * 1000,
    cacheTtlOffHoursMs: 24 * 60 * 60 * 1000,
    policyNote: 'فاز ۴ فعال — ۱۷ خودکار (EOD) / ۳ دستی؛ نمودار OHLC با Upsert مشروط به تازگی.',
  },
  {
    serviceId: 'TSETMC_Shareholder',
    displayNameFa: 'سهامداران بورس',
    dailyLimit: 20,
    reservedManual: 0,
    enabled: false,
    phase: 3,
    cacheTtlMarketMs: 6 * 60 * 60 * 1000,
    cacheTtlOffHoursMs: 24 * 60 * 60 * 1000,
    policyNote: 'ثبت‌شده در رجیستری — تا تأیید فازهای بعدی غیرفعال است.',
  },
  {
    serviceId: 'IME_Futures',
    displayNameFa: 'آتی بورس کالا',
    dailyLimit: 20,
    reservedManual: 0,
    enabled: false,
    phase: 3,
    cacheTtlMarketMs: 60 * 60 * 1000,
    cacheTtlOffHoursMs: 6 * 60 * 60 * 1000,
    policyNote: 'ثبت‌شده در رجیستری — تا تأیید فازهای بعدی غیرفعال است.',
  },
  {
    serviceId: 'IME_Option',
    displayNameFa: 'آپشن بورس کالا',
    dailyLimit: 20,
    reservedManual: 0,
    enabled: false,
    phase: 3,
    cacheTtlMarketMs: 60 * 60 * 1000,
    cacheTtlOffHoursMs: 6 * 60 * 60 * 1000,
    policyNote: 'ثبت‌شده در رجیستری — تا تأیید فازهای بعدی غیرفعال است.',
  },
  {
    serviceId: 'IME_Certificate',
    displayNameFa: 'گواهی سپرده کالایی بورس کالا',
    dailyLimit: 20,
    reservedManual: 0,
    enabled: false,
    phase: 3,
    cacheTtlMarketMs: 60 * 60 * 1000,
    cacheTtlOffHoursMs: 6 * 60 * 60 * 1000,
    policyNote: 'ثبت‌شده در رجیستری — تا تأیید فازهای بعدی غیرفعال است.',
  },
  {
    serviceId: 'IME_Fund',
    displayNameFa: 'صندوق‌های کالایی بورس کالا',
    dailyLimit: 20,
    reservedManual: 0,
    enabled: false,
    phase: 3,
    cacheTtlMarketMs: 60 * 60 * 1000,
    cacheTtlOffHoursMs: 6 * 60 * 60 * 1000,
    policyNote: 'ثبت‌شده در رجیستری — تا تأیید فازهای بعدی غیرفعال است.',
  },
  {
    serviceId: 'IME_Physical',
    displayNameFa: 'معاملات فیزیکی بورس کالا',
    dailyLimit: 20,
    reservedManual: 0,
    enabled: false,
    phase: 3,
    cacheTtlMarketMs: 6 * 60 * 60 * 1000,
    cacheTtlOffHoursMs: 24 * 60 * 60 * 1000,
    policyNote: 'ثبت‌شده در رجیستری — تا تأیید فازهای بعدی غیرفعال است.',
  },
  {
    serviceId: 'Market_CGCC',
    displayNameFa: 'کامودیتی',
    dailyLimit: 1500,
    reservedManual: 0,
    enabled: false,
    phase: 3,
    cacheTtlMarketMs: 60 * 60 * 1000,
    cacheTtlOffHoursMs: 6 * 60 * 60 * 1000,
    policyNote: 'ثبت‌شده در رجیستری — تا تأیید فازهای بعدی غیرفعال است.',
  },
];

let registrySeedPromise: Promise<void> | null = null;

function getBrsApiKey(): string | null {
  const key = String(process.env.BRSAPI_KEY || '').trim();
  return key.length >= 8 ? key : null;
}

export function isBrsApiConfigured(): boolean {
  return getBrsApiKey() !== null;
}

function getBrsApiTimeoutMs(): number {
  const raw = Number(process.env.BRSAPI_TIMEOUT_MS || 10000);
  if (!Number.isFinite(raw)) return 10000;
  return Math.max(3000, Math.min(25000, Math.floor(raw)));
}

function redactBrsApiSecrets(text: string): string {
  const key = getBrsApiKey();
  let safe = String(text || '');
  if (key) {
    safe = safe.split(key).join('[REDACTED_BRSAPI_KEY]');
  }
  return safe.replace(/([?&]key=)[^&\s]+/gi, '$1[REDACTED]').slice(0, 320);
}

/**
 * Returns the current date key (YYYY-MM-DD) in Asia/Tehran timezone.
 * Per BrsApi.ir documentation, usage_today resets at 00:00 Asia/Tehran.
 */
export function getTehranDateKey(date = new Date()): string {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tehran',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return fmt.format(date);
}

/**
 * Returns true during Tehran Stock Exchange core trading window:
 * Saturday–Wednesday, 08:45–12:45 Asia/Tehran.
 */
export function isTehranMarketHours(date = new Date()): boolean {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Tehran',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const weekday = parts.find((p) => p.type === 'weekday')?.value || '';
  const hour = Number(parts.find((p) => p.type === 'hour')?.value || 0);
  const minute = Number(parts.find((p) => p.type === 'minute')?.value || 0);

  if (weekday === 'Thu' || weekday === 'Fri') return false;
  const mins = hour * 60 + minute;
  return mins >= 8 * 60 + 45 && mins <= 12 * 60 + 45;
}

function getHoursRemainingUntilTehranMidnight(date = new Date()): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Tehran',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value || 0);
  const minute = Number(parts.find((p) => p.type === 'minute')?.value || 0);
  const elapsedHours = hour + minute / 60;
  return Math.max(0.5, 24 - elapsedHours);
}

function parseFiniteNum(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  const cleaned = normalizePersianText(String(raw)).replace(/,/g, '').replace(/٬/g, '');
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function parseNullableInt(raw: unknown): number | null {
  const n = parseFiniteNum(raw);
  return n !== null ? Math.trunc(n) : null;
}

export const PHASE3_ENABLED_SERVICES = new Set<BrsApiServiceId>([
  'TSETMC_Symbol',
  'TSETMC_History',
  'TSETMC_Candlestick',
]);

export async function ensureBrsApiRegistrySeeded(): Promise<void> {
  if (registrySeedPromise) return registrySeedPromise;
  registrySeedPromise = (async () => {
    for (const item of DEFAULT_BRSAPI_REGISTRY) {
      await db
        .insert(schema.brsapiServiceRegistry)
        .values({
          serviceId: item.serviceId,
          displayNameFa: item.displayNameFa,
          dailyLimit: item.dailyLimit,
          reservedManual: item.reservedManual,
          enabled: item.enabled,
          phase: item.phase,
          cacheTtlMarketMs: item.cacheTtlMarketMs,
          cacheTtlOffHoursMs: item.cacheTtlOffHoursMs,
          policyNote: item.policyNote,
        })
        .onConflictDoNothing({ target: schema.brsapiServiceRegistry.serviceId });

      // Idempotent Phase 2/3 -> Phase 4 upgrade strictly for the 3 symbol services:
      // Sets reservedManual = 3 (17 auto / 3 manual when dailyLimit = 20) ONLY when row is
      // disabled or still on the old Phase 3 manual-only setting (reservedManual >= 20).
      // Never modifies custom dailyLimit and never touches Index / AllSymbols / CODAL.
      if (PHASE3_ENABLED_SERVICES.has(item.serviceId) && item.enabled) {
        await db
          .update(schema.brsapiServiceRegistry)
          .set({
            enabled: true,
            reservedManual: item.reservedManual,
            policyNote: item.policyNote,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(schema.brsapiServiceRegistry.serviceId, item.serviceId),
              or(
                eq(schema.brsapiServiceRegistry.enabled, false),
                sql`${schema.brsapiServiceRegistry.reservedManual} >= 20`
              )
            )
          );
      }
    }
    await db
      .insert(schema.brsapiAccountRateState)
      .values({
        id: 'default',
        usage5min: 0,
        usage5minLimit: BRSAPI_DEFAULT_5MIN_LIMIT,
        windowStartedAt: new Date(),
      })
      .onConflictDoNothing({ target: schema.brsapiAccountRateState.id });
  })().catch((err) => {
    registrySeedPromise = null;
    throw err;
  });
  return registrySeedPromise;
}

/**
 * Allows backend operators/calibration routes to update an endpoint's configured
 * daily limit or manual reserve without redeploying or hardcoding in frontend.
 */
export async function updateBrsApiServiceConfig(
  serviceId: BrsApiServiceId,
  updates: { dailyLimit?: number; reservedManual?: number }
): Promise<void> {
  await ensureBrsApiRegistrySeeded();
  const patch: Partial<typeof schema.brsapiServiceRegistry.$inferInsert> = {
    updatedAt: new Date(),
  };
  if (typeof updates.dailyLimit === 'number' && Number.isFinite(updates.dailyLimit) && updates.dailyLimit >= 0) {
    patch.dailyLimit = Math.floor(updates.dailyLimit);
  }
  if (
    typeof updates.reservedManual === 'number' &&
    Number.isFinite(updates.reservedManual) &&
    updates.reservedManual >= 0
  ) {
    patch.reservedManual = Math.floor(updates.reservedManual);
  }
  await db
    .update(schema.brsapiServiceRegistry)
    .set(patch)
    .where(eq(schema.brsapiServiceRegistry.serviceId, serviceId));
}

export type QuotaReservationResult =
  | {
      ok: true;
      logId: number;
      tehranDateKey: string;
      waitMs: number;
      remainingAfter: number;
      remainingAutoAfter: number;
      dailyLimit: number;
      reservedManual: number;
    }
  | {
      ok: false;
      reason:
        | 'not_configured'
        | 'service_disabled'
        | 'reserved_for_manual'
        | 'daily_quota_exhausted'
        | 'rate_limit_5min'
        | 'registry_missing';
      errorMessage: string;
      retryAfterSec?: number;
    };

/**
 * Atomically reserves 1 HTTP quota slot inside PostgreSQL BEFORE making an outbound call.
 * - Rejects disabled Phase 3+ services unconditionally.
 * - Never pools quota across services.
 * - Enforces reserved manual buffer (e.g. 3 requests/day on CODAL_Announcement).
 * - Enforces account-wide 5-minute window (300/5m default) and >= 400ms spacing.
 * - Concurrent callers serialize on row-level FOR UPDATE locks so no slot is double-booked.
 */
export async function reserveBrsApiQuotaSlot(params: {
  serviceId: BrsApiServiceId;
  mode: 'auto' | 'manual';
  pageNumber?: number | null;
  syncId?: string | null;
  allowMissingKeyForTest?: boolean;
}): Promise<QuotaReservationResult> {
  if (!params.allowMissingKeyForTest && !isBrsApiConfigured()) {
    return {
      ok: false,
      reason: 'not_configured',
      errorMessage: 'کلید سرور BRSAPI_KEY در متغیرهای محیطی تنظیم نشده است.',
    };
  }

  await ensureBrsApiRegistrySeeded();
  const now = new Date();
  const tehranDateKey = getTehranDateKey(now);

  return await db.transaction(async (tx) => {
    const regResult = await tx.execute(sql`
      SELECT service_id, display_name_fa, daily_limit, reserved_manual, enabled
      FROM brsapi_service_registry
      WHERE service_id = ${params.serviceId}
      FOR UPDATE
    `);
    const reg = (regResult as any).rows?.[0];
    if (!reg) {
      return {
        ok: false as const,
        reason: 'registry_missing' as const,
        errorMessage: `سرویس «${params.serviceId}» در رجیستری سهمیه تعریف نشده است.`,
      };
    }

    if (!reg.enabled) {
      return {
        ok: false as const,
        reason: 'service_disabled' as const,
        errorMessage: `سرویس «${reg.display_name_fa}» در فاز دوم غیرفعال است و هیچ درخواست خودکاری به آن ارسال نمی‌شود.`,
      };
    }

    await tx
      .insert(schema.brsapiQuotaLedger)
      .values({
        serviceId: params.serviceId,
        tehranDateKey,
        internalUsed: 0,
        internalAutoUsed: 0,
        internalManualUsed: 0,
        driftCount: 0,
        effectiveUsed: 0,
      })
      .onConflictDoNothing({
        target: [schema.brsapiQuotaLedger.serviceId, schema.brsapiQuotaLedger.tehranDateKey],
      });

    const ledgerRes = await tx.execute(sql`
      SELECT id, internal_used, internal_auto_used, internal_manual_used,
             provider_reported_used, provider_reported_limit, effective_used
      FROM brsapi_quota_ledger
      WHERE service_id = ${params.serviceId} AND tehran_date_key = ${tehranDateKey}
      FOR UPDATE
    `);
    const ledger = (ledgerRes as any).rows?.[0];

    const configuredLimit = Math.max(0, Number(reg.daily_limit));
    const providerLimit =
      ledger.provider_reported_limit !== null && Number(ledger.provider_reported_limit) > 0
        ? Number(ledger.provider_reported_limit)
        : null;
    const effectiveLimit =
      providerLimit !== null ? Math.min(configuredLimit, providerLimit) : configuredLimit;
    const reservedManual = Math.min(effectiveLimit, Math.max(0, Number(reg.reserved_manual)));
    const autoCap = Math.max(0, effectiveLimit - reservedManual);

    const effectiveUsed = Math.max(
      Number(ledger.internal_used || 0),
      Number(ledger.provider_reported_used || 0),
      Number(ledger.effective_used || 0)
    );

    if (effectiveUsed >= effectiveLimit) {
      return {
        ok: false as const,
        reason: 'daily_quota_exhausted' as const,
        errorMessage: `سهمیه روزانه سرویس «${reg.display_name_fa}» (${effectiveUsed}/${effectiveLimit}) به پایان رسیده است. بازنشانی در ۰۰:۰۰ بامداد تهران.`,
      };
    }

    if (params.mode === 'auto' && effectiveUsed >= autoCap) {
      return {
        ok: false as const,
        reason: 'reserved_for_manual' as const,
        errorMessage: `سهمیه خودکار سرویس «${reg.display_name_fa}» تکمیل شده است (${effectiveUsed}/${autoCap}). ${reservedManual} درخواست پایانی برای استعلام دستی/ضروری رزرو مانده است.`,
      };
    }

    // Lock shared account-wide 5-minute rate limiter & spacing clock
    await tx
      .insert(schema.brsapiAccountRateState)
      .values({
        id: 'default',
        usage5min: 0,
        usage5minLimit: BRSAPI_DEFAULT_5MIN_LIMIT,
        windowStartedAt: now,
      })
      .onConflictDoNothing({ target: schema.brsapiAccountRateState.id });

    const rateRes = await tx.execute(sql`
      SELECT usage_5min, usage_5min_limit, window_started_at, last_outbound_at,
             provider_usage_5min_limit
      FROM brsapi_account_rate_state
      WHERE id = 'default'
      FOR UPDATE
    `);
    const rate = (rateRes as any).rows?.[0];

    const windowStartedAtMs = rate.window_started_at
      ? new Date(rate.window_started_at).getTime()
      : now.getTime();
    const isWindowExpired = now.getTime() - windowStartedAtMs >= BRSAPI_5MIN_WINDOW_MS;
    const current5MinUsed = isWindowExpired ? 0 : Number(rate.usage_5min || 0);
    const configured5MinLimit = Math.max(1, Number(rate.usage_5min_limit || BRSAPI_DEFAULT_5MIN_LIMIT));
    const effective5MinLimit =
      rate.provider_usage_5min_limit && Number(rate.provider_usage_5min_limit) > 0
        ? Math.min(configured5MinLimit, Number(rate.provider_usage_5min_limit))
        : configured5MinLimit;

    if (current5MinUsed >= effective5MinLimit) {
      const retryAfterSec = Math.max(
        1,
        Math.ceil((windowStartedAtMs + BRSAPI_5MIN_WINDOW_MS - now.getTime()) / 1000)
      );
      return {
        ok: false as const,
        reason: 'rate_limit_5min' as const,
        retryAfterSec,
        errorMessage: `محدودیت مشترک ۵ دقیقه‌ای حساب (${current5MinUsed}/${effective5MinLimit}) پر شده است. لطفاً ${retryAfterSec} ثانیه صبر کنید.`,
      };
    }

    const lastOutboundMs = rate.last_outbound_at ? new Date(rate.last_outbound_at).getTime() : 0;
    const scheduledMs = Math.max(now.getTime(), lastOutboundMs + BRSAPI_MIN_SPACING_MS);
    const waitMs = Math.max(0, scheduledMs - now.getTime());

    const nextInternalUsed = Number(ledger.internal_used || 0) + 1;
    const nextAutoUsed = Number(ledger.internal_auto_used || 0) + (params.mode === 'auto' ? 1 : 0);
    const nextManualUsed = Number(ledger.internal_manual_used || 0) + (params.mode === 'manual' ? 1 : 0);
    const nextEffectiveUsed = Math.max(effectiveUsed + 1, nextInternalUsed);
    const providerUsedNum =
      ledger.provider_reported_used !== null ? Number(ledger.provider_reported_used) : null;
    const nextDrift = providerUsedNum !== null ? providerUsedNum - nextInternalUsed : 0;

    await tx
      .update(schema.brsapiQuotaLedger)
      .set({
        internalUsed: nextInternalUsed,
        internalAutoUsed: nextAutoUsed,
        internalManualUsed: nextManualUsed,
        effectiveUsed: nextEffectiveUsed,
        driftCount: nextDrift,
        lastRequestAt: now,
        updatedAt: now,
      })
      .where(eq(schema.brsapiQuotaLedger.id, Number(ledger.id)));

    await tx
      .update(schema.brsapiAccountRateState)
      .set({
        usage5min: current5MinUsed + 1,
        windowStartedAt: isWindowExpired ? now : new Date(windowStartedAtMs),
        lastOutboundAt: new Date(scheduledMs),
        updatedAt: now,
      })
      .where(eq(schema.brsapiAccountRateState.id, 'default'));

    const insertedLog = await tx
      .insert(schema.brsapiRequestLog)
      .values({
        serviceId: params.serviceId,
        tehranDateKey,
        mode: params.mode,
        status: 'reserved',
        pageNumber: params.pageNumber ?? null,
        syncId: params.syncId ?? null,
      })
      .returning({ id: schema.brsapiRequestLog.id });

    return {
      ok: true as const,
      logId: insertedLog[0].id,
      tehranDateKey,
      waitMs,
      remainingAfter: Math.max(0, effectiveLimit - nextEffectiveUsed),
      remainingAutoAfter: Math.max(0, autoCap - nextEffectiveUsed),
      dailyLimit: effectiveLimit,
      reservedManual,
    };
  });
}

async function finalizeBrsApiRequestLog(params: {
  logId: number;
  serviceId: BrsApiServiceId;
  tehranDateKey: string;
  status: 'succeeded' | 'failed' | 'timeout' | 'rate_limited';
  httpStatus?: number | null;
  durationMs: number;
  errorSummary?: string | null;
}): Promise<void> {
  const now = new Date();
  const safeErr = params.errorSummary ? redactBrsApiSecrets(params.errorSummary) : null;

  await db
    .update(schema.brsapiRequestLog)
    .set({
      status: params.status,
      httpStatus: params.httpStatus ?? null,
      durationMs: Math.max(0, Math.round(params.durationMs)),
      errorSummary: safeErr,
      completedAt: now,
    })
    .where(eq(schema.brsapiRequestLog.id, params.logId));

  if (params.status === 'succeeded') {
    await db
      .update(schema.brsapiQuotaLedger)
      .set({
        lastSuccessAt: now,
        lastError: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(schema.brsapiQuotaLedger.serviceId, params.serviceId),
          eq(schema.brsapiQuotaLedger.tehranDateKey, params.tehranDateKey)
        )
      );
  } else if (safeErr) {
    await db
      .update(schema.brsapiQuotaLedger)
      .set({
        lastError: safeErr,
        updatedAt: now,
      })
      .where(
        and(
          eq(schema.brsapiQuotaLedger.serviceId, params.serviceId),
          eq(schema.brsapiQuotaLedger.tehranDateKey, params.tehranDateKey)
        )
      );
  }
}

/**
 * Reconciles provider-reported usage/limits (e.g. from CODAL v2 `account` object)
 * against PostgreSQL internal ledger and elevates effectiveUsed high-water mark
 * when external usage or timeout drift is detected.
 */
export async function reconcileBrsApiProviderAccount(params: {
  serviceId: BrsApiServiceId;
  tehranDateKey: string;
  account: Record<string, unknown> | null | undefined;
}): Promise<void> {
  const acc = params.account;
  if (!acc || typeof acc !== 'object') return;

  const providerUsed = parseNullableInt(acc.usage_today);
  const providerLimit = parseNullableInt(acc.usage_today_limit);
  const provider5Min = parseNullableInt(acc.usage_5min);
  const provider5MinLimit = parseNullableInt(acc.usage_5min_limit);
  const accountExp =
    typeof acc.exp === 'string' && acc.exp.trim()
      ? acc.exp.trim().slice(0, 64)
      : null;

  const now = new Date();

  await db.transaction(async (tx) => {
    const ledgerRes = await tx.execute(sql`
      SELECT id, internal_used, effective_used
      FROM brsapi_quota_ledger
      WHERE service_id = ${params.serviceId} AND tehran_date_key = ${params.tehranDateKey}
      FOR UPDATE
    `);
    const ledger = (ledgerRes as any).rows?.[0];
    if (ledger && (providerUsed !== null || providerLimit !== null || accountExp !== null)) {
      const internalUsed = Number(ledger.internal_used || 0);
      const nextEffective =
        providerUsed !== null
          ? Math.max(internalUsed, Number(ledger.effective_used || 0), providerUsed)
          : Math.max(internalUsed, Number(ledger.effective_used || 0));
      const driftCount = providerUsed !== null ? providerUsed - internalUsed : 0;

      await tx
        .update(schema.brsapiQuotaLedger)
        .set({
          ...(providerUsed !== null ? { providerReportedUsed: providerUsed } : {}),
          ...(providerLimit !== null && providerLimit > 0
            ? { providerReportedLimit: providerLimit }
            : {}),
          ...(accountExp !== null ? { accountExp } : {}),
          driftCount,
          effectiveUsed: nextEffective,
          lastReconciledAt: now,
          updatedAt: now,
        })
        .where(eq(schema.brsapiQuotaLedger.id, Number(ledger.id)));
    }

    if (provider5Min !== null || (provider5MinLimit !== null && provider5MinLimit > 0)) {
      await tx
        .update(schema.brsapiAccountRateState)
        .set({
          ...(provider5Min !== null ? { providerUsage5min: provider5Min } : {}),
          ...(provider5MinLimit !== null && provider5MinLimit > 0
            ? { providerUsage5minLimit: provider5MinLimit }
            : {}),
          providerReconciledAt: now,
          updatedAt: now,
        })
        .where(eq(schema.brsapiAccountRateState.id, 'default'));
    }
  });
}

export type BrsApiFetchFn = (input: string, init?: RequestInit) => Promise<Response>;

function classifyProviderHttpError(httpStatus: number, parsed: any): {
  reason: string;
  message: string;
} {
  const providerMsg =
    typeof parsed?.message_error === 'string' && parsed.message_error.trim()
      ? parsed.message_error.trim()
      : typeof parsed?.message === 'string' && parsed.message.trim()
      ? parsed.message.trim()
      : '';
  const lower = providerMsg.toLowerCase();

  if (httpStatus === 429 || parsed?.status === 'rate_limit') {
    return {
      reason: 'rate_limited_429',
      message: providerMsg || 'محدودیت نرخ درخواست BrsApi.ir (HTTP 429).',
    };
  }
  if (
    httpStatus === 401 ||
    lower.includes('invalid key') ||
    lower.includes('api key') ||
    lower.includes('unauthorized') ||
    lower.includes('کلید نامعتبر') ||
    lower.includes('توکن نامعتبر')
  ) {
    return {
      reason: 'invalid_key',
      message: providerMsg || `کلید دسترسی BRSAPI_KEY نامعتبر است (HTTP ${httpStatus}).`,
    };
  }
  if (httpStatus === 403) {
    return {
      reason: 'http_403',
      message: providerMsg || 'دسترسی به این سرویس رد شد (HTTP 403 — بررسی پلن، انقضا یا IP سرور).',
    };
  }
  return {
    reason: 'http_error',
    message: providerMsg || `پاسخ ناموفق از BrsApi.ir (کد HTTP ${httpStatus}).`,
  };
}

async function performGuardedBrsApiGet(params: {
  serviceId: BrsApiServiceId;
  mode: 'auto' | 'manual';
  url: string;
  pageNumber?: number | null;
  syncId?: string | null;
  fetchImpl?: BrsApiFetchFn;
  allowMissingKeyForTest?: boolean;
}): Promise<
  | {
      ok: true;
      httpStatus: number;
      data: any;
      tehranDateKey: string;
      remainingAfter: number;
      remainingAutoAfter: number;
    }
  | {
      ok: false;
      reason: string;
      httpStatus?: number;
      errorMessage: string;
      retryAfterSec?: number;
    }
> {
  const reservation = await reserveBrsApiQuotaSlot({
    serviceId: params.serviceId,
    mode: params.mode,
    pageNumber: params.pageNumber,
    syncId: params.syncId,
    allowMissingKeyForTest: params.allowMissingKeyForTest,
  });

  if (!reservation.ok) {
    return {
      ok: false,
      reason: reservation.reason,
      errorMessage: reservation.errorMessage,
      retryAfterSec: reservation.retryAfterSec,
    };
  }

  if (reservation.waitMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, reservation.waitMs));
  }

  const startedAt = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), getBrsApiTimeoutMs());
  const doFetch = params.fetchImpl || fetch;

  try {
    const res = await doFetch(params.url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        Accept: 'application/json, text/plain, */*',
        'User-Agent': 'GemTel-Market-Server/1.0',
      },
    });
    const rawText = await res.text();
    const durationMs = Date.now() - startedAt;

    let parsed: any = null;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = null;
    }

    // Reconcile account metadata even on 429/error responses when BrsApi provides it
    if (parsed && typeof parsed === 'object' && parsed.account) {
      await reconcileBrsApiProviderAccount({
        serviceId: params.serviceId,
        tehranDateKey: reservation.tehranDateKey,
        account: parsed.account,
      }).catch(() => {});
    }

    if (res.status === 429 || parsed?.status === 'rate_limit') {
      const classified = classifyProviderHttpError(res.status, parsed);
      await finalizeBrsApiRequestLog({
        logId: reservation.logId,
        serviceId: params.serviceId,
        tehranDateKey: reservation.tehranDateKey,
        status: 'rate_limited',
        httpStatus: res.status,
        durationMs,
        errorSummary: classified.message,
      });
      return {
        ok: false,
        reason: classified.reason,
        httpStatus: res.status,
        errorMessage: redactBrsApiSecrets(classified.message),
      };
    }

    if (!res.ok) {
      const classified = classifyProviderHttpError(res.status, parsed);
      await finalizeBrsApiRequestLog({
        logId: reservation.logId,
        serviceId: params.serviceId,
        tehranDateKey: reservation.tehranDateKey,
        status: 'failed',
        httpStatus: res.status,
        durationMs,
        errorSummary: classified.message,
      });
      return {
        ok: false,
        reason: classified.reason,
        httpStatus: res.status,
        errorMessage: redactBrsApiSecrets(classified.message),
      };
    }

    if (parsed === null) {
      const msg = 'قالب JSON دریافتی از BrsApi.ir قابل پردازش نبود.';
      await finalizeBrsApiRequestLog({
        logId: reservation.logId,
        serviceId: params.serviceId,
        tehranDateKey: reservation.tehranDateKey,
        status: 'failed',
        httpStatus: res.status,
        durationMs,
        errorSummary: msg,
      });
      return { ok: false, reason: 'invalid_json', httpStatus: res.status, errorMessage: msg };
    }

    // Some BrsApi endpoints return HTTP 200 with { status: 'error', message_error: '...' }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.status === 'error') {
      const classified = classifyProviderHttpError(401, parsed);
      const errCode = classified.reason === 'invalid_key' ? 'invalid_key' : 'http_error';
      await finalizeBrsApiRequestLog({
        logId: reservation.logId,
        serviceId: params.serviceId,
        tehranDateKey: reservation.tehranDateKey,
        status: 'failed',
        httpStatus: res.status,
        durationMs,
        errorSummary: classified.message,
      });
      return {
        ok: false,
        reason: errCode,
        httpStatus: res.status,
        errorMessage: redactBrsApiSecrets(classified.message),
      };
    }

    await finalizeBrsApiRequestLog({
      logId: reservation.logId,
      serviceId: params.serviceId,
      tehranDateKey: reservation.tehranDateKey,
      status: 'succeeded',
      httpStatus: res.status,
      durationMs,
    });

    return {
      ok: true,
      httpStatus: res.status,
      data: parsed,
      tehranDateKey: reservation.tehranDateKey,
      remainingAfter: reservation.remainingAfter,
      remainingAutoAfter: reservation.remainingAutoAfter,
    };
  } catch (err: any) {
    const durationMs = Date.now() - startedAt;
    const isTimeout = err?.name === 'AbortError' || String(err?.message || '').includes('aborted');
    const msg = isTimeout
      ? 'مهلت ارتباط با BrsApi.ir به پایان رسید (سهمیه به‌دلیل احتمال ثبت در سمت ارائه‌دهنده آزاد نمی‌شود و Retry خودکار انجام نمی‌شود).'
      : redactBrsApiSecrets(err?.message || 'خطای شبکه در ارتباط با BrsApi.ir.');
    await finalizeBrsApiRequestLog({
      logId: reservation.logId,
      serviceId: params.serviceId,
      tehranDateKey: reservation.tehranDateKey,
      status: isTimeout ? 'timeout' : 'failed',
      durationMs,
      errorSummary: msg,
    });
    return {
      ok: false,
      reason: isTimeout ? 'timeout' : 'network_error',
      errorMessage: msg,
    };
  } finally {
    clearTimeout(timeout);
  }
}

function computeChangePctFromDelta(value: number | null, change: number | null): number | null {
  if (value === null || change === null) return null;
  const prev = value - change;
  if (!Number.isFinite(prev) || prev <= 0) return null;
  return Number(((change / prev) * 100).toFixed(2));
}

function getCacheTtlForService(reg: { cacheTtlMarketMs: number; cacheTtlOffHoursMs: number }): number {
  return isTehranMarketHours() ? reg.cacheTtlMarketMs : reg.cacheTtlOffHoursMs;
}

/**
 * Fetches TSE indices (TEDPIX & Equal Weight) from BrsApi.ir using smart SQL caching.
 * Returns cached data with 0 quota consumption while fresh.
 */
export async function fetchBrsApiIndices(options?: {
  force?: boolean;
  mode?: 'auto' | 'manual';
}): Promise<{
  tedpixValue: number | null;
  tedpixChangePct: number | null;
  equalWeightValue: number | null;
  equalWeightChangePct: number | null;
  marketState: string | null;
  sourceDate: string | null;
  sourceTime: string | null;
  fetchedAt: string | null;
  fromCache: boolean;
  error?: string;
}> {
  await ensureBrsApiRegistrySeeded();

  const [regRows, cachedRows] = await Promise.all([
    db
      .select()
      .from(schema.brsapiServiceRegistry)
      .where(eq(schema.brsapiServiceRegistry.serviceId, 'TSETMC_Index'))
      .limit(1),
    db
      .select()
      .from(schema.brsapiMarketIndicesCache)
      .where(eq(schema.brsapiMarketIndicesCache.id, 'latest'))
      .limit(1),
  ]);

  const reg = regRows[0];
  const cached = cachedRows[0];
  const ttlMs = reg ? getCacheTtlForService(reg) : 15 * 60 * 1000;
  const isFresh = cached ? Date.now() - cached.fetchedAt.getTime() < ttlMs : false;

  if (cached && isFresh && !options?.force) {
    return {
      tedpixValue: cached.tedpixValue ?? null,
      tedpixChangePct: cached.tedpixChangePct ?? null,
      equalWeightValue: cached.equalWeightValue ?? null,
      equalWeightChangePct: cached.equalWeightChangePct ?? null,
      marketState: cached.marketState ?? null,
      sourceDate: cached.sourceDate ?? null,
      sourceTime: cached.sourceTime ?? null,
      fetchedAt: cached.fetchedAt.toISOString(),
      fromCache: true,
    };
  }

  const apiKey = getBrsApiKey();
  if (!apiKey) {
    if (cached) {
      return {
        tedpixValue: cached.tedpixValue ?? null,
        tedpixChangePct: cached.tedpixChangePct ?? null,
        equalWeightValue: cached.equalWeightValue ?? null,
        equalWeightChangePct: cached.equalWeightChangePct ?? null,
        marketState: cached.marketState ?? null,
        sourceDate: cached.sourceDate ?? null,
        sourceTime: cached.sourceTime ?? null,
        fetchedAt: cached.fetchedAt.toISOString(),
        fromCache: true,
        error: 'کلید BRSAPI_KEY تنظیم نشده است (آخرین داده کش‌شده نمایش داده می‌شود).',
      };
    }
    return {
      tedpixValue: null,
      tedpixChangePct: null,
      equalWeightValue: null,
      equalWeightChangePct: null,
      marketState: null,
      sourceDate: null,
      sourceTime: null,
      fetchedAt: null,
      fromCache: false,
      error: 'کلید BRSAPI_KEY در محیط سرور تنظیم نشده است.',
    };
  }

  const url = `${BRSAPI_INDEX_URL}?key=${encodeURIComponent(apiKey)}&type=1`;
  const resp = await performGuardedBrsApiGet({
    serviceId: 'TSETMC_Index',
    mode: options?.mode || 'auto',
    url,
  });

  if (!resp.ok) {
    if (cached) {
      return {
        tedpixValue: cached.tedpixValue ?? null,
        tedpixChangePct: cached.tedpixChangePct ?? null,
        equalWeightValue: cached.equalWeightValue ?? null,
        equalWeightChangePct: cached.equalWeightChangePct ?? null,
        marketState: cached.marketState ?? null,
        sourceDate: cached.sourceDate ?? null,
        sourceTime: cached.sourceTime ?? null,
        fetchedAt: cached.fetchedAt.toISOString(),
        fromCache: true,
        error: resp.errorMessage,
      };
    }
    return {
      tedpixValue: null,
      tedpixChangePct: null,
      equalWeightValue: null,
      equalWeightChangePct: null,
      marketState: null,
      sourceDate: null,
      sourceTime: null,
      fetchedAt: null,
      fromCache: false,
      error: resp.errorMessage,
    };
  }

  const row = Array.isArray(resp.data) ? resp.data[0] : resp.data;
  const tedpixValue = parseFiniteNum(row?.index);
  const tedpixDelta = parseFiniteNum(row?.index_change);
  const equalWeightValue = parseFiniteNum(row?.index_equalWeight);
  const equalWeightDelta = parseFiniteNum(row?.index_equalWeight_change);

  const tedpixChangePct = computeChangePctFromDelta(tedpixValue, tedpixDelta);
  const equalWeightChangePct = computeChangePctFromDelta(equalWeightValue, equalWeightDelta);
  const marketState = typeof row?.state === 'string' ? row.state.trim().slice(0, 64) : null;
  const sourceDate = typeof row?.date === 'string' ? row.date.trim().slice(0, 32) : null;
  const sourceTime = typeof row?.time === 'string' ? row.time.trim().slice(0, 32) : null;
  const now = new Date();

  if (tedpixValue !== null || equalWeightValue !== null) {
    await db
      .insert(schema.brsapiMarketIndicesCache)
      .values({
        id: 'latest',
        tedpixValue,
        tedpixChangePct,
        equalWeightValue,
        equalWeightChangePct,
        marketState,
        sourceDate,
        sourceTime,
        marketValue: parseFiniteNum(row?.mv),
        tradeValue: parseFiniteNum(row?.tval),
        tradeVolume: parseFiniteNum(row?.tvol),
        tradeCount: parseNullableInt(row?.tno),
        fetchedAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: schema.brsapiMarketIndicesCache.id,
        set: {
          tedpixValue,
          tedpixChangePct,
          equalWeightValue,
          equalWeightChangePct,
          marketState,
          sourceDate,
          sourceTime,
          marketValue: parseFiniteNum(row?.mv),
          tradeValue: parseFiniteNum(row?.tval),
          tradeVolume: parseFiniteNum(row?.tvol),
          tradeCount: parseNullableInt(row?.tno),
          fetchedAt: now,
          updatedAt: now,
        },
      });
  }

  return {
    tedpixValue,
    tedpixChangePct,
    equalWeightValue,
    equalWeightChangePct,
    marketState,
    sourceDate,
    sourceTime,
    fetchedAt: now.toISOString(),
    fromCache: false,
  };
}

let inFlightAllSymbolsPromise: Promise<{
  ok: boolean;
  fromCache: boolean;
  symbolCount: number;
  fetchedAt: string | null;
  error?: string;
}> | null = null;

/**
 * Fetches ALL TSE symbols in 1 HTTP call (TSETMC_AllSymbols) and batch-upserts
 * into PostgreSQL cache. Deduplicates concurrent refresh calls within the same process.
 */
export async function fetchBrsApiAllSymbols(options?: {
  force?: boolean;
  mode?: 'auto' | 'manual';
}): Promise<{
  ok: boolean;
  fromCache: boolean;
  symbolCount: number;
  fetchedAt: string | null;
  error?: string;
}> {
  await ensureBrsApiRegistrySeeded();

  const [regRows, metaRows] = await Promise.all([
    db
      .select()
      .from(schema.brsapiServiceRegistry)
      .where(eq(schema.brsapiServiceRegistry.serviceId, 'TSETMC_AllSymbols'))
      .limit(1),
    db
      .select()
      .from(schema.brsapiAllSymbolsMeta)
      .where(eq(schema.brsapiAllSymbolsMeta.id, 'latest'))
      .limit(1),
  ]);

  const reg = regRows[0];
  const meta = metaRows[0];
  const ttlMs = reg ? getCacheTtlForService(reg) : 15 * 60 * 1000;
  const isFresh = meta && meta.symbolCount > 0 ? Date.now() - meta.fetchedAt.getTime() < ttlMs : false;

  if (isFresh && !options?.force) {
    return {
      ok: true,
      fromCache: true,
      symbolCount: meta.symbolCount,
      fetchedAt: meta.fetchedAt.toISOString(),
    };
  }

  if (inFlightAllSymbolsPromise) {
    return await inFlightAllSymbolsPromise;
  }

  inFlightAllSymbolsPromise = (async () => {
    const apiKey = getBrsApiKey();
    if (!apiKey) {
      return {
        ok: Boolean(meta && meta.symbolCount > 0),
        fromCache: Boolean(meta && meta.symbolCount > 0),
        symbolCount: meta?.symbolCount || 0,
        fetchedAt: meta ? meta.fetchedAt.toISOString() : null,
        error: 'کلید BRSAPI_KEY در محیط سرور تنظیم نشده است.',
      };
    }

    const url = `${BRSAPI_ALL_SYMBOLS_URL}?key=${encodeURIComponent(apiKey)}&type=1`;
    const resp = await performGuardedBrsApiGet({
      serviceId: 'TSETMC_AllSymbols',
      mode: options?.mode || 'auto',
      url,
    });

    if (!resp.ok) {
      return {
        ok: Boolean(meta && meta.symbolCount > 0),
        fromCache: Boolean(meta && meta.symbolCount > 0),
        symbolCount: meta?.symbolCount || 0,
        fetchedAt: meta ? meta.fetchedAt.toISOString() : null,
        error: resp.errorMessage,
      };
    }

    const rawList: unknown[] = Array.isArray(resp.data)
      ? resp.data
      : Array.isArray(resp.data?.data)
      ? resp.data.data
      : [];

    const now = new Date();
    const deduped = new Map<string, typeof schema.brsapiAllSymbolsCache.$inferInsert>();

    for (const raw of rawList) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Record<string, any>;
      const rawSymbol = String(item.l18 || '').trim();
      const symbol = normalizePersianSymbol(rawSymbol);
      if (!symbol) continue;

      const lastPrice = parseFiniteNum(item.pl);
      const closingPrice = parseFiniteNum(item.pc);
      const yesterdayPrice = parseFiniteNum(item.py);

      deduped.set(symbol, {
        symbol,
        rawSymbol: rawSymbol.slice(0, 80),
        symbolName: item.l30 ? String(item.l30).trim().slice(0, 200) : null,
        insCode: item.id !== undefined && item.id !== null ? String(item.id).slice(0, 40) : null,
        isin: item.isin ? String(item.isin).trim().slice(0, 40) : null,
        sectorCode:
          item.cs_id !== undefined && item.cs_id !== null ? String(item.cs_id).slice(0, 20) : null,
        sectorName: item.cs ? String(item.cs).trim().slice(0, 120) : null,
        lastPrice: lastPrice !== null && lastPrice > 0 ? lastPrice : null,
        closingPrice: closingPrice !== null && closingPrice > 0 ? closingPrice : null,
        yesterdayPrice: yesterdayPrice !== null && yesterdayPrice > 0 ? yesterdayPrice : null,
        lastChangePct: parseFiniteNum(item.plp),
        closingChangePct: parseFiniteNum(item.pcp),
        dayVolume: parseFiniteNum(item.tvol),
        dayValue: parseFiniteNum(item.tval),
        tradesCount: parseNullableInt(item.tno),
        thresholdMin: parseFiniteNum(item.tmin),
        thresholdMax: parseFiniteNum(item.tmax),
        eps: parseFiniteNum(item.eps),
        pe: parseFiniteNum(item.pe),
        marketCap: parseFiniteNum(item.mv),
        sourceTime: item.time ? String(item.time).trim().slice(0, 32) : null,
        fetchedAt: now,
        updatedAt: now,
      });
    }

    const rows = Array.from(deduped.values());
    const CHUNK_SIZE = 150;
    for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
      const chunk = rows.slice(i, i + CHUNK_SIZE);
      await db
        .insert(schema.brsapiAllSymbolsCache)
        .values(chunk)
        .onConflictDoUpdate({
          target: schema.brsapiAllSymbolsCache.symbol,
          set: {
            rawSymbol: sql`excluded.raw_symbol`,
            symbolName: sql`excluded.symbol_name`,
            insCode: sql`excluded.ins_code`,
            isin: sql`excluded.isin`,
            sectorCode: sql`excluded.sector_code`,
            sectorName: sql`excluded.sector_name`,
            lastPrice: sql`excluded.last_price`,
            closingPrice: sql`excluded.closing_price`,
            yesterdayPrice: sql`excluded.yesterday_price`,
            lastChangePct: sql`excluded.last_change_pct`,
            closingChangePct: sql`excluded.closing_change_pct`,
            dayVolume: sql`excluded.day_volume`,
            dayValue: sql`excluded.day_value`,
            tradesCount: sql`excluded.trades_count`,
            thresholdMin: sql`excluded.threshold_min`,
            thresholdMax: sql`excluded.threshold_max`,
            eps: sql`excluded.eps`,
            pe: sql`excluded.pe`,
            marketCap: sql`excluded.market_cap`,
            sourceTime: sql`excluded.source_time`,
            fetchedAt: sql`excluded.fetched_at`,
            updatedAt: sql`excluded.updated_at`,
          },
        });
    }

    if (rows.length > 0) {
      await db
        .insert(schema.brsapiAllSymbolsMeta)
        .values({
          id: 'latest',
          symbolCount: rows.length,
          fetchedAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: schema.brsapiAllSymbolsMeta.id,
          set: {
            symbolCount: rows.length,
            fetchedAt: now,
            updatedAt: now,
          },
        });
    }

    return {
      ok: rows.length > 0,
      fromCache: false,
      symbolCount: rows.length,
      fetchedAt: now.toISOString(),
    };
  })().finally(() => {
    inFlightAllSymbolsPromise = null;
  });

  return await inFlightAllSymbolsPromise;
}

function mapSymbolRowToTick(
  requestedSymbol: string,
  row: typeof schema.brsapiAllSymbolsCache.$inferSelect,
  cachedAvgVolume20d?: number | null
): PaperMarketTick | null {
  const price = row.lastPrice ?? row.closingPrice ?? row.yesterdayPrice;
  if (price === null || !Number.isFinite(price) || price <= 0) return null;

  const refPrice = row.yesterdayPrice && row.yesterdayPrice > 0 ? row.yesterdayPrice : price;
  const thresholdMin =
    row.thresholdMin && row.thresholdMin > 0 ? Math.round(row.thresholdMin) : Math.round(refPrice * 0.97);
  const thresholdMax =
    row.thresholdMax && row.thresholdMax > 0 ? Math.round(row.thresholdMax) : Math.round(refPrice * 1.03);

  const avgVol =
    typeof cachedAvgVolume20d === 'number' && Number.isFinite(cachedAvgVolume20d) && cachedAvgVolume20d > 0
      ? Math.round(cachedAvgVolume20d)
      : 0;

  return {
    symbol: requestedSymbol.trim(),
    symbolName: row.symbolName || row.rawSymbol || undefined,
    lastPrice: Math.round(price),
    yesterdayPrice: row.yesterdayPrice ? Math.round(row.yesterdayPrice) : undefined,
    changePct:
      row.lastChangePct !== null
        ? Number(row.lastChangePct.toFixed(2))
        : row.closingChangePct !== null
        ? Number(row.closingChangePct.toFixed(2))
        : undefined,
    dayVolume: Math.max(0, Math.round(row.dayVolume ?? 0)),
    // Uses real cached 20-day average from TSETMC_History when available; otherwise 0 (never fabricated)
    avgVolume20d: avgVol,
    thresholdMin,
    thresholdMax,
    source: 'tsetmc_live',
    fetchedAt: row.fetchedAt.toISOString(),
  };
}

/**
 * Single-symbol quote lookup strictly served from the shared TSETMC_AllSymbols cache.
 * Augments avgVolume20d from brsapi_symbol_history_cache when already cached.
 * NEVER triggers TSETMC_Symbol or TSETMC_History.
 */
export async function getBrsApiTickForSymbol(rawSymbol: string): Promise<PaperMarketTick | null> {
  const norm = normalizePersianSymbol(rawSymbol);
  if (!norm) return null;

  await fetchBrsApiAllSymbols({ force: false, mode: 'auto' }).catch(() => null);

  const [rows, histRows] = await Promise.all([
    db
      .select()
      .from(schema.brsapiAllSymbolsCache)
      .where(eq(schema.brsapiAllSymbolsCache.symbol, norm))
      .limit(1),
    db
      .select({
        avgVolume20d: schema.brsapiSymbolHistoryCache.avgVolume20d,
        avgVolumeIsValid20d: schema.brsapiSymbolHistoryCache.avgVolumeIsValid20d,
      })
      .from(schema.brsapiSymbolHistoryCache)
      .where(eq(schema.brsapiSymbolHistoryCache.symbol, norm))
      .limit(1),
  ]);

  if (!rows[0]) return null;
  const validAvg = histRows[0]?.avgVolumeIsValid20d ? histRows[0].avgVolume20d : null;
  return mapSymbolRowToTick(rawSymbol, rows[0], validAvg);
}

/**
 * Batch symbol lookup strictly served from TSETMC_AllSymbols cache (at most 1 refresh call).
 * Augments avgVolume20d ONLY from verified 20-completed-session TSETMC_History cache rows.
 */
export async function getBrsApiTicksForSymbols(
  symbols: string[]
): Promise<Map<string, PaperMarketTick>> {
  const result = new Map<string, PaperMarketTick>();
  const normalizedPairs = symbols
    .map((raw) => ({ raw: raw.trim(), norm: normalizePersianSymbol(raw) }))
    .filter((p) => p.raw && p.norm);
  if (normalizedPairs.length === 0) return result;

  await fetchBrsApiAllSymbols({ force: false, mode: 'auto' }).catch(() => null);

  const uniqueNorms = Array.from(new Set(normalizedPairs.map((p) => p.norm)));
  const [rows, histRows] = await Promise.all([
    db
      .select()
      .from(schema.brsapiAllSymbolsCache)
      .where(inArray(schema.brsapiAllSymbolsCache.symbol, uniqueNorms)),
    db
      .select({
        symbol: schema.brsapiSymbolHistoryCache.symbol,
        avgVolume20d: schema.brsapiSymbolHistoryCache.avgVolume20d,
        avgVolumeIsValid20d: schema.brsapiSymbolHistoryCache.avgVolumeIsValid20d,
      })
      .from(schema.brsapiSymbolHistoryCache)
      .where(inArray(schema.brsapiSymbolHistoryCache.symbol, uniqueNorms)),
  ]);

  const byNorm = new Map<string, typeof schema.brsapiAllSymbolsCache.$inferSelect>();
  for (const r of rows) {
    byNorm.set(r.symbol, r);
  }
  const avgVolByNorm = new Map<string, number>();
  for (const h of histRows) {
    if (h.avgVolumeIsValid20d && h.avgVolume20d && h.avgVolume20d > 0) {
      avgVolByNorm.set(h.symbol, h.avgVolume20d);
    }
  }

  for (const { raw, norm } of normalizedPairs) {
    const row = byNorm.get(norm);
    if (!row) continue;
    const tick = mapSymbolRowToTick(raw, row, avgVolByNorm.get(norm) ?? null);
    if (tick) result.set(raw, tick);
  }
  return result;
}

/**
 * Maps BrsApi Codal v2 announcement items into our existing sanitized CodalLetterItem parser.
 */
export function mapBrsApiCodalAnnouncements(
  rawData: unknown[],
  fallbackSymbol = '',
  maxLetters = 40,
  fetchedAt = new Date().toISOString()
): CodalLetterItem[] {
  const converted = rawData
    .filter((r): r is Record<string, any> => Boolean(r && typeof r === 'object'))
    .map((row) => ({
      TracingNo: row.tracing_no,
      Symbol: row.l18 || fallbackSymbol,
      CompanyName: row.l30 || '',
      Title: row.title || '',
      LetterCode: row.code || '',
      PublishDateTime: `${row.date_publish || row.date_send || ''} ${row.time_publish || row.time_send || ''}`.trim(),
      Url: row.link || '',
      PdfUrl: row.link_pdf || '',
      ExcelUrl: row.link_excel || '',
      HasPdf: Boolean(row.link_pdf),
      HasExcel: Boolean(row.link_excel),
    }));

  return parseCodalSearchLetters(converted, fallbackSymbol, maxLetters, fetchedAt);
}

/**
 * Computes adaptive auto-sync interval based on remaining auto quota
 * and hours left until 00:00 Asia/Tehran reset (base interval: 2 hours).
 */
export function computeAdaptiveCodalIntervalMs(
  remainingAutoQuota: number,
  estimatedPagesPerSync = 1
): number {
  if (remainingAutoQuota <= 0) {
    return Math.ceil(getHoursRemainingUntilTehranMidnight() * 60 * 60 * 1000);
  }
  const safeRunsLeft = Math.max(1, Math.floor(remainingAutoQuota / Math.max(1, estimatedPagesPerSync)));
  const hoursLeft = getHoursRemainingUntilTehranMidnight();
  const adaptiveMs = Math.ceil((hoursLeft / safeRunsLeft) * 60 * 60 * 1000);
  return Math.max(CODAL_BASE_AUTO_INTERVAL_MS, adaptiveMs);
}

export interface CodalBrsApiSyncResult {
  ok: boolean;
  status: 'completed' | 'paused_budget' | 'paused_rate_limit' | 'not_configured' | 'error';
  syncId: string;
  letters: CodalLetterItem[];
  pagesFetched: number;
  lastCompletedPage: number;
  totalPagesSeen: number | null;
  totalAnnouncementsSeen: number | null;
  budgetEstimated: number;
  requestsUsed: number;
  stoppedReason: string | null;
  nextRecommendedAt: string | null;
  errorMessage?: string;
}

/**
 * Paginated, budget-aware BrsApi.ir Codal v2 sync.
 * - Counts EVERY page as a separate HTTP request reservation.
 * - Enforces atomic 3-request manual reserve when mode === 'auto'.
 * - Persists checkpoint cursor in PostgreSQL if stopped before all pages finish.
 */
export async function syncCodalAnnouncementsFromBrsApi(options: {
  symbol?: string;
  mode: 'auto' | 'manual';
  maxPages?: number;
  resumeFromCheckpoint?: boolean;
}): Promise<CodalBrsApiSyncResult> {
  await ensureBrsApiRegistrySeeded();

  const normSym = options.symbol ? normalizePersianSymbol(options.symbol) : '';
  const scopeKey = normSym ? `sym:${normSym}` : 'global:latest';
  const maxPages = Math.max(1, Math.min(5, Math.floor(options.maxPages ?? 1)));
  const syncId = `csync_${crypto.randomBytes(6).toString('hex')}`;
  const fetchedAt = new Date().toISOString();

  const apiKey = getBrsApiKey();
  if (!apiKey) {
    return {
      ok: false,
      status: 'not_configured',
      syncId,
      letters: [],
      pagesFetched: 0,
      lastCompletedPage: 0,
      totalPagesSeen: null,
      totalAnnouncementsSeen: null,
      budgetEstimated: maxPages,
      requestsUsed: 0,
      stoppedReason: 'کلید BRSAPI_KEY در محیط سرور تنظیم نشده است.',
      nextRecommendedAt: null,
      errorMessage: 'کلید BRSAPI_KEY در محیط سرور تنظیم نشده است.',
    };
  }

  const prevRows = await db
    .select()
    .from(schema.brsapiCodalSyncState)
    .where(eq(schema.brsapiCodalSyncState.scopeKey, scopeKey))
    .limit(1);
  const prev = prevRows[0];

  const startPage =
    options.resumeFromCheckpoint &&
    prev &&
    (prev.status === 'paused_budget' || prev.status === 'paused_rate_limit') &&
    prev.lastCompletedPage > 0
      ? prev.lastCompletedPage + 1
      : 1;

  const collectedLetters: CodalLetterItem[] = [];
  let pagesFetched = 0;
  let lastCompletedPage = options.resumeFromCheckpoint && prev ? prev.lastCompletedPage : 0;
  let totalPagesSeen: number | null = prev?.totalPagesSeen ?? null;
  let totalAnnouncementsSeen: number | null = prev?.totalAnnouncementsSeen ?? null;
  let budgetEstimated = maxPages;
  let finalStatus: CodalBrsApiSyncResult['status'] = 'completed';
  let stoppedReason: string | null = null;
  let lastError: string | undefined;
  let remainingAutoAfter = 0;

  for (let i = 0; i < maxPages; i++) {
    const pageNum = startPage + i;
    const qs = new URLSearchParams({
      key: apiKey,
      page: String(pageNum),
    });
    if (normSym) {
      qs.set('symbol', normSym);
    }

    const url = `${BRSAPI_CODAL_V2_URL}?${qs.toString()}`;
    const resp = await performGuardedBrsApiGet({
      serviceId: 'CODAL_Announcement',
      mode: options.mode,
      url,
      pageNumber: pageNum,
      syncId,
    });

    if (!resp.ok) {
      lastError = resp.errorMessage;
      if (resp.reason === 'reserved_for_manual' || resp.reason === 'daily_quota_exhausted') {
        finalStatus = 'paused_budget';
        stoppedReason = resp.errorMessage;
      } else if (resp.reason === 'rate_limit_5min' || resp.reason === 'provider_rate_limit') {
        finalStatus = 'paused_rate_limit';
        stoppedReason = resp.errorMessage;
      } else {
        finalStatus = 'error';
        stoppedReason = resp.errorMessage;
      }
      break;
    }

    pagesFetched++;
    lastCompletedPage = pageNum;
    remainingAutoAfter = resp.remainingAutoAfter;

    const payload = resp.data || {};
    if (parseNullableInt(payload.count_page) !== null) {
      totalPagesSeen = Math.max(1, parseNullableInt(payload.count_page)!);
    }
    if (parseNullableInt(payload.count_announcement) !== null) {
      totalAnnouncementsSeen = Math.max(0, parseNullableInt(payload.count_announcement)!);
    }

    const rawList: unknown[] = Array.isArray(payload.data) ? payload.data : [];
    const mapped = mapBrsApiCodalAnnouncements(rawList, normSym, 40, fetchedAt);
    collectedLetters.push(...mapped);

    // Budget estimation after inspecting real count_page from page 1
    if (totalPagesSeen !== null) {
      const remainingPages = Math.max(0, totalPagesSeen - lastCompletedPage);
      budgetEstimated = Math.max(pagesFetched, pagesFetched + remainingPages);
      if (remainingPages === 0) {
        finalStatus = 'completed';
        stoppedReason = null;
        break;
      }

      // If more pages requested in this run, pre-check whether usable budget suffices
      if (i + 1 < maxPages) {
        const usableRemaining =
          options.mode === 'auto' ? resp.remainingAutoAfter : resp.remainingAfter;
        if (usableRemaining <= 0) {
          finalStatus = 'paused_budget';
          stoppedReason =
            options.mode === 'auto'
              ? 'بودجه خودکار کدال پیش از ورود به ۳ درخواست رزروشده دستی متوقف شد؛ وضعیت ادامه کار ذخیره شد.'
              : 'سهمیه روزانه کدال به پایان رسید؛ وضعیت ادامه کار ذخیره شد.';
          break;
        }
      } else {
        // Reached caller's requested maxPages while more pages exist on provider
        if (remainingPages > 0) {
          stoppedReason = `دریافت ${pagesFetched} صفحه از ${totalPagesSeen} صفحه انجام شد (سایر صفحات برای حفظ سهمیه در صف باقی ماندند).`;
        }
      }
    }
  }

  const nextIntervalMs = computeAdaptiveCodalIntervalMs(remainingAutoAfter, 1);
  const now = new Date();
  const nextRecommendedAt = new Date(now.getTime() + nextIntervalMs);

  await db
    .insert(schema.brsapiCodalSyncState)
    .values({
      scopeKey,
      syncId,
      symbolFilter: normSym || null,
      lastCompletedPage,
      totalPagesSeen,
      totalAnnouncementsSeen,
      budgetEstimated,
      requestsUsed: pagesFetched,
      status: finalStatus,
      stoppedReason,
      lastFetchedAt: pagesFetched > 0 ? now : prev?.lastFetchedAt ?? null,
      nextRecommendedAt,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: schema.brsapiCodalSyncState.scopeKey,
      set: {
        syncId,
        symbolFilter: normSym || null,
        lastCompletedPage,
        totalPagesSeen,
        totalAnnouncementsSeen,
        budgetEstimated,
        requestsUsed: pagesFetched,
        status: finalStatus,
        stoppedReason,
        lastFetchedAt: pagesFetched > 0 ? now : prev?.lastFetchedAt ?? null,
        nextRecommendedAt,
        updatedAt: now,
      },
    });

  return {
    ok: pagesFetched > 0,
    status: finalStatus,
    syncId,
    letters: collectedLetters,
    pagesFetched,
    lastCompletedPage,
    totalPagesSeen,
    totalAnnouncementsSeen,
    budgetEstimated,
    requestsUsed: pagesFetched,
    stoppedReason,
    nextRecommendedAt: nextRecommendedAt.toISOString(),
    ...(lastError ? { errorMessage: lastError } : {}),
  };
}

/**
 * Returns full real-time quota registry, drift reconciliation, 5-min account window,
 * cache metadata, and Codal pagination checkpoint for server-driven UI display.
 */
export async function getBrsApiStatusSnapshot(): Promise<BrsApiStatusSnapshot> {
  await ensureBrsApiRegistrySeeded();
  const tehranDateKey = getTehranDateKey();

  const [registryRows, ledgerRows, rateRows, indexRows, symbolsMetaRows, checkpointRows] =
    await Promise.all([
      db.select().from(schema.brsapiServiceRegistry),
      db
        .select()
        .from(schema.brsapiQuotaLedger)
        .where(eq(schema.brsapiQuotaLedger.tehranDateKey, tehranDateKey)),
      db
        .select()
        .from(schema.brsapiAccountRateState)
        .where(eq(schema.brsapiAccountRateState.id, 'default'))
        .limit(1),
      db
        .select()
        .from(schema.brsapiMarketIndicesCache)
        .where(eq(schema.brsapiMarketIndicesCache.id, 'latest'))
        .limit(1),
      db
        .select()
        .from(schema.brsapiAllSymbolsMeta)
        .where(eq(schema.brsapiAllSymbolsMeta.id, 'latest'))
        .limit(1),
      db
        .select()
        .from(schema.brsapiCodalSyncState)
        .where(eq(schema.brsapiCodalSyncState.scopeKey, 'global:latest'))
        .limit(1),
    ]);

  const ledgerByService = new Map<string, typeof schema.brsapiQuotaLedger.$inferSelect>();
  for (const l of ledgerRows) ledgerByService.set(l.serviceId, l);

  const services: BrsApiServiceQuotaStatus[] = registryRows
    .map((reg) => {
      const l = ledgerByService.get(reg.serviceId);
      const providerLimit =
        l?.providerReportedLimit && l.providerReportedLimit > 0 ? l.providerReportedLimit : null;
      const effectiveLimit =
        providerLimit !== null ? Math.min(reg.dailyLimit, providerLimit) : reg.dailyLimit;
      const reservedManual = Math.min(effectiveLimit, Math.max(0, reg.reservedManual));
      const autoCap = Math.max(0, effectiveLimit - reservedManual);
      const internalUsed = l?.internalUsed ?? 0;
      const providerReportedUsed = l?.providerReportedUsed ?? null;
      const effectiveUsed = Math.max(internalUsed, providerReportedUsed ?? 0, l?.effectiveUsed ?? 0);
      const driftCount = providerReportedUsed !== null ? providerReportedUsed - internalUsed : 0;

      return {
        serviceId: reg.serviceId as BrsApiServiceId,
        displayNameFa: reg.displayNameFa,
        enabled: reg.enabled,
        phase: reg.phase,
        dailyLimit: effectiveLimit,
        reservedManual,
        autoCap,
        internalUsed,
        internalAutoUsed: l?.internalAutoUsed ?? 0,
        internalManualUsed: l?.internalManualUsed ?? 0,
        providerReportedUsed,
        providerReportedLimit: providerLimit,
        effectiveUsed,
        remainingTotal: Math.max(0, effectiveLimit - effectiveUsed),
        remainingAuto: Math.max(0, autoCap - effectiveUsed),
        driftCount,
        hasDrift: providerReportedUsed !== null && driftCount !== 0,
        suspectedExternalUsage: providerReportedUsed !== null && driftCount > 0,
        accountExp: l?.accountExp ?? null,
        lastRequestAt: l?.lastRequestAt ? l.lastRequestAt.toISOString() : null,
        lastSuccessAt: l?.lastSuccessAt ? l.lastSuccessAt.toISOString() : null,
        lastReconciledAt: l?.lastReconciledAt ? l.lastReconciledAt.toISOString() : null,
        lastError: l?.lastError ?? null,
        cacheTtlMarketMs: reg.cacheTtlMarketMs,
        cacheTtlOffHoursMs: reg.cacheTtlOffHoursMs,
        policyNote: reg.policyNote,
      };
    })
    .sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      if (a.dailyLimit !== b.dailyLimit) return b.dailyLimit - a.dailyLimit;
      return a.serviceId.localeCompare(b.serviceId);
    });

  const rate = rateRows[0];
  const windowExpired = rate
    ? Date.now() - rate.windowStartedAt.getTime() >= BRSAPI_5MIN_WINDOW_MS
    : true;

  const idx = indexRows[0];
  const symMeta = symbolsMetaRows[0];
  const cp = checkpointRows[0];

  const codalCheckpoint: BrsApiCodalSyncCheckpoint | null = cp
    ? {
        scopeKey: cp.scopeKey,
        syncId: cp.syncId,
        symbolFilter: cp.symbolFilter ?? null,
        lastCompletedPage: cp.lastCompletedPage,
        totalPagesSeen: cp.totalPagesSeen ?? null,
        totalAnnouncementsSeen: cp.totalAnnouncementsSeen ?? null,
        budgetEstimated: cp.budgetEstimated,
        requestsUsed: cp.requestsUsed,
        status: (['idle', 'completed', 'paused_budget', 'paused_rate_limit', 'error'].includes(
          cp.status
        )
          ? cp.status
          : 'idle') as BrsApiCodalSyncCheckpoint['status'],
        stoppedReason: cp.stoppedReason ?? null,
        lastFetchedAt: cp.lastFetchedAt ? cp.lastFetchedAt.toISOString() : null,
        nextRecommendedAt: cp.nextRecommendedAt ? cp.nextRecommendedAt.toISOString() : null,
      }
    : null;

  return {
    configured: isBrsApiConfigured(),
    tehranDateKey,
    dailyResetPolicy: BRSAPI_DAILY_RESET_POLICY,
    isTseMarketHours: isTehranMarketHours(),
    minSpacingMs: BRSAPI_MIN_SPACING_MS,
    rate5Min: {
      internalUsed: rate && !windowExpired ? rate.usage5min : 0,
      limit: rate?.usage5minLimit ?? BRSAPI_DEFAULT_5MIN_LIMIT,
      providerUsed: rate?.providerUsage5min ?? null,
      providerLimit: rate?.providerUsage5minLimit ?? null,
      windowStartedAt: rate ? rate.windowStartedAt.toISOString() : new Date().toISOString(),
      reconciledAt: rate?.providerReconciledAt ? rate.providerReconciledAt.toISOString() : null,
    },
    indicesCache: {
      hasData: Boolean(idx && (idx.tedpixValue !== null || idx.equalWeightValue !== null)),
      tedpixValue: idx?.tedpixValue ?? null,
      tedpixChangePct: idx?.tedpixChangePct ?? null,
      equalWeightValue: idx?.equalWeightValue ?? null,
      equalWeightChangePct: idx?.equalWeightChangePct ?? null,
      marketState: idx?.marketState ?? null,
      sourceDate: idx?.sourceDate ?? null,
      sourceTime: idx?.sourceTime ?? null,
      fetchedAt: idx?.fetchedAt ? idx.fetchedAt.toISOString() : null,
    },
    allSymbolsCache: {
      hasData: Boolean(symMeta && symMeta.symbolCount > 0),
      symbolCount: symMeta?.symbolCount ?? 0,
      fetchedAt: symMeta?.fetchedAt ? symMeta.fetchedAt.toISOString() : null,
    },
    codalCheckpoint,
    services,
  };
}

// =========================================================================
// PHASE 3: On-Demand Symbol Detail, History & Candlestick (Manual-Only)
// =========================================================================

function sanitizeBrsApiSymbolParam(raw: string): string {
  const cleaned = normalizePersianSymbol(raw).replace(/[^\u0600-\u06FFa-zA-Z0-9_-]/g, '');
  return cleaned.slice(0, 40);
}

/**
 * Searches the local PostgreSQL TSETMC_AllSymbols cache (0 BrsApi quota consumed).
 */
export async function searchCachedAllSymbols(
  query: string,
  limit = 40
): Promise<{ items: BrsApiSymbolListItem[]; totalCached: number; fetchedAt: string | null }> {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit || 40)));
  const q = normalizePersianSymbol(query || '');

  const [metaRows, totalRows, rows] = await Promise.all([
    db.select().from(schema.brsapiAllSymbolsMeta).where(eq(schema.brsapiAllSymbolsMeta.id, 'latest')).limit(1),
    db.select({ cnt: sql<number>`count(*)::int` }).from(schema.brsapiAllSymbolsCache),
    q
      ? db
          .select()
          .from(schema.brsapiAllSymbolsCache)
          .where(
            or(
              ilike(schema.brsapiAllSymbolsCache.symbol, `%${q}%`),
              ilike(schema.brsapiAllSymbolsCache.rawSymbol, `%${q}%`),
              ilike(schema.brsapiAllSymbolsCache.symbolName, `%${q}%`),
              ilike(schema.brsapiAllSymbolsCache.sectorName, `%${q}%`)
            )
          )
          .orderBy(desc(schema.brsapiAllSymbolsCache.dayValue))
          .limit(safeLimit)
      : db
          .select()
          .from(schema.brsapiAllSymbolsCache)
          .orderBy(desc(schema.brsapiAllSymbolsCache.dayValue))
          .limit(safeLimit),
  ]);

  const items: BrsApiSymbolListItem[] = rows.map((r) => ({
    symbol: r.symbol,
    rawSymbol: r.rawSymbol,
    symbolName: r.symbolName ?? null,
    sectorName: r.sectorName ?? null,
    lastPrice: r.lastPrice ?? null,
    closingPrice: r.closingPrice ?? null,
    yesterdayPrice: r.yesterdayPrice ?? null,
    lastChangePct: r.lastChangePct ?? null,
    closingChangePct: r.closingChangePct ?? null,
    dayVolume: r.dayVolume ?? null,
    dayValue: r.dayValue ?? null,
    tradesCount: r.tradesCount ?? null,
    thresholdMin: r.thresholdMin ?? null,
    thresholdMax: r.thresholdMax ?? null,
    eps: r.eps ?? null,
    pe: r.pe ?? null,
    marketCap: r.marketCap ?? null,
    sourceTime: r.sourceTime ?? null,
    fetchedAt: r.fetchedAt.toISOString(),
  }));

  return {
    items,
    totalCached: Number(totalRows[0]?.cnt ?? 0),
    fetchedAt: metaRows[0]?.fetchedAt ? metaRows[0].fetchedAt.toISOString() : null,
  };
}

function parseSymbolDetailPayload(
  rawObj: Record<string, any>,
  normSym: string,
  fetchedAtIso: string,
  fromCache: boolean
): BrsApiSymbolDetailData {
  const orderBook: BrsApiSymbolDetailData['orderBook'] = [];
  for (let level = 1; level <= 5; level++) {
    const bidPrice = parseFiniteNum(rawObj[`pd${level}`]);
    const askPrice = parseFiniteNum(rawObj[`po${level}`]);
    const bidVolume = parseFiniteNum(rawObj[`qd${level}`]);
    const askVolume = parseFiniteNum(rawObj[`qo${level}`]);
    const bidCount = parseNullableInt(rawObj[`zd${level}`]);
    const askCount = parseNullableInt(rawObj[`zo${level}`]);
    if (
      bidPrice !== null ||
      askPrice !== null ||
      bidVolume !== null ||
      askVolume !== null ||
      bidCount !== null ||
      askCount !== null
    ) {
      orderBook.push({ level, bidCount, bidVolume, bidPrice, askPrice, askVolume, askCount });
    }
  }

  return {
    symbol: normSym,
    rawSymbol: String(rawObj.l18 || normSym).trim(),
    symbolName: rawObj.l30 ? String(rawObj.l30).trim() : null,
    companyName: rawObj.l30 ? String(rawObj.l30).trim() : null,
    marketName: rawObj.market ? String(rawObj.market).trim() : null,
    sectorName: rawObj.cs ? String(rawObj.cs).trim() : null,
    insCode: rawObj.id !== undefined && rawObj.id !== null ? String(rawObj.id) : null,
    isin: rawObj.isin ? String(rawObj.isin).trim() : null,
    lastPrice: parseFiniteNum(rawObj.pl),
    closingPrice: parseFiniteNum(rawObj.pc),
    yesterdayPrice: parseFiniteNum(rawObj.py),
    openPrice: parseFiniteNum(rawObj.pf),
    highPrice: parseFiniteNum(rawObj.pmax),
    lowPrice: parseFiniteNum(rawObj.pmin),
    lastChangePct: parseFiniteNum(rawObj.plp),
    closingChangePct: parseFiniteNum(rawObj.pcp),
    dayVolume: parseFiniteNum(rawObj.tvol),
    dayValue: parseFiniteNum(rawObj.tval),
    tradesCount: parseNullableInt(rawObj.tno),
    baseVolume: parseFiniteNum(rawObj.bvol),
    sharesCount: parseFiniteNum(rawObj.z),
    thresholdMin: parseFiniteNum(rawObj.tmin),
    thresholdMax: parseFiniteNum(rawObj.tmax),
    eps: parseFiniteNum(rawObj.eps),
    pe: parseFiniteNum(rawObj.pe),
    sectorPe: parseFiniteNum(rawObj.sector_pe ?? rawObj.spe),
    marketCap: parseFiniteNum(rawObj.mv),
    buyIndividualCount: parseNullableInt(rawObj.Buy_CountI),
    buyIndividualVolume: parseFiniteNum(rawObj.Buy_I_Volume),
    buyLegalVolume: parseFiniteNum(rawObj.Buy_N_Volume),
    sellIndividualCount: parseNullableInt(rawObj.Sell_CountI),
    sellIndividualVolume: parseFiniteNum(rawObj.Sell_I_Volume),
    sellLegalVolume: parseFiniteNum(rawObj.Sell_N_Volume),
    orderBook,
    sourceDate: rawObj.date ? String(rawObj.date).trim() : null,
    sourceTime: rawObj.time ? String(rawObj.time).trim() : null,
    fetchedAt: fetchedAtIso,
    fromCache,
  };
}

function parseHistoryRows(rawList: unknown[]): BrsApiHistoryRow[] {
  const out: BrsApiHistoryRow[] = [];
  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, any>;
    const dateStr = String(item.date || item.d || item.date_shamsi || item.date_miladi || '').trim();
    if (!dateStr) continue;
    out.push({
      date: dateStr,
      dateGregorian: item.date_miladi ? String(item.date_miladi).trim() : item.deven ? String(item.deven).trim() : null,
      open: parseFiniteNum(item.pf ?? item.open ?? item.price_first),
      high: parseFiniteNum(item.pmax ?? item.high ?? item.price_max),
      low: parseFiniteNum(item.pmin ?? item.low ?? item.price_min),
      close: parseFiniteNum(item.pc ?? item.close ?? item.price_close),
      last: parseFiniteNum(item.pl ?? item.last ?? item.price_last),
      yesterday: parseFiniteNum(item.py ?? item.yesterday ?? item.price_yesterday),
      changePct: parseFiniteNum(item.pcp ?? item.plp ?? item.change_pct),
      volume: parseFiniteNum(item.tvol ?? item.volume ?? item.vol),
      value: parseFiniteNum(item.tval ?? item.value ?? item.val),
      tradesCount: parseNullableInt(item.tno ?? item.count),
      buyIndividualCount: parseNullableInt(item.Buy_CountI ?? item.buy_count_i),
      buyIndividualVolume: parseFiniteNum(item.Buy_I_Volume ?? item.buy_i_volume),
      sellIndividualCount: parseNullableInt(item.Sell_CountI ?? item.sell_count_i),
      sellIndividualVolume: parseFiniteNum(item.Sell_I_Volume ?? item.sell_i_volume),
    });
  }
  return out;
}

function normalizeComparableDateKey(raw?: string | null): string {
  if (!raw) return '';
  const cleaned = normalizePersianText(String(raw)).trim();
  const digitsOnly = cleaned.replace(/[^\d]/g, '');
  if (digitsOnly.length >= 8) {
    return digitsOnly.slice(0, 8);
  }
  return cleaned;
}

function getTehranHourMinute(now = new Date()): { hour: number; minute: number; dateKey: string; isWeekday: boolean } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Tehran',
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || '';
  const wd = get('weekday');
  return {
    hour: Number(get('hour')) % 24,
    minute: Number(get('minute')),
    dateKey: `${get('year')}${get('month')}${get('day')}`,
    isWeekday: wd !== 'Thu' && wd !== 'Fri',
  };
}

function getTehranJalaliDateDigits(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US-u-ca-persian', {
    timeZone: 'Asia/Tehran',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (t: string) =>
    normalizePersianText(parts.find((p) => p.type === t)?.value || '').replace(/[^\d]/g, '');
  return `${get('year').padStart(4, '0')}${get('month').padStart(2, '0')}${get('day').padStart(2, '0')}`;
}

export interface CompletedVolumeStats {
  avgVolume20d: number | null;
  sampleCount: number;
  startDate: string | null;
  endDate: string | null;
  unit: 'shares';
  isValid20d: boolean;
  lastMarketDate: string | null;
}

/**
 * Computes 20-day average trading volume strictly from COMPLETED sessions.
 * - Excludes today's unfinished session during Tehran trading hours (before 12:35 IRST).
 * - Never marks fewer than 20 completed sessions as a valid 20-day average.
 */
export function computeCompletedAvgVolume20d(
  rows: BrsApiHistoryRow[],
  now = new Date()
): CompletedVolumeStats {
  const th = getTehranHourMinute(now);
  const jalaliTodayDigits = getTehranJalaliDateDigits(now);
  const sessionUnfinished = th.isWeekday && (th.hour < 12 || (th.hour === 12 && th.minute < 35));

  // Sort newest-first by comparable date key when possible
  const sorted = [...rows].sort((a, b) => {
    const ka = normalizeComparableDateKey(a.dateGregorian || a.date);
    const kb = normalizeComparableDateKey(b.dateGregorian || b.date);
    if (ka && kb && ka !== kb) return kb.localeCompare(ka);
    return 0;
  });

  const lastMarketDate = sorted[0]?.date || null;

  const completed = sorted.filter((r) => {
    if (r.volume === null || !Number.isFinite(r.volume) || r.volume <= 0) return false;
    if (!sessionUnfinished) return true;
    const gKey = normalizeComparableDateKey(r.dateGregorian);
    const dKey = normalizeComparableDateKey(r.date);
    if (gKey && gKey === th.dateKey) return false;
    if (dKey && (dKey === th.dateKey || dKey === jalaliTodayDigits)) return false;
    return true;
  });

  const sample = completed.slice(0, 20);
  if (sample.length === 0) {
    return {
      avgVolume20d: null,
      sampleCount: 0,
      startDate: null,
      endDate: null,
      unit: 'shares',
      isValid20d: false,
      lastMarketDate,
    };
  }

  const sum = sample.reduce((acc, r) => acc + (r.volume || 0), 0);
  const isValid20d = sample.length >= 20;
  return {
    avgVolume20d: isValid20d ? Math.round(sum / sample.length) : null,
    sampleCount: sample.length,
    startDate: sample[sample.length - 1]?.date || null,
    endDate: sample[0]?.date || null,
    unit: 'shares',
    isValid20d,
    lastMarketDate,
  };
}

function parseCandles(rawList: unknown[]): BrsApiCandle[] {
  const out: BrsApiCandle[] = [];
  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, any>;
    const open = parseFiniteNum(item.open ?? item.pf ?? item.o);
    const high = parseFiniteNum(item.high ?? item.pmax ?? item.h);
    const low = parseFiniteNum(item.low ?? item.pmin ?? item.l);
    const close = parseFiniteNum(item.close ?? item.pc ?? item.pl ?? item.c);
    if (open === null || high === null || low === null || close === null) continue;
    if (open <= 0 || high <= 0 || low <= 0 || close <= 0) continue;
    const rawTime = parseNullableInt(item.time ?? item.timestamp ?? item.t);
    const dateStr = String(
      item.date || item.date_shamsi || item.date_miladi || (rawTime ? new Date(rawTime * (rawTime > 1e11 ? 1 : 1000)).toISOString().slice(0, 10) : '')
    ).trim();
    if (!dateStr) continue;
    out.push({
      date: dateStr,
      time: rawTime,
      open,
      high: Math.max(high, open, close),
      low: Math.min(low, open, close),
      close,
      volume: Math.max(0, parseFiniteNum(item.volume ?? item.tvol ?? item.vol ?? item.v) ?? 0),
    });
  }
  return out;
}

/**
 * Checks cache freshness INDEPENDENTLY per (symbol, serviceId).
 * A fresh TSETMC_Symbol NEVER marks History or Candlestick fresh.
 */
export async function isBrsApiSymbolServiceFresh(
  rawSymbol: string,
  serviceId: 'TSETMC_Symbol' | 'TSETMC_History' | 'TSETMC_Candlestick',
  candleType = 3
): Promise<boolean> {
  await ensureBrsApiRegistrySeeded();
  const normSym = sanitizeBrsApiSymbolParam(rawSymbol);
  if (!normSym) return false;

  const regRows = await db
    .select()
    .from(schema.brsapiServiceRegistry)
    .where(eq(schema.brsapiServiceRegistry.serviceId, serviceId))
    .limit(1);
  const ttlMs = regRows[0] ? getCacheTtlForService(regRows[0]) : 6 * 60 * 60 * 1000;

  if (serviceId === 'TSETMC_Symbol') {
    const r = await db
      .select({ fetchedAt: schema.brsapiSymbolDetailCache.fetchedAt })
      .from(schema.brsapiSymbolDetailCache)
      .where(eq(schema.brsapiSymbolDetailCache.symbol, normSym))
      .limit(1);
    return Boolean(r[0] && Date.now() - r[0].fetchedAt.getTime() < ttlMs);
  }
  if (serviceId === 'TSETMC_History') {
    const r = await db
      .select({ fetchedAt: schema.brsapiSymbolHistoryCache.fetchedAt, rowCount: schema.brsapiSymbolHistoryCache.rowCount })
      .from(schema.brsapiSymbolHistoryCache)
      .where(eq(schema.brsapiSymbolHistoryCache.symbol, normSym))
      .limit(1);
    return Boolean(r[0] && r[0].rowCount > 0 && Date.now() - r[0].fetchedAt.getTime() < ttlMs);
  }
  const safeType = Math.max(0, Math.min(3, Math.floor(candleType)));
  const r = await db
    .select({ fetchedAt: schema.brsapiCandlestickCache.fetchedAt, candleCount: schema.brsapiCandlestickCache.candleCount })
    .from(schema.brsapiCandlestickCache)
    .where(
      and(
        eq(schema.brsapiCandlestickCache.symbol, normSym),
        eq(schema.brsapiCandlestickCache.candleType, safeType)
      )
    )
    .limit(1);
  return Boolean(r[0] && r[0].candleCount > 0 && Date.now() - r[0].fetchedAt.getTime() < ttlMs);
}

/**
 * Returns cached Phase 3/4 snapshot for a symbol + live remaining quotas (0 BrsApi quota consumed).
 */
export async function getBrsApiSymbolCachedBundle(rawSymbol: string, candleType = 3): Promise<{
  symbol: string;
  base: BrsApiSymbolListItem | null;
  detail: BrsApiSymbolDetailData | null;
  history: BrsApiHistoryData | null;
  candlestick: BrsApiCandlestickData | null;
  quotas: {
    TSETMC_Symbol: BrsApiServiceQuotaStatus | null;
    TSETMC_History: BrsApiServiceQuotaStatus | null;
    TSETMC_Candlestick: BrsApiServiceQuotaStatus | null;
  };
  configured: boolean;
}> {
  const normSym = sanitizeBrsApiSymbolParam(rawSymbol);
  const safeCandleType = Math.max(0, Math.min(3, Math.floor(candleType)));
  const [baseRows, detailRows, histRows, candleRows, statusSnap] = await Promise.all([
    db.select().from(schema.brsapiAllSymbolsCache).where(eq(schema.brsapiAllSymbolsCache.symbol, normSym)).limit(1),
    db.select().from(schema.brsapiSymbolDetailCache).where(eq(schema.brsapiSymbolDetailCache.symbol, normSym)).limit(1),
    db.select().from(schema.brsapiSymbolHistoryCache).where(eq(schema.brsapiSymbolHistoryCache.symbol, normSym)).limit(1),
    db
      .select()
      .from(schema.brsapiCandlestickCache)
      .where(
        and(
          eq(schema.brsapiCandlestickCache.symbol, normSym),
          eq(schema.brsapiCandlestickCache.candleType, safeCandleType)
        )
      )
      .limit(1),
    getBrsApiStatusSnapshot(),
  ]);

  const b = baseRows[0];
  const base: BrsApiSymbolListItem | null = b
    ? {
        symbol: b.symbol,
        rawSymbol: b.rawSymbol,
        symbolName: b.symbolName ?? null,
        sectorName: b.sectorName ?? null,
        lastPrice: b.lastPrice ?? null,
        closingPrice: b.closingPrice ?? null,
        yesterdayPrice: b.yesterdayPrice ?? null,
        lastChangePct: b.lastChangePct ?? null,
        closingChangePct: b.closingChangePct ?? null,
        dayVolume: b.dayVolume ?? null,
        dayValue: b.dayValue ?? null,
        tradesCount: b.tradesCount ?? null,
        thresholdMin: b.thresholdMin ?? null,
        thresholdMax: b.thresholdMax ?? null,
        eps: b.eps ?? null,
        pe: b.pe ?? null,
        marketCap: b.marketCap ?? null,
        sourceTime: b.sourceTime ?? null,
        fetchedAt: b.fetchedAt.toISOString(),
      }
    : null;

  let detail: BrsApiSymbolDetailData | null = null;
  if (detailRows[0]) {
    try {
      const parsed = JSON.parse(detailRows[0].payloadJson);
      detail = {
        ...parseSymbolDetailPayload(parsed, normSym, detailRows[0].fetchedAt.toISOString(), true),
        lastOrigin: detailRows[0].lastOrigin === 'auto_eod' ? 'auto_eod' : 'manual',
      };
    } catch {}
  }

  let history: BrsApiHistoryData | null = null;
  if (histRows[0]) {
    try {
      const rows = JSON.parse(histRows[0].rowsJson) as BrsApiHistoryRow[];
      history = {
        symbol: normSym,
        rawSymbol: histRows[0].rawSymbol,
        insCode: histRows[0].insCode ?? null,
        isin: histRows[0].isin ?? null,
        rowCount: histRows[0].rowCount,
        lastMarketDate: histRows[0].lastMarketDate ?? null,
        avgVolume20d: histRows[0].avgVolumeIsValid20d ? histRows[0].avgVolume20d ?? null : null,
        avgVolumeSampleCount: histRows[0].avgVolumeSampleCount ?? 0,
        avgVolumeStartDate: histRows[0].avgVolumeStartDate ?? null,
        avgVolumeEndDate: histRows[0].avgVolumeEndDate ?? null,
        avgVolumeUnit: 'shares',
        avgVolumeIsValid20d: Boolean(histRows[0].avgVolumeIsValid20d),
        rows,
        fetchedAt: histRows[0].fetchedAt.toISOString(),
        fromCache: true,
        lastOrigin: histRows[0].lastOrigin === 'auto_eod' ? 'auto_eod' : 'manual',
      };
    } catch {}
  }

  let candlestick: BrsApiCandlestickData | null = null;
  if (candleRows[0]) {
    try {
      const candles = JSON.parse(candleRows[0].candlesJson) as BrsApiCandle[];
      candlestick = {
        symbol: normSym,
        rawSymbol: candleRows[0].rawSymbol,
        insCode: candleRows[0].insCode ?? null,
        isin: candleRows[0].isin ?? null,
        candleType: candleRows[0].candleType,
        candleCount: candleRows[0].candleCount,
        lastMarketDate: candleRows[0].lastMarketDate ?? null,
        candles,
        fetchedAt: candleRows[0].fetchedAt.toISOString(),
        fromCache: true,
        lastOrigin: candleRows[0].lastOrigin === 'auto_eod' ? 'auto_eod' : 'manual',
      };
    } catch {}
  }

  const byId = (id: BrsApiServiceId) => statusSnap.services.find((s) => s.serviceId === id) ?? null;

  return {
    symbol: normSym,
    base,
    detail,
    history,
    candlestick,
    quotas: {
      TSETMC_Symbol: byId('TSETMC_Symbol'),
      TSETMC_History: byId('TSETMC_History'),
      TSETMC_Candlestick: byId('TSETMC_Candlestick'),
    },
    configured: statusSnap.configured,
  };
}

export interface BrsApiSymbolFetchOptions {
  forceRefresh?: boolean;
  mode?: 'auto' | 'manual';
  origin?: 'manual' | 'auto_eod';
  insCode?: string | null;
  isin?: string | null;
  fetchImpl?: BrsApiFetchFn;
  apiKeyOverride?: string;
  allowMissingKeyForTest?: boolean;
  nowOverride?: Date;
}

export interface BrsApiSymbolFetchResult<T> {
  ok: boolean;
  data?: T;
  error?: string;
  quotaReason?: string;
  httpStatus?: number;
}

/**
 * Quota-guarded fetch for TSETMC_Symbol (supports 'manual' and EOD 'auto' modes independently).
 * Non-destructive: never overwrites a newer valid cached snapshot with an older or empty response.
 */
export async function fetchBrsApiSymbolDetail(
  rawSymbol: string,
  options?: BrsApiSymbolFetchOptions
): Promise<BrsApiSymbolFetchResult<BrsApiSymbolDetailData>> {
  await ensureBrsApiRegistrySeeded();
  const normSym = sanitizeBrsApiSymbolParam(rawSymbol);
  if (!normSym) return { ok: false, error: 'نماد معتبر وارد نشده است.', quotaReason: 'empty_response' };
  const mode = options?.mode || 'manual';
  const origin = options?.origin || (mode === 'auto' ? 'auto_eod' : 'manual');
  const now = options?.nowOverride || new Date();

  const [regRows, cachedRows] = await Promise.all([
    db.select().from(schema.brsapiServiceRegistry).where(eq(schema.brsapiServiceRegistry.serviceId, 'TSETMC_Symbol')).limit(1),
    db.select().from(schema.brsapiSymbolDetailCache).where(eq(schema.brsapiSymbolDetailCache.symbol, normSym)).limit(1),
  ]);

  const reg = regRows[0];
  const cached = cachedRows[0];
  const ttlMs = reg ? getCacheTtlForService(reg) : 60 * 60 * 1000;
  if (cached && !options?.forceRefresh && now.getTime() - cached.fetchedAt.getTime() < ttlMs) {
    try {
      const parsed = JSON.parse(cached.payloadJson);
      return {
        ok: true,
        data: {
          ...parseSymbolDetailPayload(parsed, normSym, cached.fetchedAt.toISOString(), true),
          lastOrigin: cached.lastOrigin === 'auto_eod' ? 'auto_eod' : 'manual',
        },
      };
    } catch {}
  }

  const apiKey = options?.apiKeyOverride ?? getBrsApiKey();
  if (!apiKey && !options?.allowMissingKeyForTest) {
    return {
      ok: false,
      quotaReason: 'not_configured',
      error: 'متغیر محیطی سمت سرور BRSAPI_KEY تنظیم نشده است. آن را در تنظیمات Secrets سرور ثبت کنید.',
    };
  }

  const qs = new URLSearchParams({ key: apiKey || 'TEST', l18: normSym });
  const resp = await performGuardedBrsApiGet({
    serviceId: 'TSETMC_Symbol',
    mode,
    url: `${BRSAPI_SYMBOL_URL}?${qs.toString()}`,
    fetchImpl: options?.fetchImpl,
    allowMissingKeyForTest: options?.allowMissingKeyForTest,
  });

  if (!resp.ok) {
    return { ok: false, error: resp.errorMessage, quotaReason: resp.reason, httpStatus: resp.httpStatus };
  }

  const rawObj = Array.isArray(resp.data)
    ? resp.data[0]
    : resp.data?.data
    ? Array.isArray(resp.data.data)
      ? resp.data.data[0]
      : resp.data.data
    : resp.data;
  if (!rawObj || typeof rawObj !== 'object') {
    return { ok: false, quotaReason: 'empty_response', error: `اطلاعاتی برای نماد «${normSym}» در BrsApi.ir یافت نشد.` };
  }

  const detail = parseSymbolDetailPayload(rawObj as Record<string, any>, normSym, now.toISOString(), false);
  detail.lastOrigin = origin;

  // Non-destructive freshness guard: reject older sourceDate overwriting newer valid cache
  const existingDateKey = normalizeComparableDateKey(cached?.sourceDate);
  const incomingDateKey = normalizeComparableDateKey(detail.sourceDate);
  if (cached && existingDateKey && incomingDateKey && incomingDateKey < existingDateKey) {
    return {
      ok: false,
      quotaReason: 'stale_or_incomplete',
      error: `داده دریافتی نماد «${normSym}» (${detail.sourceDate}) قدیمی‌تر از کش معتبر فعلی (${cached.sourceDate}) است؛ جایگزین نشد.`,
    };
  }

  await db
    .insert(schema.brsapiSymbolDetailCache)
    .values({
      symbol: normSym,
      rawSymbol: detail.rawSymbol,
      insCode: detail.insCode ?? options?.insCode ?? null,
      isin: detail.isin ?? options?.isin ?? null,
      payloadJson: JSON.stringify(rawObj),
      sourceDate: detail.sourceDate,
      sourceTime: detail.sourceTime,
      lastOrigin: origin,
      fetchedAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: schema.brsapiSymbolDetailCache.symbol,
      set: {
        rawSymbol: detail.rawSymbol,
        insCode: detail.insCode ?? options?.insCode ?? null,
        isin: detail.isin ?? options?.isin ?? null,
        payloadJson: JSON.stringify(rawObj),
        sourceDate: detail.sourceDate,
        sourceTime: detail.sourceTime,
        lastOrigin: origin,
        fetchedAt: now,
        updatedAt: now,
      },
    });

  return { ok: true, data: detail };
}

/**
 * Quota-guarded fetch for TSETMC_History (supports 'manual' and EOD 'auto' modes independently).
 * Computes avgVolume20d strictly from 20 COMPLETED trading sessions and prevents stale overwrites.
 */
export async function fetchBrsApiSymbolHistory(
  rawSymbol: string,
  options?: BrsApiSymbolFetchOptions
): Promise<BrsApiSymbolFetchResult<BrsApiHistoryData>> {
  await ensureBrsApiRegistrySeeded();
  const normSym = sanitizeBrsApiSymbolParam(rawSymbol);
  if (!normSym) return { ok: false, error: 'نماد معتبر وارد نشده است.', quotaReason: 'empty_response' };
  const mode = options?.mode || 'manual';
  const origin = options?.origin || (mode === 'auto' ? 'auto_eod' : 'manual');
  const now = options?.nowOverride || new Date();

  const [regRows, cachedRows] = await Promise.all([
    db.select().from(schema.brsapiServiceRegistry).where(eq(schema.brsapiServiceRegistry.serviceId, 'TSETMC_History')).limit(1),
    db.select().from(schema.brsapiSymbolHistoryCache).where(eq(schema.brsapiSymbolHistoryCache.symbol, normSym)).limit(1),
  ]);

  const reg = regRows[0];
  const cached = cachedRows[0];
  const ttlMs = reg ? getCacheTtlForService(reg) : 6 * 60 * 60 * 1000;
  if (cached && cached.rowCount > 0 && !options?.forceRefresh && now.getTime() - cached.fetchedAt.getTime() < ttlMs) {
    try {
      const rows = JSON.parse(cached.rowsJson) as BrsApiHistoryRow[];
      return {
        ok: true,
        data: {
          symbol: normSym,
          rawSymbol: cached.rawSymbol,
          insCode: cached.insCode ?? null,
          isin: cached.isin ?? null,
          rowCount: cached.rowCount,
          lastMarketDate: cached.lastMarketDate ?? null,
          avgVolume20d: cached.avgVolumeIsValid20d ? cached.avgVolume20d ?? null : null,
          avgVolumeSampleCount: cached.avgVolumeSampleCount ?? 0,
          avgVolumeStartDate: cached.avgVolumeStartDate ?? null,
          avgVolumeEndDate: cached.avgVolumeEndDate ?? null,
          avgVolumeUnit: 'shares',
          avgVolumeIsValid20d: Boolean(cached.avgVolumeIsValid20d),
          rows,
          fetchedAt: cached.fetchedAt.toISOString(),
          fromCache: true,
          lastOrigin: cached.lastOrigin === 'auto_eod' ? 'auto_eod' : 'manual',
        },
      };
    } catch {}
  }

  const apiKey = options?.apiKeyOverride ?? getBrsApiKey();
  if (!apiKey && !options?.allowMissingKeyForTest) {
    return {
      ok: false,
      quotaReason: 'not_configured',
      error: 'متغیر محیطی سمت سرور BRSAPI_KEY تنظیم نشده است. آن را در تنظیمات Secrets سرور ثبت کنید.',
    };
  }

  const qs = new URLSearchParams({ key: apiKey || 'TEST', type: '0', l18: normSym });
  const resp = await performGuardedBrsApiGet({
    serviceId: 'TSETMC_History',
    mode,
    url: `${BRSAPI_HISTORY_URL}?${qs.toString()}`,
    fetchImpl: options?.fetchImpl,
    allowMissingKeyForTest: options?.allowMissingKeyForTest,
  });

  if (!resp.ok) {
    return { ok: false, error: resp.errorMessage, quotaReason: resp.reason, httpStatus: resp.httpStatus };
  }

  const rawList: unknown[] = Array.isArray(resp.data)
    ? resp.data
    : Array.isArray(resp.data?.data)
    ? resp.data.data
    : Array.isArray(resp.data?.history)
    ? resp.data.history
    : [];
  const rows = parseHistoryRows(rawList).slice(0, 365);
  if (rows.length === 0) {
    return { ok: false, quotaReason: 'empty_response', error: `تاریخچه معاملاتی معتبری برای نماد «${normSym}» دریافت نشد.` };
  }

  const volStats = computeCompletedAvgVolume20d(rows, now);
  const existingDateKey = normalizeComparableDateKey(cached?.lastMarketDate);
  const incomingDateKey = normalizeComparableDateKey(volStats.lastMarketDate);

  // Non-destructive guard: do not replace valid newer/richer cache with stale or truncated history
  if (
    cached &&
    cached.rowCount > 0 &&
    ((existingDateKey && incomingDateKey && incomingDateKey < existingDateKey) ||
      (cached.avgVolumeIsValid20d && !volStats.isValid20d && rows.length < cached.rowCount))
  ) {
    return {
      ok: false,
      quotaReason: 'stale_or_incomplete',
      error: `تاریخچه دریافتی نماد «${normSym}» قدیمی‌تر یا ناقص‌تر از کش معتبر فعلی است؛ جایگزین نشد.`,
    };
  }

  await db
    .insert(schema.brsapiSymbolHistoryCache)
    .values({
      symbol: normSym,
      rawSymbol: rawSymbol.trim() || normSym,
      insCode: options?.insCode ?? null,
      isin: options?.isin ?? null,
      rowCount: rows.length,
      lastMarketDate: volStats.lastMarketDate,
      avgVolume20d: volStats.avgVolume20d,
      avgVolumeSampleCount: volStats.sampleCount,
      avgVolumeStartDate: volStats.startDate,
      avgVolumeEndDate: volStats.endDate,
      avgVolumeUnit: volStats.unit,
      avgVolumeIsValid20d: volStats.isValid20d,
      rowsJson: JSON.stringify(rows),
      lastOrigin: origin,
      fetchedAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: schema.brsapiSymbolHistoryCache.symbol,
      set: {
        rawSymbol: rawSymbol.trim() || normSym,
        insCode: options?.insCode ?? cached?.insCode ?? null,
        isin: options?.isin ?? cached?.isin ?? null,
        rowCount: rows.length,
        lastMarketDate: volStats.lastMarketDate,
        avgVolume20d: volStats.avgVolume20d,
        avgVolumeSampleCount: volStats.sampleCount,
        avgVolumeStartDate: volStats.startDate,
        avgVolumeEndDate: volStats.endDate,
        avgVolumeUnit: volStats.unit,
        avgVolumeIsValid20d: volStats.isValid20d,
        rowsJson: JSON.stringify(rows),
        lastOrigin: origin,
        fetchedAt: now,
        updatedAt: now,
      },
    });

  return {
    ok: true,
    data: {
      symbol: normSym,
      rawSymbol: rawSymbol.trim() || normSym,
      insCode: options?.insCode ?? cached?.insCode ?? null,
      isin: options?.isin ?? cached?.isin ?? null,
      rowCount: rows.length,
      lastMarketDate: volStats.lastMarketDate,
      avgVolume20d: volStats.avgVolume20d,
      avgVolumeSampleCount: volStats.sampleCount,
      avgVolumeStartDate: volStats.startDate,
      avgVolumeEndDate: volStats.endDate,
      avgVolumeUnit: volStats.unit,
      avgVolumeIsValid20d: volStats.isValid20d,
      rows,
      fetchedAt: now.toISOString(),
      fromCache: false,
      lastOrigin: origin,
    },
  };
}

/**
 * Quota-guarded fetch for TSETMC_Candlestick (supports 'manual' and EOD 'auto' modes independently).
 * Non-destructive: rejects older or truncated candle payloads overwriting valid cache.
 */
export async function fetchBrsApiCandlestick(
  rawSymbol: string,
  candleType = 3,
  options?: BrsApiSymbolFetchOptions
): Promise<BrsApiSymbolFetchResult<BrsApiCandlestickData>> {
  await ensureBrsApiRegistrySeeded();
  const normSym = sanitizeBrsApiSymbolParam(rawSymbol);
  if (!normSym) return { ok: false, error: 'نماد معتبر وارد نشده است.', quotaReason: 'empty_response' };
  const safeType = Math.max(0, Math.min(3, Math.floor(candleType)));
  const mode = options?.mode || 'manual';
  const origin = options?.origin || (mode === 'auto' ? 'auto_eod' : 'manual');
  const now = options?.nowOverride || new Date();

  const [regRows, cachedRows] = await Promise.all([
    db.select().from(schema.brsapiServiceRegistry).where(eq(schema.brsapiServiceRegistry.serviceId, 'TSETMC_Candlestick')).limit(1),
    db
      .select()
      .from(schema.brsapiCandlestickCache)
      .where(
        and(
          eq(schema.brsapiCandlestickCache.symbol, normSym),
          eq(schema.brsapiCandlestickCache.candleType, safeType)
        )
      )
      .limit(1),
  ]);

  const reg = regRows[0];
  const cached = cachedRows[0];
  const ttlMs = reg ? getCacheTtlForService(reg) : 6 * 60 * 60 * 1000;
  if (cached && cached.candleCount > 0 && !options?.forceRefresh && now.getTime() - cached.fetchedAt.getTime() < ttlMs) {
    try {
      const candles = JSON.parse(cached.candlesJson) as BrsApiCandle[];
      return {
        ok: true,
        data: {
          symbol: normSym,
          rawSymbol: cached.rawSymbol,
          insCode: cached.insCode ?? null,
          isin: cached.isin ?? null,
          candleType: cached.candleType,
          candleCount: cached.candleCount,
          lastMarketDate: cached.lastMarketDate ?? null,
          candles,
          fetchedAt: cached.fetchedAt.toISOString(),
          fromCache: true,
          lastOrigin: cached.lastOrigin === 'auto_eod' ? 'auto_eod' : 'manual',
        },
      };
    } catch {}
  }

  const apiKey = options?.apiKeyOverride ?? getBrsApiKey();
  if (!apiKey && !options?.allowMissingKeyForTest) {
    return {
      ok: false,
      quotaReason: 'not_configured',
      error: 'متغیر محیطی سمت سرور BRSAPI_KEY تنظیم نشده است. آن را در تنظیمات Secrets سرور ثبت کنید.',
    };
  }

  const qs = new URLSearchParams({ key: apiKey || 'TEST', type: String(safeType), l18: normSym });
  const resp = await performGuardedBrsApiGet({
    serviceId: 'TSETMC_Candlestick',
    mode,
    url: `${BRSAPI_CANDLESTICK_URL}?${qs.toString()}`,
    fetchImpl: options?.fetchImpl,
    allowMissingKeyForTest: options?.allowMissingKeyForTest,
  });

  if (!resp.ok) {
    return { ok: false, error: resp.errorMessage, quotaReason: resp.reason, httpStatus: resp.httpStatus };
  }

  const rawList: unknown[] = Array.isArray(resp.data)
    ? resp.data
    : Array.isArray(resp.data?.data)
    ? resp.data.data
    : Array.isArray(resp.data?.candles)
    ? resp.data.candles
    : [];
  const candles = parseCandles(rawList).slice(-500);
  if (candles.length === 0) {
    return { ok: false, quotaReason: 'empty_response', error: `داده کندل‌استیک معتبری برای نماد «${normSym}» دریافت نشد.` };
  }

  const lastMarketDate = candles[candles.length - 1]?.date || null;
  const existingDateKey = normalizeComparableDateKey(cached?.lastMarketDate);
  const incomingDateKey = normalizeComparableDateKey(lastMarketDate);

  if (
    cached &&
    cached.candleCount > 0 &&
    ((existingDateKey && incomingDateKey && incomingDateKey < existingDateKey) ||
      (candles.length < Math.floor(cached.candleCount * 0.5) && cached.candleCount >= 10))
  ) {
    return {
      ok: false,
      quotaReason: 'stale_or_incomplete',
      error: `کندل‌های دریافتی نماد «${normSym}» قدیمی‌تر یا ناقص‌تر از کش معتبر فعلی است؛ جایگزین نشد.`,
    };
  }

  await db
    .insert(schema.brsapiCandlestickCache)
    .values({
      symbol: normSym,
      rawSymbol: rawSymbol.trim() || normSym,
      insCode: options?.insCode ?? null,
      isin: options?.isin ?? null,
      candleType: safeType,
      candleCount: candles.length,
      lastMarketDate,
      candlesJson: JSON.stringify(candles),
      lastOrigin: origin,
      fetchedAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [schema.brsapiCandlestickCache.symbol, schema.brsapiCandlestickCache.candleType],
      set: {
        rawSymbol: rawSymbol.trim() || normSym,
        insCode: options?.insCode ?? cached?.insCode ?? null,
        isin: options?.isin ?? cached?.isin ?? null,
        candleCount: candles.length,
        lastMarketDate,
        candlesJson: JSON.stringify(candles),
        lastOrigin: origin,
        fetchedAt: now,
        updatedAt: now,
      },
    });

  return {
    ok: true,
    data: {
      symbol: normSym,
      rawSymbol: rawSymbol.trim() || normSym,
      insCode: options?.insCode ?? cached?.insCode ?? null,
      isin: options?.isin ?? cached?.isin ?? null,
      candleType: safeType,
      candleCount: candles.length,
      lastMarketDate,
      candles,
      fetchedAt: now.toISOString(),
      fromCache: false,
      lastOrigin: origin,
    },
  };
}


