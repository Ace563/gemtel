import React, { useMemo, useState } from 'react';
import {
  Youtube,
  Plus,
  Trash2,
  RefreshCw,
  FileText,
  Clock,
  Eye,
  Video,
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Sparkles,
  Filter,
} from 'lucide-react';
import type { YouTubeChannel, YouTubeVideo } from '../types';
import { safeHref } from '../utils/url';

type RelevanceFilter = 'ALL' | 'RELEVANT' | 'HAS_TRANSCRIPT' | 'IRRELEVANT';

interface YouTubeManagerProps {
  channels: YouTubeChannel[];
  videos: YouTubeVideo[];
  loading: boolean;
  onAddChannel: (handle: string, title?: string) => Promise<boolean>;
  onDeleteChannel: (id: string) => Promise<void>;
  onSyncChannel: (id: string) => Promise<void>;
  onSyncAllChannels?: () => Promise<void>;
  onAnalyzeVideo?: (id: string, forceAnalyze?: boolean) => Promise<void>;
  onRefreshCaptions?: (id?: string) => Promise<void>;
  onAddManualTranscript: (data: {
    videoTitle: string;
    channelTitle: string;
    transcript: string;
    videoUrl?: string;
    daysAgo?: number;
  }) => Promise<boolean>;
  onRefresh: () => void;
}

export const YouTubeManager: React.FC<YouTubeManagerProps> = ({
  channels,
  videos,
  loading,
  onAddChannel,
  onDeleteChannel,
  onSyncChannel,
  onSyncAllChannels,
  onAnalyzeVideo,
  onRefreshCaptions,
  onAddManualTranscript,
  onRefresh,
}) => {
  const [newHandle, setNewHandle] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [submittingChannel, setSubmittingChannel] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [syncingAll, setSyncingAll] = useState(false);
  const [analyzingVideoId, setAnalyzingVideoId] = useState<string | null>(null);
  const [refreshingCaptionId, setRefreshingCaptionId] = useState<string | null>(null);
  const [refreshingCaptionsAll, setRefreshingCaptionsAll] = useState(false);
  const [relevanceFilter, setRelevanceFilter] = useState<RelevanceFilter>('ALL');

  const [showManualModal, setShowManualModal] = useState(false);
  const [manualTitle, setManualTitle] = useState('');
  const [manualChannel, setManualChannel] = useState('');
  const [manualTranscript, setManualTranscript] = useState('');
  const [manualUrl, setManualUrl] = useState('');
  const [manualDaysAgo, setManualDaysAgo] = useState(1);
  const [submittingManual, setSubmittingManual] = useState(false);

  const [viewingTranscriptVideo, setViewingTranscriptVideo] = useState<YouTubeVideo | null>(null);
  const activeModalVideo = viewingTranscriptVideo
    ? videos.find((v) => v.id === viewingTranscriptVideo.id) || viewingTranscriptVideo
    : null;

  const stats = useMemo(() => {
    let unavailable = 0;
    let relevant = 0;
    let hasTranscript = 0;
    let irrelevant = 0;

    for (const v of videos) {
      if (v.transcriptStatus === 'transcript_unavailable' && !v.id.startsWith('manual_yt_')) {
        unavailable++;
      }
      if (v.transcriptStatus === 'verified_transcript' && Boolean(v.transcriptText)) {
        hasTranscript++;
      }
      if (v.marketRelevance === 'irrelevant') {
        irrelevant++;
      } else {
        relevant++;
      }
    }

    return { unavailable, relevant, hasTranscript, irrelevant };
  }, [videos]);

  const filteredVideos = useMemo(() => {
    switch (relevanceFilter) {
      case 'RELEVANT':
        return videos.filter((v) => v.marketRelevance !== 'irrelevant');
      case 'HAS_TRANSCRIPT':
        return videos.filter((v) => v.transcriptStatus === 'verified_transcript' && Boolean(v.transcriptText));
      case 'IRRELEVANT':
        return videos.filter((v) => v.marketRelevance === 'irrelevant');
      default:
        return videos;
    }
  }, [videos, relevanceFilter]);

  const handleChannelSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newHandle.trim()) return;
    setSubmittingChannel(true);
    const ok = await onAddChannel(newHandle.trim(), newTitle.trim() || undefined);
    setSubmittingChannel(false);
    if (ok) {
      setNewHandle('');
      setNewTitle('');
    }
  };

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualTitle.trim() || !manualTranscript.trim()) return;
    setSubmittingManual(true);
    const ok = await onAddManualTranscript({
      videoTitle: manualTitle.trim(),
      channelTitle: manualChannel.trim() || 'کانال یوتیوب',
      transcript: manualTranscript.trim(),
      videoUrl: manualUrl.trim() || undefined,
      daysAgo: manualDaysAgo,
    });
    setSubmittingManual(false);
    if (ok) {
      setManualTitle('');
      setManualChannel('');
      setManualTranscript('');
      setManualUrl('');
      setShowManualModal(false);
    }
  };

  const handleSyncSingle = async (id: string) => {
    setSyncingId(id);
    await onSyncChannel(id);
    setSyncingId(null);
  };

  const handleSyncAllClick = async () => {
    if (channels.length > 0 && onSyncAllChannels) {
      setSyncingAll(true);
      await onSyncAllChannels();
      setSyncingAll(false);
    } else {
      onRefresh();
    }
  };

  const handleAnalyzeSingleVideo = async (id: string, forceAnalyze = false) => {
    if (!onAnalyzeVideo) return;
    setAnalyzingVideoId(id);
    await onAnalyzeVideo(id, forceAnalyze);
    setAnalyzingVideoId(null);
  };

  const handleRefreshSingleCaptions = async (id: string) => {
    if (!onRefreshCaptions) return;
    setRefreshingCaptionId(id);
    await onRefreshCaptions(id);
    setRefreshingCaptionId(null);
  };

  const handleRefreshAllCaptions = async () => {
    if (!onRefreshCaptions) return;
    setRefreshingCaptionsAll(true);
    await onRefreshCaptions();
    setRefreshingCaptionsAll(false);
  };

  return (
    <div className="space-y-5">
      {/* Header Toolbar */}
      <section className="bg-[#111827] border border-slate-800 rounded-xl p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-base font-bold text-white flex items-center gap-2">
            <Youtube className="w-4 h-4 text-rose-400 shrink-0" />
            <span>پایش ویدیوهای یوتیوب و فیلتر هوشمند موضوعی</span>
          </h2>
          <p className="text-xs text-slate-400 max-w-2xl leading-relaxed">
            زیرنویس رسمی از چند مسیر استخراج می‌شود و در صورت محدودیت دسترسی یوتیوب، رونویسی صوتی جمینای متن گفتار ویدیو را به‌صورت خودکار استخراج می‌کند؛ عنوان ویدیو هرگز جایگزین متن نمی‌شود.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onRefreshCaptions && stats.unavailable > 0 && (
            <button
              type="button"
              onClick={handleRefreshAllCaptions}
              disabled={loading || refreshingCaptionsAll}
              className="inline-flex items-center gap-1.5 border border-amber-700/60 bg-[#0B111E] hover:bg-amber-950/30 disabled:opacity-50 text-amber-300 px-3.5 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 tabular-nums"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshingCaptionsAll ? 'animate-spin' : ''}`} />
              <span>
                {refreshingCaptionsAll
                  ? 'در حال استخراج...'
                  : `استخراج خودکار زیرنویس (${stats.unavailable})`}
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowManualModal(true)}
            className="inline-flex items-center gap-1.5 border border-slate-700 bg-[#0B111E] hover:bg-slate-800 text-slate-200 px-3.5 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>ثبت ترانسکریپت دستی</span>
          </button>

          <button
            type="button"
            onClick={handleSyncAllClick}
            disabled={loading || syncingAll}
            className="inline-flex items-center gap-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading || syncingAll ? 'animate-spin' : ''}`} />
            <span>{syncingAll ? 'در حال دریافت...' : 'همگام‌سازی ویدیوها'}</span>
          </button>
        </div>
      </section>

      {/* Add YouTube Channel Form */}
      <form onSubmit={handleChannelSubmit} className="bg-[#111827] border border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
          <h3 className="text-sm font-bold text-white">افزودن کانال یوتیوب</h3>
          <span className="text-xs text-slate-400">
            مثال: <span className="font-mono text-blue-400" dir="ltr">@feghtesad</span>
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="md:col-span-2">
            <label className="block text-xs text-slate-300 mb-1.5">هندل یا لینک کانال یوتیوب *</label>
            <input
              type="text"
              placeholder="@feghtesad یا https://www.youtube.com/@feghtesad"
              dir="ltr"
              value={newHandle}
              onChange={(e) => setNewHandle(e.target.value)}
              required
              className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-blue-500 font-mono"
            />
          </div>

          <div>
            <label className="block text-xs text-slate-300 mb-1.5">عنوان کانال (اختیاری)</label>
            <input
              type="text"
              placeholder="فردای اقتصاد"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-blue-500"
            />
          </div>
        </div>

        <div className="flex justify-end border-t border-slate-800 pt-3">
          <button
            type="submit"
            disabled={submittingChannel}
            className="inline-flex items-center gap-1.5 bg-blue-600 hover:bg-blue-500 text-white px-4 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <Plus className="w-4 h-4" />
            <span>{submittingChannel ? 'در حال واکشی...' : 'افزودن کانال یوتیوب'}</span>
          </button>
        </div>
      </form>

      {/* Tracked YouTube Channels */}
      <section className="space-y-3">
        <div className="flex items-center justify-between text-xs text-slate-400 px-1">
          <span className="font-semibold text-slate-200">کانال‌های یوتیوب ثبت‌شده</span>
          <span className="font-mono tabular-nums">{channels.length} کانال</span>
        </div>

        {channels.length === 0 ? (
          <div className="bg-[#111827] border border-slate-800 rounded-xl p-8 text-center text-xs text-slate-400">
            هنوز کانال یوتیوبی اضافه نشده است.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {channels.map((ch) => {
              const isSyncing = syncingId === ch.id;
              return (
                <div
                  key={ch.id}
                  className={`bg-[#111827] border rounded-xl p-4 space-y-3 ${
                    ch.status === 'error' ? 'border-rose-800' : 'border-slate-800'
                  }`}
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 text-xs">
                        <h4 className="text-sm font-bold text-white">{ch.title}</h4>
                        <span aria-hidden="true" className="text-slate-600">·</span>
                        {ch.status === 'error' ? (
                          <span className="inline-flex items-center gap-1 text-rose-400 font-semibold">
                            <AlertTriangle className="w-3.5 h-3.5" />
                            <span>خطا</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-emerald-400 font-semibold">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>متصل</span>
                          </span>
                        )}
                      </div>
                      <div className="text-xs font-mono tabular-nums text-slate-400" dir="ltr">
                        {ch.handle} · {ch.videosCount} videos
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleSyncSingle(ch.id)}
                        disabled={isSyncing}
                        className="inline-flex items-center gap-1.5 text-xs text-slate-200 px-3 py-1.5 rounded-lg border border-slate-700 bg-[#0B111E] hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                        <span>{isSyncing ? 'در حال دریافت...' : 'همگام‌سازی'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onDeleteChannel(ch.id)}
                        className="p-1.5 text-slate-500 hover:text-rose-400 transition-colors rounded-lg"
                        title="حذف کانال"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {ch.status === 'error' && ch.errorMessage && (
                    <div className="border-t border-rose-900/60 pt-2.5 text-xs text-rose-300 flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                      <span>{ch.errorMessage}</span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Videos List */}
      <section className="space-y-3 pt-2">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800 pb-3">
          <h3 className="text-sm font-bold text-white flex items-center gap-2 tabular-nums">
            <Video className="w-4 h-4 text-rose-400 shrink-0" />
            <span>ویدیوهای دریافت‌شده ({filteredVideos.length})</span>
          </h3>

          <div className="flex flex-wrap items-center gap-1 bg-[#0B111E] border border-slate-800 rounded-lg p-1 text-xs tabular-nums">
            {(
              [
                { key: 'ALL', label: `همه (${videos.length})` },
                { key: 'RELEVANT', label: `مرتبط با بازار (${stats.relevant})` },
                { key: 'HAS_TRANSCRIPT', label: `دارای زیرنویس (${stats.hasTranscript})` },
                { key: 'IRRELEVANT', label: `نامربوط به بازار (${stats.irrelevant})` },
              ] as const
            ).map((tab) => {
              const active = relevanceFilter === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setRelevanceFilter(tab.key)}
                  className={`px-2.5 py-1 rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    active ? 'bg-slate-800 text-white font-semibold' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {filteredVideos.length === 0 ? (
          <div className="bg-[#111827] border border-slate-800 rounded-xl p-10 text-center text-slate-400 text-xs">
            {videos.length === 0 ? 'هنوز ویدیویی ثبت نشده است.' : 'ویدیویی در این فیلد موضوعی یافت نشد.'}
          </div>
        ) : (
          <div className="space-y-3">
            {filteredVideos.map((vid) => {
              const analysis = vid.analysis;
              const isAnalyzingThis = analyzingVideoId === vid.id;
              const isRefreshingCaption = refreshingCaptionId === vid.id;
              const isVerifiedTranscript = vid.transcriptStatus === 'verified_transcript' && Boolean(vid.transcriptText);
              const isIrrelevant = vid.marketRelevance === 'irrelevant';
              const isManual = vid.id.startsWith('manual_yt_');

              return (
                <article
                  key={vid.id}
                  className={`bg-[#111827] border rounded-xl p-5 space-y-3.5 ${
                    isIrrelevant ? 'border-slate-800/80' : 'border-slate-800'
                  }`}
                >
                  {/* Video Metadata Header */}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs border-b border-slate-800 pb-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-white">{vid.channelTitle}</span>
                      <span aria-hidden="true" className="text-slate-600">·</span>
                      <span className="font-mono text-slate-400" dir="ltr">{vid.channelHandle}</span>
                      <span aria-hidden="true" className="text-slate-600">·</span>
                      {isVerifiedTranscript ? (
                        <span className="inline-flex items-center gap-1 text-emerald-400 font-semibold">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>
                            {vid.analysisSource === 'manual' ? 'ترانسکریپت دستی تاییدشده' : 'زیرنویس رسمی تاییدشده'}
                          </span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-amber-400 font-semibold">
                          <AlertTriangle className="w-3.5 h-3.5" />
                          <span>بدون زیرنویس رسمی (transcript_unavailable)</span>
                        </span>
                      )}
                      {isIrrelevant && (
                        <>
                          <span aria-hidden="true" className="text-slate-600">·</span>
                          <span className="inline-flex items-center gap-1 text-amber-400 font-semibold">
                            <Filter className="w-3.5 h-3.5" />
                            <span>نامربوط به بازار</span>
                          </span>
                        </>
                      )}
                      {vid.analysisSource === 'gemini_video_url' && (
                        <>
                          <span aria-hidden="true" className="text-slate-600">·</span>
                          <span className="text-blue-400 font-semibold">تحلیل مستقیم ویدیو با جمینای</span>
                        </>
                      )}
                    </div>

                    <div className="flex items-center gap-3 font-mono tabular-nums text-slate-400">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5" />
                        {vid.publishedAt}
                      </span>
                      {(() => {
                        const safeVidUrl = safeHref(vid.url);
                        return safeVidUrl ? (
                          <a
                            href={safeVidUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-blue-400 hover:text-blue-300 transition-colors"
                          >
                            <span>یوتیوب</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        ) : null;
                      })()}
                    </div>
                  </div>

                  {/* Title & Action Controls */}
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="space-y-2 flex-1">
                      <h4 className="text-sm font-bold text-white leading-relaxed">{vid.title}</h4>
                      {isIrrelevant && vid.relevanceReason && (
                        <p className="text-xs text-amber-300/90 leading-relaxed">{vid.relevanceReason}</p>
                      )}
                      {analysis?.summary && (
                        <p className="text-xs text-slate-300 leading-relaxed">{analysis.summary}</p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {onRefreshCaptions && !isManual && (
                        <button
                          type="button"
                          onClick={() => handleRefreshSingleCaptions(vid.id)}
                          disabled={isRefreshingCaption}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-[#0B111E] hover:bg-slate-800 text-xs text-slate-200 transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingCaption ? 'animate-spin' : ''}`} />
                          <span>
                            {isRefreshingCaption
                              ? 'در حال استخراج...'
                              : isVerifiedTranscript
                              ? 'بازخوانی متن کامل'
                              : 'استخراج زیرنویس / گفتار'}
                          </span>
                        </button>
                      )}

                      {onAnalyzeVideo && (
                        <button
                          type="button"
                          onClick={() => handleAnalyzeSingleVideo(vid.id, isIrrelevant)}
                          disabled={isAnalyzingThis}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
                            isIrrelevant && !analysis
                              ? 'border border-amber-700/60 bg-[#0B111E] hover:bg-amber-950/30 text-amber-300'
                              : 'bg-blue-600 hover:bg-blue-500 text-white'
                          }`}
                        >
                          <Sparkles className={`w-3.5 h-3.5 ${isAnalyzingThis ? 'animate-spin' : ''}`} />
                          <span>
                            {isAnalyzingThis
                              ? 'در حال تحلیل...'
                              : isIrrelevant && !analysis
                              ? 'تحلیل دستی با وجود نامربوط بودن'
                              : isVerifiedTranscript
                              ? 'تحلیل ترانسکریپت'
                              : 'تحلیل مستقیم ویدیو با جمینای'}
                          </span>
                        </button>
                      )}

                      {vid.transcriptText && (
                        <button
                          type="button"
                          onClick={() => setViewingTranscriptVideo(vid)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-[#0B111E] hover:bg-slate-800 text-xs text-slate-200 transition-colors whitespace-nowrap shrink-0"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>متن زیرنویس</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Analysis Breakdown Strip */}
                  {analysis && (
                    <div className="border-t border-slate-800 pt-3 grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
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
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Transcript Viewer Modal */}
      {activeModalVideo && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setViewingTranscriptVideo(null)}
        >
          <div
            className="bg-[#111827] border border-slate-800 rounded-xl max-w-3xl w-full p-6 space-y-4 shadow-2xl max-h-[85vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-bold text-white truncate">{activeModalVideo.title}</h3>
                <span className="text-xs text-slate-400 font-mono tabular-nums">
                  {activeModalVideo.channelTitle} · {activeModalVideo.publishedAt} ·{' '}
                  {(activeModalVideo.transcriptText?.length || 0).toLocaleString('en-US')} کاراکتر
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {onRefreshCaptions && !activeModalVideo.id.startsWith('manual_yt_') && (
                  <button
                    type="button"
                    onClick={() => void handleRefreshSingleCaptions(activeModalVideo.id)}
                    disabled={refreshingCaptionId === activeModalVideo.id}
                    className="inline-flex items-center gap-1.5 text-xs text-blue-300 hover:text-white px-2.5 py-1 rounded-md border border-slate-700 bg-[#0B111E] hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${
                        refreshingCaptionId === activeModalVideo.id ? 'animate-spin' : ''
                      }`}
                    />
                    <span>
                      {refreshingCaptionId === activeModalVideo.id
                        ? 'در حال استخراج...'
                        : 'بازخوانی متن کامل'}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setViewingTranscriptVideo(null)}
                  className="text-xs text-slate-400 hover:text-white px-2.5 py-1 rounded-md border border-slate-800 whitespace-nowrap shrink-0"
                >
                  بستن
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto bg-[#0B111E] border border-slate-800 p-4 rounded-lg text-xs text-slate-300 leading-relaxed whitespace-pre-wrap">
              {activeModalVideo.transcriptText}
            </div>
          </div>
        </div>
      )}

      {/* Manual Transcript Modal */}
      {showManualModal && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setShowManualModal(false)}
        >
          <form
            onSubmit={handleManualSubmit}
            onClick={(e) => e.stopPropagation()}
            className="bg-[#111827] border border-slate-800 rounded-xl max-w-2xl w-full p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <FileText className="w-4 h-4 text-blue-400" />
                <span>ثبت ترانسکریپت دستی ویدیوی یوتیوب</span>
              </h3>
              <button
                type="button"
                onClick={() => setShowManualModal(false)}
                className="text-xs text-slate-400 hover:text-white"
              >
                انصراف
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-slate-300 mb-1.5">عنوان ویدیو *</label>
                <input
                  type="text"
                  required
                  value={manualTitle}
                  onChange={(e) => setManualTitle(e.target.value)}
                  className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs text-slate-300 mb-1.5">نام کانال یوتیوب</label>
                <input
                  type="text"
                  value={manualChannel}
                  onChange={(e) => setManualChannel(e.target.value)}
                  className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-blue-500"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-xs text-slate-300 mb-1.5">لینک ویدیو (اختیاری)</label>
                <input
                  type="url"
                  dir="ltr"
                  placeholder="https://www.youtube.com/watch?v=..."
                  value={manualUrl}
                  onChange={(e) => setManualUrl(e.target.value)}
                  className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 font-mono focus:outline-none focus:border-blue-500"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-300 mb-1.5">فاصله زمانی (روز قبل)</label>
                <input
                  type="number"
                  min={0}
                  max={30}
                  value={manualDaysAgo}
                  onChange={(e) => setManualDaysAgo(Number(e.target.value) || 0)}
                  className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 font-mono tabular-nums focus:outline-none focus:border-blue-500"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs text-slate-300 mb-1.5">متن کامل ترانسکریپت *</label>
              <textarea
                rows={6}
                required
                value={manualTranscript}
                onChange={(e) => setManualTranscript(e.target.value)}
                className="w-full bg-[#0B111E] border border-slate-800 rounded-lg p-3 text-xs text-slate-100 focus:outline-none focus:border-blue-500"
              />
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
                {submittingManual ? 'در حال تحلیل...' : 'ثبت و تحلیل'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
