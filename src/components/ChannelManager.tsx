import React, { useState } from 'react';
import {
  Radio,
  Plus,
  RefreshCw,
  Trash2,
  CheckCircle2,
  Clock,
  AlertTriangle,
  ExternalLink,
} from 'lucide-react';
import type { TrackedChannel, MarketCategory } from '../types';

interface ChannelManagerProps {
  channels: TrackedChannel[];
  loading: boolean;
  onAddChannel: (channel: {
    username: string;
    title: string;
    category: MarketCategory;
    description?: string;
  }) => Promise<{ ok: boolean; saved?: boolean; message?: string }>;
  onToggleChannel: (id: string) => void;
  onDeleteChannel: (id: string) => void;
  onSyncChannel: (id: string) => Promise<void>;
  onSyncAll: () => Promise<void>;
  syncingAll: boolean;
}

export const ChannelManager: React.FC<ChannelManagerProps> = ({
  channels,
  loading,
  onAddChannel,
  onToggleChannel,
  onDeleteChannel,
  onSyncChannel,
  onSyncAll,
  syncingAll,
}) => {
  const [username, setUsername] = useState('');
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<MarketCategory>('BOURSE');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [formFeedback, setFormFeedback] = useState<{
    type: 'error' | 'warning' | 'success';
    message: string;
  } | null>(null);

  const presets: Array<{ username: string; title: string; category: MarketCategory; desc: string }> = [
    {
      username: '@fardaname',
      title: 'فردانامه کاظمی',
      category: 'BOURSE',
      desc: 'تحلیل بنیادی زنجیره فولاد، فلزات اساسی و سهام بورس تهران',
    },
    {
      username: '@bourse24ir',
      title: 'بورس ۲۴ آنلاین',
      category: 'BOURSE',
      desc: 'اخبار فوری صنایع بورسی، مجامع و ورود پول حقیقی',
    },
    {
      username: '@betasahm1',
      title: 'بتا سهم',
      category: 'BOURSE',
      desc: 'گزارش‌های بنیادی، تکنیکال و بررسی اطلاعیه‌های کدال',
    },
    {
      username: '@arzdolar',
      title: 'کانال ارز دلار',
      category: 'GOLD_CURRENCY',
      desc: 'نرخ لحظه‌ای دلار آزاد، تتر و طلا در بازار تهران',
    },
  ];

  const handleAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim()) return;
    setSubmitting(true);
    setFormFeedback(null);
    const result = await onAddChannel({
      username: username.trim(),
      title: title.trim(),
      category,
      description: description.trim() || undefined,
    });
    setSubmitting(false);

    if (result.ok) {
      setUsername('');
      setTitle('');
      setDescription('');
      if (result.message) {
        setFormFeedback({ type: 'success', message: result.message });
      }
    } else if (result.saved) {
      setUsername('');
      setTitle('');
      setDescription('');
      setFormFeedback({
        type: 'warning',
        message: result.message || 'کانال ثبت شد اما دریافت خودکار پیام‌ها ناموفق بود.',
      });
    } else {
      setFormFeedback({
        type: 'error',
        message: result.message || 'خطا در ثبت کانال تلگرام.',
      });
    }
  };

  const handleAddPreset = async (preset: (typeof presets)[0]) => {
    setFormFeedback(null);
    const result = await onAddChannel({
      username: preset.username,
      title: preset.title,
      category: preset.category,
      description: preset.desc,
    });
    if (!result.ok && result.message) {
      setFormFeedback({
        type: result.saved ? 'warning' : 'error',
        message: result.message,
      });
    }
  };

  const handleSyncSingle = async (id: string) => {
    setSyncingId(id);
    await onSyncChannel(id);
    setSyncingId(null);
  };

  const getCategoryLabel = (cat: MarketCategory) => {
    switch (cat) {
      case 'BOURSE':
        return 'بورس تهران';
      case 'GOLD_CURRENCY':
        return 'طلا و ارز';
      case 'POLITICAL_MACRO':
        return 'اقتصاد سیاسی';
      default:
        return 'کامودیتی';
    }
  };

  return (
    <div className="space-y-5">
      {/* Header Toolbar */}
      <section className="bg-[#111827] border border-slate-800 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-base font-bold text-white flex items-center gap-2">
            <Radio className="w-4 h-4 text-blue-400 shrink-0" />
            <span>مدیریت کانال‌های عمومی تلگرام</span>
          </h2>
          <p className="text-xs text-slate-400 leading-relaxed">
            استخراج مستقیم از پیش‌نمایش عمومی{' '}
            <span className="font-mono text-slate-300" dir="ltr">t.me/s/&lt;username&gt;</span>{' '}
            و ذخیره بدون تکرار در Cloud Firestore.
          </p>
        </div>

        <button
          type="button"
          onClick={onSyncAll}
          disabled={syncingAll || loading}
          className="inline-flex items-center gap-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${syncingAll ? 'animate-spin' : ''}`} />
          <span>{syncingAll ? 'در حال دریافت...' : 'همگام‌سازی همه کانال‌های فعال'}</span>
        </button>
      </section>

      {/* Add Channel Form */}
      <form onSubmit={handleAddSubmit} className="bg-[#111827] border border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
          <h3 className="text-sm font-bold text-white">افزودن کانال عمومی جدید</h3>
          <span className="text-xs text-slate-400">
            نمونه: <span className="font-mono text-blue-400" dir="ltr">@fardaname</span>
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs text-slate-300 mb-1.5">آیدی کانال تلگرام *</label>
            <input
              type="text"
              placeholder="@fardaname"
              dir="ltr"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
              className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-blue-500 font-mono"
            />
          </div>

          <div>
            <label className="block text-xs text-slate-300 mb-1.5">عنوان نمایشی</label>
            <input
              type="text"
              placeholder="مثال: فردانامه"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-blue-500"
            />
          </div>

          <div>
            <label className="block text-xs text-slate-300 mb-1.5">حوزه بازار</label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as MarketCategory)}
              className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-blue-500"
            >
              <option value="BOURSE">بورس تهران و سهام</option>
              <option value="GOLD_CURRENCY">طلا، سکه و ارز</option>
              <option value="POLITICAL_MACRO">اقتصاد سیاسی و اخبار جنگ</option>
              <option value="COMMODITIES">کامودیتی و فلزات</option>
            </select>
          </div>
        </div>

        <div>
          <label className="block text-xs text-slate-300 mb-1.5">توضیحات کوتاه (اختیاری)</label>
          <input
            type="text"
            placeholder="تحلیل بنیادی سهام و صنایع پیشرو..."
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-blue-500"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-slate-400">افزودن سریع:</span>
            {presets.map((preset) => {
              const alreadyAdded = channels.some(
                (c) => c.username.toLowerCase() === preset.username.toLowerCase()
              );
              return (
                <button
                  key={preset.username}
                  type="button"
                  onClick={() => !alreadyAdded && handleAddPreset(preset)}
                  disabled={alreadyAdded}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs transition-colors whitespace-nowrap shrink-0 ${
                    alreadyAdded
                      ? 'border-slate-800 text-slate-500 cursor-default'
                      : 'border-slate-700 bg-[#0B111E] hover:bg-slate-800 text-slate-200'
                  }`}
                >
                  <span className="font-mono text-blue-400" dir="ltr">{preset.username}</span>
                  <span>({preset.title})</span>
                </button>
              );
            })}
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-1.5 bg-blue-600 hover:bg-blue-500 text-white px-4 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <Plus className="w-4 h-4" />
            <span>{submitting ? 'در حال واکشی...' : 'افزودن کانال'}</span>
          </button>
        </div>

        {formFeedback && (
          <div
            className={`rounded-lg border px-3.5 py-2.5 text-xs leading-relaxed flex items-start gap-2 ${
              formFeedback.type === 'success'
                ? 'border-emerald-800 bg-emerald-950/30 text-emerald-300'
                : formFeedback.type === 'warning'
                ? 'border-amber-800 bg-amber-950/30 text-amber-200'
                : 'border-rose-800 bg-rose-950/30 text-rose-300'
            }`}
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{formFeedback.message}</span>
          </div>
        )}
      </form>

      {/* Channels Grid */}
      {channels.length === 0 ? (
        <div className="bg-[#111827] border border-slate-800 rounded-xl p-10 text-center text-xs text-slate-400">
          هنوز کانالی ثبت نشده است. از فرم بالا یا گزینه‌های افزودن سریع استفاده کنید.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {channels.map((ch) => {
            const isSyncing = syncingId === ch.id || ch.status === 'syncing';
            const cleanUser = ch.username.replace(/^@/, '');
            const lastTime = ch.lastFetchedAt || ch.lastSync;

            return (
              <div
                key={ch.id}
                className={`bg-[#111827] border rounded-xl p-5 space-y-3 ${
                  ch.status === 'error'
                    ? 'border-rose-800'
                    : ch.enabled
                    ? 'border-slate-800'
                    : 'border-slate-800/50 opacity-70'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <h3 className="text-sm font-bold text-white">{ch.title}</h3>
                      <span aria-hidden="true" className="text-slate-600">·</span>
                      <span className="text-slate-400">{getCategoryLabel(ch.category)}</span>
                      <span aria-hidden="true" className="text-slate-600">·</span>
                      {ch.status === 'error' ? (
                        <span className="inline-flex items-center gap-1 text-rose-400 font-semibold">
                          <AlertTriangle className="w-3.5 h-3.5" />
                          <span>خطا</span>
                        </span>
                      ) : ch.status === 'success' ? (
                        <span className="inline-flex items-center gap-1 text-emerald-400 font-semibold">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>همگام</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-slate-400">
                          <Clock className="w-3.5 h-3.5" />
                          <span>آماده</span>
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-mono text-blue-400" dir="ltr">{ch.username}</span>
                      <a
                        href={`https://t.me/s/${cleanUser}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-slate-400 hover:text-slate-200 font-mono transition-colors"
                        dir="ltr"
                      >
                        <span>t.me/s/{cleanUser}</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => onToggleChannel(ch.id)}
                    role="switch"
                    aria-checked={ch.enabled}
                    aria-label={ch.enabled ? 'غیرفعال‌سازی کانال' : 'فعال‌سازی کانال'}
                    className={`w-10 h-5 rounded-full transition-colors p-0.5 flex items-center shrink-0 ${
                      ch.enabled ? 'bg-blue-600 justify-end' : 'bg-slate-700 justify-start'
                    }`}
                  >
                    <span className="w-4 h-4 rounded-full bg-white" />
                  </button>
                </div>

                {ch.description && <p className="text-xs text-slate-400 leading-relaxed">{ch.description}</p>}

                {ch.status === 'error' && ch.errorMessage && (
                  <div className="border-t border-rose-900/60 pt-2.5 text-xs text-rose-300 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                    <span>{ch.errorMessage}</span>
                  </div>
                )}

                <div className="border-t border-slate-800 pt-3 flex items-center justify-between gap-2 text-xs">
                  <div className="font-mono tabular-nums text-slate-300">
                    <span>{ch.messagesCount} پیام واقعی</span>
                    {lastTime && (
                      <span className="text-slate-500 mr-2">
                        · {new Date(lastTime).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' })}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleSyncSingle(ch.id)}
                      disabled={isSyncing}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-[#0B111E] hover:bg-slate-800 text-slate-200 transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                      <span>{isSyncing ? 'در حال دریافت...' : 'همگام‌سازی'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteChannel(ch.id)}
                      className="p-1.5 rounded-lg text-slate-500 hover:text-rose-400 transition-colors"
                      title="حذف کانال"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
