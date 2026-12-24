import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Check,
  Copy,
  FileAudio,
  MessageSquarePlus,
  Send,
  Sparkles,
  Trash2,
  Upload,
  User as UserIcon,
} from 'lucide-react';
import type {
  AudioTranscriptionResult,
  ChatContextScope,
  ChatMessageItem,
  ChatModelChoice,
  ChatRolePreset,
  ChatSessionItem,
  TrackedChannel,
} from '../types';

interface AnalystChatTabProps {
  authFetch: (url: string, init?: RequestInit) => Promise<Response>;
  channels: TrackedChannel[];
  onToast: (msg: string) => void;
  onSaveAudioAsMessage: (payload: {
    channel: string;
    channelTitle: string;
    text: string;
    autoAnalyze: boolean;
  }) => Promise<boolean>;
}

const DEFAULT_SCOPE: ChatContextScope = {
  includeReports: true,
  includeMessages: true,
  includeYouTubeWeb: true,
  includeAnalytics: true,
  includePaper: true,
};

const ROLE_OPTIONS: Array<{ value: ChatRolePreset; label: string }> = [
  { value: 'bourse_analyst', label: 'تحلیلگر بورس تهران' },
  { value: 'gold_macro', label: 'تحلیلگر طلا، ارز و کلان' },
  { value: 'credibility_auditor', label: 'ممیز اعتبار کانال‌ها و واگرایی' },
];

const STARTER_PROMPTS = [
  'جمع‌بندی فرصت‌ها و ریسک‌های امروز بورس و طلا بر اساس آخرین گزارش‌ها چیه؟',
  'کدام کانال‌ها بیشترین دقت و بیشترین واگرایی با بازار واقعی داشته‌اند؟',
  'بر اساس گزارش اخیر و سبد آزمایشی فعلی، چه ریسک‌ها یا اصلاحاتی قابل بررسی است؟',
];

const MAX_AUDIO_BYTES = 15 * 1024 * 1024;

function formatTehranClock(iso: string): string {
  try {
    return new Intl.DateTimeFormat('fa-IR', {
      timeZone: 'Asia/Tehran',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return '';
  }
}

function formatTehranDateShort(iso: string): string {
  try {
    return new Intl.DateTimeFormat('fa-IR', {
      timeZone: 'Asia/Tehran',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return '';
  }
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('خطا در خواندن فایل صوتی از دستگاه.'));
    reader.readAsDataURL(file);
  });
}

export const AnalystChatTab: React.FC<AnalystChatTabProps> = ({
  authFetch,
  channels,
  onToast,
  onSaveAudioAsMessage,
}) => {
  // Chat sessions & active thread state
  const [sessions, setSessions] = useState<ChatSessionItem[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<number | null>(null);
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);

  // Active controls
  const [rolePreset, setRolePreset] = useState<ChatRolePreset>('bourse_analyst');
  const [modelName, setModelName] = useState<ChatModelChoice>('gemini-4-hydrogen');
  const [contextScope, setContextScope] = useState<ChatContextScope>(DEFAULT_SCOPE);

  // Composer state
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const threadEndRef = useRef<HTMLDivElement | null>(null);

  // Audio upload & transcription state
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [transcriptionResult, setTranscriptionResult] =
    useState<AudioTranscriptionResult | null>(null);
  const [transcriptText, setTranscriptText] = useState('');
  const [voiceChannelInput, setVoiceChannelInput] = useState('@voice_channel');
  const [savingVoiceMessage, setSavingVoiceMessage] = useState(false);
  const [copiedTranscript, setCopiedTranscript] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) || null,
    [sessions, activeSessionId]
  );

  // Default voice channel from user's tracked channels if available
  useEffect(() => {
    if (channels.length > 0 && voiceChannelInput === '@voice_channel') {
      setVoiceChannelInput(channels[0].username);
    }
  }, [channels, voiceChannelInput]);

  const loadSessionMessages = useCallback(
    async (sessionId: number) => {
      setLoadingMessages(true);
      setChatError(null);
      try {
        const res = await authFetch(`/api/chat/sessions/${sessionId}/messages`);
        const data = await res.json();
        if (!res.ok || !data?.success) {
          setChatError(data?.error || 'خطا در بارگذاری تاریخچه گفت‌وگو.');
          return;
        }
        const loadedSession: ChatSessionItem = data.session;
        setActiveSessionId(loadedSession.id);
        setRolePreset(loadedSession.rolePreset);
        setModelName(loadedSession.modelName);
        setContextScope(loadedSession.contextScope);
        setMessages(Array.isArray(data.messages) ? data.messages : []);
      } catch {
        setChatError('خطا در ارتباط با سرور هنگام دریافت پیام‌های گفت‌وگو.');
      } finally {
        setLoadingMessages(false);
      }
    },
    [authFetch]
  );

  const fetchSessions = useCallback(
    async (autoSelectLatest = true) => {
      setLoadingSessions(true);
      try {
        const res = await authFetch('/api/chat/sessions');
        const data = await res.json();
        if (res.ok && data?.success) {
          const list: ChatSessionItem[] = Array.isArray(data.sessions) ? data.sessions : [];
          setSessions(list);
          if (autoSelectLatest && list.length > 0) {
            await loadSessionMessages(list[0].id);
          } else if (list.length === 0) {
            setActiveSessionId(null);
            setMessages([]);
          }
        }
      } catch {
        setChatError('امکان دریافت فهرست گفت‌وگوها وجود ندارد.');
      } finally {
        setLoadingSessions(false);
      }
    },
    [authFetch, loadSessionMessages]
  );

  useEffect(() => {
    void fetchSessions(true);
  }, [fetchSessions]);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, sending]);

  const createSession = useCallback(
    async (opts?: {
      title?: string;
      rolePreset?: ChatRolePreset;
      modelName?: ChatModelChoice;
      contextScope?: ChatContextScope;
    }): Promise<ChatSessionItem | null> => {
      try {
        const res = await authFetch('/api/chat/sessions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: opts?.title || 'گفت‌وگوی جدید',
            rolePreset: opts?.rolePreset || rolePreset,
            modelName: opts?.modelName || modelName,
            contextScope: opts?.contextScope || contextScope,
          }),
        });
        const data = await res.json();
        if (!res.ok || !data?.success || !data?.session) {
          onToast(data?.error || 'خطا در ایجاد گفت‌وگوی جدید');
          return null;
        }
        const created: ChatSessionItem = data.session;
        setSessions((prev) => [created, ...prev]);
        setActiveSessionId(created.id);
        setMessages([]);
        setChatError(null);
        return created;
      } catch {
        onToast('خطا در ایجاد گفت‌وگوی جدید');
        return null;
      }
    },
    [authFetch, contextScope, modelName, onToast, rolePreset]
  );

  const handleDeleteSession = async (sessionId: number, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      const res = await authFetch(`/api/chat/sessions/${sessionId}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        onToast(data?.error || 'خطا در حذف گفت‌وگو');
        return;
      }
      const remaining = sessions.filter((s) => s.id !== sessionId);
      setSessions(remaining);
      if (activeSessionId === sessionId) {
        if (remaining.length > 0) {
          await loadSessionMessages(remaining[0].id);
        } else {
          setActiveSessionId(null);
          setMessages([]);
        }
      }
      onToast('گفت‌وگو حذف شد.');
    } catch {
      onToast('خطا در حذف گفت‌وگو');
    }
  };

  const syncSessionSettings = async (patch: {
    rolePreset?: ChatRolePreset;
    modelName?: ChatModelChoice;
    contextScope?: ChatContextScope;
  }) => {
    if (!activeSessionId) return;
    try {
      const res = await authFetch(`/api/chat/sessions/${activeSessionId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (res.ok && data?.success && data?.session) {
        setSessions((prev) =>
          prev.map((s) => (s.id === data.session.id ? { ...s, ...data.session } : s))
        );
      }
    } catch {
      // Non-blocking; effective settings still travel with POST message
    }
  };

  const handleRoleChange = (nextRole: ChatRolePreset) => {
    setRolePreset(nextRole);
    void syncSessionSettings({ rolePreset: nextRole });
  };

  const handleModelChange = (nextModel: ChatModelChoice) => {
    setModelName(nextModel);
    void syncSessionSettings({ modelName: nextModel });
  };

  const handleScopeToggle = (key: keyof ChatContextScope) => {
    const nextScope: ChatContextScope = {
      ...contextScope,
      [key]: !contextScope[key],
    };
    setContextScope(nextScope);
    void syncSessionSettings({ contextScope: nextScope });
  };

  const sendMessageText = async (rawText: string) => {
    const content = rawText.trim();
    if (!content || sending) return;

    setSending(true);
    setChatError(null);

    let targetSessionId = activeSessionId;
    if (!targetSessionId) {
      const created = await createSession();
      if (!created) {
        setSending(false);
        return;
      }
      targetSessionId = created.id;
    }

    const optimisticUserMsg: ChatMessageItem = {
      id: -Date.now(),
      sessionId: targetSessionId,
      role: 'user',
      content,
      modelUsed: null,
      contextSummary: null,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticUserMsg]);
    setDraft('');

    try {
      const res = await authFetch(`/api/chat/sessions/${targetSessionId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content,
          rolePreset,
          modelName,
          contextScope,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        setMessages((prev) => prev.filter((m) => m.id !== optimisticUserMsg.id));
        setDraft(content);
        const errMsg = data?.error || 'پاسخ‌گویی دستیار ناموفق بود.';
        setChatError(errMsg);
        onToast(errMsg);
        return;
      }

      setMessages((prev) => [
        ...prev.filter((m) => m.id !== optimisticUserMsg.id),
        data.userMessage,
        data.assistantMessage,
      ]);

      if (data.session) {
        setSessions((prev) => {
          const others = prev.filter((s) => s.id !== data.session.id);
          return [data.session, ...others];
        });
      }
    } catch {
      setMessages((prev) => prev.filter((m) => m.id !== optimisticUserMsg.id));
      setDraft(content);
      setChatError('خطا در ارتباط با سرور هنگام ارسال پیام.');
    } finally {
      setSending(false);
    }
  };

  const handleComposerKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void sendMessageText(draft);
    }
  };

  // Audio file validation & transcription
  const acceptAudioFile = (file: File | null) => {
    setAudioError(null);
    if (!file) {
      setSelectedFile(null);
      return;
    }
    if (file.size === 0) {
      setAudioError('فایل انتخاب‌شده خالی است.');
      return;
    }
    if (file.size > MAX_AUDIO_BYTES) {
      setAudioError('حجم فایل صوتی نباید بیشتر از ۱۵ مگابایت باشد.');
      return;
    }
    setSelectedFile(file);
  };

  const handleTranscribeAudio = async () => {
    if (!selectedFile || transcribing) return;
    setTranscribing(true);
    setAudioError(null);
    try {
      const dataBase64 = await fileToBase64(selectedFile);
      const res = await authFetch('/api/audio/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: selectedFile.name,
          mimeType: selectedFile.type || 'application/octet-stream',
          dataBase64,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success || !data?.result) {
        const errText = data?.error || 'تبدیل ویس به متن ناموفق بود.';
        setAudioError(errText);
        onToast(errText);
        return;
      }
      setTranscriptionResult(data.result);
      setTranscriptText(data.result.transcript);
      onToast('فایل صوتی با موفقیت به متن فارسی تبدیل شد.');
    } catch {
      setAudioError('خطا در ارسال فایل صوتی به سرور.');
    } finally {
      setTranscribing(false);
    }
  };

  const handleSendTranscriptToChat = async () => {
    const clean = transcriptText.trim();
    if (!clean) return;
    const chLabel = voiceChannelInput.trim() || '@voice_channel';
    const prompt = `این متن پیاده‌شده از فایل صوتی کانال (${chLabel}) را تحلیل کن؛ سیگنال‌ها، نمادهای اشاره‌شده، سطح ریسک و هم‌خوانی یا واگرایی آن با آخرین گزارش‌های بازار را بررسی کن:\n\n${clean}`;
    await sendMessageText(prompt);
  };

  const handleSaveTranscriptAsMessage = async () => {
    const clean = transcriptText.trim();
    if (!clean || savingVoiceMessage) return;

    const rawHandle = voiceChannelInput.trim() || '@voice_channel';
    const normalizedHandle = rawHandle.startsWith('@') ? rawHandle : `@${rawHandle}`;
    const matchedChannel = channels.find(
      (c) => c.username.toLowerCase() === normalizedHandle.toLowerCase()
    );

    setSavingVoiceMessage(true);
    try {
      const ok = await onSaveAudioAsMessage({
        channel: normalizedHandle,
        channelTitle: matchedChannel?.title || `پیام صوتی ${normalizedHandle}`,
        text: clean,
        autoAnalyze: true,
      });
      if (ok) {
        onToast('متن ویس به‌عنوان پیام کانال در Firestore ثبت و تحلیل شد.');
      }
    } finally {
      setSavingVoiceMessage(false);
    }
  };

  const handleCopyTranscript = async () => {
    const clean = transcriptText.trim();
    if (!clean) return;
    try {
      await navigator.clipboard.writeText(clean);
      setCopiedTranscript(true);
      onToast('متن استخراج‌شده در حافظه کپی شد.');
      setTimeout(() => setCopiedTranscript(false), 2000);
    } catch {
      onToast('امکان کپی خودکار وجود ندارد؛ متن را دستی انتخاب کنید.');
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Sidebar Column (RTL right side): Sessions + Channel Audio Transcription */}
      <aside className="lg:col-span-4 space-y-6">
        {/* Saved Chat Sessions */}
        <section className="bg-[#111827] border border-slate-800 rounded-xl p-4 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-white">تاریخچه گفت‌وگوها</h2>
              <p className="text-xs text-slate-400 font-mono tabular-nums mt-0.5">
                {sessions.length} نشست ذخیره‌شده
              </p>
            </div>
            <button
              type="button"
              onClick={() => void createSession()}
              className="inline-flex items-center gap-1.5 bg-blue-600 hover:bg-blue-500 text-white px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              <MessageSquarePlus className="w-3.5 h-3.5" />
              <span>گفت‌وگوی جدید</span>
            </button>
          </div>

          <div className="border-t border-slate-800 pt-3 space-y-1.5 max-h-64 overflow-y-auto">
            {loadingSessions ? (
              <div className="text-xs text-slate-400 py-4 text-center">در حال بارگذاری...</div>
            ) : sessions.length === 0 ? (
              <div className="text-xs text-slate-400 py-4 text-center">
                هنوز گفت‌وگویی ثبت نشده است. با «گفت‌وگوی جدید» یا ارسال پیام شروع کنید.
              </div>
            ) : (
              sessions.map((s) => {
                const isSelected = s.id === activeSessionId;
                return (
                  <div
                    key={s.id}
                    onClick={() => void loadSessionMessages(s.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        void loadSessionMessages(s.id);
                      }
                    }}
                    className={`w-full text-right px-3 py-2.5 rounded-lg transition-colors cursor-pointer flex items-start justify-between gap-2 ${
                      isSelected
                        ? 'bg-blue-600/15 text-white border border-blue-500/30'
                        : 'text-slate-300 hover:bg-slate-800/60 border border-transparent'
                    }`}
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="text-xs font-semibold truncate">{s.title}</div>
                      <div className="text-[11px] text-slate-400 truncate">
                        {s.lastMessagePreview || 'بدون پیام'}
                      </div>
                      <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                        {s.modelName} · {formatTehranDateShort(s.updatedAt)}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => void handleDeleteSession(s.id, e)}
                      className="p-1 text-slate-500 hover:text-rose-400 transition-colors shrink-0"
                      title="حذف گفت‌وگو"
                      aria-label="حذف گفت‌وگو"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* Uploaded Channel Audio Transcription */}
        <section className="bg-[#111827] border border-slate-800 rounded-xl p-4 space-y-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-white flex items-center gap-2">
                <FileAudio className="w-4 h-4 text-blue-400 shrink-0" />
                <span>تبدیل ویس کانال به متن</span>
              </h2>
              <p className="text-xs text-slate-400 mt-1">
                آپلود فایل صوتی کانال‌ها (mp3، ogg، m4a، wav، webm تا ۱۵ مگابایت)
              </p>
            </div>
          </div>

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragOver(true);
            }}
            onDragLeave={() => setIsDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragOver(false);
              const file = e.dataTransfer.files?.[0] || null;
              acceptAudioFile(file);
            }}
            onClick={() => fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            className={`border border-dashed rounded-lg p-4 text-center cursor-pointer transition-colors ${
              isDragOver
                ? 'border-blue-500 bg-blue-600/10'
                : 'border-slate-700 hover:border-slate-500 bg-[#0B111E]'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".mp3,.ogg,.oga,.opus,.m4a,.mp4,.wav,.webm,.aac,.flac,audio/*"
              className="hidden"
              onChange={(e) => acceptAudioFile(e.target.files?.[0] || null)}
            />
            <Upload className="w-5 h-5 text-slate-400 mx-auto mb-2" />
            {selectedFile ? (
              <div className="space-y-1">
                <div className="text-xs font-semibold text-white truncate" dir="ltr">
                  {selectedFile.name}
                </div>
                <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                  {formatFileSize(selectedFile.size)}
                </div>
              </div>
            ) : (
              <div className="text-xs text-slate-400">
                فایل صوتی را اینجا بکشید یا برای انتخاب کلیک کنید
              </div>
            )}
          </div>

          {audioError && <div className="text-xs text-rose-400">{audioError}</div>}

          <button
            type="button"
            disabled={!selectedFile || transcribing}
            onClick={() => void handleTranscribeAudio()}
            className="w-full inline-flex items-center justify-center gap-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>{transcribing ? 'در حال پیاده‌سازی ویس...' : 'تبدیل ویس به متن فارسی'}</span>
          </button>

          {transcriptText && (
            <div className="border-t border-slate-800 pt-4 space-y-3">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>متن پیاده‌شده (قابل ویرایش)</span>
                <span className="font-mono tabular-nums">
                  {transcriptText.length.toLocaleString('en-US')} کاراکتر
                  {transcriptionResult?.modelUsed ? ` · ${transcriptionResult.modelUsed}` : ''}
                </span>
              </div>

              <textarea
                value={transcriptText}
                onChange={(e) => setTranscriptText(e.target.value)}
                rows={5}
                className="w-full bg-[#0B111E] border border-slate-800 focus:border-blue-500 rounded-lg p-2.5 text-xs text-slate-100 leading-6 outline-none resize-y"
              />

              <div className="space-y-1.5">
                <label className="block text-[11px] text-slate-400">
                  کانال مبدا برای ذخیره در گزارش‌ها (تلگرام)
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={voiceChannelInput}
                    onChange={(e) => setVoiceChannelInput(e.target.value)}
                    placeholder="@channel_username"
                    dir="ltr"
                    list="tracked-voice-channels"
                    className="flex-1 min-w-0 bg-[#0B111E] border border-slate-800 focus:border-blue-500 rounded-lg px-2.5 py-1.5 text-xs text-slate-100 font-mono outline-none"
                  />
                  <datalist id="tracked-voice-channels">
                    {channels.map((ch) => (
                      <option key={ch.id} value={ch.username}>
                        {ch.title}
                      </option>
                    ))}
                  </datalist>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void handleSendTranscriptToChat()}
                  disabled={sending}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>ارسال به گفت‌وگو</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveTranscriptAsMessage()}
                  disabled={savingVoiceMessage}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-100 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                >
                  <span>{savingVoiceMessage ? 'در حال ثبت...' : 'ذخیره در پیام‌های کانال'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopyTranscript()}
                  className="inline-flex items-center justify-center gap-1 bg-slate-800 hover:bg-slate-700 text-slate-200 px-2.5 py-1.5 rounded-lg text-xs transition-colors whitespace-nowrap shrink-0"
                  title="کپی متن"
                >
                  {copiedTranscript ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            </div>
          )}
        </section>
      </aside>

      {/* Main Chat Workspace */}
      <section className="lg:col-span-8 bg-[#111827] border border-slate-800 rounded-xl flex flex-col min-h-[640px]">
        {/* Top Controls Bar */}
        <div className="border-b border-slate-800 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-white truncate">
                {activeSession?.title || 'دستیار تحلیلی متصل به داده‌های بازار'}
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                پاسخ‌گویی مستند بر پایه گزارش‌های ۲۴ساعته/۷روزه/۳۰روزه، پیام‌ها، رتبه‌بندی کانال‌ها و سبد آزمایشی
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={rolePreset}
                onChange={(e) => handleRoleChange(e.target.value as ChatRolePreset)}
                className="bg-[#0B111E] border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-slate-200 outline-none focus:border-blue-500"
                aria-label="نقش تحلیلی"
              >
                {ROLE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>

              <div className="inline-flex bg-[#0B111E] border border-slate-800 rounded-lg p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => handleModelChange('gemini-4-hydrogen')}
                  className={`px-2.5 py-1 rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    modelName === 'gemini-4-hydrogen'
                      ? 'bg-blue-600 text-white font-semibold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  دقیق (Hydrogen)
                </button>
                <button
                  type="button"
                  onClick={() => handleModelChange('gemini-3.5-flash-lite')}
                  className={`px-2.5 py-1 rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    modelName === 'gemini-3.5-flash-lite'
                      ? 'bg-blue-600 text-white font-semibold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  سریع (Flash Lite)
                </button>
              </div>
            </div>
          </div>

          {/* Grounded Data Scope Checkboxes */}
          <div className="flex flex-wrap items-center gap-4 pt-1 text-xs text-slate-300">
            <span className="text-slate-400">منابع متصل به گفتگو:</span>
            {(
              [
                ['includeReports', 'گزارش‌های اخیر'],
                ['includeMessages', 'پیام‌های تلگرام'],
                ['includeYouTubeWeb', 'یوتیوب و وب'],
                ['includeAnalytics', 'رتبه‌بندی کانال‌ها'],
                ['includePaper', 'سبد آزمایشی'],
                ['includeCodal', 'اطلاعیه‌های کدال'],
              ] as Array<[keyof ChatContextScope, string]>
            ).map(([key, label]) => (
              <label key={key} className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={key === 'includeCodal' ? contextScope[key] !== false : Boolean(contextScope[key])}
                  onChange={() => handleScopeToggle(key)}
                  className="rounded border-slate-700 bg-[#0B111E] text-blue-600 focus:ring-0"
                />
                <span>{label}</span>
              </label>
            ))}
          </div>
        </div>

        {/* Scrollable Message Thread */}
        <div className="flex-1 p-4 space-y-4 overflow-y-auto min-h-[400px] max-h-[580px]">
          {loadingMessages ? (
            <div className="h-full flex items-center justify-center text-xs text-slate-400 py-16">
              در حال بارگذاری تاریخچه گفتگو...
            </div>
          ) : messages.length === 0 ? (
            <div className="py-10 px-4 max-w-xl mx-auto text-center space-y-5">
              <div className="space-y-1.5">
                <Bot className="w-7 h-7 text-blue-400 mx-auto" />
                <h3 className="text-sm font-bold text-white">گفت‌وگو با تحلیلگر بازار</h3>
                <p className="text-xs text-slate-400 leading-6">
                  سوال خود را بپرسید تا بر اساس گزارش‌های مستند، پیام‌های کانال‌ها و آمار واقعی بازار بررسی شود.
                </p>
              </div>
              <div className="space-y-2 text-right">
                {STARTER_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => void sendMessageText(prompt)}
                    className="w-full text-right bg-[#0B111E] hover:bg-slate-800/80 border border-slate-800 rounded-lg px-3.5 py-2.5 text-xs text-slate-200 transition-colors"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((msg) => {
              const isUser = msg.role === 'user';
              return (
                <div
                  key={msg.id}
                  className={`flex gap-3 ${isUser ? 'justify-start' : 'justify-start'}`}
                >
                  <div
                    className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
                      isUser ? 'bg-slate-800 text-slate-300' : 'bg-blue-600/20 text-blue-400'
                    }`}
                  >
                    {isUser ? <UserIcon className="w-4 h-4" /> : <Bot className="w-4 h-4" />}
                  </div>

                  <div className="flex-1 min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                      <span className={`font-semibold ${isUser ? 'text-slate-200' : 'text-blue-400'}`}>
                        {isUser ? 'شما' : 'دستیار تحلیلی'}
                      </span>
                      {msg.modelUsed && (
                        <>
                          <span>·</span>
                          <span className="font-mono">{msg.modelUsed}</span>
                        </>
                      )}
                      <span>·</span>
                      <span className="font-mono tabular-nums">{formatTehranClock(msg.createdAt)}</span>
                      {msg.contextSummary && (
                        <>
                          <span>·</span>
                          <span className="text-slate-500">{msg.contextSummary}</span>
                        </>
                      )}
                    </div>

                    <div
                      className={`rounded-xl px-4 py-3 text-xs leading-7 whitespace-pre-wrap break-words ${
                        isUser
                          ? 'bg-[#0B111E] border border-slate-800 text-slate-100'
                          : 'bg-slate-900/70 border border-slate-800/80 text-slate-100'
                      }`}
                    >
                      {msg.content}
                    </div>
                  </div>
                </div>
              );
            })
          )}

          {sending && (
            <div className="flex items-center gap-2.5 text-xs text-slate-400 px-1">
              <Bot className="w-4 h-4 text-blue-400 animate-pulse" />
              <span>در حال بررسی داده‌های بازار و نگارش پاسخ...</span>
            </div>
          )}

          <div ref={threadEndRef} />
        </div>

        {/* Composer */}
        <div className="border-t border-slate-800 p-4 space-y-2.5">
          {chatError && <div className="text-xs text-rose-400">{chatError}</div>}

          <div className="flex items-end gap-2.5">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={handleComposerKeyDown}
              rows={2}
              placeholder="سوال تحلیلی خود درباره بورس، طلا، کانال‌ها یا سبد آزمایشی را بنویسید... (Enter برای ارسال)"
              className="flex-1 min-w-0 bg-[#0B111E] border border-slate-800 focus:border-blue-500 rounded-xl px-3.5 py-2.5 text-xs text-slate-100 leading-6 outline-none resize-none"
            />
            <button
              type="button"
              onClick={() => void sendMessageText(draft)}
              disabled={!draft.trim() || sending}
              className="inline-flex items-center justify-center gap-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white px-4 py-2.5 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              <Send className="w-3.5 h-3.5" />
              <span>ارسال</span>
            </button>
          </div>
        </div>
      </section>
    </div>
  );
};
