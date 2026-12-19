import React, { useEffect } from 'react';
import { X, ExternalLink, Link2, FileCheck2 } from 'lucide-react';
import type { ReportEvidenceSource } from '../types';
import { safeHref } from '../utils/url';

export interface EvidenceDrawerPayload {
  title: string;
  subtitle?: string;
  signalLabel?: string;
  evidence: ReportEvidenceSource[];
}

interface EvidenceDrawerProps {
  payload: EvidenceDrawerPayload | null;
  onClose: () => void;
}

export const EvidenceDrawer: React.FC<EvidenceDrawerProps> = ({ payload, onClose }) => {
  useEffect(() => {
    if (!payload) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [payload, onClose]);

  if (!payload) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/70 backdrop-blur-xs"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="شواهد و مستندات پیام‌های تلگرام"
    >
      <aside
        className="w-full max-w-xl bg-[#111827] border-r border-slate-800 h-full flex flex-col shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-5 border-b border-slate-800 flex items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <FileCheck2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>شواهد قابل ردیابی پیام‌های واقعی</span>
              {payload.signalLabel && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono text-slate-200">{payload.signalLabel}</span>
                </>
              )}
            </div>
            <h2 className="text-base font-bold text-white leading-snug">{payload.title}</h2>
            {payload.subtitle && (
              <p className="text-xs text-slate-400 leading-relaxed">{payload.subtitle}</p>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors shrink-0"
            aria-label="بستن پنل شواهد"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {payload.evidence.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-400">
              هیچ پیام مستند تاییدشده‌ای برای این مورد یافت نشد.
            </div>
          ) : (
            payload.evidence.map((ev, index) => (
              <div
                key={`${ev.channelUsername}-${ev.externalMessageId || index}`}
                className="border-b border-slate-800 pb-4 last:border-b-0 space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 text-slate-200 font-semibold">
                    <span>{ev.channelTitle}</span>
                    <span aria-hidden="true" className="text-slate-600">·</span>
                    <span className="font-mono text-blue-400" dir="ltr">
                      {ev.channelUsername}
                    </span>
                  </div>

                  <span className="font-mono tabular-nums text-slate-400">
                    {new Date(ev.publishedAt).toLocaleString('fa-IR', {
                      month: 'short',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>

                {ev.excerpt && (
                  <p className="text-xs text-slate-300 leading-relaxed whitespace-pre-wrap">
                    {ev.excerpt}
                  </p>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                  <div className="flex items-center gap-2 font-mono tabular-nums" dir="ltr">
                    {ev.externalMessageId && <span>msg#{ev.externalMessageId}</span>}
                    {ev.messageDocId && (
                      <>
                        <span aria-hidden="true">/</span>
                        <span className="text-slate-500 truncate max-w-[180px]">doc:{ev.messageDocId}</span>
                      </>
                    )}
                  </div>

                  {(() => {
                    const safePostUrl = safeHref(ev.postUrl);
                    const cleanLabel = ev.postUrl.replace(/^https?:\/\//, '');
                    return safePostUrl ? (
                      <a
                        href={safePostUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        dir="ltr"
                        className="inline-flex items-center gap-1.5 text-emerald-400 hover:text-emerald-300 font-mono transition-colors"
                      >
                        <Link2 className="w-3.5 h-3.5" />
                        <span>{cleanLabel}</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    ) : (
                      <span dir="ltr" className="inline-flex items-center gap-1.5 text-slate-400 font-mono">
                        <Link2 className="w-3.5 h-3.5" />
                        <span>{cleanLabel}</span>
                      </span>
                    );
                  })()}
                </div>
              </div>
            ))
          )}
        </div>
      </aside>
    </div>
  );
};
