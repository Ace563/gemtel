import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Briefcase,
  CheckCircle2,
  Clock,
  Plus,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import type {
  PaperAssetClass,
  PaperDashboardState,
  PaperMarketTick,
  PaperOrder,
  PaperOrderSide,
  PaperTradeHistoryItem,
} from '../types';

interface PaperTradingTabProps {
  authFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onToast: (msg: string) => void;
}

type PaperSubTab = 'positions' | 'orders' | 'history';

function formatRial(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return `${Math.round(val).toLocaleString('fa-IR')} ریال`;
}

function formatNum(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return Math.round(val).toLocaleString('fa-IR');
}

function formatSignedPct(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const sign = val > 0 ? '+' : '';
  return `${sign}${val.toFixed(2)}٪`;
}

function assetClassLabel(ac: PaperAssetClass | string): string {
  if (ac === 'etf') return 'صندوق ETF';
  if (ac === 'gold_fx') return 'طلا / ارز';
  return 'سهام';
}

function orderStatusMeta(status: PaperOrder['status']): { text: string; cls: string } {
  switch (status) {
    case 'FILLED':
      return { text: 'انجام‌شده', cls: 'text-emerald-400' };
    case 'REJECTED_ILLIQUID':
      return { text: 'رد به‌دلیل کم‌حجمی', cls: 'text-rose-400' };
    case 'CANCELED':
      return { text: 'لغوشده', cls: 'text-slate-400' };
    default:
      return { text: 'در انتظار اجرا', cls: 'text-amber-300' };
  }
}

function exitReasonLabel(reason: PaperTradeHistoryItem['exitReason']): { text: string; cls: string } {
  if (reason === 'TAKE_PROFIT') return { text: 'حد سود', cls: 'text-emerald-400' };
  if (reason === 'STOP_LOSS') return { text: 'حد ضرر متحرک', cls: 'text-rose-400' };
  return { text: 'فروش سیگنالی', cls: 'text-blue-400' };
}

function renderExecutionNote(note?: string | null) {
  if (!note) return <span className="text-slate-600">—</span>;
  const hasManualTick = note.includes('[تیک دستی]');
  const hasForce1230 = note.includes('[اجرای آزمایشی پیش از ۱۲:۳۰]');
  const cleanText = note
    .replaceAll('[تیک دستی]', '')
    .replaceAll('[اجرای آزمایشی پیش از ۱۲:۳۰]', '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return (
    <div className="space-y-1">
      {(hasManualTick || hasForce1230) && (
        <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold">
          {hasManualTick && (
            <span className="text-blue-400 border border-blue-800/70 bg-blue-950/30 px-1.5 py-0.5 rounded">
              [تیک دستی]
            </span>
          )}
          {hasForce1230 && (
            <span className="text-amber-300 border border-amber-800/70 bg-amber-950/30 px-1.5 py-0.5 rounded">
              [اجرای آزمایشی پیش از ۱۲:۳۰]
            </span>
          )}
        </div>
      )}
      {cleanText && <div className="text-slate-300 leading-relaxed">{cleanText}</div>}
    </div>
  );
}

export const PaperTradingTab: React.FC<PaperTradingTabProps> = ({ authFetch, onToast }) => {
  const [state, setState] = useState<PaperDashboardState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [subTab, setSubTab] = useState<PaperSubTab>('positions');

  // Tick feed + execution controls
  const [ticksBySymbol, setTicksBySymbol] = useState<Record<string, PaperMarketTick>>({});
  const [tickErrors, setTickErrors] = useState<Record<string, string>>({});
  const [fetchingTicks, setFetchingTicks] = useState(false);
  const [processingEngine, setProcessingEngine] = useState(false);
  const [queuingFromReport, setQueuingFromReport] = useState(false);
  const [showManualTickEditor, setShowManualTickEditor] = useState(false);
  const [forcePost1230, setForcePost1230] = useState(false);

  // Manual order form state
  const [showOrderModal, setShowOrderModal] = useState(false);
  const [orderSymbol, setOrderSymbol] = useState('');
  const [orderSide, setOrderSide] = useState<PaperOrderSide>('BUY');
  const [orderAssetClass, setOrderAssetClass] = useState<PaperAssetClass>('stock');
  const [orderAmount, setOrderAmount] = useState('100000000');
  const [submittingOrder, setSubmittingOrder] = useState(false);

  // Settings panel state
  const [showSettings, setShowSettings] = useState(false);
  const [minVolumePctInput, setMinVolumePctInput] = useState('25');
  const [stopLossPctInput, setStopLossPctInput] = useState('5');
  const [takeProfitPctInput, setTakeProfitPctInput] = useState('15');
  const [trailingPctInput, setTrailingPctInput] = useState('5');
  const [autoSignalEnabled, setAutoSignalEnabled] = useState(true);
  const [after1230Only, setAfter1230Only] = useState(true);
  const [resetInitialCashInput, setResetInitialCashInput] = useState('1000000000');
  const [savingSettings, setSavingSettings] = useState(false);

  const syncSettingsInputs = useCallback((d: PaperDashboardState) => {
    setMinVolumePctInput(String(Math.round(d.portfolio.minVolumeRatio * 100)));
    setStopLossPctInput(String(Number((d.portfolio.stopLossPct * 100).toFixed(1))));
    setTakeProfitPctInput(String(Number((d.portfolio.takeProfitPct * 100).toFixed(1))));
    setTrailingPctInput(String(Number((d.portfolio.trailingPct * 100).toFixed(1))));
    setAutoSignalEnabled(d.portfolio.autoSignalOrdersEnabled);
    setAfter1230Only(d.portfolio.executeAfter1230Only);
    setResetInitialCashInput(String(Math.round(d.portfolio.initialCash)));
  }, []);

  const fetchState = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await authFetch('/api/paper/state');
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error || 'امکان دریافت وضعیت سبد آزمایشی وجود ندارد.');
        return;
      }
      const next: PaperDashboardState = {
        portfolio: data.portfolio,
        positions: data.positions || [],
        orders: data.orders || [],
        history: data.history || [],
        tehranClock: data.tehranClock,
      };
      setState(next);
      syncSettingsInputs(next);
    } catch {
      setError('خطا در برقراری ارتباط با سرویس سبد آزمایشی.');
    } finally {
      setLoading(false);
    }
  }, [authFetch, syncSettingsInputs]);

  useEffect(() => {
    fetchState();
  }, [fetchState]);

  const activeSymbols = useMemo(() => {
    if (!state) return [];
    return [
      ...new Set([
        ...state.positions.map((p) => p.symbol),
        ...state.orders.filter((o) => o.status === 'PENDING').map((o) => o.symbol),
      ]),
    ];
  }, [state]);

  const metrics = useMemo(() => {
    if (!state) {
      return {
        positionsValue: 0,
        totalEquity: 0,
        totalReturnPct: 0,
        unrealizedPnl: 0,
        realizedPnl: 0,
        totalCommissions: 0,
        winRate: 0,
      };
    }
    const positionsValue = state.positions.reduce(
      (sum, p) => sum + p.quantity * p.currentPrice,
      0
    );
    const totalEquity = state.portfolio.cash + positionsValue;
    const totalReturnPct =
      state.portfolio.initialCash > 0
        ? ((totalEquity - state.portfolio.initialCash) / state.portfolio.initialCash) * 100
        : 0;
    const unrealizedPnl = state.positions.reduce((sum, p) => sum + p.unrealizedPnl, 0);
    const realizedPnl = state.history.reduce((sum, h) => sum + h.netPnl, 0);
    const totalCommissions = state.history.reduce((sum, h) => sum + h.totalCommission, 0);
    const wins = state.history.filter((h) => h.netPnl > 0).length;
    const winRate = state.history.length > 0 ? (wins / state.history.length) * 100 : 0;

    return {
      positionsValue,
      totalEquity,
      totalReturnPct,
      unrealizedPnl,
      realizedPnl,
      totalCommissions,
      winRate,
    };
  }, [state]);

  const handleFetchLiveTicks = async () => {
    if (activeSymbols.length === 0) {
      onToast('نمادی در پوزیشن‌های باز یا صف سفارش‌های در انتظار وجود ندارد.');
      return;
    }
    try {
      setFetchingTicks(true);
      const res = await authFetch('/api/paper/ticks/fetch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbols: activeSymbols }),
      });
      const data = await res.json();
      if (!res.ok) {
        onToast(data?.error || 'خطا در واکشی قیمت زنده بورس');
        return;
      }
      setTicksBySymbol((prev) => ({ ...prev, ...(data.ticks || {}) }));
      setTickErrors(data.errors || {});
      setShowManualTickEditor(true);

      const okCount = Object.keys(data.ticks || {}).length;
      const errCount = Object.keys(data.errors || {}).length;
      if (errCount > 0 && okCount === 0) {
        onToast('دسترسی مستقیم به TSETMC برقرار نشد؛ می‌توانید تیک نماد را دستی وارد کنید.');
      } else {
        onToast(`تیک زنده ${okCount} نماد دریافت شد${errCount > 0 ? ` (${errCount} خطا)` : ''}.`);
      }
    } catch {
      onToast('خطا در دریافت قیمت زنده نمادها');
    } finally {
      setFetchingTicks(false);
    }
  };

  const handleProcessCycle = async () => {
    if (activeSymbols.length === 0) {
      onToast('پوزیشن باز یا سفارش در انتظاری برای پردازش وجود ندارد.');
      return;
    }
    try {
      setProcessingEngine(true);
      const res = await authFetch('/api/paper/process', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ticks: ticksBySymbol,
          fetchLive: true,
          forcePost1230Execution: forcePost1230,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data?.tickErrors) setTickErrors(data.tickErrors);
        setShowManualTickEditor(true);
        onToast(data?.error || 'خطا در پردازش موتور معاملاتی');
        return;
      }
      setState({
        portfolio: data.portfolio,
        positions: data.positions || [],
        orders: data.orders || [],
        history: data.history || [],
        tehranClock: data.tehranClock,
      });
      if (data.tickErrors) setTickErrors(data.tickErrors);
      onToast(data.message || 'چرخه پردازش معاملات مجازی اجرا شد.');
    } catch {
      onToast('خطا در ارتباط با سرور هنگام اجرای موتور معاملاتی');
    } finally {
      setProcessingEngine(false);
    }
  };

  const handleQueueFromLatestReport = async () => {
    try {
      setQueuingFromReport(true);
      const res = await authFetch('/api/paper/orders/from-latest-report', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        onToast(data?.error || 'خطا در استخراج سیگنال‌های گزارش');
        return;
      }
      setState({
        portfolio: data.portfolio,
        positions: data.positions || [],
        orders: data.orders || [],
        history: data.history || [],
        tehranClock: data.tehranClock,
      });
      onToast(data.message || 'سفارش‌ها از آخرین گزارش بررسی شدند.');
    } catch {
      onToast('خطا در ایجاد سفارش از آخرین گزارش');
    } finally {
      setQueuingFromReport(false);
    }
  };

  const handleSubmitManualOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!orderSymbol.trim()) return;
    try {
      setSubmittingOrder(true);
      const res = await authFetch('/api/paper/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: orderSymbol.trim(),
          side: orderSide,
          assetClass: orderAssetClass,
          requestedAmount: orderSide === 'BUY' ? Number(orderAmount) : 0,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        onToast(data?.error || 'ثبت سفارش ناموفق بود');
        return;
      }
      setState({
        portfolio: data.portfolio,
        positions: data.positions || [],
        orders: data.orders || [],
        history: data.history || [],
        tehranClock: data.tehranClock,
      });
      setShowOrderModal(false);
      setOrderSymbol('');
      setSubTab('orders');
      onToast(data.message || 'سفارش ثبت شد.');
    } catch {
      onToast('خطا در ارسال سفارش دستی');
    } finally {
      setSubmittingOrder(false);
    }
  };

  const handleQuickSellPosition = async (symbol: string, assetClass: PaperAssetClass) => {
    try {
      const res = await authFetch('/api/paper/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol,
          side: 'SELL',
          assetClass,
          requestedAmount: 0,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        onToast(data?.error || 'خطا در ثبت سفارش فروش');
        return;
      }
      setState({
        portfolio: data.portfolio,
        positions: data.positions || [],
        orders: data.orders || [],
        history: data.history || [],
        tehranClock: data.tehranClock,
      });
      setSubTab('orders');
      onToast(data.message || `سفارش فروش «${symbol}» ثبت شد.`);
    } catch {
      onToast('خطا در ثبت سفارش فروش');
    }
  };

  const handleCancelOrder = async (id: number) => {
    try {
      const res = await authFetch(`/api/paper/orders/${id}/cancel`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        onToast(data?.error || 'امکان لغو سفارش وجود ندارد');
        return;
      }
      setState({
        portfolio: data.portfolio,
        positions: data.positions || [],
        orders: data.orders || [],
        history: data.history || [],
        tehranClock: data.tehranClock,
      });
      onToast(data.message || 'سفارش لغو شد.');
    } catch {
      onToast('خطا در لغو سفارش');
    }
  };

  const handleSaveSettings = async (resetPortfolio: boolean) => {
    try {
      setSavingSettings(true);
      const res = await authFetch('/api/paper/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          minVolumeRatio: Number(minVolumePctInput) / 100,
          stopLossPct: Number(stopLossPctInput) / 100,
          takeProfitPct: Number(takeProfitPctInput) / 100,
          trailingPct: Number(trailingPctInput) / 100,
          autoSignalOrdersEnabled: autoSignalEnabled,
          executeAfter1230Only: after1230Only,
          initialCash: Number(resetInitialCashInput),
          resetPortfolio,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        onToast(data?.error || 'خطا در ذخیره تنظیمات');
        return;
      }
      const next: PaperDashboardState = {
        portfolio: data.portfolio,
        positions: data.positions || [],
        orders: data.orders || [],
        history: data.history || [],
        tehranClock: data.tehranClock,
      };
      setState(next);
      syncSettingsInputs(next);
      if (resetPortfolio) {
        setTicksBySymbol({});
        setTickErrors({});
      }
      onToast(data.message || 'تنظیمات سبد آزمایشی ذخیره شد.');
    } catch {
      onToast('خطا در ذخیره تنظیمات');
    } finally {
      setSavingSettings(false);
    }
  };

  const updateManualTickField = (
    symbol: string,
    field: keyof PaperMarketTick,
    value: string
  ) => {
    const num = Number(value);
    setTicksBySymbol((prev) => {
      const existing = prev[symbol] || {
        symbol,
        lastPrice: 0,
        dayVolume: 0,
        avgVolume20d: 0,
        thresholdMin: 0,
        thresholdMax: 0,
        source: 'manual' as const,
      };
      const nextPrice = field === 'lastPrice' && Number.isFinite(num) ? num : existing.lastPrice;
      const autoMin =
        field === 'lastPrice' && existing.thresholdMin === 0 && nextPrice > 0
          ? Math.round(nextPrice * 0.95)
          : existing.thresholdMin;
      const autoMax =
        field === 'lastPrice' && existing.thresholdMax === 0 && nextPrice > 0
          ? Math.round(nextPrice * 1.05)
          : existing.thresholdMax;

      return {
        ...prev,
        [symbol]: {
          ...existing,
          [field]: Number.isFinite(num) ? num : 0,
          thresholdMin: field === 'thresholdMin' ? (Number.isFinite(num) ? num : 0) : autoMin,
          thresholdMax: field === 'thresholdMax' ? (Number.isFinite(num) ? num : 0) : autoMax,
          source: 'manual',
        },
      };
    });
  };

  if (loading && !state) {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-24 bg-[#111827] border border-slate-800 rounded-xl animate-pulse" />
          ))}
        </div>
        <div className="h-64 bg-[#111827] border border-slate-800 rounded-xl animate-pulse" />
      </div>
    );
  }

  if (error && !state) {
    return (
      <section className="bg-[#111827] border border-rose-800 rounded-xl p-6 space-y-3 text-xs">
        <div className="flex items-center gap-2 text-rose-300 font-bold text-sm">
          <AlertTriangle className="w-4 h-4 text-rose-400" />
          <span>خطا در بارگذاری سبد آزمایشی</span>
        </div>
        <p className="text-slate-300">{error}</p>
        <button
          type="button"
          onClick={fetchState}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>تلاش مجدد</span>
        </button>
      </section>
    );
  }

  if (!state) return null;

  const { portfolio, positions, orders, history, tehranClock } = state;
  const pendingCount = orders.filter((o) => o.status === 'PENDING').length;

  return (
    <div className="space-y-6">
      {/* Header & Rule Status Bar */}
      <section className="bg-[#111827] border border-slate-800 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <Briefcase className="w-4 h-4 text-blue-400 shrink-0" />
            <h2 className="text-base font-bold text-white">
              سبد آزمایشی معاملات مجازی (Paper Trading)
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
            <span className="inline-flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-slate-400" />
              <span>ساعت تهران: </span>
              <span className="font-mono tabular-nums text-slate-200">
                {tehranClock.tehranTimeLabel}
              </span>
            </span>
            <span aria-hidden="true">·</span>
            <span className={tehranClock.isAfter1230 ? 'text-emerald-400' : 'text-amber-300'}>
              {tehranClock.isAfter1230
                ? 'پس از ۱۲:۳۰ (مجاز به اجرای نهایی)'
                : 'پیش از ۱۲:۳۰ (صف در انتظار حجم پایان جلسه)'}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              شرط کف حجم: {(portfolio.minVolumeRatio * 100).toFixed(0)}٪ میانگین ۲۰ روزه
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              سربه‌سر در +۵٪ · حد ضرر متحرک {(portfolio.trailingPct * 100).toFixed(0)}٪
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => setShowOrderModal(true)}
            className="inline-flex items-center gap-1.5 bg-blue-600 hover:bg-blue-500 text-white px-4 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>سفارش دستی</span>
          </button>

          <button
            type="button"
            onClick={handleQueueFromLatestReport}
            disabled={queuingFromReport}
            className="inline-flex items-center gap-1.5 border border-slate-700 bg-[#0B111E] hover:bg-slate-800 disabled:opacity-50 text-slate-200 px-3 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0"
          >
            <Sparkles className={`w-3.5 h-3.5 text-amber-400 ${queuingFromReport ? 'animate-spin' : ''}`} />
            <span>{queuingFromReport ? 'در حال ثبت...' : 'سفارش از آخرین گزارش'}</span>
          </button>

          <button
            type="button"
            onClick={handleFetchLiveTicks}
            disabled={fetchingTicks}
            className="inline-flex items-center gap-1.5 border border-slate-700 bg-[#0B111E] hover:bg-slate-800 disabled:opacity-50 text-slate-200 px-3 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-blue-400 ${fetchingTicks ? 'animate-spin' : ''}`} />
            <span>{fetchingTicks ? 'دریافت TSETMC...' : 'دریافت تیک زنده'}</span>
          </button>

          <button
            type="button"
            onClick={handleProcessCycle}
            disabled={processingEngine}
            className="inline-flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
          >
            <Activity className={`w-3.5 h-3.5 ${processingEngine ? 'animate-spin' : ''}`} />
            <span>{processingEngine ? 'در حال اجرا...' : 'اجرای موتور معاملاتی'}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowSettings((s) => !s)}
            className="p-2 rounded-lg border border-slate-700 bg-[#0B111E] hover:bg-slate-800 text-slate-300 transition-colors shrink-0"
            title="تنظیمات ریسک و سرمایه"
            aria-label="تنظیمات ریسک و سرمایه"
          >
            <SlidersHorizontal className="w-4 h-4" />
          </button>
        </div>
      </section>

      {/* 4-Column KPI Strip */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-[#111827] border border-slate-800 rounded-xl p-4 space-y-1.5">
          <div className="text-xs text-slate-400">ارزش کل سبد آزمایشی</div>
          <div className="text-base font-bold text-white font-mono tabular-nums">
            {formatRial(metrics.totalEquity)}
          </div>
          <div
            className={`text-xs font-mono tabular-nums inline-flex items-center gap-1 ${
              metrics.totalReturnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}
          >
            {metrics.totalReturnPct >= 0 ? (
              <TrendingUp className="w-3.5 h-3.5" />
            ) : (
              <TrendingDown className="w-3.5 h-3.5" />
            )}
            <span>بازده کل: {formatSignedPct(metrics.totalReturnPct)}</span>
          </div>
        </div>

        <div className="bg-[#111827] border border-slate-800 rounded-xl p-4 space-y-1.5">
          <div className="text-xs text-slate-400">موجودی نقد آزاد</div>
          <div className="text-base font-bold text-white font-mono tabular-nums">
            {formatRial(portfolio.cash)}
          </div>
          <div className="text-xs text-slate-400 font-mono tabular-nums">
            سرمایه پایه: {formatRial(portfolio.initialCash)}
          </div>
        </div>

        <div className="bg-[#111827] border border-slate-800 rounded-xl p-4 space-y-1.5">
          <div className="text-xs text-slate-400">سود و زیان باز ({positions.length} پوزیشن)</div>
          <div
            className={`text-base font-bold font-mono tabular-nums ${
              metrics.unrealizedPnl > 0
                ? 'text-emerald-400'
                : metrics.unrealizedPnl < 0
                  ? 'text-rose-400'
                  : 'text-white'
            }`}
          >
            {formatRial(metrics.unrealizedPnl)}
          </div>
          <div className="text-xs text-slate-400 font-mono tabular-nums">
            ارزش سهام باز: {formatRial(metrics.positionsValue)}
          </div>
        </div>

        <div className="bg-[#111827] border border-slate-800 rounded-xl p-4 space-y-1.5">
          <div className="text-xs text-slate-400">سود/زیان خالص بسته‌شده ({history.length} معامله)</div>
          <div
            className={`text-base font-bold font-mono tabular-nums ${
              metrics.realizedPnl > 0
                ? 'text-emerald-400'
                : metrics.realizedPnl < 0
                  ? 'text-rose-400'
                  : 'text-white'
            }`}
          >
            {formatRial(metrics.realizedPnl)}
          </div>
          <div className="text-xs text-slate-400 font-mono tabular-nums">
            نرخ برد: {metrics.winRate.toFixed(0)}٪ · کارمزد کل: {formatRial(metrics.totalCommissions)}
          </div>
        </div>
      </section>

      {/* Collapsible Risk & Portfolio Settings */}
      {showSettings && (
        <section className="bg-[#111827] border border-slate-800 rounded-xl p-5 space-y-4 text-xs">
          <div className="flex items-center justify-between border-b border-slate-800 pb-3">
            <h3 className="text-sm font-bold text-white">تنظیمات مدیریت ریسک، قانون ۱۲:۳۰ و سرمایه</h3>
            <button
              type="button"
              onClick={() => setShowSettings(false)}
              className="text-slate-400 hover:text-white"
              aria-label="بستن تنظیمات"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
            <label className="space-y-1.5 block">
              <span className="text-slate-400 block">حداقل نسبت حجم ۲۰ روزه (٪)</span>
              <input
                type="number"
                min={5}
                max={200}
                value={minVolumePctInput}
                onChange={(e) => setMinVolumePctInput(e.target.value)}
                dir="ltr"
                className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-3 py-2 text-slate-100 font-mono tabular-nums focus:outline-none focus:border-blue-500"
              />
            </label>

            <label className="space-y-1.5 block">
              <span className="text-slate-400 block">حد ضرر اولیه (٪)</span>
              <input
                type="number"
                step="0.5"
                min={1}
                max={30}
                value={stopLossPctInput}
                onChange={(e) => setStopLossPctInput(e.target.value)}
                dir="ltr"
                className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-3 py-2 text-slate-100 font-mono tabular-nums focus:outline-none focus:border-blue-500"
              />
            </label>

            <label className="space-y-1.5 block">
              <span className="text-slate-400 block">حد سود هدف (٪)</span>
              <input
                type="number"
                step="0.5"
                min={2}
                max={100}
                value={takeProfitPctInput}
                onChange={(e) => setTakeProfitPctInput(e.target.value)}
                dir="ltr"
                className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-3 py-2 text-slate-100 font-mono tabular-nums focus:outline-none focus:border-blue-500"
              />
            </label>

            <label className="space-y-1.5 block">
              <span className="text-slate-400 block">فاصله حد ضرر متحرک (٪)</span>
              <input
                type="number"
                step="0.5"
                min={1}
                max={30}
                value={trailingPctInput}
                onChange={(e) => setTrailingPctInput(e.target.value)}
                dir="ltr"
                className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-3 py-2 text-slate-100 font-mono tabular-nums focus:outline-none focus:border-blue-500"
              />
            </label>

            <label className="space-y-1.5 block">
              <span className="text-slate-400 block">سرمایه پایه برای بازنشانی (ریال)</span>
              <input
                type="number"
                min={10000000}
                step={10000000}
                value={resetInitialCashInput}
                onChange={(e) => setResetInitialCashInput(e.target.value)}
                dir="ltr"
                className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-3 py-2 text-slate-100 font-mono tabular-nums focus:outline-none focus:border-blue-500"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-800 pt-4">
            <div className="flex flex-wrap items-center gap-6">
              <label className="inline-flex items-center gap-2 text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoSignalEnabled}
                  onChange={(e) => setAutoSignalEnabled(e.target.checked)}
                  className="rounded border-slate-700 bg-[#0B111E]"
                />
                <span>ثبت خودکار سفارش از سیگنال‌های گزارش جمینای</span>
              </label>

              <label className="inline-flex items-center gap-2 text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={after1230Only}
                  onChange={(e) => setAfter1230Only(e.target.checked)}
                  className="rounded border-slate-700 bg-[#0B111E]"
                />
                <span>اجرای سفارش‌ها دقیقاً پس از ساعت ۱۲:۳۰ تهران</span>
              </label>
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => handleSaveSettings(true)}
                disabled={savingSettings}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-rose-800 text-rose-300 hover:bg-rose-950/40 disabled:opacity-50 transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>بازنشانی کامل سبد</span>
              </button>

              <button
                type="button"
                onClick={() => handleSaveSettings(false)}
                disabled={savingSettings}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold disabled:opacity-50 transition-colors"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{savingSettings ? 'در حال ذخیره...' : 'ذخیره تنظیمات'}</span>
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Live / Manual Tick Inspection & Override Panel */}
      {(showManualTickEditor || Object.keys(ticksBySymbol).length > 0 || Object.keys(tickErrors).length > 0) &&
        activeSymbols.length > 0 && (
          <section className="bg-[#111827] border border-slate-800 rounded-xl p-5 space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
              <div className="space-y-0.5">
                <h3 className="text-sm font-bold text-white">تیک‌های قیمتی و حجم نمادهای فعال</h3>
                <p className="text-slate-400">
                  در صورت اختلال موقت در TSETMC یا برای دارایی‌های غیربورسی، می‌توانید قیمت پایانی و حجم روز را اینجا تکمیل کنید.
                </p>
              </div>

              <div className="flex items-center gap-4">
                {!tehranClock.isAfter1230 && portfolio.executeAfter1230Only && (
                  <label className="inline-flex items-center gap-2 text-amber-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={forcePost1230}
                      onChange={(e) => setForcePost1230(e.target.checked)}
                      className="rounded border-slate-700 bg-[#0B111E]"
                    />
                    <span>شبیه‌سازی تیک پایانی پس از ۱۲:۳۰</span>
                  </label>
                )}
                <button
                  type="button"
                  onClick={() => setShowManualTickEditor(false)}
                  className="text-slate-400 hover:text-white"
                >
                  بستن پنل تیک
                </button>
              </div>
            </div>

            <div className="divide-y divide-slate-800">
              {activeSymbols.map((sym) => {
                const tick = ticksBySymbol[sym];
                const err = tickErrors[sym];
                const ratio =
                  tick && tick.avgVolume20d > 0 ? (tick.dayVolume / tick.avgVolume20d) * 100 : null;
                const meetsMin = ratio !== null && ratio >= portfolio.minVolumeRatio * 100;

                return (
                  <div key={sym} className="py-3 first:pt-1 last:pb-1 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-white text-sm">#{sym}</span>
                        {tick?.source === 'tsetmc_live' && (
                          <span className="text-emerald-400">فید زنده TSETMC</span>
                        )}
                        {tick?.source === 'manual' && (
                          <span className="text-blue-400">ورودی دستی</span>
                        )}
                        {ratio !== null && (
                          <>
                            <span aria-hidden="true" className="text-slate-600">·</span>
                            <span className={`font-mono tabular-nums ${meetsMin ? 'text-emerald-400' : 'text-rose-400'}`}>
                              حجم: {ratio.toFixed(1)}٪ میانگین ۲۰ روزه
                            </span>
                          </>
                        )}
                      </div>
                      {err && <span className="text-rose-400">{err}</span>}
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                      <label className="space-y-1">
                        <span className="text-slate-400 block">قیمت پایانی/آخرین (ریال)</span>
                        <input
                          type="number"
                          value={tick?.lastPrice || ''}
                          onChange={(e) => updateManualTickField(sym, 'lastPrice', e.target.value)}
                          dir="ltr"
                          placeholder="مثلاً 5400"
                          className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-2.5 py-1.5 text-slate-100 font-mono tabular-nums focus:outline-none focus:border-blue-500"
                        />
                      </label>

                      <label className="space-y-1">
                        <span className="text-slate-400 block">حجم امروز</span>
                        <input
                          type="number"
                          value={tick?.dayVolume ?? ''}
                          onChange={(e) => updateManualTickField(sym, 'dayVolume', e.target.value)}
                          dir="ltr"
                          placeholder="مثلاً 45000000"
                          className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-2.5 py-1.5 text-slate-100 font-mono tabular-nums focus:outline-none focus:border-blue-500"
                        />
                      </label>

                      <label className="space-y-1">
                        <span className="text-slate-400 block">میانگین حجم ۲۰ روزه</span>
                        <input
                          type="number"
                          value={tick?.avgVolume20d ?? ''}
                          onChange={(e) => updateManualTickField(sym, 'avgVolume20d', e.target.value)}
                          dir="ltr"
                          placeholder="مثلاً 100000000"
                          className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-2.5 py-1.5 text-slate-100 font-mono tabular-nums focus:outline-none focus:border-blue-500"
                        />
                      </label>

                      <label className="space-y-1">
                        <span className="text-slate-400 block">کف مجاز (صف فروش)</span>
                        <input
                          type="number"
                          value={tick?.thresholdMin || ''}
                          onChange={(e) => updateManualTickField(sym, 'thresholdMin', e.target.value)}
                          dir="ltr"
                          className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-2.5 py-1.5 text-slate-100 font-mono tabular-nums focus:outline-none focus:border-blue-500"
                        />
                      </label>

                      <label className="space-y-1">
                        <span className="text-slate-400 block">سقف مجاز (صف خرید)</span>
                        <input
                          type="number"
                          value={tick?.thresholdMax || ''}
                          onChange={(e) => updateManualTickField(sym, 'thresholdMax', e.target.value)}
                          dir="ltr"
                          className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-2.5 py-1.5 text-slate-100 font-mono tabular-nums focus:outline-none focus:border-blue-500"
                        />
                      </label>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

      {/* Main Ledger Section: Positions / Orders / History */}
      <section className="bg-[#111827] border border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setSubTab('positions')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                subTab === 'positions'
                  ? 'bg-blue-600 text-white'
                  : 'bg-[#0B111E] text-slate-400 hover:text-slate-100 border border-slate-800'
              }`}
            >
              پوزیشن‌های باز ({positions.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('orders')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                subTab === 'orders'
                  ? 'bg-blue-600 text-white'
                  : 'bg-[#0B111E] text-slate-400 hover:text-slate-100 border border-slate-800'
              }`}
            >
              سفارش‌ها ({orders.length}{pendingCount > 0 ? ` · ${pendingCount} در انتظار` : ''})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('history')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                subTab === 'history'
                  ? 'bg-blue-600 text-white'
                  : 'bg-[#0B111E] text-slate-400 hover:text-slate-100 border border-slate-800'
              }`}
            >
              تاریخچه معاملات و سود/زیان ({history.length})
            </button>
          </div>

          {!showManualTickEditor && activeSymbols.length > 0 && (
            <button
              type="button"
              onClick={() => setShowManualTickEditor(true)}
              className="text-xs text-blue-400 hover:text-blue-300 font-medium"
            >
              ثبت یا ویرایش تیک دستی نمادها
            </button>
          )}
        </div>

        {/* Sub-Tab 1: Open Positions */}
        {subTab === 'positions' &&
          (positions.length === 0 ? (
            <div className="py-12 text-center space-y-2 text-xs text-slate-400">
              <p className="text-slate-200 font-semibold">هنوز پوزیشن بازی در سبد آزمایشی ندارید.</p>
              <p className="max-w-lg mx-auto leading-relaxed">
                می‌توانید از دکمه «سفارش از آخرین گزارش» برای ثبت خودکار نمادهای مستند جمینای یا از «سفارش دستی» استفاده کنید؛ سفارش‌ها پس از ساعت ۱۲:۳۰ و در صورت حجم بالای ۲۵٪ میانگین ۲۰ روزه اجرا می‌شوند.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-right border-collapse">
                <thead>
                  <tr className="border-b border-slate-800 text-xs text-slate-400">
                    <th className="py-3 px-3 font-medium">نماد</th>
                    <th className="py-3 px-3 font-medium">تعداد</th>
                    <th className="py-3 px-3 font-medium">میانگین خرید</th>
                    <th className="py-3 px-3 font-medium">قیمت فعلی</th>
                    <th className="py-3 px-3 font-medium">حد ضرر متحرک</th>
                    <th className="py-3 px-3 font-medium">حد سود</th>
                    <th className="py-3 px-3 font-medium">سود/زیان باز</th>
                    <th className="py-3 px-3 font-medium">عملیات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80 text-xs">
                  {positions.map((pos) => {
                    const isBreakEvenActive = pos.highestPriceSeen >= pos.avgEntryPrice * 1.05;
                    return (
                      <tr key={pos.id} className="hover:bg-[#0B111E]/70 transition-colors">
                        <td className="py-3.5 px-3">
                          <div className="font-bold text-white">#{pos.symbol}</div>
                          <div className="text-[11px] text-slate-400">
                            {assetClassLabel(pos.assetClass)} · کارمزد خرید {formatRial(pos.entryFee)}
                          </div>
                        </td>
                        <td className="py-3.5 px-3 font-mono tabular-nums text-slate-200">
                          {formatNum(pos.quantity)}
                        </td>
                        <td className="py-3.5 px-3 font-mono tabular-nums text-slate-200">
                          {formatNum(pos.avgEntryPrice)}
                        </td>
                        <td className="py-3.5 px-3 font-mono tabular-nums text-white font-semibold">
                          {formatNum(pos.currentPrice)}
                        </td>
                        <td className="py-3.5 px-3 font-mono tabular-nums">
                          <div className="text-rose-300">{formatNum(pos.stopLossPrice)}</div>
                          {isBreakEvenActive && (
                            <div className="text-[11px] text-emerald-400">سربه‌سر فعال</div>
                          )}
                        </td>
                        <td className="py-3.5 px-3 font-mono tabular-nums text-emerald-300">
                          {formatNum(pos.takeProfitPrice)}
                        </td>
                        <td className="py-3.5 px-3 font-mono tabular-nums">
                          <div
                            className={`font-bold ${
                              pos.unrealizedPnl > 0
                                ? 'text-emerald-400'
                                : pos.unrealizedPnl < 0
                                  ? 'text-rose-400'
                                  : 'text-slate-300'
                            }`}
                          >
                            {formatRial(pos.unrealizedPnl)}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {formatSignedPct(pos.unrealizedPnlPct)}
                          </div>
                        </td>
                        <td className="py-3.5 px-3">
                          <button
                            type="button"
                            onClick={() => handleQuickSellPosition(pos.symbol, pos.assetClass)}
                            className="px-2.5 py-1 rounded-md border border-slate-700 bg-[#0B111E] hover:bg-rose-950/50 hover:border-rose-700 text-rose-300 transition-colors whitespace-nowrap"
                          >
                            ثبت فروش
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ))}

        {/* Sub-Tab 2: Orders */}
        {subTab === 'orders' &&
          (orders.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-400">
              هنوز سفارشی در سبد آزمایشی ثبت نشده است.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-right border-collapse">
                <thead>
                  <tr className="border-b border-slate-800 text-xs text-slate-400">
                    <th className="py-3 px-3 font-medium">نماد و منبع</th>
                    <th className="py-3 px-3 font-medium">جهت</th>
                    <th className="py-3 px-3 font-medium">وضعیت</th>
                    <th className="py-3 px-3 font-medium">بودجه / قیمت اجرا</th>
                    <th className="py-3 px-3 font-medium">نسبت حجم</th>
                    <th className="py-3 px-3 font-medium">توضیح موتور معاملاتی</th>
                    <th className="py-3 px-3 font-medium">عملیات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80 text-xs">
                  {orders.map((ord) => {
                    const st = orderStatusMeta(ord.status);
                    return (
                      <tr key={ord.id} className="hover:bg-[#0B111E]/70 transition-colors">
                        <td className="py-3.5 px-3">
                          <div className="font-bold text-white">#{ord.symbol}</div>
                          <div className="text-[11px] text-slate-400">
                            {ord.source === 'auto_signal' ? 'سیگنال خودکار جمینای' : 'سفارش دستی'}
                            <span className="mx-1">·</span>
                            {assetClassLabel(ord.assetClass)}
                          </div>
                        </td>
                        <td
                          className={`py-3.5 px-3 font-semibold ${
                            ord.side === 'BUY' ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {ord.side === 'BUY' ? 'خرید' : 'فروش'}
                        </td>
                        <td className={`py-3.5 px-3 font-semibold whitespace-nowrap ${st.cls}`}>
                          {st.text}
                        </td>
                        <td className="py-3.5 px-3 font-mono tabular-nums text-slate-200">
                          {ord.executedPrice
                            ? `${formatNum(ord.quantity)} × ${formatNum(ord.executedPrice)}`
                            : ord.requestedAmount > 0
                              ? formatRial(ord.requestedAmount)
                              : 'کل پوزیشن'}
                        </td>
                        <td className="py-3.5 px-3 font-mono tabular-nums text-slate-300">
                          {ord.volumeRatio !== null ? `${(ord.volumeRatio * 100).toFixed(1)}٪` : '—'}
                        </td>
                        <td className="py-3.5 px-3 text-slate-300 max-w-xs leading-relaxed">
                          {renderExecutionNote(ord.executionNote)}
                        </td>
                        <td className="py-3.5 px-3">
                          {ord.status === 'PENDING' ? (
                            <button
                              type="button"
                              onClick={() => handleCancelOrder(ord.id)}
                              className="px-2.5 py-1 rounded-md border border-slate-700 bg-[#0B111E] hover:bg-slate-800 text-slate-300 transition-colors"
                            >
                              لغو
                            </button>
                          ) : (
                            <span className="text-slate-600">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ))}

        {/* Sub-Tab 3: Closed Trades History */}
        {subTab === 'history' &&
          (history.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-400">
              هنوز هیچ معامله‌ای بسته نشده است. پس از فعال شدن حد سود، حد ضرر متحرک یا فروش سیگنالی، نتیجه خالص اینجا ثبت می‌شود.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-right border-collapse">
                <thead>
                  <tr className="border-b border-slate-800 text-xs text-slate-400">
                    <th className="py-3 px-3 font-medium">نماد</th>
                    <th className="py-3 px-3 font-medium">تعداد</th>
                    <th className="py-3 px-3 font-medium">ورود / خروج</th>
                    <th className="py-3 px-3 font-medium">دلیل خروج</th>
                    <th className="py-3 px-3 font-medium">مجموع کارمزد</th>
                    <th className="py-3 px-3 font-medium">سود/زیان خالص</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80 text-xs">
                  {history.map((item) => {
                    const reason = exitReasonLabel(item.exitReason);
                    return (
                      <tr key={item.id} className="hover:bg-[#0B111E]/70 transition-colors">
                        <td className="py-3.5 px-3">
                          <div className="font-bold text-white">#{item.symbol}</div>
                          <div className="text-[11px] text-slate-400">
                            {assetClassLabel(item.assetClass)}
                          </div>
                        </td>
                        <td className="py-3.5 px-3 font-mono tabular-nums text-slate-200">
                          {formatNum(item.quantity)}
                        </td>
                        <td className="py-3.5 px-3 font-mono tabular-nums text-slate-200">
                          {formatNum(item.entryPrice)} ← {formatNum(item.exitPrice)}
                        </td>
                        <td className="py-3.5 px-3 space-y-1">
                          <div className={`font-semibold ${reason.cls}`}>{reason.text}</div>
                          {item.executionNote && (
                            <div className="text-[11px]">{renderExecutionNote(item.executionNote)}</div>
                          )}
                        </td>
                        <td className="py-3.5 px-3 font-mono tabular-nums text-slate-400">
                          {formatRial(item.totalCommission)}
                        </td>
                        <td className="py-3.5 px-3 font-mono tabular-nums">
                          <div
                            className={`font-bold ${
                              item.netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {formatRial(item.netPnl)}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {formatSignedPct(item.netPnlPct)}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ))}
      </section>

      {/* Manual Order Modal */}
      {showOrderModal && (
        <div
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
          onClick={() => setShowOrderModal(false)}
          role="dialog"
          aria-modal="true"
          aria-label="ثبت سفارش دستی معاملات مجازی"
        >
          <form
            onSubmit={handleSubmitManualOrder}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-[#111827] border border-slate-800 rounded-xl p-6 space-y-4 text-xs"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="text-sm font-bold text-white">ثبت سفارش دستی در سبد آزمایشی</h3>
              <button
                type="button"
                onClick={() => setShowOrderModal(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setOrderSide('BUY')}
                className={`py-2 rounded-lg font-semibold transition-colors ${
                  orderSide === 'BUY'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-[#0B111E] border border-slate-800 text-slate-400'
                }`}
              >
                سفارش خرید
              </button>
              <button
                type="button"
                onClick={() => setOrderSide('SELL')}
                className={`py-2 rounded-lg font-semibold transition-colors ${
                  orderSide === 'SELL'
                    ? 'bg-rose-600 text-white'
                    : 'bg-[#0B111E] border border-slate-800 text-slate-400'
                }`}
              >
                سفارش فروش
              </button>
            </div>

            <label className="space-y-1.5 block">
              <span className="text-slate-300 block">نام نماد (مثلاً فولاد، فملی، اهرم، عیار)</span>
              <input
                type="text"
                required
                value={orderSymbol}
                onChange={(e) => setOrderSymbol(e.target.value)}
                placeholder="مثلاً فولاد"
                className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-3 py-2 text-slate-100 focus:outline-none focus:border-blue-500"
              />
            </label>

            <label className="space-y-1.5 block">
              <span className="text-slate-300 block">کلاس دارایی (جهت محاسبه کارمزد واقعی)</span>
              <select
                value={orderAssetClass}
                onChange={(e) => setOrderAssetClass(e.target.value as PaperAssetClass)}
                className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-3 py-2 text-slate-100 focus:outline-none focus:border-blue-500"
              >
                <option value="stock">سهام بورس/فرابورس</option>
                <option value="etf">صندوق قابل معامله سهامی (ETF)</option>
                <option value="gold_fx">صندوق طلا / دارایی ارزی</option>
              </select>
            </label>

            {orderSide === 'BUY' && (
              <label className="space-y-1.5 block">
                <span className="text-slate-300 block">مبلغ درخواستی خرید (ریال)</span>
                <input
                  type="number"
                  required
                  min={1000000}
                  step={1000000}
                  value={orderAmount}
                  onChange={(e) => setOrderAmount(e.target.value)}
                  dir="ltr"
                  className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-3 py-2 text-slate-100 font-mono tabular-nums focus:outline-none focus:border-blue-500"
                />
                <span className="text-slate-400 font-mono tabular-nums block">
                  نقدینگی آزاد: {formatRial(portfolio.cash)}
                </span>
              </label>
            )}

            <p className="text-slate-400 leading-relaxed">
              سفارش در صف انتظار ثبت می‌شود و تنها پس از ساعت ۱۲:۳۰ تهران در صورت عبور حجم معامله روز از {(portfolio.minVolumeRatio * 100).toFixed(0)}٪ میانگین ۲۰ روزه اجرا خواهد شد.
            </p>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setShowOrderModal(false)}
                className="px-4 py-2 rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800"
              >
                انصراف
              </button>
              <button
                type="submit"
                disabled={submittingOrder}
                className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold disabled:opacity-50"
              >
                {submittingOrder ? 'در حال ثبت...' : 'ثبت در صف انتظار'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
