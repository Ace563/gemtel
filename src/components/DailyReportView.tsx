import React, { useState } from 'react';
import {
  FileText,
  Sparkles,
  TrendingUp,
  TrendingDown,
  Minus,
  AlertTriangle,
  CheckCircle2,
  Copy,
  Check,
  Calendar,
  Printer,
  ShieldAlert,
  Landmark,
  Coins,
  Factory,
  ExternalLink,
  Link2,
  RefreshCw,
  Youtube,
  Globe,
  Eye,
} from 'lucide-react';
import type {
  DailyReport,
  MarketSentimentDetail,
  ReportTimeRange,
  YouTubeAnalysisSource,
} from '../types';
import { getTehranMarketStatus } from '../utils/bourseCalendar';
import { MarketCharts } from './MarketCharts';
import type { EvidenceDrawerPayload } from './EvidenceDrawer';

interface DailyReportViewProps {
  reports: DailyReport[];
  loading: boolean;
  onGenerateReport: (timeRange: ReportTimeRange, forceRefresh?: boolean) => void;
  generating: boolean;
  selectedTimeRange: ReportTimeRange;
  onSelectTimeRange: (range: ReportTimeRange) => void;
  reportError?: string | null;
  onInspectEvidence: (payload: EvidenceDrawerPayload) => void;
}

export const DailyReportView: React.FC<DailyReportViewProps> = ({
  reports,
  loading,
  onGenerateReport,
  generating,
  selectedTimeRange,
  onSelectTimeRange,
  reportError,
  onInspectEvidence,
}) => {
  const [selectedReportId, setSelectedReportId] = useState<string | null>(
    reports.length > 0 ? reports[0].id : null
  );
  const [copied, setCopied] = useState(false);

  const activeReport =
    reports.find((r) => r.id === selectedReportId) || (reports.length > 0 ? reports[0] : null);

  const marketStatus = activeReport?.bourseMarketStatus || getTehranMarketStatus();

  const handleCopy = () => {
    if (!activeReport) return;
    const text = `# ${activeReport.title}
تاریخ: ${activeReport.date} · بازه زمانی: ${activeReport.timeRange || '24H'}
وضعیت بازار بورس: ${marketStatus.statusLabel}
صنعت پیشرو: ${activeReport.leadingIndustry?.name || '—'}
سنتیمنت مستقل بورس: ${activeReport.bourseSentiment.sentiment} (${activeReport.bourseSentiment.score})
سنتیمنت مستقل طلا و ارز: ${activeReport.goldSentiment.sentiment} (${activeReport.goldSentiment.score})
شاخص ریسک جنگ: ${activeReport.warRiskIndex.level} (${activeReport.warRiskIndex.score}%)

## خلاصه اجرایی
${activeReport.executiveSummary}

## استراتژی معاملاتی
${activeReport.actionableStrategy}
`;
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const getSentimentDisplay = (sentDetail?: MarketSentimentDetail) => {
    const s = sentDetail?.sentiment || 'NEUTRAL';
    const score = sentDetail?.score ?? 0;
    const scoreText = score > 0 ? `+${score}` : `${score}`;
    switch (s) {
      case 'STRONG_BULLISH':
        return { label: 'بسیار صعودی', color: 'text-emerald-400', Icon: TrendingUp, scoreText };
      case 'BULLISH':
        return { label: 'صعودی', color: 'text-emerald-400', Icon: TrendingUp, scoreText };
      case 'BEARISH':
        return { label: 'نزولی', color: 'text-rose-400', Icon: TrendingDown, scoreText };
      case 'STRONG_BEARISH':
        return { label: 'بسیار نزولی', color: 'text-rose-400', Icon: TrendingDown, scoreText };
      default:
        return { label: 'خنثی / متعادل', color: 'text-amber-400', Icon: Minus, scoreText };
    }
  };

  const formatYtSource = (source?: YouTubeAnalysisSource) => {
    if (source === 'gemini_video_url') return 'تحلیل مستقیم ویدیو با جمینای';
    if (source === 'manual') return 'ترانسکریپت دستی';
    return 'زیرنویس رسمی';
  };

  return (
    <div className="space-y-6">
      {/* Workspace Toolbar */}
      <section className="bg-[#111827] border border-slate-800 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-base font-bold text-white">
            گزارش‌های مستند بازار و پایش واگرایی بورس و طلا
          </h2>
          <p className="text-xs text-slate-400 max-w-2xl leading-relaxed">
            فقط ادعاهایی وارد گزارش می‌شوند که به یک پیام واقعی در Firestore (کانال + شناسه پیام + لینک مستقیم) متصل باشند.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <div
            className="flex items-center bg-[#0B111E] border border-slate-800 rounded-lg p-1 gap-1"
            role="group"
            aria-label="بازه زمانی گزارش"
          >
            {(
              [
                { id: '24H', label: '۲۴ ساعت' },
                { id: '7D', label: '۷ روز' },
                { id: '30D', label: '۳۰ روز' },
              ] as Array<{ id: ReportTimeRange; label: string }>
            ).map((tr) => (
              <button
                key={tr.id}
                type="button"
                onClick={() => onSelectTimeRange(tr.id)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  selectedTimeRange === tr.id
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {tr.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => onGenerateReport(selectedTimeRange, false)}
            disabled={generating}
            className="inline-flex items-center gap-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
          >
            <Sparkles className={`w-4 h-4 ${generating ? 'animate-spin' : ''}`} />
            <span>
              {generating ? `در حال تحلیل (${selectedTimeRange})...` : `تولید گزارش ${selectedTimeRange}`}
            </span>
          </button>

          {activeReport && (
            <button
              type="button"
              onClick={() => onGenerateReport(selectedTimeRange, true)}
              disabled={generating}
              className="inline-flex items-center gap-1.5 border border-slate-700 bg-[#0B111E] hover:bg-slate-800 disabled:opacity-50 text-slate-200 px-3 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0"
              title="تولید مجدد بدون استفاده از کش"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${generating ? 'animate-spin' : ''}`} />
              <span>بازتحلیل</span>
            </button>
          )}
        </div>
      </section>

      {/* Error State Banner */}
      {reportError && (
        <div className="bg-[#111827] border border-rose-800 rounded-xl p-4 flex items-start gap-3 text-xs text-rose-200">
          <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <h4 className="font-bold text-rose-300 text-sm">توقف تولید گزارش (عدم وجود داده یا خطای تحلیل)</h4>
            <p className="leading-relaxed text-slate-300">{reportError}</p>
          </div>
        </div>
      )}

      {/* Charts */}
      <MarketCharts reports={reports} activeReport={activeReport} />

      {/* Loading Skeleton */}
      {loading && reports.length === 0 ? (
        <div className="bg-[#111827] border border-slate-800 rounded-xl p-6 space-y-4">
          <div className="h-5 w-1/3 bg-slate-800 rounded animate-pulse" />
          <div className="h-24 w-full bg-slate-800/70 rounded animate-pulse" />
          <div className="h-40 w-full bg-slate-800/50 rounded animate-pulse" />
        </div>
      ) : reports.length === 0 ? (
        <div className="bg-[#111827] border border-slate-800 rounded-xl p-12 text-center space-y-3">
          <FileText className="w-10 h-10 text-slate-600 mx-auto" />
          <h3 className="text-sm font-bold text-slate-200">هنوز گزارشی در Firestore ثبت نشده است</h3>
          <p className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
            ابتدا کانال‌های تلگرام را همگام‌سازی کنید تا پیام‌های واقعی ذخیره شوند، سپس بازه زمانی را انتخاب کرده و گزارش تولید کنید.
          </p>
          <button
            type="button"
            onClick={() => onGenerateReport(selectedTimeRange, false)}
            disabled={generating}
            className="inline-flex items-center gap-2 bg-blue-600 hover:bg-blue-500 text-white px-4 py-2 rounded-lg text-xs font-semibold transition-colors"
          >
            <Sparkles className="w-4 h-4" />
            <span>تولید اولین گزارش ({selectedTimeRange})</span>
          </button>
        </div>
      ) : activeReport ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Archive Sidebar */}
          <aside className="lg:col-span-3 bg-[#111827] border border-slate-800 rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between text-xs text-slate-400 border-b border-slate-800 pb-3">
              <span className="font-semibold text-slate-200">آرشیو گزارش‌ها</span>
              <span className="font-mono tabular-nums">{reports.length}</span>
            </div>

            <div className="divide-y divide-slate-800 max-h-[680px] overflow-y-auto">
              {reports.map((rep) => {
                const isSelected = activeReport.id === rep.id;
                const bDisp = getSentimentDisplay(rep.bourseSentiment);
                const gDisp = getSentimentDisplay(rep.goldSentiment);
                return (
                  <button
                    key={rep.id}
                    type="button"
                    onClick={() => setSelectedReportId(rep.id)}
                    className={`w-full text-right py-3 px-2.5 transition-colors rounded-lg ${
                      isSelected ? 'bg-slate-800/70 text-white' : 'hover:bg-slate-800/30 text-slate-300'
                    }`}
                  >
                    <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono tabular-nums mb-1">
                      <span>{rep.date}</span>
                      <span>
                        {rep.timeRange || '24H'} · {rep.totalMessagesAnalyzed} پیام
                        {rep.totalWebArticlesAnalyzed ? ` · ${rep.totalWebArticlesAnalyzed} مقاله` : ''}
                      </span>
                    </div>
                    <div className="text-xs font-semibold line-clamp-2 leading-snug mb-1.5">
                      {rep.title}
                    </div>
                    <div className="flex items-center gap-3 text-[11px] font-mono tabular-nums text-slate-400">
                      <span className="text-blue-400">بورس: {bDisp.scoreText}</span>
                      <span aria-hidden="true">·</span>
                      <span className="text-amber-400">طلا: {gDisp.scoreText}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Active Report Detail */}
          <article className="lg:col-span-9 bg-[#111827] border border-slate-800 rounded-xl p-6 space-y-6">
            {/* Report Header */}
            <header className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-slate-800 pb-5">
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400 font-mono tabular-nums">
                  <span>{activeReport.date}</span>
                  <span aria-hidden="true">·</span>
                  <span>بازه {activeReport.timeRange || '24H'}</span>
                  <span aria-hidden="true">·</span>
                  <span>{activeReport.totalMessagesAnalyzed} پیام واقعی</span>
                  {activeReport.totalVideosAnalyzed > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{activeReport.totalVideosAnalyzed} ویدیو یوتیوب</span>
                    </>
                  )}
                  {(activeReport.totalWebArticlesAnalyzed ?? 0) > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{activeReport.totalWebArticlesAnalyzed} مقاله تحلیلی وب</span>
                    </>
                  )}
                  {activeReport.cached && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-emerald-400">بازیابی از کش</span>
                    </>
                  )}
                </div>
                <h1 className="text-lg sm:text-xl font-bold text-white leading-relaxed">
                  {activeReport.title}
                </h1>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleCopy}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-[#0B111E] hover:bg-slate-800 text-xs text-slate-200 transition-colors whitespace-nowrap shrink-0"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copied ? 'کپی شد' : 'کپی'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="p-2 rounded-lg border border-slate-700 bg-[#0B111E] hover:bg-slate-800 text-slate-300 transition-colors"
                  title="چاپ گزارش"
                >
                  <Printer className="w-4 h-4" />
                </button>
              </div>
            </header>

            {/* Dual Sentiments + War Risk Summary Strip (Flat hairline-divided columns) */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 border-b border-slate-800 pb-6">
              {(() => {
                const disp = getSentimentDisplay(activeReport.bourseSentiment);
                const Icon = disp.Icon;
                return (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs text-slate-400">
                      <span className="inline-flex items-center gap-1.5 text-blue-400 font-semibold">
                        <Landmark className="w-4 h-4" />
                        سنتیمنت بورس تهران
                      </span>
                      <span className="font-mono tabular-nums text-white font-bold">{disp.scoreText}</span>
                    </div>
                    <div className={`flex items-center gap-1.5 text-sm font-bold ${disp.color}`}>
                      <Icon className="w-4 h-4 shrink-0" />
                      <span>{disp.label}</span>
                      <span className="text-xs font-mono tabular-nums text-slate-400 font-normal mr-auto">
                        {activeReport.signalsSummary?.bourseBullishCount ?? 0} مثبت /{' '}
                        {activeReport.signalsSummary?.bourseBearishCount ?? 0} منفی
                      </span>
                    </div>
                    <p className="text-xs text-slate-400 leading-relaxed">
                      {activeReport.warRiskIndex?.impactOnBourse}
                    </p>
                  </div>
                );
              })()}

              {(() => {
                const disp = getSentimentDisplay(activeReport.goldSentiment);
                const Icon = disp.Icon;
                return (
                  <div className="space-y-2 md:border-r md:border-slate-800 md:pr-6">
                    <div className="flex items-center justify-between text-xs text-slate-400">
                      <span className="inline-flex items-center gap-1.5 text-amber-400 font-semibold">
                        <Coins className="w-4 h-4" />
                        سنتیمنت طلا و ارز
                      </span>
                      <span className="font-mono tabular-nums text-white font-bold">{disp.scoreText}</span>
                    </div>
                    <div className={`flex items-center gap-1.5 text-sm font-bold ${disp.color}`}>
                      <Icon className="w-4 h-4 shrink-0" />
                      <span>{disp.label}</span>
                      <span className="text-xs font-mono tabular-nums text-slate-400 font-normal mr-auto">
                        {activeReport.signalsSummary?.goldBullishCount ?? 0} مثبت /{' '}
                        {activeReport.signalsSummary?.goldBearishCount ?? 0} منفی
                      </span>
                    </div>
                    <p className="text-xs text-slate-400 leading-relaxed">
                      {activeReport.warRiskIndex?.impactOnGold}
                    </p>
                  </div>
                );
              })()}

              <div className="space-y-2 md:border-r md:border-slate-800 md:pr-6">
                <div className="flex items-center justify-between text-xs text-slate-400">
                  <span className="inline-flex items-center gap-1.5 text-rose-400 font-semibold">
                    <ShieldAlert className="w-4 h-4" />
                    ریسک ژئوپلیتیک و جنگ
                  </span>
                  <span className="font-mono tabular-nums text-white font-bold">
                    {activeReport.warRiskIndex?.score ?? 0}%
                  </span>
                </div>
                <div className="text-sm font-bold text-rose-300">
                  سطح {activeReport.warRiskIndex?.level || 'LOW'}
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  {activeReport.warRiskIndex?.statusText}
                </p>
              </div>
            </div>

            {/* Market Calendar & Leading Industry */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 border-b border-slate-800 pb-6 text-xs">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-slate-200">
                    <Calendar className="w-4 h-4 text-amber-400" />
                    <span>تقویم بورس تهران ({marketStatus.dayOfWeek})</span>
                  </span>
                  <span className={marketStatus.isWeekendHoliday ? 'text-amber-400 font-semibold' : 'text-emerald-400 font-semibold'}>
                    {marketStatus.isWeekendHoliday ? 'تعطیل آخر هفته' : marketStatus.statusLabel}
                  </span>
                </div>
                <p className="text-slate-400 leading-relaxed">{marketStatus.tradingContext}</p>
              </div>

              {activeReport.leadingIndustry && (
                <div className="space-y-1.5 md:border-r md:border-slate-800 md:pr-6">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-slate-200">
                      <Factory className="w-4 h-4 text-blue-400" />
                      <span>صنعت پیشرو: {activeReport.leadingIndustry.name}</span>
                    </span>
                    <span className="font-mono text-slate-300">{activeReport.leadingIndustry.sentiment}</span>
                  </div>
                  <p className="text-slate-400 leading-relaxed">{activeReport.leadingIndustry.reason}</p>
                  <div className="text-slate-400 flex flex-wrap items-center gap-2 pt-1">
                    <span>نقدینگی: {activeReport.leadingIndustry.inflowStatus}</span>
                    {activeReport.leadingIndustry.keyTickers?.length > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono text-blue-400">
                          {activeReport.leadingIndustry.keyTickers.map((t) => `#${t}`).join(' ')}
                        </span>
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Executive Summary */}
            <section className="space-y-2 border-b border-slate-800 pb-6">
              <h3 className="text-sm font-bold text-white">خلاصه جامع اجرایی</h3>
              <p className="text-sm text-slate-300 leading-relaxed whitespace-pre-wrap">
                {activeReport.executiveSummary}
              </p>
            </section>

            {/* Verifiable Signals & Evidence */}
            {activeReport.signalsAndInsights && activeReport.signalsAndInsights.length > 0 && (
              <section className="space-y-3 border-b border-slate-800 pb-6">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-white flex items-center gap-2">
                    <Link2 className="w-4 h-4 text-emerald-400" />
                    <span>سیگنال‌های مستند و قابل ردیابی</span>
                  </h3>
                  <span className="text-xs font-mono tabular-nums text-slate-400">
                    {activeReport.signalsAndInsights.length} سیگنال تاییدشده
                  </span>
                </div>

                <div className="divide-y divide-slate-800">
                  {activeReport.signalsAndInsights.map((sig, idx) => (
                    <div key={sig.id || idx} className="py-3.5 first:pt-1 last:pb-0 space-y-2">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="space-y-1 flex-1 min-w-[240px]">
                          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400 font-mono">
                            <span
                              className={
                                sig.signalType === 'BULLISH'
                                  ? 'text-emerald-400 font-semibold'
                                  : sig.signalType === 'BEARISH'
                                  ? 'text-rose-400 font-semibold'
                                  : 'text-blue-400 font-semibold'
                              }
                            >
                              {sig.signalType}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{sig.category}</span>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">{sig.independentSourcesCount} کانال مستقل</span>
                          </div>
                          <p className="text-sm font-medium text-slate-100 leading-relaxed">{sig.insight}</p>
                        </div>

                        <button
                          type="button"
                          onClick={() =>
                            onInspectEvidence({
                              title: sig.insight,
                              subtitle: `تعداد منابع مستقل تاییدشده: ${sig.independentSourcesCount}`,
                              signalLabel: `${sig.signalType} · ${sig.category}`,
                              evidence: sig.evidence || [],
                            })
                          }
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-[#0B111E] hover:bg-slate-800 text-xs text-slate-200 transition-colors whitespace-nowrap shrink-0"
                        >
                          <Eye className="w-3.5 h-3.5 text-blue-400" />
                          <span>مشاهده شواهد ({sig.evidence?.length || 0})</span>
                        </button>
                      </div>

                      {sig.evidence && sig.evidence.length > 0 && (
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-400">
                          {sig.evidence.slice(0, 3).map((ev, eIdx) => (
                            <a
                              key={eIdx}
                              href={ev.postUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-emerald-400 hover:text-emerald-300 font-mono transition-colors"
                              dir="ltr"
                            >
                              <span>
                                {ev.channelUsername}
                                {ev.externalMessageId ? `#${ev.externalMessageId}` : ''}
                              </span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Market Breakdown Pillars */}
            <section className="grid grid-cols-1 md:grid-cols-3 gap-6 border-b border-slate-800 pb-6 text-xs">
              <div className="space-y-1.5">
                <h4 className="font-bold text-blue-400">۱. بورس تهران و سهام</h4>
                <p className="text-slate-300 leading-relaxed">
                  {activeReport.marketBreakdown?.bourseSummary || 'داده کافی ثبت نشده است.'}
                </p>
              </div>
              <div className="space-y-1.5 md:border-r md:border-slate-800 md:pr-6">
                <h4 className="font-bold text-amber-400">۲. طلا، سکه و ارز</h4>
                <p className="text-slate-300 leading-relaxed">
                  {activeReport.marketBreakdown?.goldCurrencySummary || 'داده کافی ثبت نشده است.'}
                </p>
              </div>
              <div className="space-y-1.5 md:border-r md:border-slate-800 md:pr-6">
                <h4 className="font-bold text-rose-400">۳. اقتصاد سیاسی و ژئوپلیتیک</h4>
                <p className="text-slate-300 leading-relaxed">
                  {activeReport.marketBreakdown?.politicalEconomySummary || 'داده کافی ثبت نشده است.'}
                </p>
              </div>
            </section>

            {/* Hot Tickers Table/Rows */}
            {activeReport.hotTickers && activeReport.hotTickers.length > 0 && (
              <section className="space-y-3 border-b border-slate-800 pb-6">
                <h3 className="text-sm font-bold text-white">دیده‌بان نمادها و دارایی‌های شاخص</h3>
                <div className="divide-y divide-slate-800">
                  {activeReport.hotTickers.map((item, idx) => (
                    <div
                      key={idx}
                      className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                    >
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-bold text-blue-400 text-sm">#{item.ticker}</span>
                          {item.name && <span className="text-slate-300">{item.name}</span>}
                          <span aria-hidden="true" className="text-slate-600">·</span>
                          <span
                            className={
                              item.sentiment === 'BULLISH'
                                ? 'text-emerald-400 font-semibold'
                                : item.sentiment === 'BEARISH'
                                ? 'text-rose-400 font-semibold'
                                : 'text-slate-300 font-semibold'
                            }
                          >
                            {item.sentiment}
                          </span>
                        </div>
                        <p className="text-slate-400 leading-relaxed">{item.keyReason}</p>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <span className="font-mono tabular-nums text-slate-400">
                          {item.mentionsCount} تکرار · {item.independentSourcesCount || 1} منبع
                        </span>
                        {item.sources && item.sources.length > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              onInspectEvidence({
                                title: `شواهد نماد #${item.ticker}`,
                                subtitle: item.keyReason,
                                signalLabel: item.sentiment,
                                evidence: item.sources || [],
                              })
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-700 bg-[#0B111E] hover:bg-slate-800 text-slate-200 transition-colors whitespace-nowrap shrink-0"
                          >
                            <Eye className="w-3 h-3 text-blue-400" />
                            <span>مدارک</span>
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Risks & Opportunities */}
            <section className="grid grid-cols-1 md:grid-cols-2 gap-6 border-b border-slate-800 pb-6 text-xs">
              <div className="space-y-2">
                <h4 className="font-bold text-rose-400 flex items-center gap-1.5">
                  <ShieldAlert className="w-4 h-4" />
                  <span>ریسک‌های ژئوپلیتیک و کلان</span>
                </h4>
                <ul className="space-y-1.5 text-slate-300">
                  {activeReport.geopoliticalRisks?.length > 0 ? (
                    activeReport.geopoliticalRisks.map((risk, i) => (
                      <li key={i} className="leading-relaxed">
                        — {risk}
                      </li>
                    ))
                  ) : (
                    <li className="text-slate-400">ریسک حاد جدیدی ثبت نشده است.</li>
                  )}
                </ul>
              </div>

              <div className="space-y-2 md:border-r md:border-slate-800 md:pr-6">
                <h4 className="font-bold text-emerald-400 flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>فرصت‌های مستند</span>
                </h4>
                <ul className="space-y-1.5 text-slate-300">
                  {activeReport.topOpportunities?.length > 0 ? (
                    activeReport.topOpportunities.map((op, i) => (
                      <li key={i} className="leading-relaxed">
                        — {op}
                      </li>
                    ))
                  ) : (
                    <li className="text-slate-400">فرصت مشخصی ثبت نشده است.</li>
                  )}
                </ul>
              </div>
            </section>

            {/* YouTube Sources Included */}
            {activeReport.youtubeSourcesAnalyzed && activeReport.youtubeSourcesAnalyzed.length > 0 && (
              <section className="space-y-2 border-b border-slate-800 pb-6 text-xs">
                <h4 className="font-bold text-slate-200 flex items-center gap-1.5">
                  <Youtube className="w-4 h-4 text-rose-400" />
                  <span>منابع ویدیویی یوتیوب لحاظ‌شده در گزارش</span>
                </h4>
                <div className="divide-y divide-slate-800">
                  {activeReport.youtubeSourcesAnalyzed.map((ys, idx) => (
                    <div key={idx} className="py-2 flex flex-wrap items-center justify-between gap-2">
                      <div className="text-slate-200">
                        <span className="font-semibold">{ys.videoTitle}</span>
                        <span aria-hidden="true" className="mx-2 text-slate-600">·</span>
                        <span className="text-slate-400">{ys.channel}</span>
                      </div>
                      <div className="flex items-center gap-2 text-slate-400 font-mono">
                        <span>{formatYtSource(ys.analysisSource)}</span>
                        {ys.videoUrl && (
                          <a
                            href={ys.videoUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-blue-400 hover:text-blue-300 inline-flex items-center gap-1"
                          >
                            <span>لینک</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Web Articles Included */}
            {activeReport.webSourcesAnalyzed && activeReport.webSourcesAnalyzed.length > 0 && (
              <section className="space-y-2 border-b border-slate-800 pb-6 text-xs">
                <h4 className="font-bold text-slate-200 flex items-center gap-1.5">
                  <Globe className="w-4 h-4 text-emerald-400" />
                  <span>مقالات سایت‌های تحلیلی لحاظ‌شده در گزارش</span>
                </h4>
                <div className="divide-y divide-slate-800">
                  {activeReport.webSourcesAnalyzed.map((wa, idx) => (
                    <div key={idx} className="py-2 flex flex-wrap items-center justify-between gap-2">
                      <div className="text-slate-200">
                        <span className="font-semibold">{wa.articleTitle}</span>
                        <span aria-hidden="true" className="mx-2 text-slate-600">·</span>
                        <span className="text-slate-400">{wa.sourceTitle}</span>
                      </div>
                      <div className="flex items-center gap-2 text-slate-400 font-mono">
                        <span dir="ltr">{wa.sourceDomain}</span>
                        {wa.articleUrl && (
                          <a
                            href={wa.articleUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-emerald-400 hover:text-emerald-300 inline-flex items-center gap-1"
                          >
                            <span>مطالعه</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Actionable Strategy & Watchlist */}
            <section className="space-y-3 text-xs">
              <h4 className="text-sm font-bold text-white">استراتژی پیشنهادی معاملاتی</h4>
              <p className="text-sm text-slate-200 leading-relaxed whitespace-pre-wrap">
                {activeReport.actionableStrategy}
              </p>

              {activeReport.tomorrowWatchlist && activeReport.tomorrowWatchlist.length > 0 && (
                <div className="pt-3 border-t border-slate-800 space-y-2">
                  <h5 className="font-semibold text-slate-300">محورهای دیده‌بان نوبت بعد</h5>
                  <ul className="grid grid-cols-1 md:grid-cols-3 gap-3 text-slate-300">
                    {activeReport.tomorrowWatchlist.map((item, i) => (
                      <li key={i} className="border-r-2 border-slate-700 pr-3 leading-relaxed">
                        {item}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          </article>
        </div>
      ) : null}
    </div>
  );
};
