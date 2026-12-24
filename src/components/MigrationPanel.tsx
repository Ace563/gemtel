import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Database, RefreshCw } from 'lucide-react';
import type { MigrationCollectionReport, MigrationStatusResponse } from '../types';

interface MigrationPanelProps {
  authFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onToast: (msg: string) => void;
  onMigrated?: () => Promise<void> | void;
}

const COLLECTION_LABELS: Record<string, string> = {
  user_settings: 'تنظیمات کاربر',
  channels: 'کانال‌های تلگرام',
  messages: 'پیام‌های تلگرام',
  reports: 'گزارش‌های تحلیلی',
  signals: 'سیگنال‌ها',
  yt_channels: 'کانال‌های یوتیوب',
  yt_videos: 'ویدیوهای یوتیوب',
  web_sources: 'منابع وب',
  web_articles: 'مقالات وب',
  codal_watchlist: 'واچ‌لیست کدال',
  codal_letters: 'اطلاعیه‌های کدال',
  youtube: 'بخش یوتیوب',
  web: 'بخش وب',
  codal: 'بخش کدال',
};

export const MigrationPanel: React.FC<MigrationPanelProps> = ({
  authFetch,
  onToast,
  onMigrated,
}) => {
  const [status, setStatus] = useState<MigrationStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastReports, setLastReports] = useState<MigrationCollectionReport[] | null>(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await authFetch('/api/migration/status');
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'خطا در دریافت وضعیت پایگاه داده');
      }
      setStatus(data);
      if (data.lastRun?.reports) {
        setLastReports(data.lastRun.reports);
      }
    } catch (err: any) {
      setError(err?.message || 'خطا در خواندن وضعیت PostgreSQL');
    } finally {
      setLoading(false);
    }
  }, [authFetch]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleRunMigration = async () => {
    setRunning(true);
    setError(null);
    try {
      const res = await authFetch('/api/migration/firestore-to-postgres', {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'خطا در انتقال داده‌ها');
      }
      setLastReports(data.reports || []);
      onToast(data.message || 'انتقال داده‌ها به PostgreSQL انجام شد.');
      await loadStatus();
      if (onMigrated) await onMigrated();
    } catch (err: any) {
      setError(err?.message || 'انتقال با خطا مواجه شد.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <section className="bg-[#111827] border border-slate-800 rounded-xl p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-800 pb-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Database className="w-4 h-4 text-emerald-400" />
            <span>پایگاه داده اصلی: Cloud SQL (PostgreSQL)</span>
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            تمامی داده‌های اپلیکیشن اکنون مستقیماً در PostgreSQL ذخیره و خوانده می‌شوند (بدون مصرف سهمیه روزانه Firestore).
            احراز هویت همچنان با ورود امن گوگل (Firebase Auth) انجام می‌شود. عملیات انتقال صرفاً خواندنی از Firestore است و هیچ داده‌ای را حذف نمی‌کند.
          </p>
        </div>

        <button
          type="button"
          onClick={handleRunMigration}
          disabled={running || loading}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${running ? 'animate-spin' : ''}`} />
          <span>{running ? 'در حال انتقال...' : 'انتقال از Firestore به PostgreSQL'}</span>
        </button>
      </div>

      {error && (
        <div className="border border-rose-800 bg-rose-950/30 rounded-lg p-3 text-xs text-rose-200 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="text-xs text-slate-400">در حال بررسی تعداد رکوردهای PostgreSQL...</div>
      ) : status ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs">
            {[
              { label: 'کانال تلگرام', val: status.pgCounts.channels },
              { label: 'پیام تلگرام', val: status.pgCounts.messages },
              { label: 'گزارش تحلیلی', val: status.pgCounts.reports },
              { label: 'سیگنال', val: status.pgCounts.signals },
              { label: 'کانال یوتیوب', val: status.pgCounts.ytChannels },
              { label: 'ویدیو یوتیوب', val: status.pgCounts.ytVideos },
              { label: 'منبع وب', val: status.pgCounts.webSources },
              { label: 'مقاله وب', val: status.pgCounts.webArticles },
              { label: 'واچ‌لیست کدال', val: status.pgCounts.codalWatchlist },
              { label: 'اطلاعیه کدال', val: status.pgCounts.codalLetters },
            ].map((item) => (
              <div
                key={item.label}
                className="bg-[#0B111E] border border-slate-800/80 rounded-lg px-3 py-2 flex items-center justify-between"
              >
                <span className="text-slate-400">{item.label}</span>
                <span className="font-mono tabular-nums font-semibold text-slate-100">
                  {item.val}
                </span>
              </div>
            ))}
          </div>

          {status.lastRun && (
            <div className="text-xs text-slate-400 flex flex-wrap items-center gap-2 border-t border-slate-800 pt-3">
              <CheckCircle2
                className={`w-4 h-4 ${
                  status.lastRun.status === 'completed' ? 'text-emerald-400' : 'text-amber-400'
                }`}
              />
              <span>آخرین اجرا: {new Date(status.lastRun.startedAt).toLocaleString('fa-IR')}</span>
              <span>·</span>
              <span className="font-mono tabular-nums text-slate-200">
                {status.lastRun.totalInserted} جدید از {status.lastRun.totalRead} خوانده‌شده
              </span>
            </div>
          )}

          {lastReports && lastReports.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse font-mono tabular-nums">
                <thead>
                  <tr className="text-slate-500 border-b border-slate-800">
                    <th className="py-1.5 px-2 text-right">بخش</th>
                    <th className="py-1.5 px-2 text-center">خوانده‌شده</th>
                    <th className="py-1.5 px-2 text-center">جدید</th>
                    <th className="py-1.5 px-2 text-center">موجود</th>
                    <th className="py-1.5 px-2 text-right">وضعیت</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {lastReports.map((r, i) => (
                    <tr key={`${r.collection}-${i}`}>
                      <td className="py-1.5 px-2 text-right text-slate-200 font-sans">
                        {COLLECTION_LABELS[r.collection] || r.collection}
                      </td>
                      <td className="py-1.5 px-2 text-center text-slate-300">{r.readCount}</td>
                      <td className="py-1.5 px-2 text-center text-emerald-400">{r.insertedCount}</td>
                      <td className="py-1.5 px-2 text-center text-slate-400">
                        {r.updatedOrExistingCount}
                      </td>
                      <td className="py-1.5 px-2 text-right font-sans">
                        {r.error ? (
                          <span className="text-rose-400" title={r.error}>
                            خطا: {r.error.slice(0, 48)}
                          </span>
                        ) : (
                          <span className="text-emerald-400">موفق</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
};
