import React, { useState } from 'react';
import {
  Search,
  TrendingUp,
  TrendingDown,
  Minus,
  Sparkles,
  RefreshCw,
  Trash2,
  Plus,
  ExternalLink,
  MessageSquare,
} from 'lucide-react';
import type { TelegramMessage, Sentiment } from '../types';
import { safeHref } from '../utils/url';

interface MessageFeedProps {
  messages: TelegramMessage[];
  loading: boolean;
  onRefresh: () => void;
  onAnalyzeMessage: (id: string) => Promise<void>;
  onDeleteMessage: (id: string) => void;
  onOpenManualEntry: () => void;
}

export const MessageFeed: React.FC<MessageFeedProps> = ({
  messages,
  loading,
  onRefresh,
  onAnalyzeMessage,
  onDeleteMessage,
  onOpenManualEntry,
}) => {
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [selectedSentiment, setSelectedSentiment] = useState<string>('ALL');
  const [analyzingId, setAnalyzingId] = useState<string | null>(null);

  const filteredMessages = messages.filter((msg) => {
    if (search.trim()) {
      const q = search.toLowerCase();
      const matchText = msg.text.toLowerCase().includes(q);
      const matchChannel = (msg.channelTitle || msg.channelUsername || msg.channel || '')
        .toLowerCase()
        .includes(q);
      const matchTicker = msg.analysis?.tickers.some((t) => t.toLowerCase().includes(q));
      if (!matchText && !matchChannel && !matchTicker) return false;
    }

    if (selectedCategory !== 'ALL' && msg.analysis?.category !== selectedCategory) {
      return false;
    }

    if (selectedSentiment !== 'ALL' && msg.analysis?.sentiment !== selectedSentiment) {
      return false;
    }

    return true;
  });

  const handleReanalyze = async (id: string) => {
    setAnalyzingId(id);
    await onAnalyzeMessage(id);
    setAnalyzingId(null);
  };

  const getSentimentMeta = (sentiment?: Sentiment) => {
    if (!sentiment) return null;
    switch (sentiment) {
      case 'BULLISH':
        return { label: 'صعودی', color: 'text-emerald-400', Icon: TrendingUp };
      case 'BEARISH':
        return { label: 'نزولی', color: 'text-rose-400', Icon: TrendingDown };
      case 'MIXED':
        return { label: 'دوگانه', color: 'text-blue-400', Icon: Minus };
      default:
        return { label: 'خنثی', color: 'text-slate-300', Icon: Minus };
    }
  };

  return (
    <div className="space-y-5">
      {/* Search & Filter Toolbar */}
      <section className="bg-[#111827] border border-slate-800 rounded-xl p-4 space-y-3">
        <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="جستجو در متن پیام‌ها، نام کانال یا نماد (#فولاد، #طلا، #دلار)..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full bg-[#0B111E] border border-slate-800 rounded-lg pr-10 pl-4 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
            />
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onOpenManualEntry}
              className="inline-flex items-center gap-1.5 bg-blue-600 hover:bg-blue-500 text-white px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>ثبت پیام دستی</span>
            </button>

            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              className="inline-flex items-center gap-1.5 border border-slate-700 bg-[#0B111E] hover:bg-slate-800 text-slate-200 px-3.5 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>بروزرسانی</span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-800 text-xs">
          <div className="flex flex-wrap items-center gap-1 bg-[#0B111E] border border-slate-800 rounded-lg p-1">
            {[
              { id: 'ALL', label: 'همه حوزه‌ها' },
              { id: 'BOURSE', label: 'بورس تهران' },
              { id: 'GOLD_CURRENCY', label: 'طلا و ارز' },
              { id: 'POLITICAL_MACRO', label: 'سیاسی و کلان' },
            ].map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setSelectedCategory(f.id)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  selectedCategory === f.id
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 bg-[#0B111E] border border-slate-800 rounded-lg p-1">
            {[
              { id: 'ALL', label: 'همه' },
              { id: 'BULLISH', label: 'صعودی' },
              { id: 'BEARISH', label: 'نزولی' },
              { id: 'NEUTRAL', label: 'خنثی' },
            ].map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setSelectedSentiment(s.id)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  selectedSentiment === s.id
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Messages List */}
      {loading && messages.length === 0 ? (
        <div className="space-y-3">
          {[1, 2, 3].map((k) => (
            <div key={k} className="bg-[#111827] border border-slate-800 rounded-xl p-5 space-y-2">
              <div className="h-4 w-48 bg-slate-800 rounded animate-pulse" />
              <div className="h-12 w-full bg-slate-800/60 rounded animate-pulse" />
            </div>
          ))}
        </div>
      ) : filteredMessages.length === 0 ? (
        <div className="bg-[#111827] border border-slate-800 rounded-xl p-12 text-center space-y-2">
          <MessageSquare className="w-8 h-8 text-slate-600 mx-auto" />
          <p className="text-sm font-semibold text-slate-300">پیامی مطابق فیلترهای فعلی یافت نشد</p>
          <p className="text-xs text-slate-500">
            می‌توانید فیلترها را تغییر دهید یا از بخش کانال‌های تلگرام پیام‌های جدید را همگام‌سازی کنید.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredMessages.map((msg) => {
            const isAnalyzing = analyzingId === msg.id;
            const sent = getSentimentMeta(msg.analysis?.sentiment);
            const SentIcon = sent?.Icon;
            const channelHandle = msg.channelUsername || msg.channel || '';
            const cleanUser = channelHandle.replace(/^@/, '');
            const msgId = msg.externalMessageId || '';
            const directPostUrl = safeHref(
              msg.postUrl || msg.url || (cleanUser && msgId ? `https://t.me/${cleanUser}/${msgId}` : '')
            );
            const pubTime = msg.publishedAt || msg.timestamp;

            return (
              <article
                key={msg.id}
                className="bg-[#111827] border border-slate-800 rounded-xl p-5 space-y-3.5"
              >
                {/* Unboxed Metadata Header */}
                <div className="flex flex-wrap items-center justify-between gap-3 text-xs border-b border-slate-800 pb-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-white">{msg.channelTitle || channelHandle}</span>
                    <span aria-hidden="true" className="text-slate-600">·</span>
                    <span className="font-mono text-blue-400" dir="ltr">
                      {channelHandle}
                    </span>
                    {msgId && (
                      <>
                        <span aria-hidden="true" className="text-slate-600">·</span>
                        <span className="font-mono tabular-nums text-slate-400" dir="ltr">
                          #{msgId}
                        </span>
                      </>
                    )}
                    {msg.contentHash && (
                      <>
                        <span aria-hidden="true" className="text-slate-600">·</span>
                        <span className="font-mono text-slate-500" title={`SHA-256: ${msg.contentHash}`}>
                          {msg.contentHash.slice(0, 8)}
                        </span>
                      </>
                    )}
                  </div>

                  <div className="flex items-center gap-3">
                    {directPostUrl && (
                      <a
                        href={directPostUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        dir="ltr"
                        className="inline-flex items-center gap-1 font-mono text-emerald-400 hover:text-emerald-300 transition-colors"
                      >
                        <span>{cleanUser && msgId ? `t.me/${cleanUser}/${msgId}` : 'لینک پست'}</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}

                    <span className="font-mono tabular-nums text-slate-400" title={pubTime}>
                      {new Date(pubTime).toLocaleString('fa-IR', {
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>

                    <button
                      type="button"
                      onClick={() => onDeleteMessage(msg.id)}
                      className="p-1 rounded text-slate-500 hover:text-rose-400 transition-colors"
                      title="حذف پیام"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Raw Message Text */}
                <p className="text-sm text-slate-200 leading-relaxed whitespace-pre-wrap">{msg.text}</p>

                {/* Gemini Analysis Section (Hairline separated, no nested box) */}
                {msg.analysis ? (
                  <div className="border-t border-slate-800 pt-3 space-y-2 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        {sent && SentIcon && (
                          <span className={`inline-flex items-center gap-1 font-semibold ${sent.color}`}>
                            <SentIcon className="w-3.5 h-3.5" />
                            <span>{sent.label}</span>
                            <span className="font-mono tabular-nums">
                              ({msg.analysis.sentimentScore > 0 ? `+${msg.analysis.sentimentScore}` : msg.analysis.sentimentScore})
                            </span>
                          </span>
                        )}
                        {msg.analysis.actionableSignal && (
                          <>
                            <span aria-hidden="true" className="text-slate-600">·</span>
                            <span className="font-mono text-slate-300">
                              سیگنال: {msg.analysis.actionableSignal}
                            </span>
                          </>
                        )}
                        {msg.analysis.industryFocus && (
                          <>
                            <span aria-hidden="true" className="text-slate-600">·</span>
                            <span className="text-slate-300">صنعت: {msg.analysis.industryFocus}</span>
                          </>
                        )}
                      </div>

                      {msg.analysis.tickers.length > 0 && (
                        <div className="font-mono text-blue-400 flex flex-wrap gap-2">
                          {msg.analysis.tickers.map((t) => (
                            <span key={t}>#{t}</span>
                          ))}
                        </div>
                      )}
                    </div>

                    <p className="text-slate-300 leading-relaxed">{msg.analysis.summary}</p>

                    {msg.analysis.politicalImpact && (
                      <p className="text-rose-300 leading-relaxed">
                        اثر سیاسی: {msg.analysis.politicalImpact}
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="border-t border-slate-800 pt-3 flex items-center justify-between gap-3 text-xs">
                    <span className="text-slate-400">
                      تحلیل انفرادی هنوز انجام نشده است (در گزارش دوره‌ای لحاظ می‌شود).
                    </span>
                    <button
                      type="button"
                      onClick={() => handleReanalyze(msg.id)}
                      disabled={isAnalyzing}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-[#0B111E] hover:bg-slate-800 text-slate-200 transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                    >
                      <Sparkles className={`w-3.5 h-3.5 text-blue-400 ${isAnalyzing ? 'animate-spin' : ''}`} />
                      <span>{isAnalyzing ? 'در حال تحلیل...' : 'تحلیل با جمینای'}</span>
                    </button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};
