import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Sparkles,
  RefreshCw,
  Radio,
  Activity,
  Clock,
  Landmark,
  Coins,
  Youtube,
  ShieldAlert,
  LogOut,
  Menu,
  X,
  Lock,
  AlertTriangle,
  Award,
  Globe,
  Briefcase,
  MessageSquare,
  Building2,
  CandlestickChart,
} from 'lucide-react';
import type {
  AutoScheduleConfig,
  AutoScheduleOverview,
  AutoScheduleType,
  TelegramMessage,
  DailyReport,
  TrackedChannel,
  YouTubeChannel,
  YouTubeVideo,
  WebSource,
  WebArticle,
  MarketCategory,
  ReportTimeRange,
  SchedulerJobState,
} from './types';
import { DailyReportView } from './components/DailyReportView';
import { ChannelManager } from './components/ChannelManager';
import { MessageFeed } from './components/MessageFeed';
import { AddMessageModal } from './components/AddMessageModal';
import { YouTubeManager } from './components/YouTubeManager';
import { WebSourcesManager } from './components/WebSourcesManager';
import { PaperTradingTab } from './components/PaperTradingTab';
import { SchedulerPanel } from './components/SchedulerPanel';
import { EvidenceDrawer, type EvidenceDrawerPayload } from './components/EvidenceDrawer';
import { ChannelAnalyticsTab } from './components/ChannelAnalyticsTab';
import { AnalystChatTab } from './components/AnalystChatTab';
import { CodalTab } from './components/CodalTab';
import { SymbolExplorerTab } from './components/SymbolExplorerTab';
import { MigrationPanel } from './components/MigrationPanel';
import { BrsApiEodPanel } from './components/BrsApiEodPanel';
import {
  auth,
  onAuthStateChanged,
  signInWithGooglePopup,
  signOutUser,
  type User,
} from './firebase';

type ActiveTab =
  | 'reports'
  | 'assistant'
  | 'analytics'
  | 'symbols'
  | 'codal'
  | 'paper'
  | 'messages'
  | 'channels'
  | 'web'
  | 'youtube'
  | 'scheduler';

const TAB_LABELS: Record<ActiveTab, string> = {
  reports: 'گزارش‌های تحلیلی',
  assistant: 'دستیار تحلیلی و ویس',
  analytics: 'تحلیل و امتیاز کانال‌ها',
  symbols: 'نمادها و نمودار',
  codal: 'کدال رسمی',
  paper: 'سبد آزمایشی',
  messages: 'پیام‌های تلگرام',
  channels: 'کانال‌های تلگرام',
  web: 'سایت‌های تحلیلی',
  youtube: 'ویدیوهای یوتیوب',
  scheduler: 'زمان‌بند خودکار',
};

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('reports');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [messages, setMessages] = useState<TelegramMessage[]>([]);
  const [channels, setChannels] = useState<TrackedChannel[]>([]);
  const [reports, setReports] = useState<DailyReport[]>([]);
  const [webSources, setWebSources] = useState<WebSource[]>([]);
  const [webArticles, setWebArticles] = useState<WebArticle[]>([]);
  const [ytChannels, setYtChannels] = useState<YouTubeChannel[]>([]);
  const [ytVideos, setYtVideos] = useState<YouTubeVideo[]>([]);
  const [jobState, setJobState] = useState<SchedulerJobState | null>(null);
  const [autoOverview, setAutoOverview] = useState<AutoScheduleOverview | null>(null);
  const [stats, setStats] = useState<any>(null);

  const [selectedTimeRange, setSelectedTimeRange] = useState<ReportTimeRange>('24H');
  const [reportError, setReportError] = useState<string | null>(null);

  const [loading, setLoading] = useState(false);
  const [syncingAll, setSyncingAll] = useState(false);
  const [generatingReport, setGeneratingReport] = useState(false);
  const [runningScheduledJob, setRunningScheduledJob] = useState(false);
  const [runningScheduleType, setRunningScheduleType] = useState<AutoScheduleType | null>(null);
  const [savingAutoConfig, setSavingAutoConfig] = useState(false);
  const [isManualModalOpen, setIsManualModalOpen] = useState(false);
  const [evidencePayload, setEvidencePayload] = useState<EvidenceDrawerPayload | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [firestoreQuotaBanner, setFirestoreQuotaBanner] = useState<{
    message: string;
    upgradeUrl?: string;
  } | null>(null);
  const quotaBlockedRef = useRef(false);
  const catchupTriggeredUidRef = useRef<string | null>(null);

  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [accessDeniedError, setAccessDeniedError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 4500);
  }, []);

  const authFetch = useCallback(async (url: string, init: RequestInit = {}) => {
    const currentUser = auth.currentUser;
    if (!currentUser) {
      throw new Error('نیاز به ورود با حساب کاربری گوگل');
    }
    const idToken = await currentUser.getIdToken();
    const headers = new Headers(init.headers || {});
    headers.set('Authorization', `Bearer ${idToken}`);
    const res = await fetch(url, {
      ...init,
      headers,
      credentials: 'same-origin',
    });
    if (res.status === 403) {
      try {
        const body = await res.clone().json();
        if (body?.code === 'EMAIL_NOT_ALLOWED') {
          setAccessDeniedError(
            body.error || 'این ایمیل در فهرست کاربران مجاز سامانه قرار ندارد.'
          );
        }
      } catch {
        // Ignore non-JSON 403 bodies
      }
    }
    return res;
  }, []);

  const fetchData = useCallback(async () => {
    if (!auth.currentUser || !auth.currentUser.emailVerified) return;
    try {
      setLoading(true);
      const [msgRes, chRes, repRes, statRes, webSrcRes, webArtRes, ytChRes, ytVidRes, jobRes, autoRes] =
        await Promise.all([
          authFetch('/api/telegram/messages?limit=100'),
          authFetch('/api/channels'),
          authFetch('/api/gemini/reports'),
          authFetch('/api/stats'),
          authFetch('/api/web-sources'),
          authFetch('/api/web-articles?maxDays=30'),
          authFetch('/api/youtube/channels'),
          authFetch('/api/youtube/videos?maxDays=14'),
          authFetch('/api/jobs/state'),
          authFetch('/api/jobs/auto/overview'),
        ]);

      const responses = [msgRes, chRes, repRes, statRes, webSrcRes, webArtRes, ytChRes, ytVidRes, jobRes, autoRes];
      if (responses.some((r) => r.status === 403)) {
        return;
      }

      const [
        msgData,
        chData,
        repData,
        statData,
        webSrcData,
        webArtData,
        ytChData,
        ytVidData,
        jobData,
        autoData,
      ] = await Promise.all([
        msgRes.json().catch(() => ({})),
        chRes.json().catch(() => ({})),
        repRes.json().catch(() => ({})),
        statRes.json().catch(() => ({})),
        webSrcRes.json().catch(() => ({})),
        webArtRes.json().catch(() => ({})),
        ytChRes.json().catch(() => ({})),
        ytVidRes.json().catch(() => ({})),
        jobRes.json().catch(() => ({})),
        autoRes.json().catch(() => ({})),
      ]);

      const allPayloads = [
        msgData,
        chData,
        repData,
        statData,
        webSrcData,
        webArtData,
        ytChData,
        ytVidData,
        jobData,
        autoData,
      ];
      const quotaPayload = allPayloads.find((d) => d?.code === 'FIRESTORE_QUOTA_EXCEEDED');
      if (quotaPayload || responses.some((r) => r.status === 429)) {
        quotaBlockedRef.current = true;
        setFirestoreQuotaBanner({
          message:
            quotaPayload?.error ||
            'سهمیه خواندن روزانه Firestore به سقف مجاز رسیده است (بازنشانی در نیمه‌شب به وقت اقیانوس آرام / Midnight Pacific).',
          upgradeUrl: typeof quotaPayload?.upgradeUrl === 'string' ? quotaPayload.upgradeUrl : undefined,
        });
      } else {
        quotaBlockedRef.current = false;
        setFirestoreQuotaBanner(null);
      }

      if (msgData?.messages) setMessages(msgData.messages);
      if (chData?.channels) setChannels(chData.channels);
      if (repData?.reports) setReports(repData.reports);
      if (statData && !statData.error) setStats(statData);
      if (webSrcData?.sources) setWebSources(webSrcData.sources);
      if (webArtData?.articles) setWebArticles(webArtData.articles);
      if (ytChData?.channels) setYtChannels(ytChData.channels);
      if (ytVidData?.videos) setYtVideos(ytVidData.videos);
      if (jobData?.jobState) setJobState(jobData.jobState);
      if (autoData?.overview) setAutoOverview(autoData.overview);
    } catch (err) {
      console.error('Error fetching dashboard data:', err);
    } finally {
      setLoading(false);
    }
  }, [authFetch]);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user);
      setAuthReady(true);
      setAccessDeniedError(null);
      if (user && !user.emailVerified) {
        setAuthError('ایمیل حساب گوگل شما تایید نشده است. لطفاً با یک حساب تاییدشده وارد شوید.');
      } else {
        setAuthError(null);
      }
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    if (authReady && firebaseUser && firebaseUser.emailVerified) {
      fetchData();

      const runCatchupCycle = async (announceIfOnlyEmptySync = false) => {
        if (quotaBlockedRef.current) return;
        try {
          const res = await authFetch('/api/jobs/auto/catchup', { method: 'POST' });
          if (res.status === 403 || res.status === 429) return;
          const data = await res.json();
          if (data?.overview) setAutoOverview(data.overview);
          const executed = Array.isArray(data?.executed) ? data.executed : [];
          const succeeded = executed.filter((e: any) => e.success);
          if (succeeded.length > 0) {
            const hasReport = succeeded.some((e: any) => Boolean(e.reportId));
            const totalMsgs = succeeded.reduce(
              (acc: number, e: any) => acc + Number(e.newMessagesCount || 0),
              0
            );
            const totalArticles = succeeded.reduce(
              (acc: number, e: any) => acc + Number(e.newWebArticlesCount || 0),
              0
            );
            if (hasReport) {
              showToast('تحلیل خودکار زمان‌بندی‌شده سررسید تکمیل و ذخیره شد.');
            } else if (totalMsgs > 0 || totalArticles > 0 || announceIfOnlyEmptySync) {
              showToast(
                `همگام‌سازی خودکار اخبار انجام شد (${totalMsgs} پیام و ${totalArticles} مقاله جدید).`
              );
            }
            await fetchData();
          }
        } catch {
          // Silent background catchup
        }
      };

      if (catchupTriggeredUidRef.current !== firebaseUser.uid) {
        catchupTriggeredUidRef.current = firebaseUser.uid;
        void runCatchupCycle(false);
      }

      const intervalId = window.setInterval(() => {
        if (typeof document !== 'undefined' && document.hidden) return;
        void runCatchupCycle(false);
      }, 15 * 60 * 1000);

      return () => window.clearInterval(intervalId);
    } else if (authReady && !firebaseUser) {
      catchupTriggeredUidRef.current = null;
      setAccessDeniedError(null);
      setMessages([]);
      setChannels([]);
      setReports([]);
      setWebSources([]);
      setWebArticles([]);
      setYtChannels([]);
      setYtVideos([]);
      setJobState(null);
      setAutoOverview(null);
      setStats(null);
    }
  }, [authReady, firebaseUser, fetchData, authFetch, showToast]);

  const handleGoogleLogin = async () => {
    setSigningIn(true);
    setAuthError(null);
    setAccessDeniedError(null);
    try {
      const user = await signInWithGooglePopup();
      if (user && !user.emailVerified) {
        setAuthError('حساب گوگل شما دارای ایمیل تاییدشده نیست.');
      }
    } catch (err: any) {
      setAuthError(err?.message || 'ورود با حساب گوگل لغو شد یا پنجره بازشو مسدود شده است.');
    } finally {
      setSigningIn(false);
    }
  };

  const handleSyncAll = async () => {
    setSyncingAll(true);
    try {
      const res = await authFetch('/api/channels/sync-all', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || data?.success === false) {
        showToast(data?.error || data?.message || 'خطا در همگام‌سازی کانال‌های تلگرام');
      } else {
        showToast(
          data.message ||
            `همگام‌سازی انجام شد: ${data.newCount ?? 0} پیام جدید، ${data.duplicateCount ?? 0} تکراری`
        );
        await fetchData();
      }
    } catch {
      showToast('خطا در دریافت پیام‌ها از تلگرام');
    } finally {
      setSyncingAll(false);
    }
  };

  const handleSyncChannel = async (id: string) => {
    try {
      const res = await authFetch(`/api/channels/${id}/sync`, { method: 'POST' });
      const data = await res.json();
      if (data.status === 'error' || !data.success) {
        showToast(`خطای کانال: ${data.error || 'واکشی ناموفق'}`);
      } else {
        showToast(`دریافت شد: ${data.newCount} پیام جدید (${data.duplicateCount} تکراری).`);
      }
      await fetchData();
    } catch {
      showToast('خطا در همگام‌سازی کانال');
    }
  };

  const handleToggleChannel = async (id: string) => {
    try {
      const res = await authFetch(`/api/channels/${id}/toggle`, { method: 'PUT' });
      if (res.ok) {
        setChannels((prev) => prev.map((c) => (c.id === id ? { ...c, enabled: !c.enabled } : c)));
        showToast('وضعیت کانال بروزرسانی شد.');
      }
    } catch {
      showToast('خطا در تغییر وضعیت کانال');
    }
  };

  const handleDeleteChannel = async (id: string) => {
    try {
      const res = await authFetch(`/api/channels/${id}`, { method: 'DELETE' });
      const data = await res.json();
      if (data.success) {
        setChannels((prev) => prev.filter((c) => c.id !== id));
        showToast('کانال حذف شد.');
      }
    } catch {
      showToast('خطا در حذف کانال');
    }
  };

  const handleAddChannel = async (chData: {
    username: string;
    title: string;
    category: MarketCategory;
    description?: string;
  }): Promise<{ ok: boolean; saved?: boolean; message?: string }> => {
    try {
      const res = await authFetch('/api/channels', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(chData),
      });
      const data = await res.json();
      await fetchData();
      const saved = Boolean(data.channel);
      if (!data.success) {
        const msg = data.error || data.message || 'خطا در واکشی کانال تلگرام';
        showToast(msg);
        return { ok: false, saved, message: msg };
      }
      const msg = data.message || 'کانال افزوده و همگام‌سازی شد.';
      showToast(msg);
      return { ok: true, saved: true, message: msg };
    } catch {
      const msg = 'خطا در افزودن کانال';
      showToast(msg);
      return { ok: false, saved: false, message: msg };
    }
  };

  const handleAddWebSource = async (
    url: string,
    title?: string,
    category: MarketCategory = 'BOURSE'
  ): Promise<boolean> => {
    try {
      const res = await authFetch('/api/web-sources', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, title, category }),
      });
      const data = await res.json();
      await fetchData();
      if (!data.success) {
        const msg = data.error || data.message || 'خطا در ثبت سایت تحلیلی';
        showToast(msg);
        return false;
      }
      showToast(data.message || 'سایت تحلیلی ثبت و همگام‌سازی شد.');
      return true;
    } catch {
      showToast('خطا در ارتباط با سرور هنگام افزودن سایت');
      return false;
    }
  };

  const handleDeleteWebSource = async (id: string) => {
    try {
      const res = await authFetch(`/api/web-sources/${id}`, { method: 'DELETE' });
      const data = await res.json();
      if (data.success) {
        setWebSources((prev) => prev.filter((s) => s.id !== id));
        showToast(data.message || 'سایت تحلیلی حذف شد.');
      }
    } catch {
      showToast('خطا در حذف سایت تحلیلی');
    }
  };

  const handleToggleWebSource = async (id: string) => {
    try {
      const res = await authFetch(`/api/web-sources/${id}/toggle`, { method: 'PUT' });
      if (res.ok) {
        setWebSources((prev) => prev.map((s) => (s.id === id ? { ...s, enabled: !s.enabled } : s)));
        showToast('وضعیت همگام‌سازی خودکار سایت بروزرسانی شد.');
      }
    } catch {
      showToast('خطا در تغییر وضعیت سایت');
    }
  };

  const handleSyncWebSource = async (id: string) => {
    try {
      const res = await authFetch(`/api/web-sources/${id}/sync`, { method: 'POST' });
      const data = await res.json();
      if (!data.success) {
        showToast(data.error || 'خطا در واکشی مقالات سایت');
      } else {
        showToast(data.message || `واکشی انجام شد: ${data.newCount ?? 0} مقاله جدید.`);
      }
      await fetchData();
    } catch {
      showToast('خطا در همگام‌سازی سایت تحلیلی');
    }
  };

  const handleSyncAllWebSources = async () => {
    try {
      setLoading(true);
      const res = await authFetch('/api/web-sources/sync-all', { method: 'POST' });
      const data = await res.json();
      if (!data.success) {
        showToast(data.error || 'خطا در همگام‌سازی سایت‌های تحلیلی');
      } else {
        showToast(data.message || 'همه سایت‌های تحلیلی بروزرسانی شدند.');
      }
      await fetchData();
    } catch {
      showToast('خطا در دریافت مقالات سایت‌ها');
    } finally {
      setLoading(false);
    }
  };

  const handleAnalyzeWebArticle = async (id: string) => {
    try {
      const res = await authFetch(`/api/web-articles/${id}/analyze`, { method: 'POST' });
      const data = await res.json();
      if (data.success && data.analysis) {
        setWebArticles((prev) =>
          prev.map((a) => (a.id === id ? { ...a, analysis: data.analysis } : a))
        );
        showToast(data.message || 'مقاله توسط جمینای تحلیل شد.');
      } else {
        showToast(data.error || 'خطا در تحلیل مقاله');
      }
    } catch {
      showToast('خطا در تحلیل مقاله وب');
    }
  };

  const handleAddManualWebArticleUrl = async (
    url: string,
    sourceId?: string
  ): Promise<boolean> => {
    try {
      const res = await authFetch('/api/web-articles/manual', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, sourceId, autoAnalyze: true }),
      });
      const data = await res.json();
      if (!data.success) {
        showToast(data.error || 'خطا در استخراج لینک مقاله');
        return false;
      }
      showToast(data.message || 'مقاله استخراج و ذخیره شد.');
      await fetchData();
      return true;
    } catch {
      showToast('خطا در ارتباط با سرور برای استخراج لینک مقاله');
      return false;
    }
  };

  const handleAddYTChannel = async (handle: string, title?: string): Promise<boolean> => {
    try {
      const res = await authFetch('/api/youtube/channels', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ handle, title }),
      });
      const data = await res.json();
      await fetchData();
      if (!data.success) {
        showToast(data.error || 'خطا در ثبت کانال یوتیوب');
        return false;
      }
      showToast(data.message || 'کانال یوتیوب ثبت و همگام‌سازی شد.');
      return true;
    } catch {
      showToast('خطا در ارتباط با سرور');
      return false;
    }
  };

  const handleDeleteYTChannel = async (id: string) => {
    try {
      const res = await authFetch(`/api/youtube/channels/${id}`, { method: 'DELETE' });
      const data = await res.json();
      setYtChannels((prev) => prev.filter((c) => c.id !== id));
      showToast(data.message || 'کانال یوتیوب حذف شد.');
    } catch {
      showToast('خطا در حذف کانال یوتیوب');
    }
  };

  const handleSyncYTChannel = async (id: string) => {
    try {
      const res = await authFetch(`/api/youtube/channels/${id}/sync`, { method: 'POST' });
      const data = await res.json();
      if (!data.success) {
        showToast(data.error || 'ویدیویی برای این کانال یافت نشد');
      } else {
        showToast(data.message || 'ویدیوهای یوتیوب بروزرسانی شدند.');
      }
      await fetchData();
    } catch {
      showToast('خطا در دریافت ویدیوهای یوتیوب');
    }
  };

  const handleSyncAllYTChannels = async () => {
    try {
      setLoading(true);
      const res = await authFetch('/api/youtube/channels/sync-all', { method: 'POST' });
      const data = await res.json();
      if (!data.success) {
        showToast(data.error || 'خطا در همگام‌سازی کانال‌های یوتیوب');
      } else {
        showToast(data.message || 'همه کانال‌های یوتیوب بروزرسانی شدند.');
      }
      await fetchData();
    } catch {
      showToast('خطا در دریافت ویدیوهای یوتیوب');
    } finally {
      setLoading(false);
    }
  };

  const handleAnalyzeYTVideo = async (id: string, forceAnalyze = false) => {
    try {
      const res = await authFetch(`/api/youtube/videos/${id}/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ forceAnalyze }),
      });
      const data = await res.json();
      if (data.success) {
        if (data.video) {
          setYtVideos((prev) => prev.map((v) => (v.id === id ? { ...v, ...data.video } : v)));
        } else if (data.analysis) {
          setYtVideos((prev) =>
            prev.map((v) =>
              v.id === id
                ? { ...v, analysis: data.analysis, analysisSource: data.analysisSource || v.analysisSource }
                : v
            )
          );
        }
        showToast(data.message || 'تحلیل ویدیوی یوتیوب بروزرسانی شد.');
      } else {
        showToast(data.error || 'خطا در تحلیل ویدیو');
      }
    } catch {
      showToast('خطا در تحلیل ویدیوی یوتیوب');
    }
  };

  const handleRefreshYTCaptions = async (id?: string) => {
    try {
      const endpoint = id ? `/api/youtube/videos/${id}/refresh-captions` : '/api/youtube/refresh-captions';
      const res = await authFetch(endpoint, { method: 'POST' });
      const data = await res.json();
      if (!data.success) {
        showToast(data.error || 'خطا در بازخوانی زیرنویس یوتیوب');
        return;
      }
      if (id && data.video) {
        setYtVideos((prev) => prev.map((v) => (v.id === id ? { ...v, ...data.video } : v)));
      } else if (!id && data.upgradedCount > 0) {
        await fetchData();
      }
      showToast(data.message || 'بررسی زیرنویس انجام شد.');
    } catch {
      showToast('خطا در ارتباط با سرور برای بازخوانی زیرنویس');
    }
  };

  const handleAddManualYTTranscript = async (payload: {
    videoTitle: string;
    channelTitle: string;
    transcript: string;
    videoUrl?: string;
    daysAgo?: number;
  }): Promise<boolean> => {
    try {
      const res = await authFetch('/api/youtube/manual-transcript', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!data.success) {
        showToast(data.error || 'خطا در ثبت ترانسکریپت');
        return false;
      }
      showToast(data.message || 'ترانسکریپت ثبت و تحلیل شد.');
      await fetchData();
      return true;
    } catch {
      showToast('خطا در ارسال ترانسکریپت');
      return false;
    }
  };

  const handleGenerateReport = async (
    timeRange: ReportTimeRange = selectedTimeRange,
    forceRefresh = false
  ) => {
    setGeneratingReport(true);
    setReportError(null);
    try {
      const res = await authFetch('/api/gemini/daily-report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ timeRange, forceRefresh }),
      });
      const rawText = await res.text();
      let data: any = null;
      try {
        data = rawText ? JSON.parse(rawText) : null;
      } catch {
        data = null;
      }
      if (data?.success && data?.report) {
        setReports((prev) => {
          const withoutDup = prev.filter((r) => r.id !== data.report.id);
          return [data.report, ...withoutDup];
        });
        setActiveTab('reports');
        showToast(
          data.cached
            ? `گزارش بازه ${timeRange} از کش Firestore بارگذاری شد.`
            : `گزارش مستند بازه ${timeRange} تولید و ذخیره شد.`
        );
        await fetchData();
      } else {
        const fallbackStatusMsg =
          res.status === 504
            ? 'زمان پاسخ‌گویی سرور به پایان رسید (HTTP 504). دوباره تلاش کنید.'
            : !res.ok
            ? `خطای سرور (HTTP ${res.status}): امکان پردازش گزارش وجود نداشت.`
            : 'خطا در تولید گزارش یا نبود داده کافی در بازه انتخابی.';
        const errText = data?.error || fallbackStatusMsg;
        setReportError(errText);
        showToast(errText);
      }
    } catch (err: any) {
      const detail = err instanceof Error && err.message ? ` (${err.message})` : '';
      const errText = `خطا در ارتباط با سرور${detail}. هیچ گزارش ساختگی تولید نشد.`;
      setReportError(errText);
      showToast(errText);
    } finally {
      setGeneratingReport(false);
    }
  };

  const handleCompareReportWithMarket = async (reportId: string): Promise<void> => {
    try {
      const res = await authFetch(`/api/reports/${encodeURIComponent(reportId)}/market-comparison`, {
        method: 'POST',
      });
      const rawText = await res.text();
      let data: any = null;
      try {
        data = rawText ? JSON.parse(rawText) : null;
      } catch {
        data = null;
      }
      if (!res.ok || !data?.success || !data?.report) {
        showToast(data?.error || 'دریافت داده‌های مقایسه بازار ناموفق بود.');
        return;
      }
      setReports((prev) =>
        prev.map((r) => (r.id === data.report.id ? data.report : r))
      );
      showToast(data.message || 'گزارش با داده‌های واقعی بازار مقایسه شد.');
    } catch {
      showToast('خطا در ارتباط با سرور هنگام مقایسه با بازار واقعی.');
    }
  };

  const handleVerifyReportWithCodal = async (reportId: string): Promise<void> => {
    try {
      const res = await authFetch(`/api/codal/verify-report/${encodeURIComponent(reportId)}`, {
        method: 'POST',
      });
      const rawText = await res.text();
      let data: any = null;
      try {
        data = rawText ? JSON.parse(rawText) : null;
      } catch {
        data = null;
      }
      if (!res.ok || !data?.success || !data?.report) {
        showToast(data?.error || 'راستی‌آزمایی گزارش با کدال ناموفق بود.');
        return;
      }
      setReports((prev) => prev.map((r) => (r.id === data.report.id ? data.report : r)));
      showToast(data.message || 'راستی‌آزمایی با کدال انجام شد.');
    } catch {
      showToast('خطا در ارتباط با سرور هنگام راستی‌آزمایی با کدال.');
    }
  };

  const handleRunScheduled12hJob = async () => {
    setRunningScheduledJob(true);
    try {
      const res = await authFetch('/api/jobs/scheduled-12h', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ timeRange: '24H' }),
      });
      const rawText = await res.text();
      let data: any = null;
      try {
        data = rawText ? JSON.parse(rawText) : null;
      } catch {
        data = null;
      }
      if (data?.jobState) setJobState(data.jobState);
      if (data?.success) {
        showToast(`جاب ۱۲ ساعته اجرا شد: ${data.newMessagesStored} پیام جدید + گزارش ${data.reportId}`);
        await fetchData();
      } else {
        showToast(
          data?.error ||
            (!res.ok ? `خطای سرور (HTTP ${res.status}) در اجرای جاب ۱۲ ساعته` : 'خطا در اجرای جاب ۱۲ ساعته')
        );
      }
    } catch (err: any) {
      showToast(`خطا در اجرای پایپ‌لاین زمان‌بندی‌شده${err?.message ? `: ${err.message}` : ''}`);
    } finally {
      setRunningScheduledJob(false);
    }
  };

  const handleRefreshJobState = async () => {
    try {
      const [jobRes, autoRes] = await Promise.all([
        authFetch('/api/jobs/state'),
        authFetch('/api/jobs/auto/overview'),
      ]);
      const [jobData, autoData] = await Promise.all([jobRes.json(), autoRes.json()]);
      if (jobData.jobState) setJobState(jobData.jobState);
      if (autoData.overview) setAutoOverview(autoData.overview);
    } catch {
      showToast('خطا در بروزرسانی وضعیت زمان‌بند');
    }
  };

  const handleSaveAutoConfig = async (patch: Partial<AutoScheduleConfig>) => {
    setSavingAutoConfig(true);
    try {
      const res = await authFetch('/api/jobs/auto/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (data?.overview) setAutoOverview(data.overview);
      if (data?.success) {
        showToast(data.message || 'تنظیمات زمان‌بندی خودکار ذخیره شد.');
      } else {
        showToast(data?.error || 'خطا در ذخیره تنظیمات زمان‌بندی');
      }
    } catch {
      showToast('خطا در ذخیره تنظیمات زمان‌بندی');
    } finally {
      setSavingAutoConfig(false);
    }
  };

  const handleRunAutoSchedule = async (scheduleType: AutoScheduleType) => {
    setRunningScheduleType(scheduleType);
    try {
      const res = await authFetch('/api/jobs/auto/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scheduleType }),
      });
      const data = await res.json();
      if (data?.overview) setAutoOverview(data.overview);
      if (data?.jobState) setJobState(data.jobState);
      if (data?.success) {
        if (data.reportId) {
          showToast(`تحلیل زمان‌بندی‌شده تکمیل شد (گزارش ${data.reportId})`);
        } else if (scheduleType === 'news_sync' && !data.skippedAlreadyExecuted) {
          showToast(
            `همگام‌سازی دوره‌ای اخبار تکمیل شد (${Number(data.newMessagesStored || 0)} پیام و ${Number(
              data.newWebArticlesStored || 0
            )} مقاله جدید).`
          );
        } else {
          showToast(data.message || 'اجرای زمان‌بندی‌شده تکمیل شد.');
        }
        await fetchData();
      } else {
        showToast(data?.error || 'خطا در اجرای زمان‌بندی‌شده');
      }
    } catch (err: any) {
      showToast(`خطا در اجرای زمان‌بندی‌شده${err?.message ? `: ${err.message}` : ''}`);
    } finally {
      setRunningScheduleType(null);
    }
  };

  const handleAnalyzeMessage = async (id: string) => {
    try {
      const res = await authFetch('/api/gemini/analyze-message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      const data = await res.json();
      if (data.success && data.analysis) {
        setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, analysis: data.analysis } : m)));
        showToast('پیام توسط جمینای تحلیل شد.');
      } else {
        showToast(data.error || 'خطا در تحلیل پیام');
      }
    } catch {
      showToast('خطا در تحلیل پیام');
    }
  };

  const handleDeleteMessage = async (id: string) => {
    try {
      await authFetch(`/api/telegram/messages/${id}`, { method: 'DELETE' });
      setMessages((prev) => prev.filter((m) => m.id !== id));
      showToast('پیام حذف شد.');
    } catch {
      showToast('خطا در حذف پیام');
    }
  };

  const saveChannelMessage = async (payload: {
    channel: string;
    channelTitle: string;
    text: string;
    autoAnalyze: boolean;
  }): Promise<boolean> => {
    try {
      const res = await authFetch('/api/telegram/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (data.success && data.message) {
        setMessages((prev) => [data.message, ...prev]);
        showToast('پیام با موفقیت در Firestore ثبت شد.');
        await fetchData();
        return true;
      }
      showToast(data.error || 'خطا در ثبت پیام');
      return false;
    } catch {
      showToast('خطا در ثبت پیام');
      return false;
    }
  };

  const handleAddManualMessage = async (payload: {
    channel: string;
    channelTitle: string;
    text: string;
    autoAnalyze: boolean;
  }): Promise<void> => {
    await saveChannelMessage(payload);
  };

  // Auth loading state
  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#0B111E] text-slate-200 flex items-center justify-center p-6">
        <div className="text-xs text-slate-400">در حال بررسی وضعیت نشست فایربیس...</div>
      </div>
    );
  }

  // Mandatory Google Firebase Sign-In Gate
  if (!firebaseUser || !firebaseUser.emailVerified) {
    return (
      <div className="min-h-screen bg-[#0B111E] text-slate-100 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-[#111827] border border-slate-800 rounded-xl p-8 space-y-6">
          <div className="space-y-2">
            <div className="inline-flex items-center gap-2 text-xs text-blue-400 font-semibold">
              <Lock className="w-4 h-4" />
              <span>احراز هویت اجباری Firebase</span>
            </div>
            <h1 className="text-xl font-bold text-white">TeleMarket AI</h1>
            <p className="text-xs text-slate-400 leading-relaxed">
              تمامی کانال‌ها، پیام‌های تلگرام، گزارش‌های تحلیلی جمینای و تاریخچه نمادها در پایگاه داده اختصاصی Cloud SQL (PostgreSQL) ذخیره می‌شوند. ورود و احراز هویت با حساب گوگل (Firebase Auth) انجام می‌شود.
            </p>
          </div>

          {authError && (
            <div className="border border-rose-800 bg-rose-950/30 rounded-lg p-3 text-xs text-rose-300 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{authError}</span>
            </div>
          )}

          <div className="space-y-3 border-t border-slate-800 pt-5">
            <button
              type="button"
              onClick={handleGoogleLogin}
              disabled={signingIn}
              className="w-full flex items-center justify-center gap-2.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white px-4 py-2.5 rounded-lg text-sm font-semibold transition-colors"
            >
              <span>{signingIn ? 'در حال اتصال به گوگل...' : 'ورود با حساب گوگل'}</span>
            </button>

            {firebaseUser && !firebaseUser.emailVerified && (
              <button
                type="button"
                onClick={() => signOutUser()}
                className="w-full text-xs text-slate-400 hover:text-slate-200 py-1.5 transition-colors"
              >
                خروج از حساب تاییدنشده
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (accessDeniedError) {
    return (
      <div className="min-h-screen bg-[#0B111E] text-slate-100 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-[#111827] border border-rose-800 rounded-xl p-8 space-y-5">
          <div className="space-y-2">
            <div className="inline-flex items-center gap-2 text-xs text-rose-400 font-semibold">
              <ShieldAlert className="w-4 h-4" />
              <span>عدم دسترسی حساب کاربری</span>
            </div>
            <h1 className="text-lg font-bold text-white">حساب شما در فهرست مجاز نیست</h1>
            <p className="text-xs text-slate-300 leading-relaxed">{accessDeniedError}</p>
            {firebaseUser.email && (
              <div
                className="text-xs font-mono text-slate-400 border border-slate-800 bg-[#0B111E] rounded-lg px-3 py-2 truncate"
                dir="ltr"
              >
                {firebaseUser.email}
              </div>
            )}
          </div>

          <div className="border-t border-slate-800 pt-4">
            <button
              type="button"
              onClick={() => {
                setAccessDeniedError(null);
                void signOutUser();
              }}
              className="w-full flex items-center justify-center gap-2 bg-slate-800 hover:bg-slate-700 text-white px-4 py-2.5 rounded-lg text-xs font-semibold transition-colors"
            >
              <LogOut className="w-4 h-4" />
              <span>خروج و تغییر حساب گوگل</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  const latestReport = reports[0] || stats?.latestReport;
  const bourseSent = latestReport?.bourseSentiment;
  const goldSent = latestReport?.goldSentiment;
  const warIndex = latestReport?.warRiskIndex;

  const navItems: Array<{ id: ActiveTab; label: string; count?: number; Icon: React.ElementType }> = [
    { id: 'reports', label: 'گزارش‌های تحلیلی', count: reports.length, Icon: Sparkles },
    { id: 'assistant', label: 'دستیار تحلیلی و ویس', Icon: MessageSquare },
    { id: 'analytics', label: 'تحلیل و امتیاز کانال‌ها', Icon: Award },
    { id: 'symbols', label: 'نمادها و نمودار', Icon: CandlestickChart },
    { id: 'codal', label: 'کدال رسمی', Icon: Building2 },
    { id: 'paper', label: 'سبد آزمایشی', Icon: Briefcase },
    { id: 'messages', label: 'پیام‌های تلگرام', count: messages.length, Icon: Activity },
    { id: 'channels', label: 'کانال‌های تلگرام', count: channels.length, Icon: Radio },
    { id: 'web', label: 'سایت‌های تحلیلی', count: webSources.length, Icon: Globe },
    { id: 'youtube', label: 'ویدیوهای یوتیوب', count: ytVideos.length, Icon: Youtube },
    { id: 'scheduler', label: 'زمان‌بند خودکار', Icon: Clock },
  ];

  const handleSelectTab = (tab: ActiveTab) => {
    setActiveTab(tab);
    setMobileNavOpen(false);
  };

  return (
    <div className="min-h-screen bg-[#0B111E] text-slate-100 flex">
      {/* Toast Notification */}
      {toastMessage && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 bg-[#111827] border border-slate-700 text-slate-100 px-5 py-2.5 rounded-lg text-xs font-medium shadow-2xl">
          {toastMessage}
        </div>
      )}

      {/* Mobile Sidebar Drawer */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/70 lg:hidden"
          onClick={() => setMobileNavOpen(false)}
        >
          <aside
            className="w-64 h-full bg-[#111827] border-l border-slate-800 p-5 flex flex-col justify-between"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-6">
              <div className="flex items-center justify-between border-b border-slate-800 pb-4">
                <span className="text-base font-bold text-white whitespace-nowrap shrink-0">
                  TeleMarket AI
                </span>
                <button
                  type="button"
                  onClick={() => setMobileNavOpen(false)}
                  className="p-1 text-slate-400 hover:text-white"
                  aria-label="بستن منو"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <nav className="space-y-1">
                {navItems.map((item) => {
                  const Icon = item.Icon;
                  const active = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleSelectTab(item.id)}
                      className={`w-full flex items-center justify-between px-3 py-2.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                        active
                          ? 'bg-blue-600/15 text-blue-400'
                          : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/50'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2.5">
                        <Icon className="w-4 h-4 shrink-0" />
                        <span>{item.label}</span>
                      </span>
                      {item.count !== undefined && (
                        <span className="font-mono tabular-nums text-slate-400">{item.count}</span>
                      )}
                    </button>
                  );
                })}
              </nav>
            </div>

            <div className="border-t border-slate-800 pt-4 space-y-2 text-xs">
              <div className="text-slate-400 truncate font-mono" dir="ltr">
                {firebaseUser.email}
              </div>
              <button
                type="button"
                onClick={() => signOutUser()}
                className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-slate-300 hover:bg-slate-800 transition-colors"
              >
                <LogOut className="w-4 h-4" />
                <span>خروج از حساب</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Desktop RTL Sidebar (256px) */}
      <aside className="hidden lg:flex w-64 shrink-0 bg-[#111827] border-l border-slate-800 flex-col justify-between sticky top-0 h-screen p-5">
        <div className="space-y-6">
          <div className="border-b border-slate-800 pb-4">
            <span className="text-base font-bold text-white tracking-tight whitespace-nowrap shrink-0">
              TeleMarket AI
            </span>
          </div>

          <nav className="space-y-1" aria-label="ناوبری اصلی">
            {navItems.map((item) => {
              const Icon = item.Icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`w-full flex items-center justify-between px-3 py-2.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-blue-600/15 text-blue-400'
                      : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/50'
                  }`}
                >
                  <span className="inline-flex items-center gap-2.5">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </span>
                  {item.count !== undefined && (
                    <span className="font-mono tabular-nums text-slate-400">{item.count}</span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="border-t border-slate-800 pt-4 space-y-2 text-xs">
          <div className="text-slate-400 truncate font-mono" dir="ltr" title={firebaseUser.email || ''}>
            {firebaseUser.email}
          </div>
          <button
            type="button"
            onClick={() => signOutUser()}
            className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-slate-300 hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            <LogOut className="w-4 h-4 shrink-0" />
            <span>خروج</span>
          </button>
        </div>
      </aside>

      {/* Main Content Shell */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Clean 3-Zone Top Header */}
        <header className="border-b border-slate-800 bg-[#0B111E] sticky top-0 z-30 px-4 sm:px-6 py-3.5 flex items-center justify-between gap-8">
          {/* Zone 1: Breadcrumb */}
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-1.5 rounded-lg border border-slate-800 text-slate-300 hover:text-white"
              aria-label="باز کردن منو"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="text-sm font-semibold text-white whitespace-nowrap shrink-0">
              <span className="text-slate-400">داشبورد</span>
              <span className="mx-2 text-slate-600">/</span>
              <span>{TAB_LABELS[activeTab]}</span>
            </div>
          </div>

          {/* Zone 2: Concise single-line navigation links */}
          <nav className="hidden xl:flex items-center gap-5 text-xs font-medium text-slate-400">
            {navItems.slice(0, 5).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === item.id ? 'text-white underline underline-offset-8' : 'hover:text-slate-200'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          {/* Zone 3: 1 Primary CTA */}
          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={handleSyncAll}
              disabled={syncingAll}
              className="inline-flex items-center gap-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncingAll ? 'animate-spin' : ''}`} />
              <span>{syncingAll ? 'در حال دریافت...' : 'همگام‌سازی فوری'}</span>
            </button>
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 space-y-6">
          {firestoreQuotaBanner && (
            <div className="bg-amber-950/35 border border-amber-700/70 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3 min-w-0">
                <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-1 text-xs leading-relaxed">
                  <div className="font-semibold text-amber-200">
                    سقف سهمیه خواندن رایگان روزانه Firestore پر شده است
                  </div>
                  <p className="text-amber-100/80">{firestoreQuotaBanner.message}</p>
                  <p className="text-slate-300">
                    بخش‌های متصل به PostgreSQL و BrsApi.ir (کدال، شاخص‌ها، معاملات کاغذی، تحلیل کانال‌ها، چت‌بات و زمان‌بند) همچنان فعال هستند.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {firestoreQuotaBanner.upgradeUrl && (
                  <a
                    href={firestoreQuotaBanner.upgradeUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold transition-colors whitespace-nowrap"
                  >
                    مشاهده / ارتقای سهمیه
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => fetchData()}
                  className="px-3 py-1.5 rounded-lg border border-amber-600/60 text-amber-200 hover:bg-amber-900/40 text-xs font-medium transition-colors whitespace-nowrap"
                >
                  تلاش مجدد
                </button>
              </div>
            </div>
          )}

          {/* 4-Column KPI Summary Strip */}
          <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-[#111827] border border-slate-800 rounded-xl p-4 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span className="inline-flex items-center gap-1.5 text-blue-400 font-semibold">
                  <Landmark className="w-4 h-4" />
                  <span>سنتیمنت بورس</span>
                </span>
                <span className="font-mono tabular-nums text-white font-bold">
                  {bourseSent?.score !== undefined
                    ? bourseSent.score > 0
                      ? `+${bourseSent.score}`
                      : bourseSent.score
                    : '—'}
                </span>
              </div>
              <div className="text-base font-bold text-white">
                {!bourseSent
                  ? 'بدون گزارش'
                  : bourseSent.sentiment.includes('BULLISH')
                  ? 'صعودی'
                  : bourseSent.sentiment.includes('BEARISH')
                  ? 'نزولی'
                  : 'خنثی'}
              </div>
              <div className="text-xs text-slate-400 truncate">
                {latestReport?.leadingIndustry?.name
                  ? `صنعت پیشرو: ${latestReport.leadingIndustry.name}`
                  : 'مبتنی بر داده‌های واقعی'}
              </div>
            </div>

            <div className="bg-[#111827] border border-slate-800 rounded-xl p-4 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span className="inline-flex items-center gap-1.5 text-amber-400 font-semibold">
                  <Coins className="w-4 h-4" />
                  <span>سنتیمنت طلا و ارز</span>
                </span>
                <span className="font-mono tabular-nums text-white font-bold">
                  {goldSent?.score !== undefined
                    ? goldSent.score > 0
                      ? `+${goldSent.score}`
                      : goldSent.score
                    : '—'}
                </span>
              </div>
              <div className="text-base font-bold text-white">
                {!goldSent
                  ? 'بدون گزارش'
                  : goldSent.sentiment.includes('BULLISH')
                  ? 'صعودی'
                  : goldSent.sentiment.includes('BEARISH')
                  ? 'نزولی'
                  : 'خنثی'}
              </div>
              <div className="text-xs text-slate-400 truncate">بازار طلا، سکه و نرخ ارز</div>
            </div>

            <div className="bg-[#111827] border border-slate-800 rounded-xl p-4 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span className="inline-flex items-center gap-1.5 text-rose-400 font-semibold">
                  <ShieldAlert className="w-4 h-4" />
                  <span>شاخص ریسک جنگ</span>
                </span>
                <span className="font-mono tabular-nums text-white font-bold">
                  {warIndex ? `${warIndex.score}%` : '—'}
                </span>
              </div>
              <div className="text-base font-bold text-rose-300 font-mono">
                {warIndex ? warIndex.level : '—'}
              </div>
              <div className="text-xs text-slate-400 truncate">
                {warIndex?.statusText || 'پایش اخبار سیاسی و کلان'}
              </div>
            </div>

            <div className="bg-[#111827] border border-slate-800 rounded-xl p-4 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span className="inline-flex items-center gap-1.5 text-emerald-400 font-semibold">
                  <Activity className="w-4 h-4" />
                  <span>پیام‌های واقعی Firestore</span>
                </span>
                <button
                  type="button"
                  onClick={() => setActiveTab('messages')}
                  className="text-blue-400 hover:text-blue-300 font-medium"
                >
                  مشاهده
                </button>
              </div>
              <div className="text-base font-bold text-white font-mono tabular-nums">
                {messages.length} پیام
              </div>
              <div className="text-xs text-slate-400 font-mono tabular-nums">
                از {channels.filter((c) => c.enabled).length} کانال فعال
              </div>
            </div>
          </section>

          {/* Active View */}
          {activeTab === 'reports' && (
            <DailyReportView
              reports={reports}
              loading={loading}
              onGenerateReport={handleGenerateReport}
              generating={generatingReport}
              selectedTimeRange={selectedTimeRange}
              onSelectTimeRange={setSelectedTimeRange}
              reportError={reportError}
              onInspectEvidence={setEvidencePayload}
              onCompareWithMarket={handleCompareReportWithMarket}
              onVerifyReportWithCodal={handleVerifyReportWithCodal}
            />
          )}

          {activeTab === 'assistant' && (
            <AnalystChatTab
              authFetch={authFetch}
              channels={channels}
              onToast={showToast}
              onSaveAudioAsMessage={saveChannelMessage}
            />
          )}

          {activeTab === 'analytics' && (
            <ChannelAnalyticsTab authFetch={authFetch} onToast={showToast} />
          )}

          {activeTab === 'symbols' && (
            <SymbolExplorerTab authFetch={authFetch} onToast={showToast} />
          )}

          {activeTab === 'codal' && (
            <CodalTab authFetch={authFetch} onToast={showToast} />
          )}

          {activeTab === 'paper' && (
            <PaperTradingTab authFetch={authFetch} onToast={showToast} />
          )}

          {activeTab === 'messages' && (
            <MessageFeed
              messages={messages}
              loading={loading}
              onRefresh={fetchData}
              onAnalyzeMessage={handleAnalyzeMessage}
              onDeleteMessage={handleDeleteMessage}
              onOpenManualEntry={() => setIsManualModalOpen(true)}
            />
          )}

          {activeTab === 'channels' && (
            <ChannelManager
              channels={channels}
              loading={loading}
              onAddChannel={handleAddChannel}
              onToggleChannel={handleToggleChannel}
              onDeleteChannel={handleDeleteChannel}
              onSyncChannel={handleSyncChannel}
              onSyncAll={handleSyncAll}
              syncingAll={syncingAll}
            />
          )}

          {activeTab === 'web' && (
            <WebSourcesManager
              sources={webSources}
              articles={webArticles}
              loading={loading}
              onAddSource={handleAddWebSource}
              onDeleteSource={handleDeleteWebSource}
              onToggleSource={handleToggleWebSource}
              onSyncSource={handleSyncWebSource}
              onSyncAllSources={handleSyncAllWebSources}
              onAnalyzeArticle={handleAnalyzeWebArticle}
              onAddManualArticleUrl={handleAddManualWebArticleUrl}
            />
          )}

          {activeTab === 'youtube' && (
            <YouTubeManager
              channels={ytChannels}
              videos={ytVideos}
              loading={loading}
              onAddChannel={handleAddYTChannel}
              onDeleteChannel={handleDeleteYTChannel}
              onSyncChannel={handleSyncYTChannel}
              onSyncAllChannels={handleSyncAllYTChannels}
              onAnalyzeVideo={handleAnalyzeYTVideo}
              onRefreshCaptions={handleRefreshYTCaptions}
              onAddManualTranscript={handleAddManualYTTranscript}
              onRefresh={fetchData}
            />
          )}

          {activeTab === 'scheduler' && (
            <div className="space-y-6">
              <MigrationPanel
                authFetch={authFetch}
                onToast={showToast}
                onMigrated={fetchData}
              />
              <BrsApiEodPanel authFetch={authFetch} onToast={showToast} />
              <SchedulerPanel
                jobState={jobState}
                autoOverview={autoOverview}
                currentUserUid={firebaseUser?.uid || ''}
                loading={loading}
                running={runningScheduledJob}
                runningScheduleType={runningScheduleType}
                savingConfig={savingAutoConfig}
                onRunNow={handleRunScheduled12hJob}
                onRunAutoSchedule={handleRunAutoSchedule}
                onSaveAutoConfig={handleSaveAutoConfig}
                onRefreshState={handleRefreshJobState}
              />
            </div>
          )}
        </main>
      </div>

      <AddMessageModal
        isOpen={isManualModalOpen}
        onClose={() => setIsManualModalOpen(false)}
        onSubmit={handleAddManualMessage}
      />

      <EvidenceDrawer payload={evidencePayload} onClose={() => setEvidencePayload(null)} />
    </div>
  );
}
