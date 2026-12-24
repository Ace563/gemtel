import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Building2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  BrsApiServiceQuotaStatus,
  CodalCategory,
  CodalLetterItem,
  CodalMetricItem,
  CodalOverviewResponse,
} from '../types';

interface CodalTabProps {
  authFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onToast: (msg: string) => void;
}

const CATEGORY_LABELS: Record<CodalCategory | 'all', string> = {
  all: 'همه دسته‌ها',
  material_disclosure: 'افشای بااهمیت',
  monthly_activity: 'فعالیت ماهانه',
  financial_statement: 'صورت‌های مالی و EPS',
  assembly_capital: 'مجامع و افزایش سرمایه',
};

function safeCodalHref(raw?: string | null): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'https:') return undefined;
    const host = parsed.hostname.toLowerCase();
    if (host !== 'codal.ir' && !host.endsWith('.codal.ir')) return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function formatNullableNumber(value: number | null | undefined, suffix = ''): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${value.toLocaleString('fa-IR', { maximumFractionDigits: 2 })}${suffix}`;
}

function statusMeta(status: 'idle' | 'success' | 'unavailable' | 'error'): {
  label: string;
  cls: string;
} {
  switch (status) {
    case 'success':
      return { label: 'فعال', cls: 'text-emerald-400' };
    case 'unavailable':
      return { label: 'خارج از دسترس', cls: 'text-amber-300' };
    case 'error':
      return { label: 'خطا', cls: 'text-rose-400' };
    default:
      return { label: 'در انتظار', cls: 'text-slate-400' };
  }
}

export const CodalTab: React.FC<CodalTabProps> = ({ authFetch, onToast }) => {
  const [overview, setOverview] = useState<CodalOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [newSymbol, setNewSymbol] = useState('');
  const [addingSymbol, setAddingSymbol] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const [activeCategory, setActiveCategory] = useState<CodalCategory | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedSymbolFilter, setSelectedSymbolFilter] = useState<string>('all');

  // Detail Drawer state
  const [selectedLetter, setSelectedLetter] = useState<CodalLetterItem | null>(null);
  const [loadingDetails, setLoadingDetails] = useState(false);
  const [detailPlainText, setDetailPlainText] = useState<string>('');
  const [detailError, setDetailError] = useState<string | null>(null);
  const [analyzingAi, setAnalyzingAi] = useState(false);

  // Manual calibration form state
  const [periodLabel, setPeriodLabel] = useState('');
  const [monthlyRevenue, setMonthlyRevenue] = useState('');
  const [cumulativeRevenue, setCumulativeRevenue] = useState('');
  const [revenueMomPct, setRevenueMomPct] = useState('');
  const [revenueYoyPct, setRevenueYoyPct] = useState('');
  const [epsReported, setEpsReported] = useState('');
  const [epsChangePct, setEpsChangePct] = useState('');
  const [savingMetrics, setSavingMetrics] = useState(false);

  // BrsApi Quota Registry & Market Cache UI state
  const [refreshingMarket, setRefreshingMarket] = useState(false);
  const [showAllRegistry, setShowAllRegistry] = useState(false);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await authFetch('/api/codal/overview');
      const raw = await res.text();
      const data = raw ? JSON.parse(raw) : null;
      if (!res.ok || !data?.success) {
        setError(data?.error || 'دریافت اطلاعات کدال ناموفق بود.');
        return;
      }
      setOverview(data as CodalOverviewResponse);
    } catch {
      setError('خطا در ارتباط با سرور هنگام بارگذاری بخش کدال.');
    } finally {
      setLoading(false);
    }
  }, [authFetch]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const handleRefreshMarketCache = async (force = false) => {
    if (refreshingMarket) return;
    setRefreshingMarket(true);
    try {
      const res = await authFetch('/api/codal/refresh-market', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: 'both', force }),
      });
      const data = await res.json().catch(() => null);
      if (data?.brsApiStatus) {
        setOverview((prev) => (prev ? { ...prev, brsApiStatus: data.brsApiStatus } : prev));
      }
      onToast(data?.message || data?.error || 'وضعیت کش بازار بررسی شد.');
    } catch {
      onToast('خطا در ارتباط با سرور هنگام تازه‌سازی بازار.');
    } finally {
      setRefreshingMarket(false);
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && selectedLetter) {
        setSelectedLetter(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedLetter]);

  const hydrateMetricForm = (m?: CodalMetricItem | null) => {
    setPeriodLabel(m?.periodLabel ?? '');
    setMonthlyRevenue(m?.monthlyRevenue !== null && m?.monthlyRevenue !== undefined ? String(m.monthlyRevenue) : '');
    setCumulativeRevenue(
      m?.cumulativeRevenue !== null && m?.cumulativeRevenue !== undefined ? String(m.cumulativeRevenue) : ''
    );
    setRevenueMomPct(m?.revenueMomPct !== null && m?.revenueMomPct !== undefined ? String(m.revenueMomPct) : '');
    setRevenueYoyPct(m?.revenueYoyPct !== null && m?.revenueYoyPct !== undefined ? String(m.revenueYoyPct) : '');
    setEpsReported(m?.epsReported !== null && m?.epsReported !== undefined ? String(m.epsReported) : '');
    setEpsChangePct(m?.epsChangePct !== null && m?.epsChangePct !== undefined ? String(m.epsChangePct) : '');
  };

  const handleOpenLetter = async (letter: CodalLetterItem) => {
    setSelectedLetter(letter);
    setDetailPlainText('');
    setDetailError(null);
    hydrateMetricForm(letter.metrics);
    setLoadingDetails(true);
    try {
      const res = await authFetch(`/api/codal/letters/${letter.tracingNo}/details`);
      const data = await res.json().catch(() => null);
      if (data?.success && data?.plainText) {
        setDetailPlainText(String(data.plainText));
      } else {
        setDetailError(data?.error || 'دریافت متن جزئیات از کدال در دسترس نیست.');
      }
    } catch {
      setDetailError('خطا در اتصال هنگام دریافت متن اطلاعیه.');
    } finally {
      setLoadingDetails(false);
    }
  };

  const handleAddSymbol = async (symbolToAdd: string, source: 'manual' | 'auto_channel' | 'paper_portfolio' = 'manual') => {
    const clean = symbolToAdd.trim();
    if (!clean || addingSymbol) return;
    setAddingSymbol(true);
    try {
      const res = await authFetch('/api/codal/watchlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol: clean, source }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        onToast(data?.error || 'افزودن نماد ناموفق بود.');
        return;
      }
      if (source === 'manual') setNewSymbol('');
      onToast(data.message || `نماد «${clean}» اضافه شد.`);
      await loadOverview();
    } catch {
      onToast('خطا در ارتباط با سرور هنگام افزودن نماد.');
    } finally {
      setAddingSymbol(false);
    }
  };

  const handleDeleteSymbol = async (symbolId: string, label: string) => {
    if (deletingId) return;
    setDeletingId(symbolId);
    try {
      const res = await authFetch(`/api/codal/watchlist/${encodeURIComponent(symbolId)}`, {
        method: 'DELETE',
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        onToast(data?.error || 'حذف نماد ناموفق بود.');
        return;
      }
      onToast(`نماد «${label}» حذف شد.`);
      if (selectedSymbolFilter === label) setSelectedSymbolFilter('all');
      await loadOverview();
    } catch {
      onToast('خطا در ارتباط با سرور هنگام حذف نماد.');
    } finally {
      setDeletingId(null);
    }
  };

  const handleSync = async (
    symbol?: string,
    options?: { mode?: 'auto' | 'manual'; maxPages?: number; resumeFromCheckpoint?: boolean }
  ) => {
    if (syncing) return;
    setSyncing(true);
    try {
      const res = await authFetch('/api/codal/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(symbol ? { symbol } : {}),
          mode: options?.mode || 'manual',
          maxPages: options?.maxPages ?? 1,
          resumeFromCheckpoint: Boolean(options?.resumeFromCheckpoint),
        }),
      });
      const data = await res.json().catch(() => null);
      onToast(data?.message || data?.error || 'وضعیت همگام‌سازی دریافت شد.');
      await loadOverview();
    } catch {
      onToast('خطا در ارتباط با سرور هنگام همگام‌سازی کدال.');
    } finally {
      setSyncing(false);
    }
  };

  const handleAnalyzeWithAi = async () => {
    if (!selectedLetter || analyzingAi) return;
    setAnalyzingAi(true);
    try {
      const res = await authFetch(`/api/codal/letters/${selectedLetter.tracingNo}/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plainText: detailPlainText }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success || !data?.aiSummary) {
        onToast(data?.error || 'تحلیل اطلاعیه ناموفق بود.');
        return;
      }
      const updatedSummary = String(data.aiSummary);
      setSelectedLetter((prev) => (prev ? { ...prev, aiSummary: updatedSummary } : prev));
      setOverview((prev) =>
        prev
          ? {
              ...prev,
              letters: prev.letters.map((l) =>
                l.tracingNo === selectedLetter.tracingNo ? { ...l, aiSummary: updatedSummary } : l
              ),
            }
          : prev
      );
      onToast('تحلیل تطبیقی اطلاعیه کدال ذخیره شد.');
    } catch {
      onToast('خطا در ارتباط با سرور هنگام تحلیل اطلاعیه.');
    } finally {
      setAnalyzingAi(false);
    }
  };

  const handleSaveManualMetrics = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLetter || savingMetrics) return;
    setSavingMetrics(true);
    try {
      const res = await authFetch('/api/codal/metrics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tracingNo: selectedLetter.tracingNo,
          periodLabel: periodLabel.trim() || null,
          monthlyRevenue: monthlyRevenue.trim() === '' ? null : Number(monthlyRevenue),
          cumulativeRevenue: cumulativeRevenue.trim() === '' ? null : Number(cumulativeRevenue),
          revenueMomPct: revenueMomPct.trim() === '' ? null : Number(revenueMomPct),
          revenueYoyPct: revenueYoyPct.trim() === '' ? null : Number(revenueYoyPct),
          epsReported: epsReported.trim() === '' ? null : Number(epsReported),
          epsChangePct: epsChangePct.trim() === '' ? null : Number(epsChangePct),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        onToast(data?.error || 'ثبت ارقام دستی ناموفق بود.');
        return;
      }
      const savedMetric = data.metric as CodalMetricItem | null;
      setSelectedLetter((prev) => (prev ? { ...prev, metrics: savedMetric } : prev));
      setOverview((prev) =>
        prev
          ? {
              ...prev,
              letters: prev.letters.map((l) =>
                l.tracingNo === selectedLetter.tracingNo ? { ...l, metrics: savedMetric } : l
              ),
            }
          : prev
      );
      onToast(data.message || 'ارقام دستی ذخیره شدند.');
    } catch {
      onToast('خطا در ارتباط با سرور هنگام ذخیره ارقام.');
    } finally {
      setSavingMetrics(false);
    }
  };

  const filteredLetters = useMemo(() => {
    const letters = overview?.letters || [];
    const q = searchQuery.trim().toLowerCase();
    return letters.filter((l) => {
      if (activeCategory !== 'all' && l.category !== activeCategory) return false;
      if (selectedSymbolFilter !== 'all' && l.symbol !== selectedSymbolFilter) return false;
      if (q) {
        const hay = `${l.symbol} ${l.companyName || ''} ${l.title} ${l.letterCode || ''} ${l.tracingNo}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [overview, activeCategory, selectedSymbolFilter, searchQuery]);

  const unWatchedSuggestions = useMemo(
    () => (overview?.suggestions || []).filter((s) => !s.alreadyWatched),
    [overview]
  );

  if (loading && !overview) {
    return (
      <div className="space-y-4">
        <div className="h-24 rounded-lg border border-slate-800 bg-[#111827] animate-pulse" />
        <div className="h-64 rounded-lg border border-slate-800 bg-[#111827] animate-pulse" />
      </div>
    );
  }

  if (error && !overview) {
    return (
      <div className="rounded-lg border border-rose-900/60 bg-[#111827] p-6 space-y-3 text-xs">
        <div className="flex items-center gap-2 text-rose-400 font-bold">
          <AlertTriangle className="w-4 h-4" />
          <span>خطا در بارگذاری بخش کدال</span>
        </div>
        <p className="text-slate-300">{error}</p>
        <button
          type="button"
          onClick={() => void loadOverview()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-700 bg-[#0B111E] hover:bg-slate-800 text-slate-200"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>تلاش مجدد</span>
        </button>
      </div>
    );
  }

  const stats = overview?.stats;
  const brs = overview?.brsApiStatus || null;
  const activeServices = (brs?.services || []).filter((s) => s.enabled);
  const inactiveServices = (brs?.services || []).filter((s) => !s.enabled);
  const codalSvc: BrsApiServiceQuotaStatus | undefined = activeServices.find(
    (s) => s.serviceId === 'CODAL_Announcement'
  );
  const driftServices = (brs?.services || []).filter((s) => s.hasDrift);
  const cp = brs?.codalCheckpoint;
  const canResumeCheckpoint =
    cp && (cp.status === 'paused_budget' || cp.status === 'paused_rate_limit') && cp.lastCompletedPage > 0;

  return (
    <div className="space-y-5">
      {/* Header & Summary Strip */}
      <section className="rounded-lg border border-slate-800 bg-[#111827] p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-base font-bold text-white flex items-center gap-2">
              <Building2 className="w-4 h-4 text-blue-400" />
              <span>کدال رسمی و بازار بورس (BrsApi.ir)</span>
            </h2>
            <p className="text-xs text-slate-400 leading-relaxed">
              اتصال مستقیم سرور به سه سرویس فعال فاز دوم همراه با کش هوشمند، رزرو اتمیک سهمیه دستی و پایش اختلاف مصرف.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={refreshingMarket || !brs?.configured}
              onClick={() => void handleRefreshMarketCache(false)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-700 bg-[#0B111E] hover:bg-slate-800 disabled:opacity-50 text-slate-100 text-xs font-medium transition-colors whitespace-nowrap"
              title="اگر کش تازه باشد هیچ سهمیه‌ای مصرف نمی‌شود"
            >
              <Activity className={`w-3.5 h-3.5 text-emerald-400 ${refreshingMarket ? 'animate-pulse' : ''}`} />
              <span>{refreshingMarket ? 'در حال بررسی...' : 'تازه‌سازی بازار (کش)'}</span>
            </button>
            <button
              type="button"
              disabled={syncing || !brs?.configured || (codalSvc ? codalSvc.remainingTotal <= 0 : false)}
              onClick={() => void handleSync(undefined, { mode: 'manual', maxPages: 1 })}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-semibold transition-colors whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
              <span>{syncing ? 'در حال استعلام...' : 'همگام‌سازی کدال (۱ صفحه)'}</span>
            </button>
          </div>
        </div>

        {/* Unboxed KPI Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 border-t border-slate-800 pt-4 text-xs">
          <div>
            <div className="text-slate-400">نمادهای دیده‌بان</div>
            <div className="mt-1 text-lg font-bold font-mono tabular-nums text-white">
              {stats?.watchedCount ?? 0}
            </div>
          </div>
          <div className="sm:border-r sm:border-slate-800 sm:pr-4">
            <div className="text-slate-400">اطلاعیه‌های ذخیره‌شده</div>
            <div className="mt-1 text-lg font-bold font-mono tabular-nums text-white">
              {stats?.lettersCount ?? 0}
            </div>
          </div>
          <div className="sm:border-r sm:border-slate-800 sm:pr-4">
            <div className="text-slate-400">افشای بااهمیت (گروه الف/ب)</div>
            <div className="mt-1 text-lg font-bold font-mono tabular-nums text-amber-300">
              {stats?.materialDisclosuresCount ?? 0}
            </div>
          </div>
          <div className="sm:border-r sm:border-slate-800 sm:pr-4">
            <div className="text-slate-400">رکوردهای عددی SQL</div>
            <div className="mt-1 text-lg font-bold font-mono tabular-nums text-emerald-400">
              {stats?.metricsCount ?? 0}
            </div>
          </div>
        </div>

        {/* Missing Server Key Notice */}
        {brs && !brs.configured && (
          <div className="border-t border-amber-900/50 pt-3 flex items-start gap-2.5 text-xs text-amber-200/90">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              متغیر محیطی سمت سرور <span className="font-mono">BRSAPI_KEY</span> هنوز تنظیم نشده است. پس از افزودن کلید اختصاصی GemTel در تنظیمات سرور، هر سه سرویس فعال فاز دوم به‌صورت خودکار و با کنترل دقیق سهمیه عمل می‌کنند.
            </p>
          </div>
        )}
      </section>

      {/* Centralized BrsApi.ir Quota Registry & Drift Monitoring */}
      {brs && (
        <section className="rounded-lg border border-slate-800 bg-[#111827] p-5 space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="space-y-1">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Activity className="w-4 h-4 text-emerald-400" />
                <span>مدیریت سهمیه و کش BrsApi.ir</span>
              </h3>
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                <span>
                  وضعیت:{' '}
                  <strong className={brs.configured ? 'text-emerald-400' : 'text-amber-300'}>
                    {brs.configured ? 'متصل' : 'کلید تنظیم نشده'}
                  </strong>
                </span>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span>
                  روز سهمیه (تهران):{' '}
                  <span className="font-mono tabular-nums text-slate-200">{brs.tehranDateKey}</span>
                </span>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span>
                  سقف ۵ دقیقه حساب:{' '}
                  <span className="font-mono tabular-nums text-slate-200">
                    {brs.rate5Min.providerUsed ?? brs.rate5Min.internalUsed}/{brs.rate5Min.providerLimit ?? brs.rate5Min.limit}
                  </span>
                </span>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span>
                  نمادهای کش‌شده:{' '}
                  <span className="font-mono tabular-nums text-slate-200">
                    {brs.allSymbolsCache.symbolCount}
                  </span>
                </span>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span>
                  شاخص کل:{' '}
                  <span className="font-mono tabular-nums text-slate-200">
                    {brs.indicesCache.tedpixValue !== null
                      ? brs.indicesCache.tedpixValue.toLocaleString('fa-IR')
                      : '—'}
                  </span>
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowAllRegistry((prev) => !prev)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-[#0B111E] hover:bg-slate-800 text-xs text-slate-200 whitespace-nowrap shrink-0"
            >
              <span>رجیستری کامل ({brs.services.length} سرویس)</span>
              {showAllRegistry ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          </div>

          {/* Active Phase 2 Services Table (server-driven, zero hardcoded limits) */}
          <div className="overflow-x-auto border-t border-slate-800 pt-3">
            <table className="w-full text-xs text-right border-collapse">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="py-2 pl-3 font-medium">سرویس فعال فاز دوم</th>
                  <th className="py-2 px-3 font-medium">مصرف داخلی / سقف</th>
                  <th className="py-2 px-3 font-medium">گزارش ارائه‌دهنده</th>
                  <th className="py-2 px-3 font-medium">باقی‌مانده</th>
                  <th className="py-2 px-3 font-medium">رزرو دستی</th>
                  <th className="py-2 px-3 font-medium">اختلاف (Drift)</th>
                  <th className="py-2 pr-3 text-left font-medium">آخرین استعلام موفق</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {activeServices.map((svc) => (
                  <tr key={svc.serviceId} className="h-10">
                    <td className="py-2 pl-3 whitespace-nowrap">
                      <span className="font-semibold text-white">{svc.displayNameFa}</span>
                      <span className="text-slate-500 font-mono text-[11px] mr-2" dir="ltr">
                        {svc.serviceId}
                      </span>
                    </td>
                    <td className="py-2 px-3 font-mono tabular-nums text-slate-200 whitespace-nowrap">
                      {svc.internalUsed}/{svc.dailyLimit}
                    </td>
                    <td className="py-2 px-3 font-mono tabular-nums text-slate-300 whitespace-nowrap">
                      {svc.providerReportedUsed !== null
                        ? `${svc.providerReportedUsed}/${svc.providerReportedLimit ?? svc.dailyLimit}`
                        : '—'}
                    </td>
                    <td
                      className={`py-2 px-3 font-mono tabular-nums whitespace-nowrap font-semibold ${
                        svc.remainingTotal === 0
                          ? 'text-rose-400'
                          : svc.remainingAuto === 0
                          ? 'text-amber-300'
                          : 'text-emerald-400'
                      }`}
                    >
                      {svc.remainingTotal}
                    </td>
                    <td className="py-2 px-3 font-mono tabular-nums text-slate-400 whitespace-nowrap">
                      {svc.reservedManual > 0 ? svc.reservedManual : '—'}
                    </td>
                    <td
                      className={`py-2 px-3 font-mono tabular-nums whitespace-nowrap ${
                        svc.suspectedExternalUsage
                          ? 'text-amber-300 font-semibold'
                          : svc.hasDrift
                          ? 'text-slate-300'
                          : 'text-slate-500'
                      }`}
                    >
                      {svc.providerReportedUsed !== null
                        ? svc.driftCount > 0
                          ? `+${svc.driftCount}`
                          : String(svc.driftCount)
                        : '—'}
                    </td>
                    <td className="py-2 pr-3 text-left font-mono tabular-nums text-slate-400 whitespace-nowrap">
                      {svc.lastSuccessAt
                        ? new Date(svc.lastSuccessAt).toLocaleTimeString('fa-IR', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })
                        : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Drift Warning */}
          {driftServices.length > 0 && (
            <div className="border-t border-amber-900/50 pt-3 flex items-start gap-2.5 text-xs text-amber-200/90">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <p className="leading-relaxed">
                اختلاف مصرف بین شمارنده داخلی و BrsApi در{' '}
                {driftServices.map((d) => `${d.displayNameFa} (${d.driftCount > 0 ? `+${d.driftCount}` : d.driftCount})`).join('، ')}{' '}
                ثبت شده است؛ ممکن است از کلید خارج از GemTel استفاده شده باشد یا درخواست خطادار/Timeout در سمت ارائه‌دهنده شمارش شده باشد. سقف مؤثر سرور به‌صورت محافظه‌کارانه هم‌تراز شده است.
              </p>
            </div>
          )}

          {/* Codal Sync Checkpoint & Adaptive Scheduling Notice */}
          {cp && (cp.lastFetchedAt || cp.stoppedReason) && (
            <div className="border-t border-slate-800 pt-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-400">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span>
                    وضعیت صفحه‌بندی کدال:{' '}
                    <strong className="text-slate-200">
                      {cp.status === 'completed'
                        ? 'کامل'
                        : cp.status === 'paused_budget'
                        ? 'متوقف برای حفظ سهمیه'
                        : cp.status === 'paused_rate_limit'
                        ? 'محدودیت نرخ موقت'
                        : cp.status === 'error'
                        ? 'خطا'
                        : 'آماده'}
                    </strong>
                  </span>
                  <span aria-hidden="true" className="text-slate-600">·</span>
                  <span className="font-mono tabular-nums text-slate-300">
                    صفحه {cp.lastCompletedPage} از {cp.totalPagesSeen ?? '—'}
                  </span>
                  {cp.nextRecommendedAt && (
                    <>
                      <span aria-hidden="true" className="text-slate-600">·</span>
                      <span>
                        پیشنهاد استعلام بعدی:{' '}
                        <span className="font-mono tabular-nums text-slate-300">
                          {new Date(cp.nextRecommendedAt).toLocaleTimeString('fa-IR', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </span>
                    </>
                  )}
                </div>
                {cp.stoppedReason && <p className="text-[11px] text-amber-300/90">{cp.stoppedReason}</p>}
              </div>
              {canResumeCheckpoint && (
                <button
                  type="button"
                  disabled={syncing || !brs.configured || (codalSvc ? codalSvc.remainingTotal <= 0 : false)}
                  onClick={() =>
                    void handleSync(undefined, { mode: 'manual', maxPages: 1, resumeFromCheckpoint: true })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-blue-700/70 bg-[#0B111E] hover:bg-blue-950/40 disabled:opacity-50 text-xs text-blue-300 whitespace-nowrap shrink-0"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>ادامه از صفحه {cp.lastCompletedPage + 1}</span>
                </button>
              )}
            </div>
          )}

          {/* Reset Policy Footnote */}
          <p className="text-[11px] text-slate-500 border-t border-slate-800/80 pt-2.5 leading-relaxed">
            زمان بازنشانی روزانه: {brs.dailyResetPolicy}
            {codalSvc?.accountExp ? ` · انقضای سرویس در پنل ارائه‌دهنده: ${codalSvc.accountExp}` : ''}
            {' · '}حداقل فاصله ایمن بین درخواست‌ها: <span className="font-mono">{brs.minSpacingMs}ms</span>
          </p>

          {/* Expandable Full 15-Service Registry (including disabled Phase 3+ services) */}
          {showAllRegistry && inactiveServices.length > 0 && (
            <div className="border-t border-slate-800 pt-3 overflow-x-auto">
              <div className="text-xs text-slate-400 mb-2">
                سایر سرویس‌های ثبت‌شده در رجیستری سهمیه (غیرفعال در فاز دوم — هیچ درخواست خودکاری ارسال نمی‌شود):
              </div>
              <table className="w-full text-xs text-right border-collapse">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-500">
                    <th className="py-1.5 pl-3 font-medium">سرویس</th>
                    <th className="py-1.5 px-3 font-medium">شناسه</th>
                    <th className="py-1.5 px-3 font-medium">سقف روزانه</th>
                    <th className="py-1.5 px-3 font-medium">مصرف</th>
                    <th className="py-1.5 pr-3 font-medium">وضعیت</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {inactiveServices.map((svc) => (
                    <tr key={svc.serviceId} className="h-9 text-slate-400">
                      <td className="py-1.5 pl-3 whitespace-nowrap">{svc.displayNameFa}</td>
                      <td className="py-1.5 px-3 font-mono text-[11px] whitespace-nowrap" dir="ltr">
                        {svc.serviceId}
                      </td>
                      <td className="py-1.5 px-3 font-mono tabular-nums whitespace-nowrap">
                        {svc.dailyLimit}
                      </td>
                      <td className="py-1.5 px-3 font-mono tabular-nums whitespace-nowrap">
                        {svc.effectiveUsed}
                      </td>
                      <td className="py-1.5 pr-3 whitespace-nowrap text-slate-500">
                        غیرفعال (فاز {svc.phase}+)
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Watchlist Management & Suggestions */}
      <section className="rounded-lg border border-slate-800 bg-[#111827] p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <h3 className="text-sm font-bold text-white">دیده‌بان نمادهای کدال</h3>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleAddSymbol(newSymbol, 'manual');
            }}
            className="flex items-center gap-2"
          >
            <input
              type="text"
              value={newSymbol}
              onChange={(e) => setNewSymbol(e.target.value)}
              placeholder="مثال: فولاد، فملی، شستا"
              className="w-48 bg-[#0B111E] border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
            />
            <button
              type="submit"
              disabled={addingSymbol || !newSymbol.trim()}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-700 bg-[#0B111E] hover:bg-slate-800 disabled:opacity-50 text-xs text-slate-100 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5 text-blue-400" />
              <span>افزودن</span>
            </button>
          </form>
        </div>

        {/* Active Watchlist Rows */}
        {(overview?.watchlist.length || 0) === 0 ? (
          <p className="text-xs text-slate-400 py-2">
            هنوز نمادی به دیده‌بان کدال اضافه نشده است. می‌توانید نام نماد را وارد کنید یا از پیشنهادهای پایین انتخاب کنید.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right border-collapse">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="py-2 pl-3 font-medium">نماد</th>
                  <th className="py-2 px-3 font-medium">منشأ</th>
                  <th className="py-2 px-3 font-medium">وضعیت اتصال</th>
                  <th className="py-2 px-3 font-medium">تعداد اطلاعیه</th>
                  <th className="py-2 pr-3 text-left font-medium">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {overview?.watchlist.map((item) => {
                  const st = statusMeta(item.lastSyncStatus);
                  return (
                    <tr key={item.id} className="h-10 hover:bg-slate-800/30 transition-colors">
                      <td className="py-2 pl-3 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedSymbolFilter((prev) => (prev === item.symbol ? 'all' : item.symbol))
                          }
                          className={`font-bold ${
                            selectedSymbolFilter === item.symbol ? 'text-blue-400 underline' : 'text-white'
                          }`}
                        >
                          #{item.symbol}
                        </button>
                        {item.companyName && (
                          <span className="text-slate-400 mr-2 hidden sm:inline">{item.companyName}</span>
                        )}
                      </td>
                      <td className="py-2 px-3 text-slate-400 whitespace-nowrap">
                        {item.source === 'paper_portfolio'
                          ? 'سبد آزمایشی'
                          : item.source === 'auto_channel'
                          ? 'کانال‌های تلگرام'
                          : 'دستی'}
                      </td>
                      <td className="py-2 px-3 whitespace-nowrap">
                        <span className={st.cls} title={item.lastError || ''}>
                          {st.label}
                        </span>
                      </td>
                      <td className="py-2 px-3 font-mono tabular-nums text-slate-300">
                        {item.lettersCount}
                      </td>
                      <td className="py-2 pr-3 text-left whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            disabled={syncing || !brs?.configured}
                            onClick={() => void handleSync(item.symbol, { mode: 'manual', maxPages: 1 })}
                            className="text-blue-400 hover:text-blue-300 disabled:opacity-50"
                            title="استعلام اختصاصی این نماد (مصرف ۱ سهمیه کدال)"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={deletingId === item.id}
                            onClick={() => void handleDeleteSymbol(item.id, item.symbol)}
                            className="text-slate-400 hover:text-rose-400 disabled:opacity-50"
                            title="حذف نماد"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Suggestions from Channels & Paper Portfolio */}
        {unWatchedSuggestions.length > 0 && (
          <div className="border-t border-slate-800 pt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-xs">
            <span className="text-slate-400">پیشنهاد از کانال‌ها و سبد:</span>
            {unWatchedSuggestions.slice(0, 8).map((s) => (
              <button
                key={s.symbol}
                type="button"
                disabled={addingSymbol}
                onClick={() => void handleAddSymbol(s.symbol, s.source)}
                className="text-blue-400 hover:text-blue-300 underline decoration-slate-700 underline-offset-4 whitespace-nowrap"
                title={`${s.reason} (${s.mentionsCount} تکرار)`}
              >
                + {s.symbol}
              </button>
            ))}
          </div>
        )}
      </section>

      {/* Letters Filter & Compact Table */}
      <section className="rounded-lg border border-slate-800 bg-[#111827] overflow-hidden">
        <div className="p-4 border-b border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          {/* Category Tabs */}
          <div className="flex flex-wrap items-center gap-1 border-b lg:border-b-0 border-slate-800 pb-2 lg:pb-0">
            {(['all', 'material_disclosure', 'monthly_activity', 'financial_statement', 'assembly_capital'] as const).map(
              (cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setActiveCategory(cat)}
                  className={`px-2.5 py-1.5 rounded-md text-xs transition-colors whitespace-nowrap ${
                    activeCategory === cat
                      ? 'bg-slate-800 text-white font-semibold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {CATEGORY_LABELS[cat]}
                </button>
              )
            )}
          </div>

          <div className="relative w-full lg:w-64">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute right-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="جستجو در عنوان، نماد یا کد رهگیری"
              className="w-full bg-[#0B111E] border border-slate-700 rounded-lg pr-9 pl-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
            />
          </div>
        </div>

        {selectedSymbolFilter !== 'all' && (
          <div className="px-4 py-2 border-b border-slate-800 bg-[#0B111E] flex items-center justify-between text-xs">
            <span className="text-slate-300">فیلتر نماد فعال: #{selectedSymbolFilter}</span>
            <button
              type="button"
              onClick={() => setSelectedSymbolFilter('all')}
              className="text-blue-400 hover:text-blue-300"
            >
              نمایش همه
            </button>
          </div>
        )}

        {filteredLetters.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <FileText className="w-7 h-7 text-slate-600 mx-auto" />
            <p className="text-sm font-medium text-slate-300">اطلاعیه‌ای برای نمایش موجود نیست</p>
            <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
              دکمه «همگام‌سازی کدال (۱ صفحه)» را بزنید تا آخرین اطلاعیه‌های رسمی کدال بررسی شوند.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right border-collapse">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400 bg-[#0B111E]/60">
                  <th className="py-2.5 px-4 font-medium">نماد</th>
                  <th className="py-2.5 px-3 font-medium">عنوان اطلاعیه</th>
                  <th className="py-2.5 px-3 font-medium">دسته / کد</th>
                  <th className="py-2.5 px-3 font-medium">تاریخ انتشار</th>
                  <th className="py-2.5 px-3 font-medium">متریک عددی</th>
                  <th className="py-2.5 px-4 text-left font-medium">رهگیری</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {filteredLetters.map((letter) => {
                  const m = letter.metrics;
                  return (
                    <tr
                      key={letter.id}
                      onClick={() => void handleOpenLetter(letter)}
                      className="h-11 hover:bg-slate-800/40 cursor-pointer transition-colors"
                    >
                      <td className="py-2 px-4 font-bold text-blue-400 whitespace-nowrap">
                        #{letter.symbol}
                      </td>
                      <td className="py-2 px-3 text-slate-200 max-w-md">
                        <div className="truncate" title={letter.title}>
                          {letter.title}
                        </div>
                      </td>
                      <td className="py-2 px-3 text-slate-400 whitespace-nowrap">
                        <span>{CATEGORY_LABELS[letter.category]}</span>
                        {letter.disclosureGroup && (
                          <span className="text-amber-300 font-semibold mr-1.5">
                            (گروه {letter.disclosureGroup === 'A' ? 'الف' : 'ب'})
                          </span>
                        )}
                        {letter.letterCode && (
                          <span className="text-slate-500 font-mono mr-1.5">{letter.letterCode}</span>
                        )}
                      </td>
                      <td className="py-2 px-3 font-mono tabular-nums text-slate-400 whitespace-nowrap" dir="ltr">
                        {letter.publishedAtJalali || '—'}
                      </td>
                      <td className="py-2 px-3 font-mono tabular-nums text-slate-300 whitespace-nowrap">
                        {m && (m.monthlyRevenue !== null || m.epsReported !== null)
                          ? m.epsReported !== null
                            ? `EPS ${formatNullableNumber(m.epsReported)}`
                            : formatNullableNumber(m.monthlyRevenue)
                          : '—'}
                      </td>
                      <td className="py-2 px-4 text-left font-mono tabular-nums text-slate-400 whitespace-nowrap">
                        {letter.tracingNo}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Slide-over Letter Detail Drawer */}
      {selectedLetter && (
        <div
          className="fixed inset-0 z-50 bg-black/70 flex justify-end"
          onClick={() => setSelectedLetter(null)}
        >
          <aside
            className="w-full max-w-xl h-full bg-[#111827] border-r border-slate-800 flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-5 border-b border-slate-800 flex items-start justify-between gap-4">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                  <span className="font-bold text-blue-400">#{selectedLetter.symbol}</span>
                  <span aria-hidden="true">·</span>
                  <span>{CATEGORY_LABELS[selectedLetter.category]}</span>
                  {selectedLetter.disclosureGroup && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-amber-300 font-semibold">
                        گروه {selectedLetter.disclosureGroup === 'A' ? 'الف' : 'ب'}
                      </span>
                    </>
                  )}
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">#{selectedLetter.tracingNo}</span>
                </div>
                <h3 className="text-sm font-bold text-white leading-relaxed">
                  {selectedLetter.title}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedLetter(null)}
                className="text-slate-400 hover:text-white p-1"
                aria-label="بستن جزئیات اطلاعیه"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
              {/* Safe Official Links */}
              <div className="flex flex-wrap items-center gap-3 border-b border-slate-800 pb-4">
                {safeCodalHref(selectedLetter.codalUrl) && (
                  <a
                    href={safeCodalHref(selectedLetter.codalUrl)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-700 bg-[#0B111E] hover:bg-slate-800 text-slate-100"
                  >
                    <ExternalLink className="w-3.5 h-3.5 text-blue-400" />
                    <span>مشاهده در کدال</span>
                  </a>
                )}
                {safeCodalHref(selectedLetter.pdfUrl) && (
                  <a
                    href={safeCodalHref(selectedLetter.pdfUrl)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-700 bg-[#0B111E] hover:bg-slate-800 text-slate-100"
                  >
                    <FileText className="w-3.5 h-3.5 text-rose-400" />
                    <span>PDF</span>
                  </a>
                )}
                {safeCodalHref(selectedLetter.excelUrl) && (
                  <a
                    href={safeCodalHref(selectedLetter.excelUrl)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-700 bg-[#0B111E] hover:bg-slate-800 text-slate-100"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Excel</span>
                  </a>
                )}
                <span className="text-slate-400 mr-auto font-mono tabular-nums" dir="ltr">
                  {selectedLetter.publishedAtJalali || '—'}
                </span>
              </div>

              {/* Gemini Comparative Analysis */}
              <div className="space-y-2.5 border-b border-slate-800 pb-5">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="font-bold text-white">تحلیل تطبیقی با فضای کانال‌های تلگرام</h4>
                  <button
                    type="button"
                    disabled={analyzingAi}
                    onClick={() => void handleAnalyzeWithAi()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-semibold"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>{analyzingAi ? 'در حال تحلیل...' : selectedLetter.aiSummary ? 'به‌روزرسانی تحلیل' : 'تحلیل با Gemini'}</span>
                  </button>
                </div>
                {selectedLetter.aiSummary ? (
                  <p className="text-slate-200 leading-7 whitespace-pre-line">
                    {selectedLetter.aiSummary}
                  </p>
                ) : (
                  <p className="text-slate-400 leading-relaxed">
                    هنوز تحلیلی ثبت نشده است. با کلیک روی «تحلیل با Gemini»، محتوای این اطلاعیه با پیام‌های کانال‌های شما مقایسه می‌شود.
                  </p>
                )}
              </div>

              {/* Structured SQL Metric Calibration */}
              <form onSubmit={handleSaveManualMetrics} className="space-y-3 border-b border-slate-800 pb-5">
                <div className="flex items-center justify-between">
                  <h4 className="font-bold text-white">ثبت یا کالیبراسیون دستی ارقام (SQL)</h4>
                  {selectedLetter.metrics?.dataOrigin === 'MANUAL_CALIBRATION' && (
                    <span className="text-amber-300 font-semibold">محافظت‌شده (دستی)</span>
                  )}
                </div>
                <p className="text-slate-400 leading-relaxed">
                  فیلدهای خالی به‌عنوان ناموجود (<span className="font-mono">null</span>) ذخیره می‌شوند و هرگز به صفر تبدیل نمی‌شوند.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="space-y-1">
                    <span className="text-slate-400">دوره مالی / گزارش</span>
                    <input
                      type="text"
                      value={periodLabel}
                      onChange={(e) => setPeriodLabel(e.target.value)}
                      placeholder="مثال: منتهی به ۱۴۰۵/۰۸/۳۰"
                      className="w-full bg-[#0B111E] border border-slate-700 rounded-md px-2.5 py-1.5 text-slate-100"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-400">فروش / درآمد ماهانه</span>
                    <input
                      type="number"
                      step="any"
                      value={monthlyRevenue}
                      onChange={(e) => setMonthlyRevenue(e.target.value)}
                      placeholder="ناموجود"
                      className="w-full bg-[#0B111E] border border-slate-700 rounded-md px-2.5 py-1.5 font-mono text-slate-100"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-400">فروش تجمعی</span>
                    <input
                      type="number"
                      step="any"
                      value={cumulativeRevenue}
                      onChange={(e) => setCumulativeRevenue(e.target.value)}
                      placeholder="ناموجود"
                      className="w-full bg-[#0B111E] border border-slate-700 rounded-md px-2.5 py-1.5 font-mono text-slate-100"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-400">رشد ماهانه (٪)</span>
                    <input
                      type="number"
                      step="any"
                      value={revenueMomPct}
                      onChange={(e) => setRevenueMomPct(e.target.value)}
                      placeholder="ناموجود"
                      className="w-full bg-[#0B111E] border border-slate-700 rounded-md px-2.5 py-1.5 font-mono text-slate-100"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-400">رشد سالانه (٪)</span>
                    <input
                      type="number"
                      step="any"
                      value={revenueYoyPct}
                      onChange={(e) => setRevenueYoyPct(e.target.value)}
                      placeholder="ناموجود"
                      className="w-full bg-[#0B111E] border border-slate-700 rounded-md px-2.5 py-1.5 font-mono text-slate-100"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-400">سود هر سهم (EPS)</span>
                    <input
                      type="number"
                      step="any"
                      value={epsReported}
                      onChange={(e) => setEpsReported(e.target.value)}
                      placeholder="ناموجود"
                      className="w-full bg-[#0B111E] border border-slate-700 rounded-md px-2.5 py-1.5 font-mono text-slate-100"
                    />
                  </label>
                  <label className="space-y-1 sm:col-span-2">
                    <span className="text-slate-400">تغییر EPS (٪)</span>
                    <input
                      type="number"
                      step="any"
                      value={epsChangePct}
                      onChange={(e) => setEpsChangePct(e.target.value)}
                      placeholder="ناموجود"
                      className="w-full bg-[#0B111E] border border-slate-700 rounded-md px-2.5 py-1.5 font-mono text-slate-100"
                    />
                  </label>
                </div>
                <button
                  type="submit"
                  disabled={savingMetrics}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md border border-slate-700 bg-[#0B111E] hover:bg-slate-800 disabled:opacity-50 text-slate-100 font-semibold"
                >
                  {savingMetrics ? 'در حال ذخیره...' : 'ذخیره ارقام دستی'}
                </button>
              </form>

              {/* Plain Extracted Text Preview */}
              <div className="space-y-2">
                <h4 className="font-bold text-white">متن خام استخراج‌شده از کدال</h4>
                {loadingDetails ? (
                  <p className="text-slate-400">در حال استعلام صفحه اطلاعیه...</p>
                ) : detailPlainText ? (
                  <p className="text-slate-300 leading-7 whitespace-pre-wrap bg-[#0B111E] border border-slate-800 rounded-lg p-3 max-h-60 overflow-y-auto">
                    {detailPlainText}
                  </p>
                ) : (
                  <p className="text-slate-500">
                    {detailError || 'متن قابل استخراجی دریافت نشد.'}
                  </p>
                )}
              </div>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
};
