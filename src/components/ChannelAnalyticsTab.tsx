import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Award,
  BarChart3,
  CheckCircle2,
  Clock,
  Globe,
  RefreshCw,
  Search,
  Sparkles,
  TrendingUp,
  X,
} from 'lucide-react';
import type {
  AnalyticsOverviewResponse,
  ChannelEvaluationHistoryItem,
  ChannelScoreItem,
  MarketSnapshotItem,
} from '../types';

interface ChannelAnalyticsTabProps {
  authFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onToast: (msg: string) => void;
}

type DomainFilter = 'all' | 'bourse' | 'gold_fx';
type TierFilter = 'all' | 'verified';

function formatSigned(val: number | null | undefined, digits = 1, suffix = ''): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const sign = val > 0 ? '+' : '';
  return `${sign}${val.toFixed(digits)}${suffix}`;
}

function scoreColorClass(score: number | null | undefined): string {
  if (score === null || score === undefined) return 'text-slate-400';
  if (score >= 62) return 'text-emerald-400';
  if (score < 45) return 'text-rose-400';
  return 'text-amber-300';
}

function biasLabel(bias: ChannelScoreItem['dominantBias']): { text: string; cls: string } {
  switch (bias) {
    case 'bullish':
      return { text: 'صعودی', cls: 'text-emerald-400' };
    case 'bearish':
      return { text: 'نزولی', cls: 'text-rose-400' };
    default:
      return { text: 'خنثی', cls: 'text-slate-300' };
  }
}

function horizonLabel(h: string): string {
  if (h === '3d') return '۳ روزه';
  if (h === '7d') return '۷ روزه';
  return '۲۴ ساعته';
}

function statusLabel(status: ChannelEvaluationHistoryItem['evaluationStatus']): {
  text: string;
  cls: string;
} {
  if (status === 'COMPLETED' || status === 'evaluated') {
    return { text: 'تکمیل‌شده', cls: 'text-emerald-400' };
  }
  if (status === 'MISSING_DATA' || status === 'skipped_holiday') {
    return { text: 'داده ناموجود', cls: 'text-amber-300' };
  }
  if (status === 'INVALID') {
    return { text: 'نامعتبر', cls: 'text-rose-400' };
  }
  return { text: 'در انتظار داده واقعی', cls: 'text-slate-400' };
}

function freshnessLabel(freshness?: 'ACTIVE' | 'STALE' | 'UNAVAILABLE'): {
  text: string;
  cls: string;
} {
  if (freshness === 'ACTIVE') return { text: 'به‌روز', cls: 'text-emerald-400' };
  if (freshness === 'STALE') return { text: 'منقضی', cls: 'text-amber-300' };
  return { text: 'ناموجود', cls: 'text-slate-400' };
}

function sessionStatusLabel(status?: 'OPEN' | 'CLOSED' | 'UNKNOWN'): string {
  if (status === 'OPEN') return 'باز';
  if (status === 'CLOSED') return 'تعطیل';
  return 'نامشخص';
}

function formatCategorizedError(data: any, fallback: string): string {
  const msg = data?.error || fallback;
  if (data?.errorCategory === 'DB_ERROR') return `خطای پایگاه‌داده: ${msg}`;
  if (data?.errorCategory === 'MARKET_FEED_ERROR') return `خطای فید بازار: ${msg}`;
  if (data?.errorCategory === 'SCORING_ERROR') return `خطای منطق امتیازدهی: ${msg}`;
  return msg;
}

function detectTehranWeekend(isoDate: string): boolean {
  try {
    const weekday = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Tehran',
      weekday: 'short',
    }).format(new Date(isoDate));
    return weekday === 'Thu' || weekday === 'Fri';
  } catch {
    return false;
  }
}

export const ChannelAnalyticsTab: React.FC<ChannelAnalyticsTabProps> = ({
  authFetch,
  onToast,
}) => {
  const [domain, setDomain] = useState<DomainFilter>('all');
  const [tier, setTier] = useState<TierFilter>('all');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  const [overview, setOverview] = useState<AnalyticsOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [localError, setLocalError] = useState<string | null>(null);

  // Batch sync progress
  const [syncingBatches, setSyncingBatches] = useState(false);
  const [syncProgress, setSyncProgress] = useState<{
    syncedTotal: number;
    remaining: number;
    initialTotal: number;
  } | null>(null);

  // Manual EOD bar state
  const [selectedReportId, setSelectedReportId] = useState<string>('');
  const [tedpixInput, setTedpixInput] = useState('');
  const [equalWeightInput, setEqualWeightInput] = useState('');
  const [usdFreeInput, setUsdFreeInput] = useState('');
  const [gold18kInput, setGold18kInput] = useState('');
  const [isBourseClosed, setIsBourseClosed] = useState(false);
  const [savingReality, setSavingReality] = useState(false);
  const [autoFetchingReality, setAutoFetchingReality] = useState(false);
  const [autoFetchNote, setAutoFetchNote] = useState<string | null>(null);
  const [recalculating, setRecalculating] = useState(false);

  // Chart hover state
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  // Slide-over drawer state
  const [selectedChannelId, setSelectedChannelId] = useState<string | null>(null);
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [drawerError, setDrawerError] = useState<string | null>(null);
  const [drawerData, setDrawerData] = useState<{
    channel: ChannelScoreItem;
    history: ChannelEvaluationHistoryItem[];
  } | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchInput.trim()), 280);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const fetchOverview = useCallback(async () => {
    try {
      setLoading(true);
      setLocalError(null);
      const params = new URLSearchParams({
        domain,
        tier,
        search: debouncedSearch,
      });
      const res = await authFetch(`/api/analytics/overview?${params.toString()}`);
      const data = await res.json();
      if (!res.ok) {
        setLocalError(formatCategorizedError(data, 'امکان دریافت داده‌های تحلیلی وجود ندارد.'));
        return;
      }
      setOverview(data as AnalyticsOverviewResponse);
    } catch {
      setLocalError('ارتباط با سرویس تحلیل تاریخی موقتاً برقرار نشد.');
    } finally {
      setLoading(false);
    }
  }, [authFetch, domain, tier, debouncedSearch]);

  useEffect(() => {
    fetchOverview();
  }, [fetchOverview]);

  // Sync EOD inputs when selected snapshot changes
  const selectedSnapshot: MarketSnapshotItem | null = useMemo(() => {
    if (!overview?.snapshots?.length) return null;
    return (
      overview.snapshots.find((s) => s.reportId === selectedReportId) ||
      overview.snapshots[0]
    );
  }, [overview, selectedReportId]);

  useEffect(() => {
    if (!selectedSnapshot) return;
    if (!selectedReportId) {
      setSelectedReportId(selectedSnapshot.reportId);
    }
    setTedpixInput(
      selectedSnapshot.tedpixChangePct !== null ? String(selectedSnapshot.tedpixChangePct) : ''
    );
    setEqualWeightInput(
      selectedSnapshot.equalWeightChangePct !== null
        ? String(selectedSnapshot.equalWeightChangePct)
        : ''
    );
    setUsdFreeInput(
      selectedSnapshot.usdFreeChangePct !== null ? String(selectedSnapshot.usdFreeChangePct) : ''
    );
    setGold18kInput(
      selectedSnapshot.gold18kChangePct !== null ? String(selectedSnapshot.gold18kChangePct) : ''
    );
    const closedDefault =
      selectedSnapshot.bourseSessionStatus
        ? selectedSnapshot.bourseSessionStatus === 'CLOSED'
        : selectedSnapshot.actualSource === 'manual_eod' || selectedSnapshot.actualSource === 'api'
          ? selectedSnapshot.isBourseClosed
          : selectedSnapshot.isBourseClosed || detectTehranWeekend(selectedSnapshot.reportTimestamp);
    setIsBourseClosed(closedDefault);
    setAutoFetchNote(null);
  }, [selectedSnapshot, selectedReportId]);

  const handleBatchSync = async () => {
    if (syncingBatches) return;
    setSyncingBatches(true);
    setLocalError(null);
    let totalSynced = 0;
    let initialTotal = 0;

    try {
      for (let step = 0; step < 25; step++) {
        const res = await authFetch('/api/analytics/sync', { method: 'POST' });
        const data = await res.json();
        if (!res.ok) {
          setLocalError(data?.error || 'همگام‌سازی سوابق تحلیلی ناموفق بود.');
          break;
        }

        if (step === 0) {
          initialTotal = Number(data.totalUnsyncedBeforeBatch || data.syncedCount || 0);
        }
        totalSynced += Number(data.syncedCount || 0);
        const remaining = Number(data.remainingCount || 0);
        setSyncProgress({
          syncedTotal: totalSynced,
          remaining,
          initialTotal: Math.max(initialTotal, totalSynced + remaining),
        });

        if (data.done || remaining === 0 || Number(data.syncedCount || 0) === 0) {
          break;
        }
      }

      if (totalSynced > 0) {
        onToast(`${totalSynced} گزارش با موفقیت به مخزن تحلیل تاریخی منتقل شد.`);
      } else {
        onToast('همه گزارش‌های موجود از قبل همگام‌سازی شده‌اند.');
      }
      await fetchOverview();
    } catch {
      setLocalError('خطا در همگام‌سازی مرحله‌ای گزارش‌ها.');
    } finally {
      setSyncingBatches(false);
      setSyncProgress(null);
    }
  };

  const handleSaveMarketReality = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSnapshot) return;
    setSavingReality(true);
    setLocalError(null);
    try {
      const res = await authFetch('/api/analytics/market-reality', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reportId: selectedSnapshot.reportId,
          tedpixChangePct: isBourseClosed || tedpixInput.trim() === '' ? null : Number(tedpixInput),
          equalWeightChangePct:
            isBourseClosed || equalWeightInput.trim() === '' ? null : Number(equalWeightInput),
          usdFreeChangePct: usdFreeInput.trim() === '' ? null : Number(usdFreeInput),
          gold18kChangePct: gold18kInput.trim() === '' ? null : Number(gold18kInput),
          isBourseClosed,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        onToast(data?.error || 'خطا در ثبت واقعیت بازار');
        return;
      }
      onToast('اعداد واقعی پایان روز ثبت و امتیاز کانال‌ها بازمحاسبه شد.');
      await fetchOverview();
    } catch {
      onToast('خطا در ارتباط با سرور هنگام ثبت واقعیت بازار');
    } finally {
      setSavingReality(false);
    }
  };

  const handleAutoFetchMarketReality = async () => {
    if (autoFetchingReality) return;
    setAutoFetchingReality(true);
    setAutoFetchNote(null);
    try {
      const res = await authFetch('/api/analytics/auto-market-reality', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reportId: selectedSnapshot?.reportId,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        onToast(data?.error || 'دریافت خودکار داده‌های بازار ناموفق بود.');
        return;
      }
      if (data?.partialWarning) {
        setAutoFetchNote(String(data.partialWarning));
      }
      onToast(data?.message || 'داده‌های واقعی بازار بروزرسانی شد.');
      await fetchOverview();
    } catch {
      onToast('خطا در ارتباط با سرور هنگام دریافت خودکار داده‌های بازار');
    } finally {
      setAutoFetchingReality(false);
    }
  };

  const handleRecalculate = async () => {
    setRecalculating(true);
    try {
      const res = await authFetch('/api/analytics/recalculate', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        onToast(data?.error || 'خطا در بازمحاسبه امتیازها');
        return;
      }
      onToast('ارزیابی چندافقی و رتبه‌بندی کانال‌ها بروزرسانی شد.');
      await fetchOverview();
    } catch {
      onToast('خطا در بازمحاسبه امتیاز کانال‌ها');
    } finally {
      setRecalculating(false);
    }
  };

  const openChannelDrawer = async (channelId: string) => {
    setSelectedChannelId(channelId);
    setDrawerLoading(true);
    setDrawerError(null);
    setDrawerData(null);
    try {
      const res = await authFetch(`/api/analytics/channels/${encodeURIComponent(channelId)}`);
      const data = await res.json();
      if (!res.ok) {
        setDrawerError(data?.error || 'دریافت تاریخچه کانال ناموفق بود.');
        return;
      }
      setDrawerData(data);
    } catch {
      setDrawerError('خطا در دریافت سوابق ارزیابی کانال.');
    } finally {
      setDrawerLoading(false);
    }
  };

  useEffect(() => {
    if (!selectedChannelId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedChannelId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedChannelId]);

  // SVG Chart Series (chronological oldest -> newest)
  const chartSeries = useMemo(() => {
    const raw = overview?.snapshots ? [...overview.snapshots].reverse() : [];
    return raw.map((s, idx) => {
      const actualBourse =
        !s.isBourseClosed && (s.tedpixChangePct !== null || s.equalWeightChangePct !== null)
          ? [s.tedpixChangePct, s.equalWeightChangePct]
              .filter((v): v is number => v !== null)
              .reduce((a, b, _, arr) => a + b / arr.length, 0)
          : null;
      const actualGoldFx =
        s.usdFreeChangePct !== null || s.gold18kChangePct !== null
          ? [s.usdFreeChangePct, s.gold18kChangePct]
              .filter((v): v is number => v !== null)
              .reduce((a, b, _, arr) => a + b / arr.length, 0)
          : null;

      return {
        idx,
        reportId: s.reportId,
        label: s.periodLabel,
        isBourseClosed: s.isBourseClosed,
        bourseConsensus: s.bourseScore,
        goldFxConsensus: s.goldFxScore,
        actualBourse,
        actualGoldFx,
        // Normalize actual % returns onto -100..100 axis for visual overlay (1.5% bourse ~ 75 score, 2.0% gold ~ 75 score)
        actualBourseScaled:
          actualBourse !== null ? Math.max(-100, Math.min(100, (actualBourse / 2.0) * 100)) : null,
        actualGoldFxScaled:
          actualGoldFx !== null ? Math.max(-100, Math.min(100, (actualGoldFx / 2.5) * 100)) : null,
      };
    });
  }, [overview]);

  const chartW = 640;
  const chartH = 220;
  const padL = 40;
  const padR = 20;
  const padT = 18;
  const padB = 30;
  const plotW = chartW - padL - padR;
  const plotH = chartH - padT - padB;

  const yForVal = (val: number) => {
    const clamped = Math.max(-100, Math.min(100, val));
    return padT + ((100 - clamped) / 200) * plotH;
  };
  const xForIndex = (idx: number, total: number) =>
    total <= 1 ? padL + plotW / 2 : padL + (idx / (total - 1)) * plotW;

  const activePoint =
    hoverIdx !== null ? chartSeries[hoverIdx] : chartSeries[chartSeries.length - 1] || null;

  const trendDelta = overview?.trendDelta;
  const channels = overview?.channels ?? [];
  const snapshots = overview?.snapshots ?? [];

  return (
    <div className="space-y-6">
      {/* Header Bar */}
      <section className="bg-[#111827] border border-slate-800 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Award className="w-5 h-5 text-blue-400 shrink-0" />
            <h2 className="text-base font-bold text-white">تحلیل، رتبه‌بندی و دقت تاریخی کانال‌ها</h2>
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            سنجش دقت پیش‌بینی کانال‌ها در افق‌های ۲۴ ساعته، ۳ روزه و ۷ روزه با ترکیب ۷۵٪ واقعیت پایان روز و ۲۵٪ اجماع بازار
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handleBatchSync}
            disabled={syncingBatches}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-700 bg-[#0B111E] hover:bg-slate-800 disabled:opacity-50 text-xs font-medium text-slate-200 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncingBatches ? 'animate-spin' : ''}`} />
            <span>
              {syncingBatches ? 'در حال همگام‌سازی...' : 'همگام‌سازی گزارش‌های جدید'}
            </span>
          </button>

          <button
            type="button"
            onClick={handleRecalculate}
            disabled={recalculating || snapshots.length === 0}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-semibold text-white transition-colors"
          >
            <Sparkles className={`w-3.5 h-3.5 ${recalculating ? 'animate-pulse' : ''}`} />
            <span>{recalculating ? 'در حال محاسبه...' : 'بروزرسانی ارزیابی کانال‌ها'}</span>
          </button>
        </div>
      </section>

      {/* Batch Sync Progress Indicator */}
      {syncProgress && (
        <section className="bg-[#111827] border border-slate-800 rounded-xl p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-300">
            <span>در حال انتقال و کالیبراسیون دسته‌ای گزارش‌ها (بسته‌های ۵تایی)...</span>
            <span className="font-mono tabular-nums text-blue-400">
              {syncProgress.syncedTotal} ثبت‌شده · {syncProgress.remaining} باقیمانده
            </span>
          </div>
          <div className="h-1.5 w-full bg-[#0B111E] rounded-full overflow-hidden">
            <div
              className="h-full bg-blue-600 transition-all duration-300"
              style={{
                width: `${
                  syncProgress.initialTotal > 0
                    ? Math.min(100, Math.round((syncProgress.syncedTotal / syncProgress.initialTotal) * 100))
                    : 100
                }%`,
              }}
            />
          </div>
        </section>
      )}

      {/* Component-Level Error Banner */}
      {localError && (
        <div className="bg-rose-950/30 border border-rose-800 rounded-xl p-4 flex items-center justify-between gap-4 text-xs text-rose-200">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{localError}</span>
          </div>
          <button
            type="button"
            onClick={fetchOverview}
            className="px-3 py-1.5 rounded-lg border border-rose-700 hover:bg-rose-900/40 text-rose-100 shrink-0"
          >
            تلاش مجدد
          </button>
        </div>
      )}

      {/* Initial Loading Skeleton */}
      {loading && !overview && (
        <section className="bg-[#111827] border border-slate-800 rounded-xl p-5 space-y-3">
          {Array.from({ length: 5 }).map((_, i) => (
            <div
              key={i}
              className="h-12 bg-[#0B111E] border border-slate-800/70 rounded-lg animate-pulse"
            />
          ))}
        </section>
      )}

      {/* Empty State */}
      {!loading && overview?.isEmpty && (
        <section className="bg-[#111827] border border-slate-800 rounded-xl p-8 text-center space-y-4">
          <div className="mx-auto w-11 h-11 rounded-xl bg-blue-600/10 border border-blue-500/20 flex items-center justify-center">
            <BarChart3 className="w-5 h-5 text-blue-400" />
          </div>
          <div className="max-w-lg mx-auto space-y-2">
            <h3 className="text-sm font-bold text-white">
              هنوز سابقه تحلیلی برای مقایسه و رتبه‌بندی ثبت نشده است
            </h3>
            <p className="text-xs text-slate-400 leading-relaxed">
              با کلیک بر دکمه زیر، گزارش‌های قبلی شما به‌صورت دسته‌ای به موتور ارزیابی منتقل می‌شوند. همچنین پس از تولید هر گزارش جدید، موضع تک‌تک کانال‌ها به‌صورت خودکار ثبت و امتیازدهی خواهد شد.
            </p>
          </div>
          <button
            type="button"
            onClick={handleBatchSync}
            disabled={syncingBatches}
            className="inline-flex items-center gap-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white px-5 py-2.5 rounded-lg text-xs font-semibold transition-colors"
          >
            <RefreshCw className={`w-4 h-4 ${syncingBatches ? 'animate-spin' : ''}`} />
            <span>
              {syncingBatches
                ? 'در حال همگام‌سازی گزارش‌ها...'
                : 'ارزیابی و همگام‌سازی تحلیل‌های موجود'}
            </span>
          </button>
        </section>
      )}

      {/* Populated View */}
      {overview && !overview.isEmpty && (
        <>
          {/* Manual + Auto EOD Market Reality Bar */}
          <section className="bg-[#111827] border border-slate-800 rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
              <div className="space-y-0.5">
                <h3 className="text-sm font-bold text-white">
                  ثبت واقعیت پایان روز بازار (EOD Calibration)
                </h3>
                <p className="text-xs text-slate-400">
                  دریافت خودکار شاخص بورس و نرخ طلا/ارز یا درج تکمیلی دستی برای شکستن حلقه اجماع و اعمال وزن ۷۵٪ واقعیت
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                {selectedSnapshot && (
                  <div className="flex flex-wrap items-center gap-3 text-xs font-mono tabular-nums text-slate-400">
                    <span>
                      منشأ:{' '}
                      <span
                        className={
                          selectedSnapshot.dataOrigin === 'MANUAL_CALIBRATION' ||
                          selectedSnapshot.actualSource === 'manual_eod'
                            ? 'text-emerald-400'
                            : selectedSnapshot.actualSource === 'api'
                              ? 'text-blue-400'
                              : 'text-amber-300'
                        }
                      >
                        {selectedSnapshot.dataOrigin === 'MANUAL_CALIBRATION' ||
                        selectedSnapshot.actualSource === 'manual_eod'
                          ? 'کالیبراسیون دستی (محافظت‌شده)'
                          : selectedSnapshot.actualSource === 'api'
                            ? 'خودکار (API)'
                            : 'در انتظار داده واقعی'}
                      </span>
                    </span>
                    <span className="text-slate-600" aria-hidden="true">·</span>
                    <span>
                      بورس:{' '}
                      <span className="text-slate-200">
                        {sessionStatusLabel(
                          selectedSnapshot.bourseSessionStatus ||
                            (selectedSnapshot.isBourseClosed ? 'CLOSED' : 'UNKNOWN')
                        )}
                      </span>{' '}
                      <span className={freshnessLabel(selectedSnapshot.bourseFreshness).cls}>
                        ({freshnessLabel(selectedSnapshot.bourseFreshness).text})
                      </span>
                    </span>
                    <span className="text-slate-600" aria-hidden="true">·</span>
                    <span>
                      طلا/ارز:{' '}
                      <span className={freshnessLabel(selectedSnapshot.goldFxFreshness).cls}>
                        {freshnessLabel(selectedSnapshot.goldFxFreshness).text}
                      </span>
                    </span>
                  </div>
                )}

                <button
                  type="button"
                  onClick={handleAutoFetchMarketReality}
                  disabled={autoFetchingReality || !selectedSnapshot}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-blue-500/40 bg-[#0B111E] hover:bg-slate-800 disabled:opacity-50 text-xs font-medium text-blue-300 transition-colors whitespace-nowrap shrink-0"
                >
                  <Globe className={`w-3.5 h-3.5 ${autoFetchingReality ? 'animate-spin' : ''}`} />
                  <span>
                    {autoFetchingReality ? 'در حال دریافت...' : 'دریافت خودکار داده‌های بازار'}
                  </span>
                </button>
              </div>
            </div>

            {autoFetchNote && (
              <div className="bg-[#0B111E] border border-amber-700/60 rounded-lg px-3.5 py-2.5 text-xs text-amber-200 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                <span>{autoFetchNote}</span>
              </div>
            )}

            {overview?.evaluationStatusCounts && (
              <div className="flex flex-wrap items-center gap-4 text-[11px] font-mono tabular-nums text-slate-400 bg-[#0B111E] border border-slate-800/80 rounded-lg px-3.5 py-2">
                <span className="text-emerald-400">
                  تکمیل‌شده: {overview.evaluationStatusCounts.COMPLETED}
                </span>
                <span className="text-slate-300">
                  در انتظار: {overview.evaluationStatusCounts.PENDING}
                </span>
                <span className="text-amber-300">
                  داده ناموجود: {overview.evaluationStatusCounts.MISSING_DATA}
                </span>
                <span className="text-rose-400">
                  نامعتبر: {overview.evaluationStatusCounts.INVALID}
                </span>
                {selectedSnapshot?.algorithmVersion && (
                  <span className="mr-auto text-slate-500">
                    نسخه الگوریتم: {selectedSnapshot.algorithmVersion}
                  </span>
                )}
              </div>
            )}

            <form onSubmit={handleSaveMarketReality} className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                <div className="md:col-span-4 space-y-1.5">
                  <label className="block text-xs text-slate-300">بازه گزارش (۱۵ اسنپ‌شات اخیر)</label>
                  <select
                    value={selectedSnapshot?.reportId || ''}
                    onChange={(e) => setSelectedReportId(e.target.value)}
                    className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-blue-500"
                  >
                    {snapshots.map((snap) => (
                      <option key={snap.reportId} value={snap.reportId}>
                        {snap.periodLabel} ·{' '}
                        {snap.dataOrigin === 'MANUAL_CALIBRATION' || snap.actualSource === 'manual_eod'
                          ? snap.isBourseClosed
                            ? 'دستی (بورس تعطیل)'
                            : 'کالیبراسیون دستی'
                          : snap.actualSource === 'api'
                            ? snap.isBourseClosed
                              ? 'خودکار (بورس تعطیل)'
                              : 'خودکار (API)'
                            : 'در انتظار داده واقعی'}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="md:col-span-2 space-y-1.5">
                  <label className="block text-xs text-slate-300">شاخص کل (%)</label>
                  <input
                    type="number"
                    step="0.01"
                    dir="ltr"
                    disabled={isBourseClosed}
                    value={isBourseClosed ? '' : tedpixInput}
                    onChange={(e) => setTedpixInput(e.target.value)}
                    placeholder={isBourseClosed ? 'تعطیل' : '+1.25'}
                    className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-3 py-2 text-xs font-mono tabular-nums text-slate-100 disabled:opacity-40 focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div className="md:col-span-2 space-y-1.5">
                  <label className="block text-xs text-slate-300">شاخص هم‌وزن (%)</label>
                  <input
                    type="number"
                    step="0.01"
                    dir="ltr"
                    disabled={isBourseClosed}
                    value={isBourseClosed ? '' : equalWeightInput}
                    onChange={(e) => setEqualWeightInput(e.target.value)}
                    placeholder={isBourseClosed ? 'تعطیل' : '+0.85'}
                    className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-3 py-2 text-xs font-mono tabular-nums text-slate-100 disabled:opacity-40 focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div className="md:col-span-2 space-y-1.5">
                  <label className="block text-xs text-slate-300">دلار آزاد (%)</label>
                  <input
                    type="number"
                    step="0.01"
                    dir="ltr"
                    value={usdFreeInput}
                    onChange={(e) => setUsdFreeInput(e.target.value)}
                    placeholder="-0.60"
                    className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-3 py-2 text-xs font-mono tabular-nums text-slate-100 focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div className="md:col-span-2 space-y-1.5">
                  <label className="block text-xs text-slate-300">طلای ۱۸ عیار (%)</label>
                  <input
                    type="number"
                    step="0.01"
                    dir="ltr"
                    value={gold18kInput}
                    onChange={(e) => setGold18kInput(e.target.value)}
                    placeholder="+1.40"
                    className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-3 py-2 text-xs font-mono tabular-nums text-slate-100 focus:outline-none focus:border-blue-500"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={isBourseClosed}
                    onChange={(e) => setIsBourseClosed(e.target.checked)}
                    className="rounded border-slate-700 bg-[#0B111E] text-blue-600 focus:ring-blue-500"
                  />
                  <span>بازار سهام در این روز تعطیل بوده است (پنج‌شنبه، جمعه یا تعطیل رسمی)</span>
                </label>

                <button
                  type="submit"
                  disabled={savingReality || !selectedSnapshot}
                  className="inline-flex items-center gap-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-xs font-semibold transition-colors"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>{savingReality ? 'در حال ثبت...' : 'ثبت و بازمحاسبه امتیازها'}</span>
                </button>
              </div>
            </form>
          </section>

          {/* Inter-Period Trend Delta Cards */}
          {overview.latestSnapshot && trendDelta && (
            <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-[#111827] border border-slate-800 rounded-xl p-4 space-y-1.5">
                <div className="text-xs text-slate-400">اجماع بورس (تغییر بین‌دوره‌ای)</div>
                <div className="flex items-baseline justify-between">
                  <span className="font-mono tabular-nums text-lg font-bold text-white">
                    {formatSigned(overview.latestSnapshot.bourseScore, 0)}
                  </span>
                  <span
                    className={`font-mono tabular-nums text-xs inline-flex items-center gap-0.5 ${
                      trendDelta.bourseDelta > 0
                        ? 'text-emerald-400'
                        : trendDelta.bourseDelta < 0
                          ? 'text-rose-400'
                          : 'text-slate-400'
                    }`}
                  >
                    {trendDelta.bourseDelta > 0 && <ArrowUpRight className="w-3.5 h-3.5" />}
                    {trendDelta.bourseDelta < 0 && <ArrowDownRight className="w-3.5 h-3.5" />}
                    {formatSigned(trendDelta.bourseDelta, 1)}
                  </span>
                </div>
                <div className="text-xs text-slate-400 font-mono tabular-nums">
                  {overview.latestSnapshot.isBourseClosed
                    ? 'بورس تعطیل'
                    : overview.latestSnapshot.tedpixChangePct !== null
                      ? `شاخص کل واقعی: ${formatSigned(overview.latestSnapshot.tedpixChangePct, 2, '%')}`
                      : 'واقعیت پایان روز ثبت نشده'}
                </div>
              </div>

              <div className="bg-[#111827] border border-slate-800 rounded-xl p-4 space-y-1.5">
                <div className="text-xs text-slate-400">اجماع طلا و ارز (تغییر بین‌دوره‌ای)</div>
                <div className="flex items-baseline justify-between">
                  <span className="font-mono tabular-nums text-lg font-bold text-white">
                    {formatSigned(overview.latestSnapshot.goldFxScore, 0)}
                  </span>
                  <span
                    className={`font-mono tabular-nums text-xs inline-flex items-center gap-0.5 ${
                      trendDelta.goldFxDelta > 0
                        ? 'text-emerald-400'
                        : trendDelta.goldFxDelta < 0
                          ? 'text-rose-400'
                          : 'text-slate-400'
                    }`}
                  >
                    {trendDelta.goldFxDelta > 0 && <ArrowUpRight className="w-3.5 h-3.5" />}
                    {trendDelta.goldFxDelta < 0 && <ArrowDownRight className="w-3.5 h-3.5" />}
                    {formatSigned(trendDelta.goldFxDelta, 1)}
                  </span>
                </div>
                <div className="text-xs text-slate-400 font-mono tabular-nums">
                  {overview.latestSnapshot.usdFreeChangePct !== null ||
                  overview.latestSnapshot.gold18kChangePct !== null
                    ? `دلار ${formatSigned(overview.latestSnapshot.usdFreeChangePct, 2, '%')} · طلا ${formatSigned(overview.latestSnapshot.gold18kChangePct, 2, '%')}`
                    : 'واقعیت طلا/ارز ثبت نشده'}
                </div>
              </div>

              <div className="bg-[#111827] border border-slate-800 rounded-xl p-4 space-y-1.5">
                <div className="text-xs text-slate-400">ریسک کلان و ژئوپلیتیک</div>
                <div className="flex items-baseline justify-between">
                  <span className="font-mono tabular-nums text-lg font-bold text-rose-300">
                    {overview.latestSnapshot.macroRiskScore.toFixed(0)}%
                  </span>
                  <span
                    className={`font-mono tabular-nums text-xs ${
                      trendDelta.macroRiskDelta > 0
                        ? 'text-rose-400'
                        : trendDelta.macroRiskDelta < 0
                          ? 'text-emerald-400'
                          : 'text-slate-400'
                    }`}
                  >
                    {formatSigned(trendDelta.macroRiskDelta, 1)}
                  </span>
                </div>
                <div className="text-xs text-slate-400 truncate">
                  {overview.latestSnapshot.periodLabel}
                </div>
              </div>

              <div className="bg-[#111827] border border-slate-800 rounded-xl p-4 space-y-1.5">
                <div className="text-xs text-slate-400">صنعت پیشرو اخیر</div>
                <div className="text-base font-bold text-white truncate">
                  {trendDelta.leadingSector}
                </div>
                <div className="text-xs text-slate-400 truncate">
                  {trendDelta.previousLeadingSector
                    ? `بازه قبل: ${trendDelta.previousLeadingSector}`
                    : 'نخستین بازه ثبت‌شده'}
                </div>
              </div>
            </section>
          )}

          {/* Trend Comparison SVG Chart */}
          <section className="bg-[#111827] border border-slate-800 rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-blue-400 shrink-0" />
                <h3 className="text-sm font-bold text-white">
                  مقایسه روند اجماع پیش‌بینی‌ها با بازده واقعی بازار
                </h3>
              </div>
              <div className="flex flex-wrap items-center gap-4 text-xs text-slate-400">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-0.5 bg-blue-500 inline-block" />
                  <span>اجماع بورس</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-0.5 bg-amber-500 inline-block" />
                  <span>اجماع طلا و ارز</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-emerald-400 inline-block" />
                  <span>واقعیت ثبت‌شده بورس</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-rose-400 inline-block" />
                  <span>واقعیت ثبت‌شده طلا/ارز</span>
                </span>
              </div>
            </div>

            <div className="w-full overflow-hidden" dir="ltr">
              <svg
                viewBox={`0 0 ${chartW} ${chartH}`}
                className="w-full h-56 select-none"
                role="img"
                aria-label="نمودار مقایسه روند اجماع و واقعیت بازار"
              >
                {[100, 50, 0, -50, -100].map((tick) => {
                  const y = yForVal(tick);
                  return (
                    <g key={tick}>
                      <line
                        x1={padL}
                        x2={chartW - padR}
                        y1={y}
                        y2={y}
                        stroke={tick === 0 ? '#475569' : '#1e293b'}
                        strokeDasharray={tick === 0 ? '4 3' : undefined}
                        strokeWidth={1}
                      />
                      <text
                        x={padL - 6}
                        y={y + 3}
                        textAnchor="end"
                        fill="#64748b"
                        fontSize="10"
                        fontFamily="JetBrains Mono, monospace"
                      >
                        {tick > 0 ? `+${tick}` : tick}
                      </text>
                    </g>
                  );
                })}

                {chartSeries.length > 1 && (
                  <>
                    <polyline
                      fill="none"
                      stroke="#3b82f6"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      points={chartSeries
                        .map(
                          (d, i) =>
                            `${xForIndex(i, chartSeries.length).toFixed(1)},${yForVal(d.bourseConsensus).toFixed(1)}`
                        )
                        .join(' ')}
                    />
                    <polyline
                      fill="none"
                      stroke="#f59e0b"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      points={chartSeries
                        .map(
                          (d, i) =>
                            `${xForIndex(i, chartSeries.length).toFixed(1)},${yForVal(d.goldFxConsensus).toFixed(1)}`
                        )
                        .join(' ')}
                    />
                  </>
                )}

                {chartSeries.map((d, i) => {
                  const x = xForIndex(i, chartSeries.length);
                  const isActive = activePoint?.reportId === d.reportId;
                  return (
                    <g
                      key={d.reportId}
                      onMouseEnter={() => setHoverIdx(i)}
                      onMouseLeave={() => setHoverIdx(null)}
                      className="cursor-pointer"
                    >
                      {isActive && (
                        <line
                          x1={x}
                          x2={x}
                          y1={padT}
                          y2={chartH - padB}
                          stroke="#334155"
                          strokeWidth="1"
                        />
                      )}
                      <circle
                        cx={x}
                        cy={yForVal(d.bourseConsensus)}
                        r={isActive ? 4.5 : 3}
                        fill="#3b82f6"
                      />
                      <circle
                        cx={x}
                        cy={yForVal(d.goldFxConsensus)}
                        r={isActive ? 4.5 : 3}
                        fill="#f59e0b"
                      />
                      {d.actualBourseScaled !== null && (
                        <circle
                          cx={x}
                          cy={yForVal(d.actualBourseScaled)}
                          r={isActive ? 5 : 3.5}
                          fill="#34d399"
                          stroke="#0B111E"
                          strokeWidth="1"
                        />
                      )}
                      {d.actualGoldFxScaled !== null && (
                        <circle
                          cx={x}
                          cy={yForVal(d.actualGoldFxScaled)}
                          r={isActive ? 5 : 3.5}
                          fill="#fb7185"
                          stroke="#0B111E"
                          strokeWidth="1"
                        />
                      )}
                      <rect
                        x={x - 16}
                        y={padT}
                        width={32}
                        height={plotH}
                        fill="transparent"
                      />
                    </g>
                  );
                })}
              </svg>
            </div>

            {activePoint && (
              <div className="border-t border-slate-800 pt-3 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-300">
                <span className="font-mono tabular-nums text-slate-400">{activePoint.label}</span>
                <div className="flex flex-wrap items-center gap-4 font-mono tabular-nums">
                  <span className="text-blue-400">
                    اجماع بورس: {formatSigned(activePoint.bourseConsensus, 0)}
                  </span>
                  <span className="text-amber-400">
                    اجماع طلا/ارز: {formatSigned(activePoint.goldFxConsensus, 0)}
                  </span>
                  <span className="text-emerald-400">
                    واقعیت بورس:{' '}
                    {activePoint.isBourseClosed
                      ? 'تعطیل'
                      : formatSigned(activePoint.actualBourse, 2, '%')}
                  </span>
                  <span className="text-rose-400">
                    واقعیت طلا/ارز: {formatSigned(activePoint.actualGoldFx, 2, '%')}
                  </span>
                </div>
              </div>
            )}
          </section>

          {/* Channel Leaderboard Section */}
          <section className="bg-[#111827] border border-slate-800 rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
              <div className="flex flex-wrap items-center gap-2">
                {(
                  [
                    { id: 'all', label: 'همه حوزه‌ها' },
                    { id: 'bourse', label: 'بورس تهران' },
                    { id: 'gold_fx', label: 'طلا و ارز' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setDomain(tab.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                      domain === tab.id
                        ? 'bg-blue-600 text-white'
                        : 'bg-[#0B111E] text-slate-400 hover:text-slate-100 border border-slate-800'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}

                <span className="text-slate-700 mx-1" aria-hidden="true">
                  |
                </span>

                {(
                  [
                    { id: 'all', label: 'همه کانال‌ها' },
                    { id: 'verified', label: 'فقط تاییدشده (۸+ سیگنال)' },
                  ] as const
                ).map((tTab) => (
                  <button
                    key={tTab.id}
                    type="button"
                    onClick={() => setTier(tTab.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                      tier === tTab.id
                        ? 'bg-slate-800 text-white border border-slate-700'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {tTab.label}
                  </button>
                ))}
              </div>

              <div className="relative w-full sm:w-64">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute right-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="جستجوی نام کانال..."
                  className="w-full bg-[#0B111E] border border-slate-800 rounded-lg pr-8 pl-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-blue-500"
                />
              </div>
            </div>

            {channels.length === 0 ? (
              <div className="py-10 text-center space-y-2 text-xs text-slate-400">
                <p className="text-slate-300 font-medium">
                  هنوز امتیازی برای کانال‌ها با فیلتر انتخابی ثبت نشده است.
                </p>
                <p className="max-w-lg mx-auto leading-relaxed">
                  در گزارش‌های قدیمی بدون مواضع تفکیک‌شده، مواضع ساختگی به کانال‌ها نسبت داده نمی‌شود. با تولید گزارش جدید از تب «گزارش‌های تحلیلی»، مواضع هر کانال استخراج و پس از ثبت بازه‌های متوالی امتیازدهی می‌شود.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-right border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 text-xs text-slate-400">
                      <th className="py-3 px-3 font-medium">کانال / منبع</th>
                      <th className="py-3 px-3 font-medium">امتیاز کل</th>
                      <th className="py-3 px-3 font-medium">دقت بورس</th>
                      <th className="py-3 px-3 font-medium">دقت طلا و ارز</th>
                      <th className="py-3 px-3 font-medium">دقت جهتی</th>
                      <th className="py-3 px-3 font-medium">گرایش غالب</th>
                      <th className="py-3 px-3 font-medium">وضعیت و شواهد</th>
                      <th className="py-3 px-3 font-medium">وزن در جمینای</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80 text-xs">
                    {channels.map((ch) => {
                      const delta =
                        ch.previousOverallScore !== null
                          ? Number((ch.overallScore - ch.previousOverallScore).toFixed(1))
                          : null;
                      const bias = biasLabel(ch.dominantBias);
                      const tierText =
                        ch.confidenceTier === 'verified' ? 'تاییدشده' : 'ارزیابی اولیه';

                      return (
                        <tr
                          key={ch.channelId}
                          onClick={() => openChannelDrawer(ch.channelId)}
                          className="hover:bg-[#0B111E]/70 cursor-pointer transition-colors"
                        >
                          <td className="py-3.5 px-3">
                            <div className="flex items-center gap-1.5 font-semibold text-white">
                              {ch.channelId.startsWith('web:') && (
                                <Globe className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                              )}
                              <span>{ch.channelTitle}</span>
                            </div>
                            <div className="font-mono text-[11px] text-slate-400" dir="ltr">
                              {ch.channelId.startsWith('web:')
                                ? `سایت · ${ch.channelId.replace(/^web:/, '')}`
                                : ch.channelId}
                            </div>
                          </td>

                          <td className="py-3.5 px-3 font-mono tabular-nums whitespace-nowrap">
                            <span className={`font-bold text-sm ${scoreColorClass(ch.overallScore)}`}>
                              {ch.overallScore.toFixed(1)}
                            </span>
                            {delta !== null && Math.abs(delta) >= 0.05 && (
                              <span
                                className={`mr-1.5 text-[11px] ${
                                  delta > 0 ? 'text-emerald-400' : 'text-rose-400'
                                }`}
                              >
                                ({formatSigned(delta, 1)})
                              </span>
                            )}
                          </td>

                          <td className="py-3.5 px-3 font-mono tabular-nums whitespace-nowrap">
                            <span className={scoreColorClass(ch.bourseScore)}>
                              {ch.bourseScore.toFixed(1)}
                            </span>
                            <span className="text-slate-500 mx-1">·</span>
                            <span className="text-slate-400">{ch.bourseSignals.toFixed(1)}</span>
                          </td>

                          <td className="py-3.5 px-3 font-mono tabular-nums whitespace-nowrap">
                            <span className={scoreColorClass(ch.goldFxScore)}>
                              {ch.goldFxScore.toFixed(1)}
                            </span>
                            <span className="text-slate-500 mx-1">·</span>
                            <span className="text-slate-400">{ch.goldFxSignals.toFixed(1)}</span>
                          </td>

                          <td className="py-3.5 px-3 font-mono tabular-nums text-slate-200 whitespace-nowrap">
                            {ch.directionalHitRate.toFixed(1)}%
                          </td>

                          <td className={`py-3.5 px-3 font-medium whitespace-nowrap ${bias.cls}`}>
                            {bias.text}
                          </td>

                          <td className="py-3.5 px-3 text-slate-300 whitespace-nowrap">
                            <span>{tierText}</span>
                            <span className="mx-1.5 text-slate-600" aria-hidden="true">
                              ·
                            </span>
                            <span className="font-mono tabular-nums text-slate-400">
                              {ch.evaluatedSignals.toFixed(1)} سیگنال
                            </span>
                          </td>

                          <td className="py-3.5 px-3 font-mono tabular-nums text-slate-300 whitespace-nowrap">
                            <span title="بورس">بورس {ch.boursePromptWeight.toFixed(2)}x</span>
                            <span className="mx-1.5 text-slate-600" aria-hidden="true">
                              ·
                            </span>
                            <span title="طلا و ارز">طلا {ch.goldFxPromptWeight.toFixed(2)}x</span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      {/* Channel Detail History Slide-Over Drawer */}
      {selectedChannelId && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/70 backdrop-blur-xs"
          onClick={() => setSelectedChannelId(null)}
          role="dialog"
          aria-modal="true"
          aria-label="جزئیات تاریخچه پیش‌بینی کانال"
        >
          <aside
            className="w-full max-w-2xl bg-[#111827] border-r border-slate-800 h-full flex flex-col shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-5 border-b border-slate-800 flex items-start justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-xs text-slate-400">
                  {selectedChannelId.startsWith('web:') ? (
                    <Globe className="w-4 h-4 text-emerald-400 shrink-0" />
                  ) : (
                    <Clock className="w-4 h-4 text-blue-400 shrink-0" />
                  )}
                  <span>
                    {selectedChannelId.startsWith('web:')
                      ? 'تاریخچه ارزیابی سایت تحلیلی'
                      : 'تاریخچه ارزیابی چندافقی کانال'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono" dir="ltr">
                    {selectedChannelId.startsWith('web:')
                      ? selectedChannelId.replace(/^web:/, '')
                      : selectedChannelId}
                  </span>
                </div>
                <h2 className="text-base font-bold text-white">
                  {drawerData?.channel?.channelTitle || selectedChannelId}
                </h2>
              </div>

              <button
                type="button"
                onClick={() => setSelectedChannelId(null)}
                className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
                aria-label="بستن جزئیات کانال"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-5">
              {drawerLoading && (
                <div className="space-y-3">
                  {Array.from({ length: 4 }).map((_, i) => (
                    <div
                      key={i}
                      className="h-16 bg-[#0B111E] border border-slate-800 rounded-lg animate-pulse"
                    />
                  ))}
                </div>
              )}

              {drawerError && (
                <div className="border border-rose-800 bg-rose-950/30 rounded-lg p-4 text-xs text-rose-200">
                  {drawerError}
                </div>
              )}

              {drawerData && (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-[#0B111E] border border-slate-800 rounded-xl p-4 text-xs">
                    <div className="space-y-1">
                      <div className="text-slate-400">امتیاز کل</div>
                      <div
                        className={`font-mono tabular-nums text-base font-bold ${scoreColorClass(drawerData.channel.overallScore)}`}
                      >
                        {drawerData.channel.overallScore.toFixed(1)}
                      </div>
                    </div>
                    <div className="space-y-1">
                      <div className="text-slate-400">امتیاز بورس</div>
                      <div
                        className={`font-mono tabular-nums text-base font-bold ${scoreColorClass(drawerData.channel.bourseScore)}`}
                      >
                        {drawerData.channel.bourseScore.toFixed(1)}
                      </div>
                    </div>
                    <div className="space-y-1">
                      <div className="text-slate-400">امتیاز طلا و ارز</div>
                      <div
                        className={`font-mono tabular-nums text-base font-bold ${scoreColorClass(drawerData.channel.goldFxScore)}`}
                      >
                        {drawerData.channel.goldFxScore.toFixed(1)}
                      </div>
                    </div>
                    <div className="space-y-1">
                      <div className="text-slate-400">نرخ دقت جهتی</div>
                      <div className="font-mono tabular-nums text-base font-bold text-white">
                        {drawerData.channel.directionalHitRate.toFixed(1)}%
                      </div>
                    </div>
                  </div>

                  <div className="space-y-3">
                    {drawerData.history.length === 0 ? (
                      <div className="py-10 text-center text-xs text-slate-400">
                        هنوز ارزیابی بازه‌ای برای این کانال ثبت نشده است.
                      </div>
                    ) : (
                      drawerData.history.map((item) => {
                        const st = statusLabel(item.evaluationStatus);
                        return (
                          <div
                            key={item.id}
                            className="border-b border-slate-800 pb-3.5 last:border-b-0 space-y-2 text-xs"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2 text-slate-200 font-medium">
                                <span>{item.periodLabel || item.reportId}</span>
                                <span className="text-slate-600" aria-hidden="true">
                                  ·
                                </span>
                                <span className="text-blue-400">{horizonLabel(item.horizon)}</span>
                                <span className="text-slate-600" aria-hidden="true">
                                  ·
                                </span>
                                <span className={st.cls}>{st.text}</span>
                                {item.algorithmVersion && (
                                  <>
                                    <span className="text-slate-600" aria-hidden="true">
                                      ·
                                    </span>
                                    <span className="text-slate-500 font-mono text-[10px]">
                                      {item.algorithmVersion}
                                    </span>
                                  </>
                                )}
                                {item.isContrarianHit && (
                                  <>
                                    <span className="text-slate-600" aria-hidden="true">
                                      ·
                                    </span>
                                    <span className="text-emerald-400 font-semibold">
                                      خلاف اجماع موفق (+۵)
                                    </span>
                                  </>
                                )}
                              </div>

                              <span
                                className={`font-mono tabular-nums font-bold ${scoreColorClass(item.periodAccuracyScore)}`}
                              >
                                {item.periodAccuracyScore !== null
                                  ? `امتیاز ${item.periodAccuracyScore.toFixed(1)}`
                                  : 'در انتظار'}
                              </span>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-slate-400 font-mono tabular-nums">
                              <div>
                                موضع بورس:{' '}
                                <span className="text-slate-200">
                                  {formatSigned(item.bourseStance, 2)}
                                </span>{' '}
                                / واقعیت:{' '}
                                <span className="text-slate-200">
                                  {formatSigned(item.realizedBoursePct, 2, '%')}
                                </span>
                              </div>
                              <div>
                                موضع طلا/ارز:{' '}
                                <span className="text-slate-200">
                                  {formatSigned(item.goldFxStance, 2)}
                                </span>{' '}
                                / واقعیت:{' '}
                                <span className="text-slate-200">
                                  {formatSigned(item.realizedGoldFxPct, 2, '%')}
                                </span>
                              </div>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </>
              )}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
};
