import { and, asc, desc, eq } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import * as paperSchema from '../src/db/schema.ts';
import {
  COMMISSION_RATES,
  SLIPPAGE_PCT,
  getTehranTimeRuleStatus,
  inferAssetClassFromSymbol,
  type AssetClass,
} from './paperConstants.ts';
import type { DailyReport } from '../src/types/index.ts';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// ─────────────────────────── ثابت‌ها ───────────────────────────
/** سقف مشارکت در حجم روز برای خرید */
const MAX_VOLUME_PARTICIPATION = 0.05;
/** بعد از این سود، حد ضرر به نقطه سربه‌سر منتقل می‌شود */
const BREAKEVEN_TRIGGER_PCT = 0.05;
/** نقطه سربه‌سر = قیمت ورود + این درصد (پوشش کارمزد) */
const BREAKEVEN_LOCK_PCT = 0.005;
/** فاصله حد ضرر متحرک از بالاترین قیمت (اگر در portfolio تعریف نشده باشد) */
const DEFAULT_TRAILING_PCT = 0.05;
/** سفارش PENDING بعد از این مدت منقضی می‌شود (۷۲ ساعت برای پوشش تعطیلات آخر هفته بورس) */
const ORDER_TTL_MS = 72 * 60 * 60 * 1000;

// ─────────────────────────── تایپ‌ها ───────────────────────────
export interface Tick {
  lastPrice: number;
  avgVolume20d: number;
  dayVolume: number;
  thresholdMin: number;
  thresholdMax: number;
  source?: 'tsetmc_live' | 'manual';
}

export interface ProcessContext {
  tx: Tx;
  userId: string;
  tickMap: Map<string, Tick>;
  portfolio: {
    minVolumeRatio: number;
    stopLossPct: number;
    takeProfitPct: number;
    trailingPct?: number;
    executeAfter1230Only?: boolean;
  };
  startingCash: number;
  /** true یعنی آخرین tick روز معاملاتی (پس از ۱۲:۳۰ تهران) است؛ فقط در این حالت سفارش کم‌حجم رد می‌شود */
  isFinalTick: boolean;
  /** اگر ساعت تهران از ۱۲:۳۰ عبور کرده یا اجبار جلسه پایانی توسط کاربر فعال شده باشد */
  canExecuteOrders?: boolean;
  /** آیا اجرای فعلی پیش از ساعت ۱۲:۳۰ و با کلید آزمایشی اجباری انجام شده است */
  forcedBefore1230?: boolean;
  now?: Date;
}

export interface ProcessResult {
  cash: number;
  filledCount: number;
  rejectedCount: number;
  stopLossCount: number;
  takeProfitCount: number;
  deferredBefore1230Count: number;
}

// ─────────────────────────── توابع کمکی ───────────────────────────
const toAssetClass = (v: unknown): AssetClass => {
  if (v === 'etf' || v === 'gold_fx' || v === 'stock') return v;
  return 'stock';
};

const volumeRatioOf = (t: Tick) => (t.avgVolume20d > 0 ? t.dayVolume / t.avgVolume20d : 0);

function sellExecution(tick: Tick) {
  const inQueue = tick.lastPrice <= tick.thresholdMin;
  const price = inQueue
    ? tick.thresholdMin
    : Math.max(tick.thresholdMin, Math.round(tick.lastPrice * (1 - SLIPPAGE_PCT)));
  return { price, inQueue };
}

function buyExecution(tick: Tick) {
  const inQueue = tick.lastPrice >= tick.thresholdMax;
  const price = inQueue
    ? tick.thresholdMax
    : Math.min(tick.thresholdMax, Math.round(tick.lastPrice * (1 + SLIPPAGE_PCT)));
  return { price, inQueue };
}

/** سود/زیان تحقق‌نیافته (بدون کارمزد، یکسان در همه مسیرها) */
function unrealized(quantity: number, avgEntry: number, lastPrice: number) {
  const costBasis = quantity * avgEntry;
  const pnl = (lastPrice - avgEntry) * quantity;
  const pct = costBasis > 0 ? (pnl / costBasis) * 100 : 0;
  return { pnl: Math.round(pnl), pct: Number(pct.toFixed(2)) };
}

async function updateOrder(tx: Tx, id: number, values: Record<string, unknown>) {
  await tx.update(paperSchema.paperOrders).set(values).where(eq(paperSchema.paperOrders.id, id));
}

/**
 * منطق بستن پوزیشن؛ فقط یکجا نوشته شده.
 * خروجی: وجه خالص و کارمزد فروش.
 */
async function closePosition(
  tx: Tx,
  pos: typeof paperSchema.paperPositions.$inferSelect,
  execPrice: number,
  exitReason: 'TAKE_PROFIT' | 'STOP_LOSS' | 'SIGNAL_SELL',
  now: Date,
  executionNote: string | null = null
) {
  const assetClass = toAssetClass(pos.assetClass);
  const rates = COMMISSION_RATES[assetClass];

  const grossValue = pos.quantity * execPrice;
  const sellFee = Math.round(grossValue * rates.sell);
  const netProceeds = grossValue - sellFee;

  const entryGross = pos.quantity * pos.avgEntryPrice;
  // کارمزد واقعی ذخیره‌شده؛ برای رکوردهای قدیمی (۰ یا null) بازمحاسبه می‌شود
  const entryFee = pos.entryFee || Math.round(entryGross * rates.buy);
  const totalCost = entryGross + entryFee;

  const netPnl = netProceeds - totalCost;
  const netPnlPct = totalCost > 0 ? (netPnl / totalCost) * 100 : 0;

  await tx.insert(paperSchema.paperTradesHistory).values({
    userId: pos.userId,
    symbol: pos.symbol,
    assetClass,
    quantity: pos.quantity,
    entryPrice: pos.avgEntryPrice,
    exitPrice: execPrice,
    totalCommission: entryFee + sellFee,
    netPnl: Math.round(netPnl),
    netPnlPct: Number(netPnlPct.toFixed(2)),
    exitReason,
    executionNote,
    openedAt: pos.openedAt,
    closedAt: now,
  });

  await tx.delete(paperSchema.paperPositions).where(eq(paperSchema.paperPositions.id, pos.id));

  return { netProceeds, sellFee };
}

// ─────────────────────────── تابع اصلی ───────────────────────────
export async function processPaperTrading(ctx: ProcessContext): Promise<ProcessResult> {
  const { tx, userId, tickMap, portfolio, isFinalTick } = ctx;
  const now = ctx.now ?? new Date();
  const trailingPct = portfolio.trailingPct ?? DEFAULT_TRAILING_PCT;
  const canExecuteOrders = ctx.canExecuteOrders ?? true;

  const buildTagString = (tick?: Tick) => {
    const tags: string[] = [];
    if (tick?.source === 'manual') tags.push('[تیک دستی]');
    if (ctx.forcedBefore1230) tags.push('[اجرای آزمایشی پیش از ۱۲:۳۰]');
    return tags.join(' ');
  };

  let currentCash = ctx.startingCash;
  let filledCount = 0;
  let rejectedCount = 0;
  let stopLossCount = 0;
  let takeProfitCount = 0;
  let deferredBefore1230Count = 0;

  // قفل ردیفی: جلوگیری از اجرای همزمان و fill دوباره سفارش‌ها
  const positions = await tx
    .select()
    .from(paperSchema.paperPositions)
    .where(eq(paperSchema.paperPositions.userId, userId))
    .for('update');

  // یک بار می‌خوانیم، در طول پردازش به‌روز نگه می‌داریم (بدون N+1)
  const posMap = new Map<string, typeof paperSchema.paperPositions.$inferSelect>(
    positions.map((p) => [p.symbol, p])
  );

  // ── مرحله ۱: حد ضرر متحرک و حد سود ──
  for (const pos of positions) {
    const tick = tickMap.get(pos.symbol);
    if (!tick) continue;

    const volumeRatio = volumeRatioOf(tick);
    const newHigh = Math.max(pos.highestPriceSeen, tick.lastPrice);

    // ۱) حد ضرر سربه‌سر + ۲) حد ضرر متحرک واقعی از بالاترین قیمت
    //    فعال‌سازی بر اساس newHigh است، پس بعد از فعال شدن با افت قیمت غیرفعال نمی‌شود.
    let trailingStop = pos.stopLossPrice;
    if (newHigh >= pos.avgEntryPrice * (1 + BREAKEVEN_TRIGGER_PCT)) {
      const breakEven = Math.round(pos.avgEntryPrice * (1 + BREAKEVEN_LOCK_PCT));
      const trailFromHigh = Math.round(newHigh * (1 - trailingPct));
      trailingStop = Math.max(pos.stopLossPrice, breakEven, trailFromHigh);
    }

    const hitStopLoss = tick.lastPrice <= trailingStop;
    const hitTakeProfit = tick.lastPrice >= pos.takeProfitPrice;

    // خروج فقط با تایید نقدشوندگی؛ وگرنه پوزیشن باز می‌ماند و فقط به‌روز می‌شود
    if ((hitStopLoss || hitTakeProfit) && volumeRatio >= portfolio.minVolumeRatio) {
      const { price: execPrice } = sellExecution(tick);
      const exitTag = tick.source === 'manual' ? '[تیک دستی]' : null;
      const { netProceeds } = await closePosition(
        tx,
        pos,
        execPrice,
        hitTakeProfit ? 'TAKE_PROFIT' : 'STOP_LOSS',
        now,
        exitTag
      );

      currentCash += netProceeds;
      if (hitTakeProfit) takeProfitCount++;
      else stopLossCount++;
      posMap.delete(pos.symbol);
      continue;
    }

    const u = unrealized(pos.quantity, pos.avgEntryPrice, tick.lastPrice);
    const updated = {
      currentPrice: tick.lastPrice,
      highestPriceSeen: newHigh,
      stopLossPrice: trailingStop,
      unrealizedPnl: u.pnl,
      unrealizedPnlPct: u.pct,
      updatedAt: now,
    };

    await tx
      .update(paperSchema.paperPositions)
      .set(updated)
      .where(eq(paperSchema.paperPositions.id, pos.id));

    posMap.set(pos.symbol, { ...pos, ...updated });
  }

  // ── مرحله ۲: سفارش‌های در انتظار ──
  const pendingOrders = await tx
    .select()
    .from(paperSchema.paperOrders)
    .where(
      and(
        eq(paperSchema.paperOrders.userId, userId),
        eq(paperSchema.paperOrders.status, 'PENDING')
      )
    )
    .orderBy(asc(paperSchema.paperOrders.createdAt))
    .for('update');

  for (const order of pendingOrders) {
    // انقضا: سفارش بدون tick یا کم‌حجم برای همیشه PENDING نمی‌ماند
    if (now.getTime() - new Date(order.createdAt).getTime() > ORDER_TTL_MS) {
      rejectedCount++;
      await updateOrder(tx, order.id, {
        status: 'CANCELED',
        executionNote: 'سفارش به دلیل انقضای ۲۴ ساعته لغو شد',
      });
      continue;
    }

    const tick = tickMap.get(order.symbol);
    if (!tick) continue;

    const volumeRatio = volumeRatioOf(tick);
    const volumeFields = {
      observedVolume: tick.dayVolume,
      avgVolume20d: tick.avgVolume20d,
      volumeRatio: Number(volumeRatio.toFixed(3)),
    };

    // قانون ساعت ۱۲:۳۰ تهران: پیش از ساعت ۱۲:۳۰ معامله انجام نمی‌شود تا حجم واقعی پایان روز قطعی شود
    if (!canExecuteOrders) {
      deferredBefore1230Count++;
      await updateOrder(tx, order.id, {
        ...volumeFields,
        executionNote: `در انتظار عبور از ساعت ۱۲:۳۰ تهران (نسبت حجم فعلی: ${(volumeRatio * 100).toFixed(1)}٪)`,
      });
      continue;
    }

    // حجم تجمعی روز است؛ اگر پس از ۱۲:۳۰ (tick نهایی) همچنان کمتر از ۲۵٪ باشد رد می‌شود
    if (volumeRatio < portfolio.minVolumeRatio) {
      if (!isFinalTick) continue;

      rejectedCount++;
      await updateOrder(tx, order.id, {
        status: 'REJECTED_ILLIQUID',
        ...volumeFields,
        executionNote: `لغو به دلیل کم‌حجمی: ${(volumeRatio * 100).toFixed(1)}٪ میانگین (حداقل ${(
          portfolio.minVolumeRatio * 100
        ).toFixed(0)}٪ پس از ساعت ۱۲:۳۰ الزامی است)`,
      });
      continue;
    }

    const ratioLabel = `${(volumeRatio * 100).toFixed(0)}٪ میانگین حجم`;

    // ───────── خرید ─────────
    if (order.side === 'BUY') {
      const assetClass = toAssetClass(order.assetClass);
      const buyRate = COMMISSION_RATES[assetClass].buy;
      const { price: execPrice, inQueue } = buyExecution(tick);

      const maxSharesByVolume = Math.floor(tick.dayVolume * MAX_VOLUME_PARTICIPATION);
      const affordableBudget = Math.min(order.requestedAmount, currentCash);
      const rawQty = Math.floor(affordableBudget / (execPrice * (1 + buyRate)));
      const finalQty = Math.min(rawQty, maxSharesByVolume);

      if (finalQty <= 0) {
        rejectedCount++;
        await updateOrder(tx, order.id, {
          status: 'CANCELED',
          ...volumeFields,
          executionNote: 'موجودی نقد یا سقف مشارکت ۵٪ حجم برای خرید کافی نبود',
        });
        continue;
      }

      const grossCost = finalQty * execPrice;
      const fee = Math.round(grossCost * buyRate);
      currentCash -= grossCost + fee;
      filledCount++;

      const tagStr = buildTagString(tick);
      const tagSuffix = tagStr ? ` ${tagStr}` : '';

      await updateOrder(tx, order.id, {
        status: 'FILLED',
        executedPrice: execPrice,
        quantity: finalQty,
        commissionPaid: fee,
        ...volumeFields,
        executionNote: inQueue
          ? `تکمیل خرید سرخطی در صف خرید با ${ratioLabel}${tagSuffix}`
          : `تکمیل خرید با ${ratioLabel}${tagSuffix}`,
        executedAt: now,
      });

      const existing = posMap.get(order.symbol);

      if (existing) {
        // ادغام با پوزیشن موجود (میانگین وزنی قیمت ورود)
        const totalQty = existing.quantity + finalQty;
        const newAvg = Math.round(
          (existing.quantity * existing.avgEntryPrice + finalQty * execPrice) / totalQty
        );
        const oldEntryFee =
          existing.entryFee ||
          Math.round(existing.quantity * existing.avgEntryPrice * buyRate);
        const u = unrealized(totalQty, newAvg, tick.lastPrice);

        const merged = {
          quantity: totalQty,
          avgEntryPrice: newAvg,
          entryFee: oldEntryFee + fee,
          currentPrice: tick.lastPrice,
          // حد ضرر بالارفته‌ی قبلی پایین نمی‌آید
          stopLossPrice: Math.max(
            existing.stopLossPrice,
            Math.round(newAvg * (1 - portfolio.stopLossPct))
          ),
          takeProfitPrice: Math.round(newAvg * (1 + portfolio.takeProfitPct)),
          highestPriceSeen: Math.max(existing.highestPriceSeen, tick.lastPrice),
          unrealizedPnl: u.pnl,
          unrealizedPnlPct: u.pct,
          updatedAt: now,
        };

        await tx
          .update(paperSchema.paperPositions)
          .set(merged)
          .where(eq(paperSchema.paperPositions.id, existing.id));

        posMap.set(order.symbol, { ...existing, ...merged });
      } else {
        const u = unrealized(finalQty, execPrice, tick.lastPrice);

        // عمداً بدون onConflictDoNothing: اگر قید unique نقض شود، تراکنش rollback می‌شود
        // و پولی بدون سهم از حساب کم نمی‌شود.
        const [created] = await tx
          .insert(paperSchema.paperPositions)
          .values({
            userId,
            symbol: order.symbol,
            assetClass,
            quantity: finalQty,
            avgEntryPrice: execPrice,
            entryFee: fee,
            currentPrice: tick.lastPrice,
            stopLossPrice: Math.round(execPrice * (1 - portfolio.stopLossPct)),
            takeProfitPrice: Math.round(execPrice * (1 + portfolio.takeProfitPct)),
            highestPriceSeen: tick.lastPrice,
            unrealizedPnl: u.pnl,
            unrealizedPnlPct: u.pct,
            openedAt: now,
          })
          .returning();

        posMap.set(order.symbol, created);
      }
      continue;
    }

    // ───────── فروش ─────────
    if (order.side === 'SELL') {
      const pos = posMap.get(order.symbol);

      // پوزیشن وجود ندارد (مثلاً در مرحله ۱ با حد ضرر/سود بسته شده) → لغو، نه PENDING ابدی
      if (!pos) {
        rejectedCount++;
        await updateOrder(tx, order.id, {
          status: 'CANCELED',
          ...volumeFields,
          executionNote: 'پوزیشن بازی برای فروش وجود نداشت (احتمالاً با حد ضرر/سود بسته شده)',
        });
        continue;
      }

      const { price: execPrice } = sellExecution(tick);
      const tagStr = buildTagString(tick);
      const tagSuffix = tagStr ? ` ${tagStr}` : '';
      const { netProceeds, sellFee } = await closePosition(
        tx,
        pos,
        execPrice,
        'SIGNAL_SELL',
        now,
        tagStr || null
      );

      currentCash += netProceeds;
      filledCount++;
      posMap.delete(order.symbol);

      await updateOrder(tx, order.id, {
        status: 'FILLED',
        executedPrice: execPrice,
        quantity: pos.quantity,
        commissionPaid: sellFee,
        ...volumeFields,
        executionNote: `تکمیل فروش سیگنالی با ${ratioLabel}${tagSuffix}`,
        executedAt: now,
      });
    }
  }

  return {
    cash: currentCash,
    filledCount,
    rejectedCount,
    stopLossCount,
    takeProfitCount,
    deferredBefore1230Count,
  };
}

// ─────────────────────────── توابع سرویس‌دهنده ───────────────────────────

export async function ensureSqlUserForPaper(userId: string, email?: string): Promise<void> {
  const safeEmail = email || `${userId}@firebase.local`;
  await db
    .insert(paperSchema.users)
    .values({ uid: userId, email: safeEmail })
    .onConflictDoUpdate({
      target: paperSchema.users.uid,
      set: { email: safeEmail, updatedAt: new Date() },
    });
}

export async function getOrCreatePaperPortfolio(userId: string, email?: string) {
  await ensureSqlUserForPaper(userId, email);
  const existing = await db
    .select()
    .from(paperSchema.paperPortfolios)
    .where(eq(paperSchema.paperPortfolios.userId, userId))
    .limit(1);

  if (existing.length > 0) return existing[0];

  const [created] = await db
    .insert(paperSchema.paperPortfolios)
    .values({
      userId,
      initialCash: 1_000_000_000,
      cash: 1_000_000_000,
      minVolumeRatio: 0.25,
      stopLossPct: 0.05,
      takeProfitPct: 0.15,
      trailingPct: 0.05,
      autoSignalOrdersEnabled: true,
      executeAfter1230Only: true,
    })
    .returning();

  return created;
}

export async function getPaperDashboardState(userId: string, email?: string) {
  const portfolio = await getOrCreatePaperPortfolio(userId, email);
  const [positions, orders, history] = await Promise.all([
    db
      .select()
      .from(paperSchema.paperPositions)
      .where(eq(paperSchema.paperPositions.userId, userId))
      .orderBy(desc(paperSchema.paperPositions.updatedAt)),
    db
      .select()
      .from(paperSchema.paperOrders)
      .where(eq(paperSchema.paperOrders.userId, userId))
      .orderBy(desc(paperSchema.paperOrders.createdAt))
      .limit(100),
    db
      .select()
      .from(paperSchema.paperTradesHistory)
      .where(eq(paperSchema.paperTradesHistory.userId, userId))
      .orderBy(desc(paperSchema.paperTradesHistory.closedAt))
      .limit(100),
  ]);

  return {
    portfolio,
    positions,
    orders,
    history,
    tehranClock: getTehranTimeRuleStatus(),
  };
}

export async function runUserPaperTradingCycle(params: {
  userId: string;
  email?: string;
  tickMap: Map<string, Tick>;
  forcePost1230Execution?: boolean;
}): Promise<ProcessResult & { tehranClock: ReturnType<typeof getTehranTimeRuleStatus> }> {
  await ensureSqlUserForPaper(params.userId, params.email);
  const clock = getTehranTimeRuleStatus();

  const result = await db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(paperSchema.paperPortfolios)
      .where(eq(paperSchema.paperPortfolios.userId, params.userId))
      .for('update');

    let portfolio = rows[0];
    if (!portfolio) {
      const [created] = await tx
        .insert(paperSchema.paperPortfolios)
        .values({
          userId: params.userId,
          initialCash: 1_000_000_000,
          cash: 1_000_000_000,
          minVolumeRatio: 0.25,
          stopLossPct: 0.05,
          takeProfitPct: 0.15,
          trailingPct: 0.05,
          autoSignalOrdersEnabled: true,
          executeAfter1230Only: true,
        })
        .returning();
      portfolio = created;
    }

    const forcedBefore1230 =
      Boolean(params.forcePost1230Execution) &&
      portfolio.executeAfter1230Only &&
      !clock.isAfter1230;

    const canExecuteOrders =
      !portfolio.executeAfter1230Only ||
      clock.isAfter1230 ||
      Boolean(params.forcePost1230Execution);

    const isFinalTick = canExecuteOrders;

    const processRes = await processPaperTrading({
      tx,
      userId: params.userId,
      tickMap: params.tickMap,
      portfolio: {
        minVolumeRatio: portfolio.minVolumeRatio,
        stopLossPct: portfolio.stopLossPct,
        takeProfitPct: portfolio.takeProfitPct,
        trailingPct: portfolio.trailingPct,
        executeAfter1230Only: portfolio.executeAfter1230Only,
      },
      startingCash: portfolio.cash,
      isFinalTick,
      canExecuteOrders,
      forcedBefore1230,
    });

    await tx
      .update(paperSchema.paperPortfolios)
      .set({
        cash: processRes.cash,
        updatedAt: new Date(),
      })
      .where(eq(paperSchema.paperPortfolios.id, portfolio.id));

    return processRes;
  });

  return {
    ...result,
    tehranClock: clock,
  };
}

/**
 * ایجاد خودکار سفارش‌های سبد آزمایشی از روی نمادهای دیده‌بان گزارش مستند جمینای
 */
export async function queueAutoSignalOrdersFromReport(
  userId: string,
  email: string | undefined,
  report: DailyReport
): Promise<{ createdCount: number }> {
  const portfolio = await getOrCreatePaperPortfolio(userId, email);
  if (!portfolio.autoSignalOrdersEnabled) {
    return { createdCount: 0 };
  }

  const hotTickers = Array.isArray(report.hotTickers) ? report.hotTickers : [];
  const leadingIndustryTickers = Array.isArray(report.leadingIndustry?.keyTickers)
    ? report.leadingIndustry.keyTickers
    : [];

  if (hotTickers.length === 0 && leadingIndustryTickers.length === 0) {
    return { createdCount: 0 };
  }

  const [existingOrders, openPositions] = await Promise.all([
    db
      .select()
      .from(paperSchema.paperOrders)
      .where(eq(paperSchema.paperOrders.userId, userId))
      .orderBy(desc(paperSchema.paperOrders.createdAt))
      .limit(100),
    db
      .select()
      .from(paperSchema.paperPositions)
      .where(eq(paperSchema.paperPositions.userId, userId)),
  ]);

  let createdCount = 0;
  let buyCreatedCount = 0;
  // Allocate up to 15% of available cash per automated bullish signal
  const perTradeBudget = Math.max(10_000_000, Math.round(portfolio.cash * 0.15));
  const isNonTradableMacro = (sym: string) =>
    /شاخص\s*کل|هم.?وزن|نرخ\s*دلار|بازار\s*سهام|بورس\s*تهران/i.test(sym);

  const normalizeCleanSym = (raw: unknown) =>
    String(raw || '')
      .replace(/^#/, '')
      .replace(/ي/g, 'ی')
      .replace(/ك/g, 'ک')
      .trim();

  const canQueueSymbol = (cleanSymbol: string) => {
    if (!cleanSymbol || cleanSymbol.length < 2) return false;
    if (isNonTradableMacro(cleanSymbol)) return false;
    if (existingOrders.some((o) => o.sourceReportId === report.id && o.symbol === cleanSymbol)) {
      return false;
    }
    if (existingOrders.some((o) => o.status === 'PENDING' && o.symbol === cleanSymbol)) {
      return false;
    }
    return true;
  };

  const hotSentimentBySym = new Map<string, string>();
  for (const tickerItem of hotTickers.slice(0, 6)) {
    const cleanSymbol = normalizeCleanSym(tickerItem.ticker);
    const sentiment = String(tickerItem.sentiment || '').toUpperCase();
    if (cleanSymbol) hotSentimentBySym.set(cleanSymbol, sentiment);

    if (!canQueueSymbol(cleanSymbol)) continue;

    const assetClass = inferAssetClassFromSymbol(cleanSymbol);
    const hasOpenPosition = openPositions.some((p) => p.symbol === cleanSymbol);
    const isBullish = sentiment === 'BULLISH' || sentiment === 'STRONG_BULLISH';
    const isBearish = sentiment === 'BEARISH' || sentiment === 'STRONG_BEARISH';

    if (isBullish && (tickerItem.mentionsCount ?? 1) >= 1) {
      await db.insert(paperSchema.paperOrders).values({
        userId,
        symbol: cleanSymbol,
        assetClass,
        side: 'BUY',
        status: 'PENDING',
        source: 'auto_signal',
        sourceReportId: report.id,
        requestedAmount: perTradeBudget,
        executionNote: `سفارش خودکار از سیگنال صعودی گزارش ${report.date} (${tickerItem.independentSourcesCount || 1} منبع) — در انتظار تایید حجم ۲۵٪ پس از ۱۲:۳۰`,
      });
      createdCount++;
      buyCreatedCount++;
    } else if (isBearish && hasOpenPosition) {
      await db.insert(paperSchema.paperOrders).values({
        userId,
        symbol: cleanSymbol,
        assetClass,
        side: 'SELL',
        status: 'PENDING',
        source: 'auto_signal',
        sourceReportId: report.id,
        requestedAmount: 0,
        executionNote: `فروش سیگنالی خودکار از گزارش ${report.date} — در انتظار تایید حجم ۲۵٪ پس از ۱۲:۳۰`,
      });
      createdCount++;
    }
  }

  // Fallback grounded on leadingIndustry.keyTickers when leadingIndustry & bourseSentiment are bullish
  const industrySentiment = String(report.leadingIndustry?.sentiment || '').toUpperCase();
  const isIndustryBullish =
    (industrySentiment === 'BULLISH' || industrySentiment === 'STRONG_BULLISH') &&
    Number(report.bourseSentiment?.score ?? 0) > 0;

  if (buyCreatedCount === 0 && isIndustryBullish && leadingIndustryTickers.length > 0) {
    for (const rawSym of leadingIndustryTickers.slice(0, 4)) {
      const cleanSymbol = normalizeCleanSym(rawSym);
      const hotSent = hotSentimentBySym.get(cleanSymbol);
      if (hotSent && hotSent !== 'BULLISH' && hotSent !== 'STRONG_BULLISH') continue;
      if (!canQueueSymbol(cleanSymbol)) continue;

      const assetClass = inferAssetClassFromSymbol(cleanSymbol);
      await db.insert(paperSchema.paperOrders).values({
        userId,
        symbol: cleanSymbol,
        assetClass,
        side: 'BUY',
        status: 'PENDING',
        source: 'auto_signal',
        sourceReportId: report.id,
        requestedAmount: perTradeBudget,
        executionNote: `سفارش خودکار از نماد لیدر صنعت صعودی (${report.leadingIndustry?.name || 'بورس'}) گزارش ${report.date} — در انتظار تایید حجم ۲۵٪ پس از ۱۲:۳۰`,
      });
      createdCount++;
      buyCreatedCount++;
      if (buyCreatedCount >= 4) break;
    }
  }

  return { createdCount };
}
