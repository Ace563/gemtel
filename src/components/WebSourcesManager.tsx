import React, { useMemo, useState } from 'react';
import {
  Globe,
  Plus,
  Trash2,
  RefreshCw,
  Clock,
  Eye,
  ExternalLink,
  AlertTriangle,
  CheckCircle2,
  Sparkles,
  FileText,
  Link2,
  Power,
  Search,
} from 'lucide-react';
import type { MarketCategory, WebArticle, WebSource } from '../types';
import { safeHref } from '../utils/url';

interface WebSourcesManagerProps {
  sources: WebSource[];
  articles: WebArticle[];
  loading: boolean;
  onAddSource: (url: string, title?: string, category?: MarketCategory) => Promise<boolean>;
  onDeleteSource: (id: string) => Promise<void>;
  onToggleSource: (id: string) => Promise<void>;
  onSyncSource: (id: string) => Promise<void>;
  onSyncAllSources: () => Promise<void>;
  onAnalyzeArticle: (id: string) => Promise<void>;
  onAddManualArticleUrl: (url: string, sourceId?: string) => Promise<boolean>;
}

const CATEGORY_LABELS: Record<MarketCategory, string> = {
  BOURSE: 'بورس تهران',
  GOLD_CURRENCY: 'طلا و ارز',
  POLITICAL_MACRO: 'اقتصاد کلان',
  COMMODITIES: 'کامودیتی',
};

const EXTRACTOR_LABELS: Record<WebSource['extractorType'], string> = {
  wp_json: 'WP REST API',
  rss: 'خوراک RSS',
  html_auto: 'پارس هوشمند HTML',
};

export const WebSourcesManager: React.FC<WebSourcesManagerProps> = ({
  sources,
  articles,
  loading,
  onAddSource,
  onDeleteSource,
  onToggleSource,
  onSyncSource,
  onSyncAllSources,
  onAnalyzeArticle,
  onAddManualArticleUrl,
}) => {
  const [newUrl, setNewUrl] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [newCategory, setNewCategory] = useState<MarketCategory>('BOURSE');
  const [submittingSource, setSubmittingSource] = useState(false);

  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [syncingAll, setSyncingAll] = useState(false);
  const [analyzingArticleId, setAnalyzingArticleId] = useState<string | null>(null);

  const [selectedDomainFilter, setSelectedDomainFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  const [showManualModal, setShowManualModal] = useState(false);
  const [manualArticleUrl, setManualArticleUrl] = useState('');
  const [submittingManual, setSubmittingManual] = useState(false);

  const [viewingArticle, setViewingArticle] = useState<WebArticle | null>(null);

  const handleSourceSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUrl.trim()) return;
    setSubmittingSource(true);
    const ok = await onAddSource(newUrl.trim(), newTitle.trim() || undefined, newCategory);
    setSubmittingSource(false);
    if (ok) {
      setNewUrl('');
      setNewTitle('');
    }
  };

  const handleQuickAddFardaname = async () => {
    setSubmittingSource(true);
    await onAddSource(
      'https://fardaname.com/stock-daily-analysis/',
      'فردانامه — پیش‌بینی بورس فردا و تحلیل روزانه',
      'BOURSE'
    );
    setSubmittingSource(false);
  };

  const handleSyncSingle = async (id: string) => {
    setSyncingId(id);
    await onSyncSource(id);
    setSyncingId(null);
  };

  const handleSyncAllClick = async () => {
    setSyncingAll(true);
    await onSyncAllSources();
    setSyncingAll(false);
  };

  const handleAnalyzeSingle = async (id: string) => {
    setAnalyzingArticleId(id);
    await onAnalyzeArticle(id);
    setAnalyzingArticleId(null);
  };

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualArticleUrl.trim()) return;
    setSubmittingManual(true);
    const ok = await onAddManualArticleUrl(manualArticleUrl.trim());
    setSubmittingManual(false);
    if (ok) {
      setManualArticleUrl('');
      setShowManualModal(false);
    }
  };

  const filteredArticles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return articles.filter((a) => {
      if (selectedDomainFilter !== 'ALL' && a.sourceDomain !== selectedDomainFilter) {
        return false;
      }
      if (!q) return true;
      return (
        a.title.toLowerCase().includes(q) ||
        a.sourceTitle.toLowerCase().includes(q) ||
        a.contentText.toLowerCase().includes(q) ||
        (a.analysis?.mentionedTickers || []).some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [articles, selectedDomainFilter, searchQuery]);

  const formatPublishedLabel = (iso: string) => {
    try {
      return new Date(iso).toLocaleDateString('fa-IR', {
        timeZone: 'Asia/Tehran',
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return iso;
    }
  };

  const hasFardaname = sources.some((s) => s.domain.includes('fardaname.com'));

  return (
    <div className="space-y-5">
      {/* Header Toolbar */}
      <section className="bg-[#111827] border border-slate-800 rounded-xl p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-base font-bold text-white flex items-center gap-2">
            <Globe className="w-4 h-4 text-blue-400 shrink-0" />
            <span>پایش سایت‌های تحلیلی و استخراج مقالات روزانه بازار</span>
          </h2>
          <p className="text-xs text-slate-400 max-w-2xl leading-relaxed">
            تحلیل‌های استخراج‌شده از سایت‌های ثبت‌شده (مانند بخش تحلیل روزانه بورس فردانامه) در چرخه ۱۲ ساعته
            همگام‌سازی شده و به‌عنوان شواهد مستند در گزارش جمینای و رتبه‌بندی دقت منابع شرکت می‌کنند.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowManualModal(true)}
            className="inline-flex items-center gap-1.5 border border-slate-700 bg-[#0B111E] hover:bg-slate-800 text-slate-200 px-3.5 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0"
          >
            <Link2 className="w-3.5 h-3.5" />
            <span>ثبت لینک مستقیم مقاله</span>
          </button>

          <button
            type="button"
            onClick={handleSyncAllClick}
            disabled={loading || syncingAll || sources.length === 0}
            className="inline-flex items-center gap-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading || syncingAll ? 'animate-spin' : ''}`} />
            <span>{syncingAll ? 'در حال دریافت...' : 'همگام‌سازی سایت‌ها'}</span>
          </button>
        </div>
      </section>

      {/* Add Web Source Form */}
      <form onSubmit={handleSourceSubmit} className="bg-[#111827] border border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
          <h3 className="text-sm font-bold text-white">افزودن سایت یا بخش تحلیلی جدید</h3>
          <span className="text-xs text-slate-400">
            مثال:{' '}
            <span className="font-mono text-blue-400" dir="ltr">
              https://fardaname.com/stock-daily-analysis/
            </span>
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <div className="md:col-span-2">
            <label className="block text-xs text-slate-300 mb-1.5">آدرس صفحه یا بخش تحلیلی *</label>
            <input
              type="url"
              placeholder="https://fardaname.com/stock-daily-analysis/"
              dir="ltr"
              value={newUrl}
              onChange={(e) => setNewUrl(e.target.value)}
              required
              className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-blue-500 font-mono"
            />
          </div>

          <div>
            <label className="block text-xs text-slate-300 mb-1.5">عنوان منبع (اختیاری)</label>
            <input
              type="text"
              placeholder="فردانامه — تحلیل بورس"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-blue-500"
            />
          </div>

          <div>
            <label className="block text-xs text-slate-300 mb-1.5">حوزه بازار</label>
            <select
              value={newCategory}
              onChange={(e) => setNewCategory(e.target.value as MarketCategory)}
              className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-blue-500"
            >
              {Object.entries(CATEGORY_LABELS).map(([val, label]) => (
                <option key={val} value={val}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-3">
          {!hasFardaname ? (
            <button
              type="button"
              onClick={handleQuickAddFardaname}
              disabled={submittingSource}
              className="inline-flex items-center gap-1.5 text-xs text-blue-400 hover:text-blue-300 transition-colors disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>افزودن سریع منبع پیش‌فرض فردانامه</span>
            </button>
          ) : (
            <span className="text-xs text-slate-400">
              کشف خودکار خوراک RSS / WP REST API و پارس تمیز HTML
            </span>
          )}

          <button
            type="submit"
            disabled={submittingSource}
            className="inline-flex items-center gap-1.5 bg-blue-600 hover:bg-blue-500 text-white px-4 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <Plus className="w-4 h-4" />
            <span>{submittingSource ? 'در حال شناسایی و واکشی...' : 'ثبت و استخراج سایت'}</span>
          </button>
        </div>
      </form>

      {/* Registered Web Sources */}
      <section className="space-y-3">
        <div className="flex items-center justify-between text-xs text-slate-400 px-1">
          <span className="font-semibold text-slate-200">سایت‌های تحلیلی ثبت‌شده</span>
          <span className="font-mono tabular-nums">{sources.length} منبع</span>
        </div>

        {sources.length === 0 ? (
          <div className="bg-[#111827] border border-slate-800 rounded-xl p-8 text-center space-y-3">
            <Globe className="w-8 h-8 text-slate-600 mx-auto" />
            <p className="text-xs text-slate-400">
              هنوز سایت تحلیلی فعالی ثبت نشده است. می‌توانید بخش تحلیل روزانه بورس فردانامه را با یک کلیک اضافه کنید.
            </p>
            <button
              type="button"
              onClick={handleQuickAddFardaname}
              disabled={submittingSource}
              className="inline-flex items-center gap-1.5 bg-blue-600 hover:bg-blue-500 text-white px-4 py-2 rounded-lg text-xs font-semibold transition-colors"
            >
              <Plus className="w-4 h-4" />
              <span>افزودن بخش تحلیل روزانه فردانامه</span>
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {sources.map((src) => {
              const isSyncing = syncingId === src.id;
              return (
                <div
                  key={src.id}
                  className={`bg-[#111827] border rounded-xl p-4 space-y-3 ${
                    src.status === 'error' ? 'border-rose-800' : 'border-slate-800'
                  } ${!src.enabled ? 'opacity-70' : ''}`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <h4 className="text-sm font-bold text-white truncate">{src.title}</h4>
                        <span aria-hidden="true" className="text-slate-600">·</span>
                        {src.status === 'error' ? (
                          <span className="inline-flex items-center gap-1 text-rose-400 font-semibold">
                            <AlertTriangle className="w-3.5 h-3.5" />
                            <span>خطا</span>
                          </span>
                        ) : src.status === 'success' ? (
                          <span className="inline-flex items-center gap-1 text-emerald-400 font-semibold">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>متصل</span>
                          </span>
                        ) : (
                          <span className="text-amber-400 font-semibold">آماده همگام‌سازی</span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400 font-mono tabular-nums" dir="ltr">
                        <span>{src.domain}</span>
                        <span aria-hidden="true" className="text-slate-600">·</span>
                        <span>{EXTRACTOR_LABELS[src.extractorType] || src.extractorType}</span>
                        <span aria-hidden="true" className="text-slate-600">·</span>
                        <span>{src.articlesCount} articles</span>
                      </div>

                      <div className="flex items-center gap-2 text-[11px] text-slate-500">
                        <span>{CATEGORY_LABELS[src.category]}</span>
                        {src.lastSync && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>آخرین بروزرسانی: {formatPublishedLabel(src.lastSync)}</span>
                          </>
                        )}
                        {(() => {
                          const safeSrcUrl = safeHref(src.url);
                          return safeSrcUrl ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <a
                                href={safeSrcUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-blue-400 hover:text-blue-300 inline-flex items-center gap-1"
                              >
                                <span>بازدید صفحه</span>
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            </>
                          ) : null;
                        })()}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleSyncSingle(src.id)}
                        disabled={isSyncing}
                        className="inline-flex items-center gap-1.5 text-xs text-slate-200 px-3 py-1.5 rounded-lg border border-slate-700 bg-[#0B111E] hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                        <span>{isSyncing ? 'در حال دریافت...' : 'همگام‌سازی'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onToggleSource(src.id)}
                        className={`p-1.5 rounded-lg border transition-colors ${
                          src.enabled
                            ? 'border-emerald-800 text-emerald-400 bg-emerald-950/20 hover:bg-emerald-950/40'
                            : 'border-slate-700 text-slate-500 bg-[#0B111E] hover:text-slate-300'
                        }`}
                        title={src.enabled ? 'فعال در زمان‌بند ۱۲ ساعته (کلیک برای توقف)' : 'غیرفعال (کلیک برای فعال‌سازی)'}
                      >
                        <Power className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        onClick={() => onDeleteSource(src.id)}
                        className="p-1.5 text-slate-500 hover:text-rose-400 transition-colors rounded-lg"
                        title="حذف سایت"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {src.status === 'error' && src.errorMessage && (
                    <div className="border-t border-rose-900/60 pt-2.5 text-xs text-rose-300 flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                      <span>{src.errorMessage}</span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Extracted Articles List */}
      <section className="space-y-3 pt-2">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800 pb-3">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <FileText className="w-4 h-4 text-blue-400" />
            <span>تحلیل‌ها و مقالات استخراج‌شده ({filteredArticles.length})</span>
          </h3>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="جستجو در عنوان، متن یا نماد..."
                className="bg-[#0B111E] border border-slate-800 rounded-lg pr-8 pl-3 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-blue-500 w-52"
              />
            </div>

            <select
              value={selectedDomainFilter}
              onChange={(e) => setSelectedDomainFilter(e.target.value)}
              className="bg-[#0B111E] border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-blue-500"
            >
              <option value="ALL">همه سایت‌ها</option>
              {sources.map((s) => (
                <option key={s.id} value={s.domain}>
                  {s.domain}
                </option>
              ))}
            </select>
          </div>
        </div>

        {filteredArticles.length === 0 ? (
          <div className="bg-[#111827] border border-slate-800 rounded-xl p-10 text-center text-slate-400 text-xs space-y-2">
            <p>هنوز مقاله‌ای برای نمایش وجود ندارد.</p>
            {sources.length > 0 && (
              <p className="text-slate-500">
                روی دکمه «همگام‌سازی سایت‌ها» کلیک کنید تا تحلیل‌های روزانه استخراج و پردازش شوند.
              </p>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            {filteredArticles.map((art) => {
              const analysis = art.analysis;
              const isAnalyzing = analyzingArticleId === art.id;

              return (
                <article
                  key={art.id}
                  className="bg-[#111827] border border-slate-800 rounded-xl p-5 space-y-3.5"
                >
                  {/* Metadata Header */}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs border-b border-slate-800 pb-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-white">{art.sourceTitle}</span>
                      <span aria-hidden="true" className="text-slate-600">·</span>
                      <span className="font-mono text-blue-400" dir="ltr">
                        web:{art.sourceDomain}
                      </span>
                      <span aria-hidden="true" className="text-slate-600">·</span>
                      <span className="text-slate-400">
                        {art.extractionMethod === 'wp_json'
                          ? 'WP API'
                          : art.extractionMethod === 'rss'
                          ? 'RSS'
                          : art.extractionMethod === 'manual_url'
                          ? 'لینک مستقیم'
                          : 'HTML'}
                      </span>
                    </div>

                    <div className="flex items-center gap-3 font-mono tabular-nums text-slate-400">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5" />
                        <span>{formatPublishedLabel(art.publishedAt)}</span>
                      </span>
                      {(() => {
                        const safeArtUrl = safeHref(art.url);
                        return safeArtUrl ? (
                          <a
                            href={safeArtUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-blue-400 hover:text-blue-300 transition-colors"
                          >
                            <span>لینک مقاله</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        ) : null;
                      })()}
                    </div>
                  </div>

                  {/* Title, Summary & Actions */}
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="space-y-2 flex-1">
                      <h4 className="text-sm font-bold text-white leading-relaxed">{art.title}</h4>
                      {analysis?.summary ? (
                        <p className="text-xs text-slate-300 leading-relaxed">{analysis.summary}</p>
                      ) : (
                        <p className="text-xs text-slate-400 leading-relaxed line-clamp-3">
                          {art.contentText}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleAnalyzeSingle(art.id)}
                        disabled={isAnalyzing}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                      >
                        <Sparkles className={`w-3.5 h-3.5 ${isAnalyzing ? 'animate-spin' : ''}`} />
                        <span>
                          {isAnalyzing ? 'در حال تحلیل...' : analysis ? 'بازتحلیل جمینای' : 'تحلیل جمینای'}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setViewingArticle(art)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-[#0B111E] hover:bg-slate-800 text-xs text-slate-200 transition-colors whitespace-nowrap shrink-0"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>متن کامل</span>
                      </button>
                    </div>
                  </div>

                  {/* Analysis Breakdown & Tickers */}
                  {analysis && (
                    <div className="border-t border-slate-800 pt-3 space-y-2.5 text-xs">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                        <div className="flex items-center justify-between">
                          <span className="text-slate-400">بورس تهران:</span>
                          <span
                            className={`font-mono tabular-nums font-bold ${
                              analysis.bourseSentiment === 'BULLISH'
                                ? 'text-emerald-400'
                                : analysis.bourseSentiment === 'BEARISH'
                                ? 'text-rose-400'
                                : 'text-slate-300'
                            }`}
                          >
                            {analysis.bourseSentiment} ({analysis.bourseScore})
                          </span>
                        </div>

                        <div className="flex items-center justify-between sm:border-r sm:border-slate-800 sm:pr-4">
                          <span className="text-slate-400">طلا و ارز:</span>
                          <span
                            className={`font-mono tabular-nums font-bold ${
                              analysis.goldSentiment === 'BULLISH'
                                ? 'text-emerald-400'
                                : analysis.goldSentiment === 'BEARISH'
                                ? 'text-rose-400'
                                : 'text-slate-300'
                            }`}
                          >
                            {analysis.goldSentiment} ({analysis.goldScore})
                          </span>
                        </div>

                        <div className="flex items-center justify-between sm:border-r sm:border-slate-800 sm:pr-4">
                          <span className="text-slate-400">ریسک سیاسی:</span>
                          <span className="font-mono font-bold text-rose-400">{analysis.warRiskLevel}</span>
                        </div>
                      </div>

                      {(analysis.mentionedTickers?.length > 0 || analysis.focusedIndustry) && (
                        <div className="flex flex-wrap items-center gap-3 text-slate-400 pt-1">
                          {analysis.focusedIndustry && (
                            <span>
                              صنعت کانونی: <strong className="text-slate-200">{analysis.focusedIndustry}</strong>
                            </span>
                          )}
                          {analysis.mentionedTickers?.length > 0 && (
                            <span className="font-mono text-blue-400">
                              نمادها: {analysis.mentionedTickers.slice(0, 8).map((t) => `#${t.replace(/^#/, '')}`).join(' · ')}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Full Article Modal */}
      {viewingArticle && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setViewingArticle(null)}
        >
          <div
            className="bg-[#111827] border border-slate-800 rounded-xl max-w-3xl w-full p-6 space-y-4 shadow-2xl max-h-[85vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 border-b border-slate-800 pb-3">
              <div className="space-y-1">
                <h3 className="text-sm font-bold text-white">{viewingArticle.title}</h3>
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400 font-mono">
                  <span>{viewingArticle.sourceTitle}</span>
                  <span aria-hidden="true">·</span>
                  <span>{formatPublishedLabel(viewingArticle.publishedAt)}</span>
                  {(() => {
                    const safeViewingUrl = safeHref(viewingArticle.url);
                    return safeViewingUrl ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <a
                          href={safeViewingUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-blue-400 hover:text-blue-300 inline-flex items-center gap-1"
                        >
                          <span>باز کردن صفحه اصلی</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      </>
                    ) : null;
                  })()}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setViewingArticle(null)}
                className="text-xs text-slate-400 hover:text-white px-2.5 py-1 rounded-md border border-slate-800 shrink-0"
              >
                بستن
              </button>
            </div>

            {viewingArticle.analysis?.keyForecasts && viewingArticle.analysis.keyForecasts.length > 0 && (
              <div className="bg-[#0B111E] border border-slate-800 rounded-lg p-3 space-y-1.5 text-xs">
                <div className="font-bold text-blue-400">نکات و پیش‌بینی‌های کلیدی جمینای:</div>
                <ul className="space-y-1 text-slate-300">
                  {viewingArticle.analysis.keyForecasts.map((f, idx) => (
                    <li key={idx}>— {f}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="flex-1 overflow-y-auto bg-[#0B111E] border border-slate-800 p-4 rounded-lg text-xs text-slate-300 leading-relaxed whitespace-pre-wrap">
              {viewingArticle.contentText}
            </div>
          </div>
        </div>
      )}

      {/* Manual Single Article URL Modal */}
      {showManualModal && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setShowManualModal(false)}
        >
          <form
            onSubmit={handleManualSubmit}
            onClick={(e) => e.stopPropagation()}
            className="bg-[#111827] border border-slate-800 rounded-xl max-w-xl w-full p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Link2 className="w-4 h-4 text-blue-400" />
                <span>ثبت و استخراج مستقیم لینک یک مقاله تحلیلی</span>
              </h3>
              <button
                type="button"
                onClick={() => setShowManualModal(false)}
                className="text-xs text-slate-400 hover:text-white"
              >
                انصراف
              </button>
            </div>

            <div className="space-y-2">
              <label className="block text-xs text-slate-300">آدرس کامل مقاله *</label>
              <input
                type="url"
                required
                dir="ltr"
                placeholder="https://fardaname.com/stock-market-prediction-..."
                value={manualArticleUrl}
                onChange={(e) => setManualArticleUrl(e.target.value)}
                className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 font-mono focus:outline-none focus:border-blue-500"
              />
              <p className="text-[11px] text-slate-400 leading-relaxed">
                متن مقاله به‌صورت خودکار و ایمن استخراج شده، توسط جمینای تحلیل می‌شود و به منبع متناظر در حساب شما متصل می‌گردد.
              </p>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setShowManualModal(false)}
                className="px-4 py-2 text-xs text-slate-400 hover:text-white"
              >
                انصراف
              </button>
              <button
                type="submit"
                disabled={submittingManual}
                className="bg-blue-600 hover:bg-blue-500 text-white px-5 py-2 rounded-lg text-xs font-semibold transition-colors disabled:opacity-50"
              >
                {submittingManual ? 'در حال استخراج و تحلیل...' : 'استخراج و ذخیره'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
