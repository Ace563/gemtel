import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  ChevronDown,
  ChevronUp,
  Play,
  RefreshCw,
  Save,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import type {
  BrsApiEodOverviewResponse,
  BrsApiEodRunView,
  BrsApiEodSessionOverride,
} from '../types';

interface BrsApiEodPanelProps {
  authFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onToast: (msg: string) => void;
}

const RUN_STATUS_FA: Record<string, string> = {
  in_progress: 'در حال اجرا',
  completed: 'تکمیل‌شده',
  partial: 'نیمه‌تکمیل',
  paused_budget: 'متوقف (سقف سهمیه)',
  paused_rate_limit: 'متوقف (محدودیت نرخ)',
  skipped_not_configured: 'کلید تنظیم نشده',
  skipped_holiday: 'تعطیل بازار',
  failed: 'ناموفق',
};

const ITEM_STATUS_FA: Record<string, string> = {
  pending: 'در انتظار',
  cache_hit: 'کش تازه',
  succeeded: 'موفق',
  failed: 'ناموفق',
  skipped_budget: 'رزرو دستی / سقف',
  skipped_rate_limit: 'محدودیت نرخ',
  skipped_timeout: 'Timeout (بدون Retry)',
};

const ERROR_CODE_FA: Record<string, string> = {
  not_configured: 'کلید BRSAPI_KEY تنظیم نشده',
  invalid_key: 'کلید نامعتبر (401 / خطای ارائه‌دهنده)',
  http_403: 'عدم دسترسی (403)',
  rate_limited_429: 'محدودیت نرخ سرور (429)',
  rate_limit_5min: 'سقف پنجره ۵ دقیقه‌ای',
  timeout: 'Timeout مبهم (بدون Retry)',
  service_disabled: 'سرویس غیرفعال',
  reserved_for_manual: 'حفظ رزرو دستی',
  daily_quota_exhausted: 'پایان سهمیه روزانه',
  invalid_json: 'پاسخ JSON نامعتبر',
  empty_response: 'پاسخ خالی',
  stale_or_incomplete: 'پاسخ قدیمی/ناقص (جایگزین نشد)',
  network_error: 'خطای شبکه',
  http_error: 'خطای HTTP',
};

function statusTextColor(status: string): string {
  if (status === 'completed' || status === 'succeeded' || status === 'cache_hit') return 'text-emerald-400';
  if (status === 'partial' || status === 'paused_budget' || status === 'paused_rate_limit' || status === 'skipped_not_configured') {
    return 'text-amber-400';
  }
  if (status === 'failed' || status === 'skipped_timeout') return 'text-rose-400';
  return 'text-slate-400';
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export const BrsApiEodPanel: React.FC<BrsApiEodPanelProps> = ({ authFetch, onToast }) => {
  const [overview, setOverview] = useState<BrsApiEodOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [enabled, setEnabled] = useState(true);
  const [runHour, setRunHour] = useState(13);
  const [runMinute, setRunMinute] = useState(45);
  const [holidays, setHolidays] = useState<string[]>([]);
  const [newHoliday, setNewHoliday] = useState('');
  const [sessionOverrides, setSessionOverrides] = useState<Record<string, BrsApiEodSessionOverride>>({});

  const [saving, setSaving] = useState(false);
  const [runningNow, setRunningNow] = useState(false);
  const [forcingRun, setForcingRun] = useState(false);
  const [confirmForce, setConfirmForce] = useState(false);
  const [showRejected, setShowRejected] = useState(false);
  const [expandedRunId, setExpandedRunId] = useState<number | null>(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await authFetch('/api/market/eod/overview');
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'خطا در دریافت وضعیت EOD');
      }
      const typed = data as BrsApiEodOverviewResponse;
      setOverview(typed);
      setEnabled(typed.config.enabled);
      setRunHour(typed.config.runHour);
      setRunMinute(typed.config.runMinute);
      setHolidays(typed.config.holidays || []);
      setSessionOverrides(typed.config.sessionOverrides || {});
    } catch (err: any) {
      setError(err?.message || 'خطا در بارگذاری وضعیت مصرف خودکار BrsApi');
    } finally {
      setLoading(false);
    }
  }, [authFetch]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const handleSaveConfig = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await authFetch('/api/market/eod/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled,
          runHour: Math.max(0, Math.min(23, Math.floor(runHour))),
          runMinute: Math.max(0, Math.min(59, Math.floor(runMinute))),
          holidays,
          sessionOverrides,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'خطا در ذخیره تنظیمات EOD');
      }
      onToast('تنظیمات زمان‌بندی تطبیقی EOD ذخیره شد.');
      await loadOverview();
    } catch (err: any) {
      setError(err?.message || 'خطا در ذخیره تنظیمات');
    } finally {
      setSaving(false);
    }
  };

  const handleAddHoliday = () => {
    const cleaned = newHoliday.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleaned)) {
      setError('فرمت تاریخ تعطیلی باید YYYY-MM-DD باشد (مثلاً 2026-03-21).');
      return;
    }
    setError(null);
    if (!holidays.includes(cleaned)) {
      setHolidays([...holidays, cleaned].sort());
    }
    setNewHoliday('');
  };

  const handleRunNow = async () => {
    setRunningNow(true);
    setError(null);
    try {
      const res = await authFetch('/api/market/eod/run-now', { method: 'POST' });
      const data = await res.json();
      if (res.status === 409) {
        onToast('یک اجرای EOD هم‌اکنون در حال انجام است.');
      } else if (!res.ok) {
        throw new Error(data.error || 'خطا در اجرای EOD');
      } else if (data.alreadyCompleted) {
        onToast(`اجرای روزانه امروز قبلاً ثبت شده (${RUN_STATUS_FA[data.status] || data.status}).`);
      } else {
        onToast(`اجرای EOD با وضعیت «${RUN_STATUS_FA[data.status] || data.status}» پایان یافت.`);
      }
      await loadOverview();
    } catch (err: any) {
      setError(err?.message || 'خطا در اجرای هم‌اکنون EOD');
    } finally {
      setRunningNow(false);
    }
  };

  const handleForceRerun = async () => {
    setForcingRun(true);
    setConfirmForce(false);
    setError(null);
    try {
      const res = await authFetch('/api/market/eod/force-rerun', { method: 'POST' });
      const data = await res.json();
      if (res.status === 409) {
        onToast('قفل فعال است؛ پس از اتمام اجرای جاری دوباره تلاش کنید.');
      } else if (!res.ok) {
        throw new Error(data.error || 'خطا در اجرای مجدد اجباری');
      } else {
        onToast(`گزارش مستقل اجرای اجباری ثبت شد: ${RUN_STATUS_FA[data.status] || data.status}`);
      }
      await loadOverview();
    } catch (err: any) {
      setError(err?.message || 'خطا در اجرای مجدد اجباری');
    } finally {
      setForcingRun(false);
    }
  };

  const renderRunErrorBreakdown = (run: BrsApiEodRunView) => {
    const merged: Record<string, number> = {};
    if (run.errorCode) merged[run.errorCode] = (merged[run.errorCode] || 0) + 1;
    const svcs = run.summary?.services || {};
    for (const s of Object.values(svcs)) {
      for (const [k, v] of Object.entries(s.errorsByCode || {})) {
        merged[k] = (merged[k] || 0) + Number(v || 0);
      }
    }
    const entries = Object.entries(merged);
    if (entries.length === 0) return <span className="text-slate-500">—</span>;
    return (
      <span className="text-[11px] text-amber-300/90">
        {entries.map(([k, v]) => `${ERROR_CODE_FA[k] || k} (${v})`).join(' · ')}
      </span>
    );
  };

  return (
    <div className="bg-[#111827] border border-slate-800 rounded-xl p-5 space-y-5">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-800 pb-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <CalendarClock className="w-4 h-4 text-blue-400" />
            <span>مصرف خودکار روزانه BrsApi.ir (تطبیقی و قابل بازیابی)</span>
          </div>
          <p className="text-xs text-slate-400">
            منطقه زمانی <span className="font-mono text-slate-300">Asia/Tehran</span> · سیاست مستقل{' '}
            <span className="font-mono text-slate-300">۱۷ خودکار / ۳ دستی</span> صرفاً برای سه سرویس جزئیات نماد، تاریخچه و کندل‌استیک
            {overview?.schedule && (
              <>
                {' '}· اکنون: <span className="font-mono text-slate-300" dir="ltr">{overview.schedule.tehranNowLabel}</span>
              </>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadOverview()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>بروزرسانی</span>
          </button>

          <button
            type="button"
            disabled={runningNow || forcingRun}
            onClick={() => void handleRunNow()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-medium text-white transition-colors"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{runningNow ? 'در حال اجرا...' : 'اجرای هم‌اکنون EOD'}</span>
          </button>

          <button
            type="button"
            disabled={runningNow || forcingRun}
            onClick={() => setConfirmForce((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#0B111E] hover:bg-slate-800 disabled:opacity-50 border border-slate-700 text-xs text-amber-300 transition-colors"
          >
            <ShieldAlert className="w-3.5 h-3.5" />
            <span>اجرای مجدد اجباری</span>
          </button>
        </div>
      </div>

      {confirmForce && (
        <div className="bg-amber-950/30 border border-amber-700/60 rounded-lg p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-100">
          <span>
            اجرای مجدد اجباری یک گزارش مستقل با برچسب <span className="font-mono">manual_force</span> ثبت می‌کند و همچنان از سقف ۱۷ خودکار و رزرو ۳ دستی پیروی می‌کند. ادامه می‌دهید؟
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleForceRerun()}
              className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-medium"
            >
              تأیید و اجرا
            </button>
            <button
              type="button"
              onClick={() => setConfirmForce(false)}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
            >
              انصراف
            </button>
          </div>
        </div>
      )}

      {overview && !overview.configured && (
        <div className="bg-amber-950/25 border border-amber-700/50 rounded-lg p-3.5 flex items-start gap-2.5 text-xs text-amber-100/90">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div>
            کلید <span className="font-mono text-amber-200">BRSAPI_KEY</span> هنوز در Secrets سرور ثبت نشده است. اجراهای خودکار با وضعیت <span className="font-mono">skipped_not_configured</span> بدون مصرف سهمیه رد می‌شوند و مسیر مستقل کدال مسدود نمی‌گردد.
          </div>
        </div>
      )}

      {error && (
        <div className="border border-rose-800 bg-rose-950/30 rounded-lg p-3 text-xs text-rose-200 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {/* Schedule Config Row */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-6 bg-[#0B111E] border border-slate-800 rounded-lg p-4 space-y-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-200">زمان‌بندی تطبیقی بازار (تهران)</span>
            <label className="inline-flex items-center gap-2 cursor-pointer text-slate-300">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="rounded border-slate-600 bg-slate-900 text-blue-500 focus:ring-0"
              />
              <span>{enabled ? 'فعال' : 'غیرفعال'}</span>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs">
            <div className="flex items-center gap-2">
              <span className="text-slate-400">ساعت:</span>
              <input
                type="number"
                min={0}
                max={23}
                value={runHour}
                onChange={(e) => setRunHour(Number(e.target.value))}
                className="w-16 bg-[#111827] border border-slate-700 rounded px-2 py-1.5 text-center font-mono tabular-nums text-white"
              />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-slate-400">دقیقه:</span>
              <input
                type="number"
                min={0}
                max={59}
                value={runMinute}
                onChange={(e) => setRunMinute(Number(e.target.value))}
                className="w-16 bg-[#111827] border border-slate-700 rounded px-2 py-1.5 text-center font-mono tabular-nums text-white"
              />
            </div>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSaveConfig()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 transition-colors"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? 'در حال ذخیره...' : 'ذخیره'}</span>
            </button>
          </div>

          {overview?.schedule && (
            <div className="text-[11px] text-slate-400 pt-1 border-t border-slate-800/80 space-y-1">
              <div>
                امروز ({overview.schedule.tehranDateKey}):{' '}
                <span className={overview.schedule.isTradingDay ? 'text-emerald-400' : 'text-amber-400'}>
                  {overview.schedule.isTradingDay
                    ? `روز معاملاتی · ساعت مؤثر ${pad2(overview.schedule.effectiveRunHour)}:${pad2(overview.schedule.effectiveRunMinute)} IRST`
                    : overview.schedule.holidayReason || 'تعطیل بازار'}
                </span>
              </div>
              <div>
                اجرای بعدی: <span className="font-mono text-slate-300" dir="ltr">{overview.schedule.nextRunLabel}</span>
              </div>
            </div>
          )}
        </div>

        <div className="lg:col-span-6 bg-[#0B111E] border border-slate-800 rounded-lg p-4 space-y-3">
          <div className="text-xs font-semibold text-slate-200">تعطیلات رسمی و استثنای تقویم بازار</div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={newHoliday}
              onChange={(e) => setNewHoliday(e.target.value)}
              placeholder="YYYY-MM-DD (مثلاً 2026-03-21)"
              dir="ltr"
              className="flex-1 bg-[#111827] border border-slate-700 rounded px-2.5 py-1.5 text-xs font-mono text-slate-100 placeholder:text-slate-500"
            />
            <button
              type="button"
              onClick={handleAddHoliday}
              className="px-3 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 whitespace-nowrap"
            >
              افزودن تعطیلی
            </button>
          </div>
          <div className="text-[11px] text-slate-400 max-h-20 overflow-y-auto space-y-1">
            {holidays.length === 0 ? (
              <div className="text-slate-500">تعطیلی دستی ثبت نشده است (پنج‌شنبه و جمعه به‌صورت خودکار تعطیل لحاظ می‌شوند).</div>
            ) : (
              holidays.map((d) => (
                <div key={d} className="flex items-center justify-between font-mono text-slate-300 border-b border-slate-800/60 pb-0.5">
                  <span>{d}</span>
                  <button
                    type="button"
                    onClick={() => setHolidays(holidays.filter((x) => x !== d))}
                    className="text-slate-500 hover:text-rose-400 p-0.5"
                    aria-label={`حذف ${d}`}
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Real Per-Service Quota Table (reads actual registry values, zero hardcoded uniformity) */}
      {overview && overview.quotas.length > 0 && (
        <div className="space-y-2">
          <div className="text-xs font-semibold text-slate-200">سهمیه واقعی هر سرویس (برگرفته از رجیستری PostgreSQL)</div>
          <div className="overflow-x-auto border border-slate-800 rounded-lg bg-[#0B111E]">
            <table className="w-full text-xs border-collapse font-mono tabular-nums">
              <thead>
                <tr className="text-slate-500 border-b border-slate-800 text-right">
                  <th className="py-2 px-3">سرویس</th>
                  <th className="py-2 px-3 text-center">سقف روزانه</th>
                  <th className="py-2 px-3 text-center">سقف خودکار</th>
                  <th className="py-2 px-3 text-center">رزرو دستی</th>
                  <th className="py-2 px-3 text-center">مصرف خودکار / دستی</th>
                  <th className="py-2 px-3 text-center">باقی‌مانده کل / خودکار</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {overview.quotas.map((q) => (
                  <tr key={q.serviceId} className="hover:bg-slate-800/30">
                    <td className="py-2 px-3 text-right">
                      <div className="font-sans text-slate-100 font-medium">{q.displayNameFa}</div>
                      <div className="text-[11px] text-slate-500">{q.serviceId}</div>
                    </td>
                    <td className="py-2 px-3 text-center text-slate-200">{q.dailyLimit}</td>
                    <td className="py-2 px-3 text-center text-blue-300">{q.autoCap}</td>
                    <td className="py-2 px-3 text-center text-amber-300">{q.reservedManual}</td>
                    <td className="py-2 px-3 text-center text-slate-300">
                      {q.internalAutoUsed} / {q.internalManualUsed}
                    </td>
                    <td className="py-2 px-3 text-center">
                      <span className={q.remainingTotal > 0 ? 'text-emerald-400' : 'text-rose-400'}>
                        {q.remainingTotal}
                      </span>
                      <span className="text-slate-600"> / </span>
                      <span className={q.remainingAuto > 0 ? 'text-blue-300' : 'text-amber-400'}>
                        {q.remainingAuto}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Smart Queue Preview */}
      {overview && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-slate-200">
              پیش‌نمایش صف هوشمند EOD ({overview.previewQueue.length} نماد · کش AllSymbols: {overview.allSymbolsCachedCount})
            </span>
            {overview.previewRejected.length > 0 && (
              <button
                type="button"
                onClick={() => setShowRejected((v) => !v)}
                className="inline-flex items-center gap-1 text-amber-300 hover:text-amber-200"
              >
                <span>نامزدهای ردشده ({overview.previewRejected.length})</span>
                {showRejected ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>
            )}
          </div>

          {overview.previewQueue.length === 0 ? (
            <div className="border border-slate-800 rounded-lg bg-[#0B111E] p-4 text-xs text-slate-400">
              فعلاً نماد معتبری در صف EOD یافت نشد. پس از افزودن نماد به سبد آزمایشی، واچ‌لیست کدال یا همگام‌سازی AllSymbols، صف هوشمند اینجا نمایش داده می‌شود.
            </div>
          ) : (
            <div className="overflow-x-auto border border-slate-800 rounded-lg bg-[#0B111E] max-h-72 overflow-y-auto">
              <table className="w-full text-xs border-collapse">
                <thead className="sticky top-0 bg-[#0B111E] text-slate-500 border-b border-slate-800">
                  <tr>
                    <th className="py-2 px-3 text-right">نماد / insCode</th>
                    <th className="py-2 px-3 text-center font-mono">امتیاز</th>
                    <th className="py-2 px-3 text-right">تفکیک (سبد · کدال · گزارش · اخبار یکتا · لیدر)</th>
                    <th className="py-2 px-3 text-center">تازگی کش مستقل</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {overview.previewQueue.map((item) => (
                    <tr key={item.symbol} className="hover:bg-slate-800/30">
                      <td className="py-2 px-3">
                        <div className="font-semibold text-slate-100">{item.rawSymbol || item.symbol}</div>
                        <div className="text-[11px] font-mono text-slate-500" dir="ltr">
                          {item.insCode || '—'}
                        </div>
                      </td>
                      <td className="py-2 px-3 text-center font-mono tabular-nums text-blue-300 font-semibold">
                        {item.totalScore}
                      </td>
                      <td className="py-2 px-3 text-slate-300">
                        <div className="font-mono tabular-nums text-[11px] text-slate-200">
                          {item.breakdown.portfolio} · {item.breakdown.codalWatchlist} · {item.breakdown.reports} · {item.breakdown.uniqueNewsEvents} · {item.breakdown.sectorLeader}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate max-w-md">
                          {item.reasons.join(' · ')}
                        </div>
                      </td>
                      <td className="py-2 px-3 text-center text-[11px] font-mono">
                        <span className={item.cacheFresh.TSETMC_Symbol ? 'text-emerald-400' : 'text-slate-500'}>
                          Sym
                        </span>
                        <span className="text-slate-700"> · </span>
                        <span className={item.cacheFresh.TSETMC_History ? 'text-emerald-400' : 'text-slate-500'}>
                          Hist
                        </span>
                        <span className="text-slate-700"> · </span>
                        <span className={item.cacheFresh.TSETMC_Candlestick ? 'text-emerald-400' : 'text-slate-500'}>
                          Cndl
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {showRejected && overview.previewRejected.length > 0 && (
            <div className="border border-amber-800/50 rounded-lg bg-[#0B111E] p-3 text-xs space-y-1.5 max-h-44 overflow-y-auto">
              {overview.previewRejected.map((rej, idx) => (
                <div key={`${rej.normalized}-${idx}`} className="flex items-center justify-between gap-2 border-b border-slate-800/60 pb-1 last:border-b-0">
                  <span className="text-slate-200 font-medium">{rej.rawInput}</span>
                  <span className="text-amber-300/90 text-[11px]">{rej.reason}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Recent Runs History */}
      {overview && overview.runs.length > 0 && (
        <div className="space-y-2">
          <div className="text-xs font-semibold text-slate-200">تاریخچه اجراهای EOD</div>
          <div className="overflow-x-auto border border-slate-800 rounded-lg bg-[#0B111E]">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="text-slate-500 border-b border-slate-800 text-right">
                  <th className="py-2 px-3">تاریخ</th>
                  <th className="py-2 px-3">نوع</th>
                  <th className="py-2 px-3">وضعیت</th>
                  <th className="py-2 px-3 text-center font-mono">درخواست</th>
                  <th className="py-2 px-3">تفکیک خطاها</th>
                  <th className="py-2 px-3 text-center">جزئیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {overview.runs.map((run) => {
                  const isExp = expandedRunId === run.id;
                  return (
                    <React.Fragment key={run.id}>
                      <tr className="hover:bg-slate-800/30">
                        <td className="py-2 px-3 font-mono tabular-nums text-slate-300">{run.tehranDateKey}</td>
                        <td className="py-2 px-3 text-slate-300">
                          {run.runKind === 'manual_force' ? 'اجباری مستقل' : 'روزانه مشترک'}
                        </td>
                        <td className={`py-2 px-3 font-medium ${statusTextColor(run.status)}`}>
                          {RUN_STATUS_FA[run.status] || run.status}
                        </td>
                        <td className="py-2 px-3 text-center font-mono tabular-nums text-slate-200">
                          {run.summary?.totalRequestsSent ?? 0}
                        </td>
                        <td className="py-2 px-3">{renderRunErrorBreakdown(run)}</td>
                        <td className="py-2 px-3 text-center">
                          {run.items && run.items.length > 0 ? (
                            <button
                              type="button"
                              onClick={() => setExpandedRunId(isExp ? null : run.id)}
                              className="text-blue-400 hover:text-blue-300 text-[11px]"
                            >
                              {isExp ? 'بستن' : `${run.items.length} مورد`}
                            </button>
                          ) : (
                            <span className="text-slate-600">—</span>
                          )}
                        </td>
                      </tr>
                      {isExp && run.items && (
                        <tr>
                          <td colSpan={6} className="bg-[#070B14] px-4 py-3">
                            <div className="max-h-56 overflow-y-auto space-y-1 text-[11px] font-mono">
                              {run.items.map((it, idx) => (
                                <div
                                  key={`${run.id}-${it.symbol}-${it.serviceId}-${idx}`}
                                  className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/60 pb-1 last:border-b-0"
                                >
                                  <span className="text-slate-200 font-sans">
                                    {it.rawSymbol || it.symbol} · <span className="font-mono text-slate-400">{it.serviceId}</span>
                                  </span>
                                  <span className={statusTextColor(it.status)}>
                                    {ITEM_STATUS_FA[it.status] || it.status}
                                    {it.errorCode ? ` (${ERROR_CODE_FA[it.errorCode] || it.errorCode})` : ''}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
