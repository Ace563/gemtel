import { Router, type Request, type Response } from 'express';
import { and, eq } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import * as paperSchema from '../src/db/schema.ts';
import { listReportsFromFirestore } from './pgStore.ts';
import type { FirestoreAuthContext } from './firestoreStore.ts';
import {
  getTehranTimeRuleStatus,
  inferAssetClassFromSymbol,
  type AssetClass,
} from './paperConstants.ts';
import { fetchTicksForSymbols } from './paperMarketFeed.ts';
import {
  ensureSqlUserForPaper,
  getOrCreatePaperPortfolio,
  getPaperDashboardState,
  queueAutoSignalOrdersFromReport,
  runUserPaperTradingCycle,
  type Tick,
} from './paperTradingEngine.ts';
import { asyncHandler } from './utils.ts';

export interface PaperAuthenticatedRequest extends Request {
  authCtx?: FirestoreAuthContext;
}

const router = Router();

function clampNumber(val: unknown, fallback: number, min: number, max: number): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

function normalizeSymbol(raw: unknown): string {
  return String(raw || '')
    .trim()
    .replace(/^#/, '')
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .slice(0, 40);
}

const autoProcessLastRunMs = new Map<string, number>();

export async function tryAutoExecuteEligibleOrders(
  userId: string,
  email?: string,
  options?: { forceCheck?: boolean }
): Promise<{
  attempted: boolean;
  filledCount: number;
  rejectedCount: number;
  deferredBefore1230Count: number;
}> {
  try {
    const state = await getPaperDashboardState(userId, email);
    const pendingOrders = state.orders.filter((o) => o.status === 'PENDING');
    if (pendingOrders.length === 0 && state.positions.length === 0) {
      return { attempted: false, filledCount: 0, rejectedCount: 0, deferredBefore1230Count: 0 };
    }

    if (state.tehranClock.isWeekendHoliday && state.portfolio.executeAfter1230Only) {
      return {
        attempted: false,
        filledCount: 0,
        rejectedCount: 0,
        deferredBefore1230Count: pendingOrders.length,
      };
    }

    const canExecute =
      !state.portfolio.executeAfter1230Only || state.tehranClock.isAfter1230;
    if (!canExecute) {
      return {
        attempted: false,
        filledCount: 0,
        rejectedCount: 0,
        deferredBefore1230Count: pendingOrders.length,
      };
    }

    if (!options?.forceCheck) {
      const lastMs = autoProcessLastRunMs.get(userId) || 0;
      if (Date.now() - lastMs < 60_000) {
        return { attempted: false, filledCount: 0, rejectedCount: 0, deferredBefore1230Count: 0 };
      }
    }
    autoProcessLastRunMs.set(userId, Date.now());

    const activeSymbols = [
      ...new Set([
        ...state.positions.map((p) => p.symbol),
        ...pendingOrders.map((o) => o.symbol),
      ]),
    ].slice(0, 25);

    if (activeSymbols.length === 0) {
      return { attempted: false, filledCount: 0, rejectedCount: 0, deferredBefore1230Count: 0 };
    }

    const liveRes = await fetchTicksForSymbols(activeSymbols, userId);
    const tickMap = new Map<string, Tick>();
    for (const [sym, tick] of Object.entries(liveRes.ticks)) {
      tickMap.set(sym, {
        lastPrice: tick.lastPrice,
        dayVolume: tick.dayVolume,
        avgVolume20d: tick.avgVolume20d,
        thresholdMin: tick.thresholdMin,
        thresholdMax: tick.thresholdMax,
        source: tick.source || 'tsetmc_live',
      });
    }

    if (tickMap.size === 0) {
      return { attempted: true, filledCount: 0, rejectedCount: 0, deferredBefore1230Count: 0 };
    }

    const cycleRes = await runUserPaperTradingCycle({
      userId,
      email,
      tickMap,
    });

    return {
      attempted: true,
      filledCount: cycleRes.filledCount,
      rejectedCount: cycleRes.rejectedCount,
      deferredBefore1230Count: cycleRes.deferredBefore1230Count,
    };
  } catch (err) {
    console.warn('[Auto Paper Order Execution Warning]:', err);
    return { attempted: false, filledCount: 0, rejectedCount: 0, deferredBefore1230Count: 0 };
  }
}

export async function runPendingPaperTradingForAllUsers(): Promise<void> {
  const clock = getTehranTimeRuleStatus();
  if (clock.isWeekendHoliday) return;

  const [pendingUsers, posUsers] = await Promise.all([
    db
      .select({ userId: paperSchema.paperOrders.userId })
      .from(paperSchema.paperOrders)
      .where(eq(paperSchema.paperOrders.status, 'PENDING')),
    db.select({ userId: paperSchema.paperPositions.userId }).from(paperSchema.paperPositions),
  ]);

  const userIds = [
    ...new Set([...pendingUsers.map((r) => r.userId), ...posUsers.map((r) => r.userId)]),
  ];
  for (const uid of userIds) {
    await tryAutoExecuteEligibleOrders(uid, undefined, { forceCheck: true });
  }
}

/**
 * 1. GET /api/paper/state
 */
router.get('/state', asyncHandler(async (req: PaperAuthenticatedRequest, res: Response) => {
  const authCtx = req.authCtx;
  if (!authCtx?.uid) {
    return res.status(401).json({ error: 'احراز هویت نامعتبر است.' });
  }

  try {
    const email = authCtx.mode === 'user_token' ? authCtx.email : undefined;
    await tryAutoExecuteEligibleOrders(authCtx.uid, email);
    const state = await getPaperDashboardState(authCtx.uid, email);
    return res.json({ success: true, ...state });
  } catch (err: any) {
    console.error('[GET /api/paper/state Error]:', err);
    return res.status(500).json({ error: 'خطا در دریافت وضعیت سبد آزمایشی.' });
  }
}));

/**
 * 2. PUT /api/paper/settings
 */
router.put('/settings', asyncHandler(async (req: PaperAuthenticatedRequest, res: Response) => {
  const authCtx = req.authCtx;
  if (!authCtx?.uid) {
    return res.status(401).json({ error: 'احراز هویت نامعتبر است.' });
  }

  try {
    const email = authCtx.mode === 'user_token' ? authCtx.email : undefined;
    const current = await getOrCreatePaperPortfolio(authCtx.uid, email);

    const body = req.body || {};
    const nextMinVolumeRatio = clampNumber(body.minVolumeRatio, current.minVolumeRatio, 0.05, 2.0);
    const nextStopLossPct = clampNumber(body.stopLossPct, current.stopLossPct, 0.01, 0.3);
    const nextTakeProfitPct = clampNumber(body.takeProfitPct, current.takeProfitPct, 0.02, 1.0);
    const nextTrailingPct = clampNumber(body.trailingPct, current.trailingPct, 0.01, 0.3);
    const nextAutoSignal =
      typeof body.autoSignalOrdersEnabled === 'boolean'
        ? body.autoSignalOrdersEnabled
        : current.autoSignalOrdersEnabled;
    const nextAfter1230 =
      typeof body.executeAfter1230Only === 'boolean'
        ? body.executeAfter1230Only
        : current.executeAfter1230Only;
    const resetPortfolio = body.resetPortfolio === true;
    const nextInitialCash = clampNumber(body.initialCash, current.initialCash, 10_000_000, 100_000_000_000);

    await db.transaction(async (tx) => {
      if (resetPortfolio) {
        await tx.delete(paperSchema.paperPositions).where(eq(paperSchema.paperPositions.userId, authCtx.uid));
        await tx.delete(paperSchema.paperOrders).where(eq(paperSchema.paperOrders.userId, authCtx.uid));
        await tx.delete(paperSchema.paperTradesHistory).where(eq(paperSchema.paperTradesHistory.userId, authCtx.uid));
      }

      await tx
        .update(paperSchema.paperPortfolios)
        .set({
          minVolumeRatio: nextMinVolumeRatio,
          stopLossPct: nextStopLossPct,
          takeProfitPct: nextTakeProfitPct,
          trailingPct: nextTrailingPct,
          autoSignalOrdersEnabled: nextAutoSignal,
          executeAfter1230Only: nextAfter1230,
          ...(resetPortfolio ? { initialCash: nextInitialCash, cash: nextInitialCash } : {}),
          updatedAt: new Date(),
        })
        .where(eq(paperSchema.paperPortfolios.userId, authCtx.uid));
    });

    const state = await getPaperDashboardState(authCtx.uid, email);
    return res.json({
      success: true,
      message: resetPortfolio ? 'سبد آزمایشی با سرمایه جدید بازنشانی شد.' : 'تنظیمات ریسک ذخیره شد.',
      ...state,
    });
  } catch (err: any) {
    console.error('[PUT /api/paper/settings Error]:', err);
    return res.status(500).json({ error: 'خطا در ذخیره تنظیمات سبد آزمایشی.' });
  }
}));

/**
 * 3. POST /api/paper/orders
 */
router.post('/orders', asyncHandler(async (req: PaperAuthenticatedRequest, res: Response) => {
  const authCtx = req.authCtx;
  if (!authCtx?.uid) {
    return res.status(401).json({ error: 'احراز هویت نامعتبر است.' });
  }

  try {
    const email = authCtx.mode === 'user_token' ? authCtx.email : undefined;
    const portfolio = await getOrCreatePaperPortfolio(authCtx.uid, email);
    const symbol = normalizeSymbol(req.body?.symbol);
    const side = req.body?.side === 'SELL' ? 'SELL' : req.body?.side === 'BUY' ? 'BUY' : null;
    const rawAsset = req.body?.assetClass;
    const assetClass: AssetClass =
      rawAsset === 'stock' || rawAsset === 'etf' || rawAsset === 'gold_fx'
        ? rawAsset
        : inferAssetClassFromSymbol(symbol);

    if (!symbol || symbol.length < 2) {
      return res.status(400).json({ error: 'نام نماد معتبر (حداقل ۲ کاراکتر) الزامی است.' });
    }
    if (!side) {
      return res.status(400).json({ error: 'نوع سفارش (BUY یا SELL) نامعتبر است.' });
    }

    let requestedAmount = 0;
    if (side === 'BUY') {
      requestedAmount = Number(req.body?.requestedAmount);
      if (!Number.isFinite(requestedAmount) || requestedAmount < 1_000_000) {
        return res.status(400).json({ error: 'حداقل مبلغ سفارش خرید ۱,۰۰۰,۰۰۰ ریال است.' });
      }
      if (requestedAmount > portfolio.cash) {
        return res.status(400).json({
          error: `موجودی نقد کافی نیست (موجودی فعلی: ${Math.round(portfolio.cash).toLocaleString('fa-IR')} ریال).`,
        });
      }
    } else {
      const openPos = await db
        .select()
        .from(paperSchema.paperPositions)
        .where(
          and(
            eq(paperSchema.paperPositions.userId, authCtx.uid),
            eq(paperSchema.paperPositions.symbol, symbol)
          )
        )
        .limit(1);

      if (openPos.length === 0) {
        return res.status(400).json({ error: `پوزیشن بازی برای نماد «${symbol}» جهت فروش یافت نشد.` });
      }
    }

    const [created] = await db
      .insert(paperSchema.paperOrders)
      .values({
        userId: authCtx.uid,
        symbol,
        assetClass,
        side,
        status: 'PENDING',
        source: 'manual',
        requestedAmount: side === 'BUY' ? Math.round(requestedAmount) : 0,
        executionNote: `سفارش دستی ثبت شد — در انتظار تایید حجم حداقل ${(portfolio.minVolumeRatio * 100).toFixed(0)}٪ پس از ساعت ۱۲:۳۰`,
      })
      .returning();

    const execSummary = await tryAutoExecuteEligibleOrders(authCtx.uid, email, {
      forceCheck: true,
    });
    const state = await getPaperDashboardState(authCtx.uid, email);
    const updatedOrder = state.orders.find((o) => o.id === created.id) || created;
    const actionLabel = side === 'BUY' ? 'خرید' : 'فروش';
    const message =
      updatedOrder.status === 'FILLED'
        ? `سفارش ${actionLabel} «${symbol}» بلافاصله با قیمت ${Math.round(
            updatedOrder.executedPrice || 0
          ).toLocaleString('fa-IR')} ریال اجرا شد.`
        : execSummary.attempted && updatedOrder.status !== 'PENDING'
          ? updatedOrder.executionNote || `سفارش ${actionLabel} «${symbol}» پردازش شد.`
          : `سفارش ${actionLabel} «${symbol}» در صف انتظار ثبت شد.`;

    return res.status(201).json({
      success: true,
      order: updatedOrder,
      message,
      ...state,
    });
  } catch (err: any) {
    console.error('[POST /api/paper/orders Error]:', err);
    return res.status(500).json({ error: 'خطا در ثبت سفارش آزمایشی.' });
  }
}));

/**
 * 4. POST /api/paper/orders/:id/cancel
 */
router.post('/orders/:id/cancel', asyncHandler(async (req: PaperAuthenticatedRequest, res: Response) => {
  const authCtx = req.authCtx;
  if (!authCtx?.uid) {
    return res.status(401).json({ error: 'احراز هویت نامعتبر است.' });
  }

  const orderId = Number(req.params.id);
  if (!Number.isInteger(orderId) || orderId <= 0) {
    return res.status(400).json({ error: 'شناسه سفارش نامعتبر است.' });
  }

  try {
    const email = authCtx.mode === 'user_token' ? authCtx.email : undefined;
    await ensureSqlUserForPaper(authCtx.uid, email);

    const [updated] = await db
      .update(paperSchema.paperOrders)
      .set({
        status: 'CANCELED',
        executionNote: 'لغو دستی توسط کاربر',
      })
      .where(
        and(
          eq(paperSchema.paperOrders.id, orderId),
          eq(paperSchema.paperOrders.userId, authCtx.uid),
          eq(paperSchema.paperOrders.status, 'PENDING')
        )
      )
      .returning();

    if (!updated) {
      return res.status(404).json({ error: 'سفارش در انتظار یافت نشد یا قبلاً پردازش شده است.' });
    }

    const state = await getPaperDashboardState(authCtx.uid, email);
    return res.json({
      success: true,
      message: `سفارش «${updated.symbol}» لغو شد.`,
      ...state,
    });
  } catch (err: any) {
    console.error('[POST /api/paper/orders/:id/cancel Error]:', err);
    return res.status(500).json({ error: 'خطا در لغو سفارش.' });
  }
}));

/**
 * 5. POST /api/paper/orders/from-latest-report
 */
router.post('/orders/from-latest-report', asyncHandler(async (req: PaperAuthenticatedRequest, res: Response) => {
  const authCtx = req.authCtx;
  if (!authCtx?.uid) {
    return res.status(401).json({ error: 'احراز هویت نامعتبر است.' });
  }

  try {
    const email = authCtx.mode === 'user_token' ? authCtx.email : undefined;
    const reports = await listReportsFromFirestore(authCtx);
    const latest = reports[0];
    if (!latest) {
      return res.status(404).json({ error: 'هنوز هیچ گزارش تحلیلی جمینای ثبت نشده است.' });
    }

    const { createdCount } = await queueAutoSignalOrdersFromReport(authCtx.uid, email, latest);
    const execSummary = await tryAutoExecuteEligibleOrders(authCtx.uid, email, {
      forceCheck: true,
    });
    const state = await getPaperDashboardState(authCtx.uid, email);

    let message =
      createdCount > 0
        ? `${createdCount} سفارش جدید از نمادهای دیده‌بان گزارش ${latest.date} ثبت شد.`
        : 'سفارش جدیدی از آخرین گزارش باقی نمانده بود یا قبلاً ثبت شده است.';

    if (execSummary.filledCount > 0) {
      message = `${createdCount} سفارش بررسی و ${execSummary.filledCount} معامله بلافاصله اجرا شد.`;
    } else if (createdCount > 0 && execSummary.rejectedCount > 0) {
      message = `${createdCount} سفارش ثبت شد اما ${execSummary.rejectedCount} سفارش به دلیل کم‌حجمی رد شد.`;
    }

    return res.json({
      success: true,
      createdCount,
      message,
      ...state,
    });
  } catch (err: any) {
    console.error('[POST /api/paper/orders/from-latest-report Error]:', err);
    return res.status(500).json({ error: 'خطا در استخراج سفارش از گزارش تحلیلی.' });
  }
}));

/**
 * 6. POST /api/paper/ticks/fetch
 * واکشی قیمت زنده و میانگین حجم ۲۰ روزه از TSETMC برای نمادهای فعال
 */
router.post('/ticks/fetch', asyncHandler(async (req: PaperAuthenticatedRequest, res: Response) => {
  const authCtx = req.authCtx;
  if (!authCtx?.uid) {
    return res.status(401).json({ error: 'احراز هویت نامعتبر است.' });
  }

  try {
    const requestedSymbols: string[] = Array.isArray(req.body?.symbols)
      ? req.body.symbols.map((s: unknown) => normalizeSymbol(s)).filter(Boolean)
      : [];

    let targetSymbols = requestedSymbols;
    if (targetSymbols.length === 0) {
      const email = authCtx.mode === 'user_token' ? authCtx.email : undefined;
      const state = await getPaperDashboardState(authCtx.uid, email);
      targetSymbols = [
        ...state.positions.map((p) => p.symbol),
        ...state.orders.filter((o) => o.status === 'PENDING').map((o) => o.symbol),
      ];
    }

    const uniqueSymbols = [...new Set(targetSymbols)].slice(0, 25);
    if (uniqueSymbols.length === 0) {
      return res.json({
        success: true,
        ticks: {},
        errors: {},
        tehranClock: getTehranTimeRuleStatus(),
      });
    }

    const { ticks, errors } = await fetchTicksForSymbols(uniqueSymbols, authCtx.uid);
    return res.json({
      success: true,
      ticks,
      errors,
      tehranClock: getTehranTimeRuleStatus(),
    });
  } catch (err: any) {
    console.error('[POST /api/paper/ticks/fetch Error]:', err);
    return res.status(500).json({ error: 'خطا در واکشی قیمت زنده نمادها.' });
  }
}));

/**
 * 7. POST /api/paper/process
 * اجرای اتمیک موتور معاملات مجازی با تیک‌های زنده TSETMC یا تیک‌های دستی ارسال‌شده از کلاینت
 */
router.post('/process', asyncHandler(async (req: PaperAuthenticatedRequest, res: Response) => {
  const authCtx = req.authCtx;
  if (!authCtx?.uid) {
    return res.status(401).json({ error: 'احراز هویت نامعتبر است.' });
  }

  try {
    const email = authCtx.mode === 'user_token' ? authCtx.email : undefined;
    const currentState = await getPaperDashboardState(authCtx.uid, email);

    const activeSymbols = [
      ...new Set([
        ...currentState.positions.map((p) => p.symbol),
        ...currentState.orders.filter((o) => o.status === 'PENDING').map((o) => o.symbol),
      ]),
    ];

    const manualTicksInput =
      req.body?.ticks && typeof req.body.ticks === 'object' ? (req.body.ticks as Record<string, any>) : {};
    const fetchLiveMissing = req.body?.fetchLive !== false;
    const forcePost1230Execution = req.body?.forcePost1230Execution === true;

    const tickMap = new Map<string, Tick>();
    const tickErrors: Record<string, string> = {};

    // First load any valid user-supplied ticks
    for (const [rawSym, rawTick] of Object.entries(manualTicksInput)) {
      const sym = normalizeSymbol(rawSym);
      if (!sym || !rawTick || typeof rawTick !== 'object') continue;
      const lastPrice = Number(rawTick.lastPrice);
      const dayVolume = Number(rawTick.dayVolume);
      const avgVolume20d = Number(rawTick.avgVolume20d);
      const thresholdMin = Number(rawTick.thresholdMin || Math.round(lastPrice * 0.95));
      const thresholdMax = Number(rawTick.thresholdMax || Math.round(lastPrice * 1.05));

      if (
        Number.isFinite(lastPrice) &&
        lastPrice > 0 &&
        Number.isFinite(dayVolume) &&
        dayVolume >= 0 &&
        Number.isFinite(avgVolume20d) &&
        avgVolume20d >= 0
      ) {
        tickMap.set(sym, {
          lastPrice,
          dayVolume,
          avgVolume20d,
          thresholdMin,
          thresholdMax,
          source: 'manual',
        });
      }
    }

    // Fetch live TSETMC ticks for any active symbols not already provided manually
    if (fetchLiveMissing) {
      const missingSymbols = activeSymbols.filter((s) => !tickMap.has(s));
      if (missingSymbols.length > 0) {
        const liveRes = await fetchTicksForSymbols(missingSymbols, authCtx.uid);
        for (const [sym, tick] of Object.entries(liveRes.ticks)) {
          tickMap.set(sym, {
            lastPrice: tick.lastPrice,
            dayVolume: tick.dayVolume,
            avgVolume20d: tick.avgVolume20d,
            thresholdMin: tick.thresholdMin,
            thresholdMax: tick.thresholdMax,
            source: tick.source || 'tsetmc_live',
          });
        }
        Object.assign(tickErrors, liveRes.errors);
      }
    }

    if (tickMap.size === 0 && activeSymbols.length > 0) {
      return res.status(400).json({
        error:
          'هیچ تیک معتبری از TSETMC دریافت نشد. می‌توانید قیمت و حجم روزانه را به‌صورت دستی وارد کنید.',
        tickErrors,
      });
    }

    const cycleResult = await runUserPaperTradingCycle({
      userId: authCtx.uid,
      email,
      tickMap,
      forcePost1230Execution,
    });

    const nextState = await getPaperDashboardState(authCtx.uid, email);

    let summaryMsg = `پردازش انجام شد: ${cycleResult.filledCount} اجرا، ${cycleResult.rejectedCount} رد/لغو، ${cycleResult.takeProfitCount} حد سود، ${cycleResult.stopLossCount} حد ضرر.`;
    if (cycleResult.deferredBefore1230Count > 0 && cycleResult.filledCount === 0) {
      summaryMsg = `ساعت تهران (${cycleResult.tehranClock.tehranTimeLabel}) پیش از ۱۲:۳۰ است؛ ${cycleResult.deferredBefore1230Count} سفارش تا تایید حجم ۲۵٪ پایان جلسه در صف ماند.`;
    }

    return res.json({
      success: true,
      result: cycleResult,
      tickErrors,
      message: summaryMsg,
      ...nextState,
    });
  } catch (err: any) {
    console.error('[POST /api/paper/process Error]:', err);
    return res.status(500).json({ error: 'خطا در اجرای موتور معاملات مجازی.' });
  }
}));

export default router;
