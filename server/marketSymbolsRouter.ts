import { Router, type Request, type Response } from 'express';
import {
  executeBrsApiEodRun,
  getBrsApiEodOverview,
  updateEodConfig,
} from './brsApiEodService.ts';
import {
  fetchBrsApiCandlestick,
  fetchBrsApiSymbolDetail,
  fetchBrsApiSymbolHistory,
  getBrsApiSymbolCachedBundle,
  searchCachedAllSymbols,
} from './brsApiService.ts';
import type { BrsApiEodSessionOverride } from '../src/types/index.ts';
import { asyncHandler } from './utils.ts';

interface AuthedMarketRequest extends Request {
  authCtx?: { uid: string };
}

const router = Router();

function mapQuotaReasonToHttpStatus(quotaReason?: string): number {
  if (quotaReason === 'not_configured') return 503;
  if (
    quotaReason === 'daily_quota_exhausted' ||
    quotaReason === 'reserved_for_manual' ||
    quotaReason === 'rate_limit_5min' ||
    quotaReason === 'rate_limited_429'
  ) {
    return 429;
  }
  if (quotaReason === 'timeout') return 504;
  if (quotaReason === 'invalid_key') return 502;
  if (quotaReason === 'http_403') return 403;
  return 400;
}

/**
 * Search local PostgreSQL AllSymbols cache (0 BrsApi quota consumed).
 */
router.get(
  '/symbols',
  asyncHandler(async (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim().slice(0, 60);
    const limit = Math.max(1, Math.min(100, Number(req.query.limit || 40) || 40));
    const result = await searchCachedAllSymbols(q, limit);
    return res.status(200).json({ success: true, ...result });
  })
);

/**
 * Return cached Phase 3/4 detail, history, candlestick & live quotas for a symbol (0 BrsApi quota consumed).
 */
router.get(
  '/symbol/:symbol/cached',
  asyncHandler(async (req: Request, res: Response) => {
    const symbol = String(req.params.symbol || '').trim();
    const candleType = Math.max(0, Math.min(3, Number(req.query.type ?? 3) || 3));
    if (!symbol) {
      return res.status(400).json({ success: false, error: 'نماد مشخص نشده است.' });
    }
    const bundle = await getBrsApiSymbolCachedBundle(symbol, candleType);
    return res.status(200).json({ success: true, ...bundle });
  })
);

/**
 * Manual on-demand fetch for TSETMC_Symbol (uses the 3 reserved manual slots + shared daily limit).
 */
router.post(
  '/symbol/:symbol/fetch',
  asyncHandler(async (req: Request, res: Response) => {
    const symbol = String(req.params.symbol || '').trim();
    const forceRefresh = Boolean(req.body?.forceRefresh);
    const result = await fetchBrsApiSymbolDetail(symbol, {
      forceRefresh,
      mode: 'manual',
      origin: 'manual',
    });
    if (!result.ok) {
      return res.status(mapQuotaReasonToHttpStatus(result.quotaReason)).json({
        success: false,
        error: result.error,
        quotaReason: result.quotaReason,
        httpStatus: result.httpStatus,
      });
    }
    return res.status(200).json({ success: true, data: result.data });
  })
);

/**
 * Manual on-demand fetch for TSETMC_History (uses the 3 reserved manual slots + shared daily limit).
 */
router.post(
  '/history/:symbol/fetch',
  asyncHandler(async (req: Request, res: Response) => {
    const symbol = String(req.params.symbol || '').trim();
    const forceRefresh = Boolean(req.body?.forceRefresh);
    const result = await fetchBrsApiSymbolHistory(symbol, {
      forceRefresh,
      mode: 'manual',
      origin: 'manual',
    });
    if (!result.ok) {
      return res.status(mapQuotaReasonToHttpStatus(result.quotaReason)).json({
        success: false,
        error: result.error,
        quotaReason: result.quotaReason,
        httpStatus: result.httpStatus,
      });
    }
    return res.status(200).json({ success: true, data: result.data });
  })
);

/**
 * Manual on-demand fetch for TSETMC_Candlestick (uses the 3 reserved manual slots + shared daily limit).
 */
router.post(
  '/candlestick/:symbol/fetch',
  asyncHandler(async (req: Request, res: Response) => {
    const symbol = String(req.params.symbol || '').trim();
    const candleType = Math.max(0, Math.min(3, Number(req.body?.type ?? 3) || 3));
    const forceRefresh = Boolean(req.body?.forceRefresh);
    const result = await fetchBrsApiCandlestick(symbol, candleType, {
      forceRefresh,
      mode: 'manual',
      origin: 'manual',
    });
    if (!result.ok) {
      return res.status(mapQuotaReasonToHttpStatus(result.quotaReason)).json({
        success: false,
        error: result.error,
        quotaReason: result.quotaReason,
        httpStatus: result.httpStatus,
      });
    }
    return res.status(200).json({ success: true, data: result.data });
  })
);

/**
 * Phase 4: Adaptive EOD overview (config, schedule, real per-service quotas, preview queue, rejected, recent runs).
 */
router.get(
  '/eod/overview',
  asyncHandler(async (_req: Request, res: Response) => {
    const overview = await getBrsApiEodOverview();
    return res.status(200).json(overview);
  })
);

/**
 * Phase 4: Update adaptive EOD schedule config (Asia/Tehran default 13:45, holidays, sessionOverrides).
 */
router.put(
  '/eod/config',
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const patch: {
      enabled?: boolean;
      runHour?: number;
      runMinute?: number;
      holidays?: string[];
      sessionOverrides?: Record<string, BrsApiEodSessionOverride>;
    } = {};

    if (typeof body.enabled === 'boolean') patch.enabled = body.enabled;
    if (body.runHour !== undefined) {
      const h = Number(body.runHour);
      if (!Number.isInteger(h) || h < 0 || h > 23) {
        return res.status(400).json({ success: false, error: 'ساعت اجرا باید عددی صحیح بین ۰ تا ۲۳ باشد.' });
      }
      patch.runHour = h;
    }
    if (body.runMinute !== undefined) {
      const m = Number(body.runMinute);
      if (!Number.isInteger(m) || m < 0 || m > 59) {
        return res.status(400).json({ success: false, error: 'دقیقه اجرا باید عددی صحیح بین ۰ تا ۵۹ باشد.' });
      }
      patch.runMinute = m;
    }
    if (Array.isArray(body.holidays)) {
      patch.holidays = body.holidays.map((v) => String(v || '').trim()).slice(0, 120);
    }
    if (body.sessionOverrides && typeof body.sessionOverrides === 'object' && !Array.isArray(body.sessionOverrides)) {
      patch.sessionOverrides = body.sessionOverrides as Record<string, BrsApiEodSessionOverride>;
    }

    const updated = await updateEodConfig(patch);
    return res.status(200).json({ success: true, config: updated });
  })
);

/**
 * Phase 4: Run Now using the exact same shared daily lock & record as the automatic EOD cron.
 */
router.post(
  '/eod/run-now',
  asyncHandler(async (req: AuthedMarketRequest, res: Response) => {
    const result = await executeBrsApiEodRun({
      triggerSource: 'manual_now',
      triggeredByUid: req.authCtx?.uid ?? null,
    });
    const statusCode = result.locked ? 409 : 200;
    return res.status(statusCode).json({ success: !result.locked, ...result });
  })
);

/**
 * Phase 4: Separate auditable force-rerun (manual_force). Authenticated & quota-guarded (17 auto cap + 3 manual reserve kept).
 */
router.post(
  '/eod/force-rerun',
  asyncHandler(async (req: AuthedMarketRequest, res: Response) => {
    const uid = req.authCtx?.uid;
    if (!uid) {
      return res.status(401).json({ success: false, error: 'احراز هویت الزامی است.' });
    }
    const result = await executeBrsApiEodRun({
      triggerSource: 'manual_force',
      triggeredByUid: uid,
    });
    const statusCode = result.locked ? 409 : 200;
    return res.status(statusCode).json({ success: !result.locked, ...result });
  })
);

export default router;
