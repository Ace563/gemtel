import React, { useMemo, useState } from 'react';
import { BarChart3, TrendingUp } from 'lucide-react';
import type { DailyReport } from '../types';

interface MarketChartsProps {
  reports: DailyReport[];
  activeReport: DailyReport | null;
}

export const MarketCharts: React.FC<MarketChartsProps> = ({ reports, activeReport }) => {
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  const seriesData = useMemo(() => {
    const ordered = [...reports].slice(0, 12).reverse();
    return ordered.map((rep, idx) => ({
      idx,
      id: rep.id,
      label: rep.date,
      timeRange: rep.timeRange || '24H',
      bourse: Math.max(-100, Math.min(100, Number(rep.bourseSentiment?.score ?? 0))),
      gold: Math.max(-100, Math.min(100, Number(rep.goldSentiment?.score ?? 0))),
      warRisk: Math.max(0, Math.min(100, Number(rep.warRiskIndex?.score ?? 0))),
    }));
  }, [reports]);

  const signalBars = useMemo(() => {
    const sum = activeReport?.signalsSummary;
    const bBull = sum?.bourseBullishCount ?? 0;
    const bBear = sum?.bourseBearishCount ?? 0;
    const gBull = sum?.goldBullishCount ?? 0;
    const gBear = sum?.goldBearishCount ?? 0;
    const maxVal = Math.max(1, bBull, bBear, gBull, gBear);

    return [
      { label: 'سیگنال صعودی بورس', count: bBull, pct: (bBull / maxVal) * 100, barColor: 'bg-blue-500' },
      { label: 'سیگنال نزولی بورس', count: bBear, pct: (bBear / maxVal) * 100, barColor: 'bg-rose-500' },
      { label: 'سیگنال صعودی طلا و ارز', count: gBull, pct: (gBull / maxVal) * 100, barColor: 'bg-amber-500' },
      { label: 'سیگنال نزولی طلا و ارز', count: gBear, pct: (gBear / maxVal) * 100, barColor: 'bg-slate-500' },
    ];
  }, [activeReport]);

  const categoryBreakdown = useMemo(() => {
    const insights = activeReport?.signalsAndInsights || [];
    const counts = {
      BOURSE: 0,
      GOLD_CURRENCY: 0,
      POLITICAL_MACRO: 0,
      COMMODITIES: 0,
    };
    for (const s of insights) {
      if (s.category in counts) {
        counts[s.category as keyof typeof counts] += 1;
      }
    }
    return [
      { key: 'BOURSE', label: 'بورس تهران', count: counts.BOURSE },
      { key: 'GOLD_CURRENCY', label: 'طلا و ارز', count: counts.GOLD_CURRENCY },
      { key: 'POLITICAL_MACRO', label: 'سیاسی و کلان', count: counts.POLITICAL_MACRO },
      { key: 'COMMODITIES', label: 'کامودیتی', count: counts.COMMODITIES },
    ];
  }, [activeReport]);

  // SVG coordinate helpers for sentiment chart (-100 to +100 mapped vertically)
  const chartW = 560;
  const chartH = 210;
  const padL = 36;
  const padR = 16;
  const padT = 18;
  const padB = 28;
  const plotW = chartW - padL - padR;
  const plotH = chartH - padT - padB;

  const yForScore = (val: number) => {
    const clamped = Math.max(-100, Math.min(100, val));
    return padT + ((100 - clamped) / 200) * plotH;
  };

  const xForIdx = (idx: number, total: number) => {
    if (total <= 1) return padL + plotW / 2;
    return padL + (idx / (total - 1)) * plotW;
  };

  const buildPolyline = (values: number[]) =>
    values.map((v, i) => `${xForIdx(i, values.length).toFixed(1)},${yForScore(v).toFixed(1)}`).join(' ');

  const hoveredPoint = hoverIndex !== null ? seriesData[hoverIndex] : seriesData[seriesData.length - 1] || null;

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
      {/* Chart 1: Bourse vs Gold Sentiment & War Risk Trajectory */}
      <section className="xl:col-span-7 bg-[#111827] border border-slate-800 rounded-xl p-5 flex flex-col justify-between gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-blue-400 shrink-0" />
            <h3 className="text-sm font-bold text-white">روند واگرایی بورس و طلا در گزارش‌های مستند</h3>
          </div>
          <div className="flex items-center gap-4 text-xs text-slate-400">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-0.5 bg-blue-500 inline-block" />
              <span>بورس</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-0.5 bg-amber-500 inline-block" />
              <span>طلا و ارز</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-0.5 bg-rose-500 inline-block" />
              <span>ریسک جنگ</span>
            </span>
          </div>
        </div>

        {seriesData.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-400">
            برای ترسیم روند تاریخی، حداقل یک گزارش تحلیلی باید در Firestore ثبت شده باشد.
          </div>
        ) : (
          <>
            <div className="w-full overflow-hidden" dir="ltr">
              <svg
                viewBox={`0 0 ${chartW} ${chartH}`}
                className="w-full h-52 select-none"
                role="img"
                aria-label="نمودار روند سنتیمنت بورس، طلا و ریسک جنگ"
              >
                {/* Horizontal grid rules at +100, +50, 0, -50, -100 */}
                {[100, 50, 0, -50, -100].map((tick) => {
                  const y = yForScore(tick);
                  return (
                    <g key={tick}>
                      <line
                        x1={padL}
                        x2={chartW - padR}
                        y1={y}
                        y2={y}
                        stroke={tick === 0 ? '#475569' : '#1e293b'}
                        strokeDasharray={tick === 0 ? '4 3' : undefined}
                        strokeWidth={1}
                      />
                      <text
                        x={padL - 6}
                        y={y + 3}
                        textAnchor="end"
                        fill="#64748b"
                        fontSize="10"
                        fontFamily="JetBrains Mono, monospace"
                      >
                        {tick > 0 ? `+${tick}` : tick}
                      </text>
                    </g>
                  );
                })}

                {/* Polylines when 2+ points exist */}
                {seriesData.length > 1 && (
                  <>
                    <polyline
                      fill="none"
                      stroke="#ef4444"
                      strokeWidth="1.75"
                      strokeDasharray="3 3"
                      points={buildPolyline(seriesData.map((d) => d.warRisk))}
                    />
                    <polyline
                      fill="none"
                      stroke="#f59e0b"
                      strokeWidth="2.25"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      points={buildPolyline(seriesData.map((d) => d.gold))}
                    />
                    <polyline
                      fill="none"
                      stroke="#3b82f6"
                      strokeWidth="2.25"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      points={buildPolyline(seriesData.map((d) => d.bourse))}
                    />
                  </>
                )}

                {/* Data points & hover hit targets */}
                {seriesData.map((d, i) => {
                  const x = xForIdx(i, seriesData.length);
                  const isActive = hoveredPoint?.idx === i;
                  return (
                    <g
                      key={d.id}
                      onMouseEnter={() => setHoverIndex(i)}
                      onMouseLeave={() => setHoverIndex(null)}
                      className="cursor-pointer"
                    >
                      {isActive && (
                        <line
                          x1={x}
                          x2={x}
                          y1={padT}
                          y2={chartH - padB}
                          stroke="#334155"
                          strokeWidth="1"
                        />
                      )}
                      <circle cx={x} cy={yForScore(d.warRisk)} r={isActive ? 4 : 2.5} fill="#ef4444" />
                      <circle cx={x} cy={yForScore(d.gold)} r={isActive ? 4.5 : 3} fill="#f59e0b" />
                      <circle cx={x} cy={yForScore(d.bourse)} r={isActive ? 4.5 : 3} fill="#3b82f6" />
                      <text
                        x={x}
                        y={chartH - 8}
                        textAnchor="middle"
                        fill={isActive ? '#e2e8f0' : '#64748b'}
                        fontSize="9.5"
                        fontFamily="JetBrains Mono, monospace"
                      >
                        {d.label.slice(5)}
                      </text>
                      <rect
                        x={x - 16}
                        y={padT}
                        width={32}
                        height={plotH}
                        fill="transparent"
                      />
                    </g>
                  );
                })}
              </svg>
            </div>

            {hoveredPoint && (
              <div className="border-t border-slate-800 pt-3 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-300">
                <div className="flex items-center gap-2 font-mono tabular-nums text-slate-400">
                  <span>{hoveredPoint.label}</span>
                  <span aria-hidden="true">·</span>
                  <span>{hoveredPoint.timeRange}</span>
                </div>
                <div className="flex flex-wrap items-center gap-4 font-mono tabular-nums">
                  <span className="text-blue-400">
                    بورس: {hoveredPoint.bourse > 0 ? `+${hoveredPoint.bourse}` : hoveredPoint.bourse}
                  </span>
                  <span className="text-amber-400">
                    طلا و ارز: {hoveredPoint.gold > 0 ? `+${hoveredPoint.gold}` : hoveredPoint.gold}
                  </span>
                  <span className="text-rose-400">ریسک جنگ: {hoveredPoint.warRisk}%</span>
                </div>
              </div>
            )}
          </>
        )}
      </section>

      {/* Chart 2: Signal Polarity & Category Breakdown */}
      <section className="xl:col-span-5 bg-[#111827] border border-slate-800 rounded-xl p-5 flex flex-col justify-between gap-4">
        <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-emerald-400 shrink-0" />
            <h3 className="text-sm font-bold text-white">توازن سیگنال‌های گزارش فعال</h3>
          </div>
          {activeReport && (
            <span className="text-xs font-mono tabular-nums text-slate-400">
              {activeReport.signalsAndInsights?.length || 0} شواهد مستند
            </span>
          )}
        </div>

        {!activeReport ? (
          <div className="py-12 text-center text-xs text-slate-400">
            گزارش فعالی برای نمایش تفکیک سیگنال‌ها انتخاب نشده است.
          </div>
        ) : (
          <div className="space-y-5">
            <div className="space-y-3">
              {signalBars.map((row) => (
                <div key={row.label} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-300">{row.label}</span>
                    <span className="font-mono tabular-nums text-white font-semibold">{row.count}</span>
                  </div>
                  <div className="h-2 w-full bg-[#0B111E] rounded-sm overflow-hidden">
                    <div
                      className={`h-full ${row.barColor} transition-all duration-300`}
                      style={{ width: `${row.count === 0 ? 0 : Math.max(6, row.pct)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>

            <div className="border-t border-slate-800 pt-3 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              {categoryBreakdown.map((cat) => (
                <div key={cat.key} className="space-y-0.5">
                  <div className="text-slate-400 truncate">{cat.label}</div>
                  <div className="font-mono tabular-nums text-sm font-bold text-white">{cat.count}</div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
