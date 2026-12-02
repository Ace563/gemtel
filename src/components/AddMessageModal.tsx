import React, { useState } from 'react';
import { X, Send, MessageSquare } from 'lucide-react';

interface AddMessageModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (data: {
    channel: string;
    channelTitle: string;
    text: string;
    autoAnalyze: boolean;
  }) => Promise<void>;
}

export const AddMessageModal: React.FC<AddMessageModalProps> = ({
  isOpen,
  onClose,
  onSubmit,
}) => {
  const [channel, setChannel] = useState('@bourse24ir');
  const [channelTitle, setChannelTitle] = useState('بورس ۲۴ آنلاین');
  const [text, setText] = useState('');
  const [autoAnalyze, setAutoAnalyze] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  if (!isOpen) return null;

  const presets = [
    {
      title: 'بورس تهران (فلزات)',
      channel: '@bourse24ir',
      channelTitle: 'بورس ۲۴ آنلاین',
      text: 'ورود پول حقیقی به نمادهای گروه فلزات اساسی به ویژه #فولاد و #فملی ثبت شد. رقابت مثبت در بورس کالا چشم‌انداز سودآوری شرکت‌های فولادی را تقویت کرده است.',
    },
    {
      title: 'طلا و ارز',
      channel: '@arzdolar',
      channelTitle: 'ارز و طلا زنده',
      text: 'انس جهانی طلا در سطح پایدار معامله می‌شود و حباب سکه امامی با کاهش تقاضای سفته‌بازانه به محدوده متعادل رسیده است.',
    },
    {
      title: 'اقتصاد سیاسی',
      channel: '@eghtesad_siasi',
      channelTitle: 'اقتصاد کلان',
      text: 'در پی اظهارات اخیر درباره مذاکرات منطقه‌ای، بازارهای دارایی در وضعیت انتظار قرار گرفتند و نوسانات ارزی کاهش یافت.',
    },
  ];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;

    setSubmitting(true);
    await onSubmit({
      channel: channel.trim(),
      channelTitle: channelTitle.trim(),
      text: text.trim(),
      autoAnalyze,
    });
    setSubmitting(false);
    setText('');
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-[#111827] border border-slate-800 rounded-xl max-w-xl w-full p-6 space-y-4 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <MessageSquare className="w-4 h-4 text-blue-400" />
            <span>ثبت پیام دستی در Firestore</span>
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-white transition-colors"
            aria-label="بستن"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-1.5">
          <span className="text-xs text-slate-400">نمونه‌های سریع:</span>
          <div className="flex flex-wrap gap-2">
            {presets.map((p, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => {
                  setChannel(p.channel);
                  setChannelTitle(p.channelTitle);
                  setText(p.text);
                }}
                className="text-xs bg-[#0B111E] hover:bg-slate-800 border border-slate-800 px-2.5 py-1 rounded-md text-slate-300 transition-colors"
              >
                {p.title}
              </button>
            ))}
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-slate-300 mb-1.5">آیدی کانال</label>
              <input
                type="text"
                value={channel}
                onChange={(e) => setChannel(e.target.value)}
                dir="ltr"
                className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-blue-500 font-mono"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-300 mb-1.5">عنوان کانال</label>
              <input
                type="text"
                value={channelTitle}
                onChange={(e) => setChannelTitle(e.target.value)}
                className="w-full bg-[#0B111E] border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-blue-500"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs text-slate-300 mb-1.5">متن پیام یا خبر *</label>
            <textarea
              rows={5}
              required
              placeholder="متن پیام را اینجا وارد کنید..."
              value={text}
              onChange={(e) => setText(e.target.value)}
              className="w-full bg-[#0B111E] border border-slate-800 rounded-lg p-3 text-xs text-slate-100 focus:outline-none focus:border-blue-500 resize-none leading-relaxed"
            />
          </div>

          <div className="flex items-center gap-2 pt-1">
            <input
              type="checkbox"
              id="autoAnalyzeCheck"
              checked={autoAnalyze}
              onChange={(e) => setAutoAnalyze(e.target.checked)}
              className="rounded bg-[#0B111E] border-slate-700 text-blue-600 focus:ring-0"
            />
            <label htmlFor="autoAnalyzeCheck" className="text-xs text-slate-300 cursor-pointer">
              تحلیل خودکار پیام با جمینای پس از ذخیره
            </label>
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg text-xs text-slate-400 hover:text-white transition-colors"
            >
              انصراف
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 bg-blue-600 hover:bg-blue-500 text-white px-5 py-2 rounded-lg text-xs font-semibold transition-colors disabled:opacity-50"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{submitting ? 'در حال ثبت...' : 'ثبت پیام'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
