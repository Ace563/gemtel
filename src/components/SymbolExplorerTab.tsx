import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CandlestickChart,
  Database,
  History,
  Info,
  RefreshCw,
  Search,
} from 'lucide-react';
import type {
  BrsApiCandle,
  BrsApiCandlestickData,
  BrsApiHistoryData,
  BrsApiServiceQuotaStatus,
  BrsApiSymbolDetailData,
  BrsApiSymbolListItem,
} from '../types';

interface SymbolExplorerTabProps {
  authFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onToast: (msg: string) => void;
}

type TimeframeKey = '1M' | '3M' | '6M' | 'ALL';

interface SymbolCachedBundle {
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
}

function fmtNum(val: number | null | undefined, digits = 0): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return val.toLocaleString('en-US', { maximumFractionDigits: digits });
}

function fmtCompact(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const abs = Math.abs(val);
  if (abs >= 1e12) return `${(val / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${(val / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(val / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(val / 1e3).toFixed(1)}K`;
  return val.toLocaleString('en-US', { maximumFractionDigits: 0 });
}

function fmtPct(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return `${val > 0 ? '+' : ''}${val.toFixed(2)}%`;
}

function pctColor(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val) || val === 0) {
    return 'text-slate-400';
  }
  return val > 0 ? 'text-emerald-400' : 'text-rose-400';
}

function quotaLabel(q: BrsApiServiceQuotaStatus | null): string {
  if (!q) return '—';
  return `${q.remainingTotal}/${q.dailyLimit} · رزرو دستی ${q.reservedManual}`;
}

function originLabelFa(origin?: 'manual' | 'auto_eod'): string {
  return origin === 'auto_eod' ? 'خودکار EOD' : 'دستی';
}

interface SvgCandlestickChartProps {
  candles: BrsApiCandle[];
}

const SvgCandlestickChart: React.FC<SvgCandlestickChartProps> = ({ candles }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const width = 880;
  const height = 340;
  const padLeft = 12;
  const padRight = 68;
  const padTop = 18;
  const priceHeight = 220;
  const volTop = padTop + priceHeight + 22;
  const volHeight = 58;
  const plotW = width - padLeft - padRight;

  const { minPrice, maxPrice, maxVol } = useMemo(() => {
    let lo = Infinity;
    let hi = -Infinity;
    let mv = 0;
    for (const c of candles) {
      if (c.low < lo) lo = c.low;
      if (c.high > hi) hi = c.high;
      if (c.volume > mv) mv = c.volume;
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { minPrice: 0, maxPrice: 1, maxVol: 1 };
    const span = Math.max(1, hi - lo);
    return {
      minPrice: Math.max(0, lo - span * 0.06),
      maxPrice: hi + span * 0.06,
      maxVol: mv > 0 ? mv : 1,
    };
  }, [candles]);

  if (candles.length === 0) {
    return (
      <div className="h-[300px] flex items-center justify-center text-xs text-slate-400 border border-slate-800 rounded-lg bg-[#0B111E]">
        کندلی برای این بازه زمانی موجود نیست.
      </div>
    );
  }

  const priceSpan = Math.max(1e-6, maxPrice - minPrice);
  const stepX = plotW / Math.max(1, candles.length);
  const bodyW = Math.max(2, Math.min(10, stepX * 0.62));
  const yPrice = (p: number) => padTop + ((maxPrice - p) / priceSpan) * priceHeight;
  const yVol = (v: number) => volTop + volHeight - (v / maxVol) * volHeight;

  const gridTicks = 4;
  const tickValues = Array.from({ length: gridTicks + 1 }, (_, i) =>
    minPrice + ((maxPrice - minPrice) * i) / gridTicks
  );

  const active = hoverIdx !== null && candles[hoverIdx] ? candles[hoverIdx] : candles[candles.length - 1];
  const xLabelIndices = [0, Math.floor(candles.length / 2), candles.length - 1].filter(
    (v, i, arr) => arr.indexOf(v) === i && candles[v]
  );

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums text-slate-300 border-b border-slate-800 pb-2" dir="ltr">
        <span className="text-slate-400">{active.date}</span>
        <div className="flex flex-wrap items-center gap-3">
          <span>O: <strong className="text-slate-100">{fmtNum(active.open)}</strong></span>
          <span>H: <strong className="text-emerald-400">{fmtNum(active.high)}</strong></span>
          <span>L: <strong className="text-rose-400">{fmtNum(active.low)}</strong></span>
          <span>C: <strong className={active.close >= active.open ? 'text-emerald-400' : 'text-rose-400'}>{fmtNum(active.close)}</strong></span>
          <span>V: <strong className="text-blue-300">{fmtCompact(active.volume)}</strong></span>
        </div>
      </div>

      <div className="w-full overflow-x-auto bg-[#0B111E] border border-slate-800 rounded-lg p-2">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-auto min-w-[540px] select-none"
          onMouseLeave={() => setHoverIdx(null)}
        >
          {/* Horizontal grid lines */}
          {tickValues.map((val, i) => {
            const y = yPrice(val);
            return (
              <g key={i}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={width - padRight}
                  y2={y}
                  stroke="#1E293B"
                  strokeWidth={1}
                />
                <text
                  x={width - padRight + 6}
                  y={y + 4}
                  fontSize="10"
                  fill="#94A3B8"
                  className="font-mono"
                >
                  {fmtCompact(val)}
                </text>
              </g>
            );
          })}

          {/* Volume baseline */}
          <line
            x1={padLeft}
            y1={volTop + volHeight}
            x2={width - padRight}
            y2={volTop + volHeight}
            stroke="#1E293B"
            strokeWidth={1}
          />

          {/* Candles + Volume bars */}
          {candles.map((c, idx) => {
            const cx = padLeft + idx * stepX + stepX / 2;
            const bull = c.close >= c.open;
            const color = bull ? '#34D399' : '#FB7185';
            const topBody = yPrice(Math.max(c.open, c.close));
            const botBody = yPrice(Math.min(c.open, c.close));
            const hBody = Math.max(1.5, botBody - topBody);
            const vy = yVol(c.volume);
            const isHovered = hoverIdx === idx;

            return (
              <g
                key={`${c.date}-${idx}`}
                onMouseEnter={() => setHoverIdx(idx)}
                style={{ cursor: 'crosshair' }}
              >
                {isHovered && (
                  <line
                    x1={cx}
                    y1={padTop}
                    x2={cx}
                    y2={volTop + volHeight}
                    stroke="#334155"
                    strokeDasharray="3 3"
                    strokeWidth={1}
                  />
                )}
                <line
                  x1={cx}
                  y1={yPrice(c.high)}
                  x2={cx}
                  y2={yPrice(c.low)}
                  stroke={color}
                  strokeWidth={1.2}
                />
                <rect
                  x={cx - bodyW / 2}
                  y={topBody}
                  width={bodyW}
                  height={hBody}
                  fill={color}
                  fillOpacity={bull ? 0.85 : 0.9}
                  rx={0.5}
                />
                <rect
                  x={cx - bodyW / 2}
                  y={vy}
                  width={bodyW}
                  height={Math.max(1, volTop + volHeight - vy)}
                  fill={color}
                  fillOpacity={0.35}
                />
                <rect
                  x={padLeft + idx * stepX}
                  y={padTop}
                  width={stepX}
                  height={volTop + volHeight - padTop}
                  fill="transparent"
                />
              </g>
            );
          })}

          {/* X-axis date ticks */}
          {xLabelIndices.map((idx) => {
            const cx = padLeft + idx * stepX + stepX / 2;
            return (
              <text
                key={`x-${idx}`}
                x={cx}
                y={height - 6}
                textAnchor={idx === 0 ? 'start' : idx === candles.length - 1 ? 'end' : 'middle'}
                fontSize="10"
                fill="#64748B"
                className="font-mono"
              >
                {candles[idx].date}
              </text>
            );
          })}
        </svg>
      </div>
    </div>
  );
};

export const SymbolExplorerTab: React.FC<SymbolExplorerTabProps> = ({ authFetch, onToast }) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [symbols, setSymbols] = useState<BrsApiSymbolListItem[]>([]);
  const [totalCached, setTotalCached] = useState(0);
  const [cacheFetchedAt, setCacheFetchedAt] = useState<string | null>(null);
  const [loadingList, setLoadingList] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  const [selectedSymbol, setSelectedSymbol] = useState<string>('');
  const [manualInput, setManualInput] = useState('');
  const [candleType, setCandleType] = useState<number>(3);
  const [timeframe, setTimeframe] = useState<TimeframeKey>('3M');

  const [bundle, setBundle] = useState<SymbolCachedBundle | null>(null);
  const [loadingBundle, setLoadingBundle] = useState(false);
  const [bundleError, setBundleError] = useState<string | null>(null);

  const [fetchingDetail, setFetchingDetail] = useState(false);
  const [fetchingHistory, setFetchingHistory] = useState(false);
  const [fetchingCandles, setFetchingCandles] = useState(false);

  const loadSymbolList = useCallback(
    async (q: string) => {
      setLoadingList(true);
      setListError(null);
      try {
        const res = await authFetch(`/api/market/symbols?q=${encodeURIComponent(q)}&limit=40`);
        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(data.error || 'خطا در دریافت لیست نمادها');
        }
        setSymbols(data.items || []);
        setTotalCached(Number(data.totalCached || 0));
        setCacheFetchedAt(data.fetchedAt || null);
        if (!selectedSymbol && data.items?.length > 0) {
          setSelectedSymbol(data.items[0].symbol);
        }
      } catch (err: any) {
        setListError(err?.message || 'خطا در بارگذاری لیست نمادها از PostgreSQL');
      } finally {
        setLoadingList(false);
      }
    },
    [authFetch, selectedSymbol]
  );

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadSymbolList(searchQuery);
    }, 180);
    return () => clearTimeout(timer);
  }, [searchQuery, loadSymbolList]);

  const loadCachedBundle = useCallback(
    async (sym: string, typeVal: number) => {
      if (!sym) return;
      setLoadingBundle(true);
      setBundleError(null);
      try {
        const res = await authFetch(
          `/api/market/symbol/${encodeURIComponent(sym)}/cached?type=${typeVal}`
        );
        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(data.error || 'خطا در دریافت کش نماد');
        }
        setBundle({
          symbol: data.symbol,
          base: data.base ?? null,
          detail: data.detail ?? null,
          history: data.history ?? null,
          candlestick: data.candlestick ?? null,
          quotas: data.quotas || {
            TSETMC_Symbol: null,
            TSETMC_History: null,
            TSETMC_Candlestick: null,
          },
          configured: Boolean(data.configured),
        });
      } catch (err: any) {
        setBundleError(err?.message || 'خطا در بارگذاری اطلاعات نماد');
      } finally {
        setLoadingBundle(false);
      }
    },
    [authFetch]
  );

  useEffect(() => {
    if (selectedSymbol) {
      void loadCachedBundle(selectedSymbol, candleType);
    }
  }, [selectedSymbol, candleType, loadCachedBundle]);

  const handleManualFetchDetail = async (forceRefresh = false) => {
    if (!selectedSymbol) return;
    setFetchingDetail(true);
    setBundleError(null);
    try {
      const res = await authFetch(`/api/market/symbol/${encodeURIComponent(selectedSymbol)}/fetch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ forceRefresh }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'خطا در استعلام تک‌نماد');
      }
      onToast(
        data.data?.fromCache
          ? `جزئیات نماد ${selectedSymbol} از کش PostgreSQL بارگذاری شد (مصرف سهمیه: ۰).`
          : `جزئیات نماد ${selectedSymbol} از BrsApi.ir دریافت و ذخیره شد.`
      );
      await loadCachedBundle(selectedSymbol, candleType);
    } catch (err: any) {
      setBundleError(err?.message || 'خطا در دریافت جزئیات تک‌نماد');
    } finally {
      setFetchingDetail(false);
    }
  };

  const handleManualFetchHistory = async (forceRefresh = false) => {
    if (!selectedSymbol) return;
    setFetchingHistory(true);
    setBundleError(null);
    try {
      const res = await authFetch(`/api/market/history/${encodeURIComponent(selectedSymbol)}/fetch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ forceRefresh }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'خطا در دریافت تاریخچه نماد');
      }
      onToast(
        data.data?.fromCache
          ? `تاریخچه نماد ${selectedSymbol} از کش بارگذاری شد (مصرف سهمیه: ۰).`
          : `تاریخچه ${data.data?.rowCount || 0} روزه نماد ${selectedSymbol} ذخیره شد و میانگین حجم ۲۰روزه به‌روز گردید.`
      );
      await loadCachedBundle(selectedSymbol, candleType);
    } catch (err: any) {
      setBundleError(err?.message || 'خطا در دریافت تاریخچه معاملاتی');
    } finally {
      setFetchingHistory(false);
    }
  };

  const handleManualFetchCandles = async (forceRefresh = false) => {
    if (!selectedSymbol) return;
    setFetchingCandles(true);
    setBundleError(null);
    try {
      const res = await authFetch(
        `/api/market/candlestick/${encodeURIComponent(selectedSymbol)}/fetch`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: candleType, forceRefresh }),
        }
      );
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'خطا در دریافت کندل‌استیک');
      }
      onToast(
        data.data?.fromCache
          ? `کندل‌های نماد ${selectedSymbol} از کش بارگذاری شدند (مصرف سهمیه: ۰).`
          : `${data.data?.candleCount || 0} کندل نماد ${selectedSymbol} دریافت و ذخیره شد.`
      );
      await loadCachedBundle(selectedSymbol, candleType);
    } catch (err: any) {
      setBundleError(err?.message || 'خطا در دریافت داده‌های کندل‌استیک');
    } finally {
      setFetchingCandles(false);
    }
  };

  const handlePickCustomSymbol = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = manualInput.trim();
    if (!cleaned) return;
    setSelectedSymbol(cleaned);
    setManualInput('');
  };

  const filteredCandles = useMemo(() => {
    const raw = bundle?.candlestick?.candles || [];
    if (timeframe === 'ALL' || raw.length === 0) return raw;
    const count = timeframe === '1M' ? 22 : timeframe === '3M' ? 66 : 132;
    return raw.slice(-count);
  }, [bundle?.candlestick, timeframe]);

  const activeBase = bundle?.base;
  const activeDetail = bundle?.detail;

  return (
    <div className="space-y-5">
      {/* Header strip */}
      <div className="bg-[#111827] border border-slate-800 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <CandlestickChart className="w-4 h-4 text-blue-400" />
            <span>جستجوی نمادها، تاریخچه و نمودار کندل‌استیک</span>
          </div>
          <p className="text-xs text-slate-400">
            سهمیه روزانه هر یک از سرویس‌های <span className="font-mono text-slate-300">TSETMC_Symbol</span> ·{' '}
            <span className="font-mono text-slate-300">TSETMC_History</span> ·{' '}
            <span className="font-mono text-slate-300">TSETMC_Candlestick</span>{' '}
            به‌صورت مستقل از رجیستری خوانده می‌شود (پیش‌فرض: ۱۷ خودکار EOD و ۳ رزرو دستی).
          </p>
        </div>

        <form onSubmit={handlePickCustomSymbol} className="flex items-center gap-2 shrink-0">
          <input
            type="text"
            value={manualInput}
            onChange={(e) => setManualInput(e.target.value)}
            placeholder="ورود مستقیم نماد (مثلاً فولاد)"
            className="bg-[#0B111E] border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500 w-48"
          />
          <button
            type="submit"
            className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-100 transition-colors whitespace-nowrap"
          >
            انتخاب
          </button>
        </form>
      </div>

      {bundle && !bundle.configured && (
        <div className="bg-amber-950/30 border border-amber-700/60 rounded-xl p-4 flex items-start gap-3 text-xs text-amber-100/90">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <div className="font-semibold text-amber-200">کلید BRSAPI_KEY در تنظیمات Secrets سرور ثبت نشده است</div>
            <p className="text-amber-100/80">
              برای دریافت داده‌های زنده نماد، تاریخچه و کندل‌استیک، کلید اختصاصی BrsApi.ir را با نام{' '}
              <span className="font-mono text-amber-200">BRSAPI_KEY</span> در بخش Secrets تنظیمات سرور اضافه کنید.
            </p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Right/Sidebar column: Cached AllSymbols search (0 quota) */}
        <aside className="lg:col-span-4 bg-[#111827] border border-slate-800 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-800 space-y-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-200">فهرست نمادهای کش‌شده (مصرف سهمیه: ۰)</span>
              <span className="font-mono tabular-nums text-slate-400">{fmtNum(totalCached)}</span>
            </div>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute right-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="جستجوی نماد، نام شرکت یا صنعت..."
                className="w-full bg-[#0B111E] border border-slate-700 rounded-lg pr-9 pl-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
              />
            </div>
            {cacheFetchedAt && (
              <div className="text-[11px] text-slate-500 font-mono" dir="ltr">
                Cache: {new Date(cacheFetchedAt).toLocaleString('fa-IR')}
              </div>
            )}
          </div>

          {listError ? (
            <div className="p-4 text-xs text-rose-300 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{listError}</span>
            </div>
          ) : loadingList ? (
            <div className="p-4 space-y-2.5">
              {[1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="h-10 rounded-lg bg-slate-800/50 animate-pulse" />
              ))}
            </div>
          ) : symbols.length === 0 ? (
            <div className="p-6 text-center space-y-2 text-xs text-slate-400">
              <Database className="w-6 h-6 mx-auto text-slate-600" />
              <p>
                {totalCached === 0
                  ? 'کش همه نمادها (AllSymbols) هنوز خالی است. می‌توانید نام نماد را مستقیماً در کادر بالا وارد کنید یا ابتدا کش بورس را از تب کدال همگام‌سازی کنید.'
                  : 'نمادی مطابق با جستجوی شما یافت نشد.'}
              </p>
            </div>
          ) : (
            <div className="max-h-[560px] overflow-y-auto divide-y divide-slate-800/80">
              {symbols.map((item) => {
                const isActive = selectedSymbol === item.symbol;
                return (
                  <button
                    key={item.symbol}
                    type="button"
                    onClick={() => setSelectedSymbol(item.symbol)}
                    className={`w-full text-right px-4 py-2.5 transition-colors flex items-center justify-between gap-2 ${
                      isActive ? 'bg-blue-600/15' : 'hover:bg-slate-800/40'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className={`text-xs font-bold ${isActive ? 'text-blue-300' : 'text-slate-100'}`}>
                        {item.rawSymbol || item.symbol}
                      </div>
                      <div className="text-[11px] text-slate-400 truncate">
                        {item.symbolName || item.sectorName || '—'}
                      </div>
                    </div>
                    <div className="text-left font-mono tabular-nums shrink-0" dir="ltr">
                      <div className="text-xs text-slate-200">{fmtNum(item.lastPrice ?? item.closingPrice)}</div>
                      <div className={`text-[11px] ${pctColor(item.lastChangePct ?? item.closingChangePct)}`}>
                        {fmtPct(item.lastChangePct ?? item.closingChangePct)}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </aside>

        {/* Main workspace column */}
        <section className="lg:col-span-8 space-y-5 min-w-0">
          {!selectedSymbol ? (
            <div className="bg-[#111827] border border-slate-800 rounded-xl p-10 text-center space-y-2 text-xs text-slate-400">
              <CandlestickChart className="w-8 h-8 mx-auto text-slate-600" />
              <p>یک نماد از فهرست سمت راست انتخاب کنید یا نام آن را در کادر بالا وارد نمایید.</p>
            </div>
          ) : (
            <>
              {/* Active Symbol Header & Manual Quota Buttons */}
              <div className="bg-[#111827] border border-slate-800 rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-800 pb-4">
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <h2 className="text-lg font-bold text-white">
                        {activeDetail?.rawSymbol || activeBase?.rawSymbol || selectedSymbol}
                      </h2>
                      <span className="text-xs text-slate-400 truncate">
                        {activeDetail?.symbolName || activeBase?.symbolName || ''}
                      </span>
                    </div>
                    <div className="text-xs text-slate-400 flex flex-wrap items-center gap-2">
                      <span>{activeDetail?.sectorName || activeBase?.sectorName || 'صنعت نامشخص'}</span>
                      {(activeDetail?.marketName || activeDetail?.isin) && (
                        <>
                          <span>·</span>
                          <span className="font-mono text-slate-300" dir="ltr">
                            {activeDetail?.isin || activeDetail?.marketName}
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-6 font-mono tabular-nums" dir="ltr">
                    <div className="text-right">
                      <div className="text-[11px] text-slate-500">Last</div>
                      <div className="text-lg font-bold text-white">
                        {fmtNum(activeDetail?.lastPrice ?? activeBase?.lastPrice)}
                      </div>
                      <div className={`text-xs ${pctColor(activeDetail?.lastChangePct ?? activeBase?.lastChangePct)}`}>
                        {fmtPct(activeDetail?.lastChangePct ?? activeBase?.lastChangePct)}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-[11px] text-slate-500">Closing</div>
                      <div className="text-sm font-semibold text-slate-200">
                        {fmtNum(activeDetail?.closingPrice ?? activeBase?.closingPrice)}
                      </div>
                      <div className={`text-xs ${pctColor(activeDetail?.closingChangePct ?? activeBase?.closingChangePct)}`}>
                        {fmtPct(activeDetail?.closingChangePct ?? activeBase?.closingChangePct)}
                      </div>
                    </div>
                  </div>
                </div>

                {/* 3 Explicit Manual Fetch Controls with live remaining daily quota */}
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    disabled={fetchingDetail}
                    onClick={() => handleManualFetchDetail(Boolean(activeDetail))}
                    className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium transition-colors"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${fetchingDetail ? 'animate-spin' : ''}`} />
                    <span>دریافت جزئیات تک‌نماد</span>
                    <span className="font-mono tabular-nums text-blue-100/90">
                      ({quotaLabel(bundle?.quotas.TSETMC_Symbol ?? null)})
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={fetchingHistory}
                    onClick={() => handleManualFetchHistory(Boolean(bundle?.history))}
                    className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 border border-slate-700 text-slate-100 text-xs font-medium transition-colors"
                  >
                    <History className={`w-3.5 h-3.5 ${fetchingHistory ? 'animate-spin' : ''}`} />
                    <span>دریافت تاریخچه</span>
                    <span className="font-mono tabular-nums text-slate-400">
                      ({quotaLabel(bundle?.quotas.TSETMC_History ?? null)})
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={fetchingCandles}
                    onClick={() => handleManualFetchCandles(Boolean(bundle?.candlestick))}
                    className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 border border-slate-700 text-slate-100 text-xs font-medium transition-colors"
                  >
                    <BarChart3 className={`w-3.5 h-3.5 ${fetchingCandles ? 'animate-spin' : ''}`} />
                    <span>دریافت کندل‌استیک</span>
                    <span className="font-mono tabular-nums text-slate-400">
                      ({quotaLabel(bundle?.quotas.TSETMC_Candlestick ?? null)})
                    </span>
                  </button>
                </div>

                {bundleError && (
                  <div className="border border-rose-800 bg-rose-950/30 rounded-lg p-3 text-xs text-rose-200 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                    <span>{bundleError}</span>
                  </div>
                )}

                {loadingBundle && (
                  <div className="text-xs text-slate-400">در حال بارگذاری اطلاعات کش‌شده نماد...</div>
                )}
              </div>

              {/* Candlestick Chart Card */}
              <div className="bg-[#111827] border border-slate-800 rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="text-sm font-semibold text-white flex items-center gap-2">
                    <CandlestickChart className="w-4 h-4 text-emerald-400" />
                    <span>نمودار کندل‌استیک</span>
                    {bundle?.candlestick && (
                      <span className="text-[11px] font-mono text-slate-400">
                        · {bundle.candlestick.candleCount} کندل · منبع: {originLabelFa(bundle.candlestick.lastOrigin)}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={candleType}
                      onChange={(e) => setCandleType(Number(e.target.value))}
                      className="bg-[#0B111E] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-blue-500"
                    >
                      <option value={3}>تعدیل‌شده (افزایش سرمایه و سود)</option>
                      <option value={0}>بدون تعدیل</option>
                      <option value={1}>تعدیل افزایش سرمایه</option>
                      <option value={2}>تعدیل سود</option>
                    </select>

                    <div className="inline-flex border border-slate-800 rounded-lg overflow-hidden bg-[#0B111E]">
                      {(['1M', '3M', '6M', 'ALL'] as TimeframeKey[]).map((tf) => (
                        <button
                          key={tf}
                          type="button"
                          onClick={() => setTimeframe(tf)}
                          className={`px-2.5 py-1.5 text-[11px] font-mono transition-colors ${
                            timeframe === tf
                              ? 'bg-blue-600/20 text-blue-300 font-semibold'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {tf === 'ALL' ? 'همه' : tf}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {bundle?.candlestick ? (
                  <SvgCandlestickChart candles={filteredCandles} />
                ) : (
                  <div className="h-[220px] border border-slate-800 rounded-lg bg-[#0B111E] flex flex-col items-center justify-center gap-2 text-xs text-slate-400 p-4 text-center">
                    <Info className="w-5 h-5 text-slate-500" />
                    <p>هنوز کندل‌استیکی برای «{selectedSymbol}» ذخیره نشده است. برای دریافت دستی دکمه «دریافت کندل‌استیک» را بزنید.</p>
                  </div>
                )}
              </div>

              {/* Detail Grid & Order Book */}
              {activeDetail && (
                <div className="bg-[#111827] border border-slate-800 rounded-xl p-5 space-y-4">
                  <div className="flex items-center justify-between text-sm font-semibold text-white border-b border-slate-800 pb-3">
                    <span>جزئیات کامل نماد (TSETMC_Symbol)</span>
                    <span className="text-[11px] font-mono text-slate-400" dir="ltr">
                      {originLabelFa(activeDetail.lastOrigin)} · {activeDetail.sourceDate || ''} {activeDetail.sourceTime || ''}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    {[
                      { label: 'قیمت دیروز', val: fmtNum(activeDetail.yesterdayPrice) },
                      { label: 'اولین معامله', val: fmtNum(activeDetail.openPrice) },
                      { label: 'بیشترین / کمترین', val: `${fmtNum(activeDetail.highPrice)} / ${fmtNum(activeDetail.lowPrice)}` },
                      { label: 'آستانه مجاز', val: `${fmtNum(activeDetail.thresholdMin)} – ${fmtNum(activeDetail.thresholdMax)}` },
                      { label: 'حجم معاملات', val: fmtCompact(activeDetail.dayVolume) },
                      { label: 'ارزش معاملات', val: fmtCompact(activeDetail.dayValue) },
                      { label: 'حجم مبنا', val: fmtCompact(activeDetail.baseVolume) },
                      { label: 'ارزش بازار', val: fmtCompact(activeDetail.marketCap) },
                      { label: 'EPS', val: fmtNum(activeDetail.eps, 1) },
                      { label: 'P/E نماد', val: fmtNum(activeDetail.pe, 2) },
                      { label: 'P/E گروه', val: fmtNum(activeDetail.sectorPe, 2) },
                      { label: 'تعداد معاملات', val: fmtNum(activeDetail.tradesCount) },
                    ].map((row) => (
                      <div key={row.label} className="bg-[#0B111E] border border-slate-800/80 rounded-lg p-3 space-y-1">
                        <div className="text-[11px] text-slate-500">{row.label}</div>
                        <div className="font-mono tabular-nums text-slate-100 font-semibold" dir="ltr">
                          {row.val}
                        </div>
                      </div>
                    ))}
                  </div>

                  {(activeDetail.buyIndividualVolume !== null || activeDetail.sellIndividualVolume !== null) && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs pt-1">
                      <div className="bg-[#0B111E] border border-slate-800/80 rounded-lg p-3 flex items-center justify-between">
                        <span className="text-slate-400">خرید حقیقی / حقوقی</span>
                        <span className="font-mono tabular-nums text-emerald-400" dir="ltr">
                          {fmtCompact(activeDetail.buyIndividualVolume)} / {fmtCompact(activeDetail.buyLegalVolume)}
                        </span>
                      </div>
                      <div className="bg-[#0B111E] border border-slate-800/80 rounded-lg p-3 flex items-center justify-between">
                        <span className="text-slate-400">فروش حقیقی / حقوقی</span>
                        <span className="font-mono tabular-nums text-rose-400" dir="ltr">
                          {fmtCompact(activeDetail.sellIndividualVolume)} / {fmtCompact(activeDetail.sellLegalVolume)}
                        </span>
                      </div>
                    </div>
                  )}

                  {activeDetail.orderBook.length > 0 && (
                    <div className="overflow-x-auto pt-1">
                      <table className="w-full text-xs border-collapse font-mono tabular-nums">
                        <thead>
                          <tr className="text-slate-500 border-b border-slate-800">
                            <th className="py-2 px-2 text-center">تعداد خرید</th>
                            <th className="py-2 px-2 text-center">حجم خرید</th>
                            <th className="py-2 px-2 text-center">قیمت خرید</th>
                            <th className="py-2 px-2 text-center">قیمت فروش</th>
                            <th className="py-2 px-2 text-center">حجم فروش</th>
                            <th className="py-2 px-2 text-center">تعداد فروش</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/70">
                          {activeDetail.orderBook.map((lvl) => (
                            <tr key={lvl.level}>
                              <td className="py-1.5 px-2 text-center text-slate-300">{fmtNum(lvl.bidCount)}</td>
                              <td className="py-1.5 px-2 text-center text-emerald-300">{fmtCompact(lvl.bidVolume)}</td>
                              <td className="py-1.5 px-2 text-center text-emerald-400 font-semibold">{fmtNum(lvl.bidPrice)}</td>
                              <td className="py-1.5 px-2 text-center text-rose-400 font-semibold">{fmtNum(lvl.askPrice)}</td>
                              <td className="py-1.5 px-2 text-center text-rose-300">{fmtCompact(lvl.askVolume)}</td>
                              <td className="py-1.5 px-2 text-center text-slate-300">{fmtNum(lvl.askCount)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {/* History Table Card */}
              {bundle?.history && (
                <div className="bg-[#111827] border border-slate-800 rounded-xl p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
                    <div className="text-sm font-semibold text-white">
                      تاریخچه معاملات ({bundle.history.rowCount} روز) ·{' '}
                      <span className="text-xs font-normal text-slate-400">
                        منبع: {originLabelFa(bundle.history.lastOrigin)}
                      </span>
                    </div>
                    <div className="text-xs text-slate-300 font-mono tabular-nums text-left">
                      {bundle.history.avgVolumeIsValid20d && bundle.history.avgVolume20d !== null ? (
                        <>
                          میانگین حجم ۲۰روزه تکمیل‌شده:{' '}
                          <strong className="text-blue-400">{fmtCompact(bundle.history.avgVolume20d)} سهم</strong>
                          <span className="text-slate-500">
                            {' '}({bundle.history.avgVolumeSampleCount ?? 20} جلسه
                            {bundle.history.avgVolumeStartDate && bundle.history.avgVolumeEndDate
                              ? ` · ${bundle.history.avgVolumeStartDate} تا ${bundle.history.avgVolumeEndDate}`
                              : ''})
                          </span>
                        </>
                      ) : (
                        <span className="text-amber-400 font-sans">
                          داده ناکافی برای میانگین ۲۰روزه معتبر ({bundle.history.avgVolumeSampleCount ?? 0} جلسه تکمیل‌شده از ۲۰)
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="overflow-x-auto max-h-[380px] overflow-y-auto">
                    <table className="w-full text-xs border-collapse font-mono tabular-nums">
                      <thead className="sticky top-0 bg-[#111827] text-slate-500 border-b border-slate-800">
                        <tr>
                          <th className="py-2 px-2 text-right">تاریخ</th>
                          <th className="py-2 px-2 text-left">اولین</th>
                          <th className="py-2 px-2 text-left">بیشترین</th>
                          <th className="py-2 px-2 text-left">کمترین</th>
                          <th className="py-2 px-2 text-left">پایانی</th>
                          <th className="py-2 px-2 text-left">تغییر</th>
                          <th className="py-2 px-2 text-left">حجم</th>
                          <th className="py-2 px-2 text-left">ارزش</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {bundle.history.rows.slice(0, 60).map((r, i) => (
                          <tr key={`${r.date}-${i}`} className="hover:bg-slate-800/30">
                            <td className="py-2 px-2 text-right text-slate-300">{r.date}</td>
                            <td className="py-2 px-2 text-left text-slate-300">{fmtNum(r.open)}</td>
                            <td className="py-2 px-2 text-left text-emerald-300">{fmtNum(r.high)}</td>
                            <td className="py-2 px-2 text-left text-rose-300">{fmtNum(r.low)}</td>
                            <td className="py-2 px-2 text-left text-white font-semibold">{fmtNum(r.close)}</td>
                            <td className={`py-2 px-2 text-left ${pctColor(r.changePct)}`}>{fmtPct(r.changePct)}</td>
                            <td className="py-2 px-2 text-left text-slate-300">{fmtCompact(r.volume)}</td>
                            <td className="py-2 px-2 text-left text-slate-400">{fmtCompact(r.value)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
};
