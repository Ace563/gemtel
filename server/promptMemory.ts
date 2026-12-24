import { and, asc, desc, eq, lt } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import * as schema from '../src/db/schema.ts';

function sanitizePromptText(raw: string, maxLen = 60): string {
  return (raw || '')
    .replace(/[<>{}\[\]\r\n\t\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function formatNumericPct(
  val: number | null,
  freshness: string | null | undefined,
  sessionStatus?: string | null
): string {
  if (sessionStatus === 'CLOSED') return 'تعطیل';
  if (freshness === 'STALE') return 'منقضی (STALE)';
  if (val === null || !Number.isFinite(val)) return 'ناموجود';
  const sign = val > 0 ? '+' : '';
  return `${sign}${val.toFixed(2)}%`;
}

function formatIsoShort(ts: Date | string | null | undefined): string {
  if (!ts) return 'نامشخص';
  const d = ts instanceof Date ? ts : new Date(ts);
  if (Number.isNaN(d.getTime())) return 'نامشخص';
  return d.toISOString().slice(0, 16) + 'Z';
}

/**
 * Pure numeric, timestamped, origin-tagged, versioned historical memory for Gemini.
 * `market_snapshots.memorySummary` is intentionally EXCLUDED from LLM prompts
 * and remains strictly a UI display cache.
 */
export function formatHistoricalMemoryBlockFromRows(
  recentSnapshots: (typeof schema.marketSnapshots.$inferSelect)[],
  topBourse: (typeof schema.channelScores.$inferSelect)[],
  topGoldFx: (typeof schema.channelScores.$inferSelect)[],
  noisyChannels: (typeof schema.channelScores.$inferSelect)[]
): string {
  if (recentSnapshots.length === 0) return '';

  const snapshotLines = recentSnapshots.map((s, idx) => {
    const bourseSession = s.bourseSessionStatus || (s.isBourseClosed ? 'CLOSED' : 'UNKNOWN');
    const bFresh = s.bourseFreshness || 'UNAVAILABLE';
    const gFresh = s.goldFxFreshness || 'UNAVAILABLE';
    const origin = s.dataOrigin || 'AUTOMATIC';
    const algo = s.algorithmVersion || 'phase1_v1';
    const bTs = formatIsoShort(s.bourseDataAt);
    const gTs = formatIsoShort(s.goldFxDataAt);

    return `${idx + 1}. [${sanitizePromptText(s.periodLabel, 40)} | ts=${formatIsoShort(s.reportTimestamp)} | origin=${origin} | algo=${algo} | bourseSession=${bourseSession}] امتیازهای گزارش: بورس=${s.bourseScore.toFixed(1)}, طلا/ارز=${s.goldFxScore.toFixed(1)}, ریسک=${s.macroRiskScore.toFixed(1)} | واقعیت بورس (${bFresh}, dataAt=${bTs}): کل ${formatNumericPct(s.tedpixChangePct, bFresh, bourseSession)}, هم‌وزن ${formatNumericPct(s.equalWeightChangePct, bFresh, bourseSession)} | واقعیت طلا/ارز (${gFresh}, dataAt=${gTs}): دلار ${formatNumericPct(s.usdFreeChangePct, gFresh)}, طلا۱۸ ${formatNumericPct(s.gold18kChangePct, gFresh)}`;
  });

  const formatChannelList = (
    list: (typeof schema.channelScores.$inferSelect)[],
    domain: 'bourse' | 'goldFx' | 'overall'
  ) => {
    if (list.length === 0) return 'هنوز کانال تاییدشده‌ای ثبت نشده است';
    return list
      .map((c) => {
        const title = sanitizePromptText(c.channelTitle, 60);
        if (domain === 'bourse') {
          return `${title} (دقت بورس: ${c.bourseScore} | ضریب وزن: ${c.boursePromptWeight}x)`;
        }
        if (domain === 'goldFx') {
          return `${title} (دقت طلا/ارز: ${c.goldFxScore} | ضریب وزن: ${c.goldFxPromptWeight}x)`;
        }
        return `${title} (امتیاز کل: ${c.overallScore} | ضریب وزن: ${c.promptWeight}x)`;
      })
      .join(' ، ');
  };

  return `
<historical_market_memory>
داده عددی ۳ بازه اخیر بازار (بدون خلاصه متنی، دارای منشأ، زمان و تازگی):
${snapshotLines.join('\n')}

وزن اعتبار کانال‌ها (محاسبه‌شده از دقت تاریخی واقعی بدون اجماع‌سازی):
- کانال‌های مرجع بورس (وزن بالا): ${formatChannelList(topBourse, 'bourse')}
- کانال‌های مرجع طلا و ارز (وزن بالا): ${formatChannelList(topGoldFx, 'goldFx')}
- کانال‌های پرنویز یا کم‌دقت (هشدار سوگیری هیجانی): ${formatChannelList(noisyChannels, 'overall')}

دستورالعمل وزن‌دهی و تازگی داده:
مقادیر «ناموجود» یا «منقضی (STALE)» را هرگز صفر فرض نکنید. تحلیل کانال‌های مرجع هر حوزه را در اولویت وزن‌دهی قرار دهید و ادعاهای هیجانی کانال‌های کم‌دقت را بدون تایید شواهد واقعی مبنای نتیجه‌گیری قرار ندهید. ارجاع مستقیم به پیام‌های واقعی این بازه همچنان الزامی است.
</historical_market_memory>
`.trim();
}

export async function buildHistoricalMemoryPromptBlock(userId: string): Promise<string> {
  try {
    const [recentSnapshots, topBourse, topGoldFx, noisyChannels] = await Promise.all([
      db
        .select()
        .from(schema.marketSnapshots)
        .where(eq(schema.marketSnapshots.userId, userId))
        .orderBy(desc(schema.marketSnapshots.reportTimestamp))
        .limit(3),

      db
        .select()
        .from(schema.channelScores)
        .where(
          and(
            eq(schema.channelScores.userId, userId),
            eq(schema.channelScores.bourseConfidenceTier, 'verified')
          )
        )
        .orderBy(desc(schema.channelScores.boursePromptWeight))
        .limit(5),

      db
        .select()
        .from(schema.channelScores)
        .where(
          and(
            eq(schema.channelScores.userId, userId),
            eq(schema.channelScores.goldFxConfidenceTier, 'verified')
          )
        )
        .orderBy(desc(schema.channelScores.goldFxPromptWeight))
        .limit(5),

      db
        .select()
        .from(schema.channelScores)
        .where(
          and(
            eq(schema.channelScores.userId, userId),
            eq(schema.channelScores.confidenceTier, 'verified'),
            lt(schema.channelScores.overallScore, 42)
          )
        )
        .orderBy(asc(schema.channelScores.overallScore))
        .limit(3),
    ]);

    return formatHistoricalMemoryBlockFromRows(
      recentSnapshots,
      topBourse,
      topGoldFx,
      noisyChannels
    );
  } catch (err) {
    console.error('[buildHistoricalMemoryPromptBlock Non-Blocking Fallback]:', err);
    return '';
  }
}
