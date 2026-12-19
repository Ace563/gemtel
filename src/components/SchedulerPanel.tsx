import React, { useEffect, useState } from 'react';
import {
  Clock,
  Play,
  RefreshCw,
  Lock,
  CheckCircle2,
  AlertTriangle,
  Calendar,
  Save,
  Server,
} from 'lucide-react';
import type {
  AutoScheduleConfig,
  AutoScheduleOverview,
  AutoScheduleTriggerSource,
  AutoScheduleType,
  SchedulerJobState,
} from '../types';

interface SchedulerPanelProps {
  jobState: SchedulerJobState | null;
  autoOverview: AutoScheduleOverview | null;
  currentUserUid?: string;
  loading: boolean;
  running: boolean;
  runningScheduleType: AutoScheduleType | null;
  savingConfig: boolean;
  onRunNow: () => Promise<void>;
  onRunAutoSchedule: (scheduleType: AutoScheduleType) => Promise<void>;
  onSaveAutoConfig: (patch: Partial<AutoScheduleConfig>) => Promise<void>;
  onRefreshState: () => Promise<void>;
}

const WEEKDAY_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 6, label: 'شنبه' },
  { value: 0, label: 'یکشنبه' },
  { value: 1, label: 'دوشنبه' },
  { value: 2, label: 'سه‌شنبه' },
  { value: 3, label: 'چهارشنبه' },
  { value: 4, label: 'پنج‌شنبه' },
  { value: 5, label: 'جمعه' },
];

const SCHEDULE_LABELS: Record<AutoScheduleType, { title: string; range: string }> = {
  news_sync: { title: 'همگام‌سازی اخبار', range: 'تلگرام · یوتیوب · وب' },
  daily: { title: 'تحلیل روزانه', range: 'بازه ۲۴ ساعته' },
  weekly: { title: 'تحلیل هفتگی', range: 'بازه ۷ روزه' },
  monthly: { title: 'تحلیل ماهانه', range: 'بازه ۳۰ روزه' },
};

const TRIGGER_LABELS: Record<AutoScheduleTriggerSource, string> = {
  server_cron: 'زمان‌بند داخلی سرور',
  cloud_scheduler: 'Cloud Scheduler',
  browser_catchup: 'جبران خودکار نشست',
  manual: 'اجرای دستی',
};

const NEWS_SYNC_INTERVAL_OPTIONS = [1, 2, 3, 6] as const;
const RUNTIME_SA_EMAIL = 'ais-sandbox@ais-europe-west2-315e4ef8f0a44.iam.gserviceaccount.com';

export const SchedulerPanel: React.FC<SchedulerPanelProps> = ({
  jobState,
  autoOverview,
  currentUserUid,
  loading,
  running,
  runningScheduleType,
  savingConfig,
  onRunNow,
  onRunAutoSchedule,
  onSaveAutoConfig,
  onRefreshState,
}) => {
  const cfg = autoOverview?.config;

  const [newsSyncEnabled, setNewsSyncEnabled] = useState(true);
  const [newsSyncIntervalHours, setNewsSyncIntervalHours] = useState(3);

  const [dailyEnabled, setDailyEnabled] = useState(true);
  const [dailyHour, setDailyHour] = useState(22);
  const [dailyMinute, setDailyMinute] = useState(0);

  const [weeklyEnabled, setWeeklyEnabled] = useState(true);
  const [weeklyWeekday, setWeeklyWeekday] = useState(5);
  const [weeklyHour, setWeeklyHour] = useState(22);
  const [weeklyMinute, setWeeklyMinute] = useState(15);

  const [monthlyEnabled, setMonthlyEnabled] = useState(true);
  const [monthlyJalaliDay, setMonthlyJalaliDay] = useState(1);
  const [monthlyHour, setMonthlyHour] = useState(22);
  const [monthlyMinute, setMonthlyMinute] = useState(30);

  const [syncSources, setSyncSources] = useState(true);
  const [runPaperTrading, setRunPaperTrading] = useState(true);
  const [copiedSa, setCopiedSa] = useState(false);

  useEffect(() => {
    if (!cfg) return;
    setNewsSyncEnabled(cfg.newsSyncEnabled);
    setNewsSyncIntervalHours(cfg.newsSyncIntervalHours || 3);
    setDailyEnabled(cfg.dailyEnabled);
    setDailyHour(cfg.dailyHour);
    setDailyMinute(cfg.dailyMinute);
    setWeeklyEnabled(cfg.weeklyEnabled);
    setWeeklyWeekday(cfg.weeklyWeekday);
    setWeeklyHour(cfg.weeklyHour);
    setWeeklyMinute(cfg.weeklyMinute);
    setMonthlyEnabled(cfg.monthlyEnabled);
    setMonthlyJalaliDay(cfg.monthlyJalaliDay);
    setMonthlyHour(cfg.monthlyHour);
    setMonthlyMinute(cfg.monthlyMinute);
    setSyncSources(cfg.syncSources);
    setRunPaperTrading(cfg.runPaperTrading);
  }, [cfg]);

  const handleSave = async () => {
    await onSaveAutoConfig({
      newsSyncEnabled,
      newsSyncIntervalHours,
      dailyEnabled,
      dailyHour,
      dailyMinute,
      weeklyEnabled,
      weeklyWeekday,
      weeklyHour,
      weeklyMinute,
      monthlyEnabled,
      monthlyJalaliDay,
      monthlyHour,
      monthlyMinute,
      syncSources,
      runPaperTrading,
    });
  };

  const handleCopySa = async () => {
    try {
      await navigator.clipboard.writeText(RUNTIME_SA_EMAIL);
      setCopiedSa(true);
      window.setTimeout(() => setCopiedSa(false), 2000);
    } catch {
      // Ignore clipboard error
    }
  };

  const unattendedRuns = (autoOverview?.runs || []).filter(
    (r) => r.triggerSource === 'server_cron' || r.triggerSource === 'cloud_scheduler'
  );
  const latestUnattendedRun = unattendedRuns[0];
  const needsIamPermission = Boolean(
    latestUnattendedRun &&
      latestUnattendedRun.status === 'failed' &&
      String(latestUnattendedRun.errorMessage || '').includes('PERMISSION_DENIED')
  );
  const displayUid = currentUserUid || '<FIREBASE_UID>';

  const isLockedActive = Boolean(
    jobState && jobState.status === 'running' && jobState.lockedUntilMs > Date.now()
  );

  const renderStatusLabel = () => {
    if (!jobState) return { text: 'آماده اجرا', color: 'text-slate-300', Icon: Clock };
    if (isLockedActive || jobState.status === 'running') {
      return { text: 'در حال اجرا (قفل فعال)', color: 'text-amber-400', Icon: Lock };
    }
    if (jobState.status === 'completed') {
      return { text: 'تکمیل شده', color: 'text-emerald-400', Icon: CheckCircle2 };
    }
    if (jobState.status === 'failed') {
      return { text: 'ناموفق در آخرین اجرا', color: 'text-rose-400', Icon: AlertTriangle };
    }
    return { text: 'آماده', color: 'text-slate-300', Icon: Clock };
  };

  const statusMeta = renderStatusLabel();
  const StatusIcon = statusMeta.Icon;

  const formatIso = (iso?: string | null) => {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleString('fa-IR', {
        timeZone: 'Asia/Tehran',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return iso;
    }
  };

  const formatTimeStr = (h: number, m: number) =>
    `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;

  const parseTimeInput = (
    val: string,
    setH: (v: number) => void,
    setM: (v: number) => void
  ) => {
    const [hh, mm] = val.split(':').map((x) => Number(x));
    if (Number.isInteger(hh) && hh >= 0 && hh <= 23) setH(hh);
    if (Number.isInteger(mm) && mm >= 0 && mm <= 59) setM(mm);
  };

  const anyBusy = running || runningScheduleType !== null || isLockedActive;

  return (
    <div className="space-y-5">
      {/* Tehran Clock & Global Auto-Pipeline Controls */}
      <section className="bg-[#111827] border border-slate-800 rounded-xl p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-800 pb-5">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
              <Calendar className="w-4 h-4 text-blue-400 shrink-0" />
              <span>ساعت و تقویم رسمی تهران</span>
              {autoOverview?.tehranNow && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-slate-200 font-medium">
                    {autoOverview.tehranNow.weekdayLabelFa} {autoOverview.tehranNow.jalaliDateLabel}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums text-blue-400 font-semibold" dir="ltr">
                    {autoOverview.tehranNow.tehranTimeLabel} IRST
                  </span>
                </>
              )}
            </div>
            <h2 className="text-base font-bold text-white">
              زمان‌بندی خودکار روزانه، هفتگی و ماهانه (بدون دخالت دستی)
            </h2>
            <p className="text-xs text-slate-400 max-w-2xl leading-relaxed">
              اخبار کانال‌ها، یوتیوب و سایت‌ها به‌صورت دوره‌ای هر چند ساعت بدون تولید گزارش همگام‌سازی می‌شوند و گزارش کامل تحلیلی در ساعت مقرر تهران تولید می‌شود؛ همچنین در صورت بسته‌بودن مرورگر، Cloud Scheduler و جبران خودکار هنگام ورود، اخبار و گزارش‌های جاافتاده را تکمیل می‌کنند.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={onRefreshState}
              disabled={loading || anyBusy}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-700 bg-[#0B111E] hover:bg-slate-800 text-slate-200 text-xs font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>بروزرسانی</span>
            </button>

            <button
              type="button"
              onClick={handleSave}
              disabled={savingConfig || anyBusy}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{savingConfig ? 'در حال ذخیره...' : 'ذخیره تنظیمات'}</span>
            </button>
          </div>
        </div>

        {/* Global Pipeline Step Options */}
        <div className="flex flex-wrap items-center justify-between gap-4 text-xs">
          <div className="flex flex-wrap items-center gap-6">
            <label className="inline-flex items-center gap-2 text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={syncSources}
                onChange={(e) => setSyncSources(e.target.checked)}
                className="rounded border-slate-700 bg-[#0B111E] text-blue-600 focus:ring-blue-500"
              />
              <span>همگام‌سازی خودکار تلگرام، یوتیوب و سایت‌ها پیش از تحلیل</span>
            </label>

            <label className="inline-flex items-center gap-2 text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={runPaperTrading}
                onChange={(e) => setRunPaperTrading(e.target.checked)}
                className="rounded border-slate-700 bg-[#0B111E] text-blue-600 focus:ring-blue-500"
              />
              <span>پردازش خودکار سبد آزمایشی پس از صدور گزارش</span>
            </label>
          </div>

          <div className="text-slate-400 font-mono tabular-nums">
            آخرین پایش سرور: {formatIso(cfg?.lastCheckedAt)}
          </div>
        </div>

        {needsIamPermission && (
          <div className="bg-[#0B111E] border border-amber-700/60 rounded-lg p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-amber-300 font-semibold">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>نیاز به مجوز Firestore برای آپدیت خودکار در نبود شما</span>
              </div>
              <p className="text-slate-300 leading-relaxed">
                آخرین اجرای خودکار سرور با خطای دسترسی Firestore مواجه شد. در کنسول Google Cloud (بخش IAM)، نقش{' '}
                <code dir="ltr" className="text-amber-300 font-mono">roles/datastore.user</code>{' '}
                را به سرویس‌اکانت زیر اختصاص دهید تا آپدیت خودکار هنگام بسته بودن مرورگر بدون خطا انجام شود:
              </p>
              <div dir="ltr" className="font-mono text-[11px] text-slate-200 break-all pt-0.5">
                {RUNTIME_SA_EMAIL}
              </div>
            </div>
            <button
              type="button"
              onClick={handleCopySa}
              className="px-3 py-1.5 rounded-lg border border-slate-700 bg-[#111827] hover:bg-slate-800 text-slate-200 font-medium whitespace-nowrap shrink-0 self-start lg:self-center"
            >
              {copiedSa ? 'کپی شد' : 'کپی ایمیل سرویس‌اکانت'}
            </button>
          </div>
        )}
      </section>

      {/* 4 Schedule Cards: Periodic News Sync, Daily, Weekly, Monthly */}
      <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        {/* Periodic News Sync Card */}
        <div className="bg-[#111827] border border-slate-800 rounded-xl p-5 flex flex-col justify-between gap-4">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-sm font-bold text-white">همگام‌سازی اخبار</h3>
                <div className="text-xs text-slate-400 mt-0.5">تلگرام · یوتیوب · وب (سبک)</div>
              </div>
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-200 cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  checked={newsSyncEnabled}
                  onChange={(e) => setNewsSyncEnabled(e.target.checked)}
                  className="rounded border-slate-700 bg-[#0B111E] text-blue-600"
                />
                <span>{newsSyncEnabled ? 'فعال' : 'غیرفعال'}</span>
              </label>
            </div>

            <div className="space-y-2 text-xs">
              <label className="block text-slate-400">بازه دریافت خودکار اخبار</label>
              <select
                value={newsSyncIntervalHours}
                onChange={(e) => setNewsSyncIntervalHours(Number(e.target.value))}
                className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-3 py-2 text-slate-100 focus:outline-none focus:border-blue-500"
              >
                {NEWS_SYNC_INTERVAL_OPTIONS.map((hrs) => (
                  <option key={hrs} value={hrs}>
                    هر {hrs} ساعت (به وقت تهران)
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="border-t border-slate-800 pt-3 flex items-center justify-between gap-2 text-xs">
            <span className="text-slate-400 truncate">
              نوبت بعدی: <span className="text-slate-200">{autoOverview?.nextRuns.newsSync || '—'}</span>
            </span>
            <button
              type="button"
              onClick={() => onRunAutoSchedule('news_sync')}
              disabled={anyBusy}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-[#0B111E] hover:bg-slate-800 text-slate-200 font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <Play className="w-3 h-3" />
              <span>{runningScheduleType === 'news_sync' ? 'در حال دریافت...' : 'دریافت فوری'}</span>
            </button>
          </div>
        </div>
        {/* Daily Card */}
        <div className="bg-[#111827] border border-slate-800 rounded-xl p-5 flex flex-col justify-between gap-4">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-sm font-bold text-white">تحلیل روزانه</h3>
                <div className="text-xs text-slate-400 mt-0.5">بازه ۲۴ ساعته · هر شب</div>
              </div>
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-200 cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  checked={dailyEnabled}
                  onChange={(e) => setDailyEnabled(e.target.checked)}
                  className="rounded border-slate-700 bg-[#0B111E] text-blue-600"
                />
                <span>{dailyEnabled ? 'فعال' : 'غیرفعال'}</span>
              </label>
            </div>

            <div className="space-y-2 text-xs">
              <label className="block text-slate-400">ساعت اجرا (به وقت تهران)</label>
              <input
                type="time"
                dir="ltr"
                value={formatTimeStr(dailyHour, dailyMinute)}
                onChange={(e) => parseTimeInput(e.target.value, setDailyHour, setDailyMinute)}
                className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-3 py-2 text-slate-100 font-mono tabular-nums focus:outline-none focus:border-blue-500"
              />
            </div>
          </div>

          <div className="border-t border-slate-800 pt-3 flex items-center justify-between gap-2 text-xs">
            <span className="text-slate-400 truncate">
              اجرای بعدی: <span className="text-slate-200">{autoOverview?.nextRuns.daily || '—'}</span>
            </span>
            <button
              type="button"
              onClick={() => onRunAutoSchedule('daily')}
              disabled={anyBusy}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-[#0B111E] hover:bg-slate-800 text-slate-200 font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <Play className="w-3 h-3" />
              <span>{runningScheduleType === 'daily' ? 'در حال اجرا...' : 'اجرای فوری'}</span>
            </button>
          </div>
        </div>

        {/* Weekly Card */}
        <div className="bg-[#111827] border border-slate-800 rounded-xl p-5 flex flex-col justify-between gap-4">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-sm font-bold text-white">تحلیل هفتگی</h3>
                <div className="text-xs text-slate-400 mt-0.5">بازه ۷ روزه · جمعه‌شب‌ها</div>
              </div>
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-200 cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  checked={weeklyEnabled}
                  onChange={(e) => setWeeklyEnabled(e.target.checked)}
                  className="rounded border-slate-700 bg-[#0B111E] text-blue-600"
                />
                <span>{weeklyEnabled ? 'فعال' : 'غیرفعال'}</span>
              </label>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="space-y-1.5">
                <label className="block text-slate-400">روز هفته</label>
                <select
                  value={weeklyWeekday}
                  onChange={(e) => setWeeklyWeekday(Number(e.target.value))}
                  className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-2.5 py-2 text-slate-100 focus:outline-none focus:border-blue-500"
                >
                  {WEEKDAY_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <label className="block text-slate-400">ساعت تهران</label>
                <input
                  type="time"
                  dir="ltr"
                  value={formatTimeStr(weeklyHour, weeklyMinute)}
                  onChange={(e) => parseTimeInput(e.target.value, setWeeklyHour, setWeeklyMinute)}
                  className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-2.5 py-2 text-slate-100 font-mono tabular-nums focus:outline-none focus:border-blue-500"
                />
              </div>
            </div>
          </div>

          <div className="border-t border-slate-800 pt-3 flex items-center justify-between gap-2 text-xs">
            <span className="text-slate-400 truncate">
              اجرای بعدی: <span className="text-slate-200">{autoOverview?.nextRuns.weekly || '—'}</span>
            </span>
            <button
              type="button"
              onClick={() => onRunAutoSchedule('weekly')}
              disabled={anyBusy}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-[#0B111E] hover:bg-slate-800 text-slate-200 font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <Play className="w-3 h-3" />
              <span>{runningScheduleType === 'weekly' ? 'در حال اجرا...' : 'اجرای فوری'}</span>
            </button>
          </div>
        </div>

        {/* Monthly Card */}
        <div className="bg-[#111827] border border-slate-800 rounded-xl p-5 flex flex-col justify-between gap-4">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-sm font-bold text-white">تحلیل ماهانه</h3>
                <div className="text-xs text-slate-400 mt-0.5">بازه ۳۰ روزه · تقویم شمسی</div>
              </div>
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-200 cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  checked={monthlyEnabled}
                  onChange={(e) => setMonthlyEnabled(e.target.checked)}
                  className="rounded border-slate-700 bg-[#0B111E] text-blue-600"
                />
                <span>{monthlyEnabled ? 'فعال' : 'غیرفعال'}</span>
              </label>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="space-y-1.5">
                <label className="block text-slate-400">روز ماه شمسی</label>
                <input
                  type="number"
                  min={1}
                  max={31}
                  dir="ltr"
                  value={monthlyJalaliDay}
                  onChange={(e) => setMonthlyJalaliDay(Math.max(1, Math.min(31, Number(e.target.value) || 1)))}
                  className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-2.5 py-2 text-slate-100 font-mono tabular-nums focus:outline-none focus:border-blue-500"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-slate-400">ساعت تهران</label>
                <input
                  type="time"
                  dir="ltr"
                  value={formatTimeStr(monthlyHour, monthlyMinute)}
                  onChange={(e) => parseTimeInput(e.target.value, setMonthlyHour, setMonthlyMinute)}
                  className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-2.5 py-2 text-slate-100 font-mono tabular-nums focus:outline-none focus:border-blue-500"
                />
              </div>
            </div>
          </div>

          <div className="border-t border-slate-800 pt-3 flex items-center justify-between gap-2 text-xs">
            <span className="text-slate-400 truncate">
              اجرای بعدی: <span className="text-slate-200">{autoOverview?.nextRuns.monthly || '—'}</span>
            </span>
            <button
              type="button"
              onClick={() => onRunAutoSchedule('monthly')}
              disabled={anyBusy}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-[#0B111E] hover:bg-slate-800 text-slate-200 font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <Play className="w-3 h-3" />
              <span>{runningScheduleType === 'monthly' ? 'در حال اجرا...' : 'اجرای فوری'}</span>
            </button>
          </div>
        </div>
      </section>

      {/* Auto Schedule Execution History */}
      <section className="bg-[#111827] border border-slate-800 rounded-xl p-6 space-y-4">
        <div className="flex items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div>
            <h3 className="text-sm font-bold text-white">تاریخچه اجراهای زمان‌بندی‌شده</h3>
            <p className="text-xs text-slate-400 mt-0.5">
              هر دوره با کلید یکتای PostgreSQL قفل می‌شود تا اجرای تکراری بین زمان‌بند داخلی و Cloud Scheduler رخ ندهد.
            </p>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-400">
            {autoOverview?.runs.length ?? 0} رکورد اخیر
          </span>
        </div>

        {!autoOverview || autoOverview.runs.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-400">
            هنوز اجرای زمان‌بندی‌شده‌ای ثبت نشده است. با رسیدن ساعت مقرر یا کلیک روی «اجرای فوری»، تاریخچه در این بخش نمایش داده می‌شود.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="pb-3 font-medium">زمان‌بندی</th>
                  <th className="pb-3 font-medium">کلید دوره</th>
                  <th className="pb-3 font-medium">منبع فراخوانی</th>
                  <th className="pb-3 font-medium">وضعیت</th>
                  <th className="pb-3 font-medium">خلاصه خروجی</th>
                  <th className="pb-3 font-medium">زمان شروع (تهران)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {autoOverview.runs.map((run) => {
                  const meta = SCHEDULE_LABELS[run.scheduleType];
                  return (
                    <tr key={run.id} className="align-top">
                      <td className="py-3 font-medium text-slate-200 whitespace-nowrap">
                        {meta.title} · {run.timeRange}
                      </td>
                      <td className="py-3 font-mono tabular-nums text-slate-400 whitespace-nowrap" dir="ltr">
                        {run.periodKey}
                      </td>
                      <td className="py-3 text-slate-300 whitespace-nowrap">
                        {TRIGGER_LABELS[run.triggerSource] || run.triggerSource}
                      </td>
                      <td className="py-3 whitespace-nowrap">
                        <span
                          className={
                            run.status === 'completed'
                              ? 'text-emerald-400 font-medium'
                              : run.status === 'failed'
                                ? 'text-rose-400 font-medium'
                                : 'text-amber-400 font-medium'
                          }
                        >
                          {run.status === 'completed'
                            ? 'تکمیل شده'
                            : run.status === 'failed'
                              ? 'ناموفق'
                              : 'در حال اجرا'}
                        </span>
                        {run.errorMessage && (
                          <div className="text-[11px] text-rose-400/90 mt-1 max-w-xs truncate" title={run.errorMessage}>
                            {run.errorMessage}
                          </div>
                        )}
                      </td>
                      <td className="py-3 text-slate-300">
                        <div className="font-mono tabular-nums text-[11px]">
                          {run.newMessagesCount} پیام · {run.newWebArticlesCount} مقاله
                          {run.reportId ? ` · ${run.reportId}` : ''}
                        </div>
                        {run.paperSummary && (
                          <div className="text-[11px] text-slate-400 mt-0.5">سبد: {run.paperSummary}</div>
                        )}
                      </td>
                      <td className="py-3 font-mono tabular-nums text-slate-400 whitespace-nowrap">
                        {formatIso(run.startedAt)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Firestore Lock Telemetry & Cloud Scheduler Webhook Reference */}
      <section className="bg-[#111827] border border-slate-800 rounded-xl p-6 space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <Server className="w-4 h-4 text-blue-400 shrink-0" />
              <span>قفل اتمی Firestore و وب‌هوک Google Cloud Scheduler</span>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs text-slate-300 pt-1">
              <span className={`inline-flex items-center gap-1.5 font-semibold ${statusMeta.color}`}>
                <StatusIcon className="w-3.5 h-3.5" />
                <span>{statusMeta.text}</span>
              </span>
              <span aria-hidden="true" className="text-slate-600">·</span>
              <span className="font-mono tabular-nums" dir="ltr">
                lastReport: {jobState?.lastReportId || 'none'}
              </span>
              <span aria-hidden="true" className="text-slate-600">·</span>
              <span className="font-mono tabular-nums">
                {formatIso(jobState?.lastFinishedAt)}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={onRunNow}
            disabled={anyBusy}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-700 bg-[#0B111E] hover:bg-slate-800 text-slate-200 text-xs font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{running ? 'در حال اجرا...' : 'اجرای پایپ‌لاین کلاسیک (24H)'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 text-xs">
          <div className="space-y-2">
            <div className="font-semibold text-slate-200">
              زمان‌بندی پیشنهادی Cloud Scheduler (حتماً TimeZone: Asia/Tehran تنظیم شود)
            </div>
            <pre
              dir="ltr"
              className="bg-[#0B111E] border border-slate-800 rounded-lg p-3.5 font-mono text-[11px] text-slate-300 overflow-x-auto leading-relaxed"
            >{`Time zone: Asia/Tehran
News Sync (3h):   0 */3 * * *  -> { "scheduleType": "news_sync", "targetUid": "${displayUid}" }
Daily (22:00):    0 22 * * *   -> { "scheduleType": "daily", "targetUid": "${displayUid}" }
Weekly (Fri):     15 22 * * 5  -> { "scheduleType": "weekly", "targetUid": "${displayUid}" }
Monthly (Jalali): 30 22 20-23 * * -> { "scheduleType": "monthly", "targetUid": "${displayUid}" }`}</pre>
          </div>

          <div className="space-y-2">
            <div className="font-semibold text-slate-200">فراخوانی Endpoint خودکار با CRON_SECRET یا OIDC</div>
            <pre
              dir="ltr"
              className="bg-[#0B111E] border border-slate-800 rounded-lg p-3.5 font-mono text-[11px] text-slate-300 overflow-x-auto leading-relaxed"
            >{`POST /api/jobs/auto/run
Headers:
  Content-Type: application/json
  X-Scheduler-Secret: <CRON_SECRET>
Body:
  { "scheduleType": "news_sync", "targetUid": "${displayUid}" }`}</pre>
          </div>
        </div>
      </section>
    </div>
  );
};
