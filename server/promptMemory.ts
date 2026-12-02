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

function formatPct(val: number | null, isClosed = false): string {
  if (isClosed) return 'تعطیل';
  if (val === null) return 'ثبت‌نشده';
  const sign = val > 0 ? '+' : '';
  return `${sign}${val.toFixed(2)}%`;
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

    if (recentSnapshots.length === 0) return '';

    const snapshotLines = recentSnapshots.map((s, idx) => {
      return `${idx + 1}. [${sanitizePromptText(s.periodLabel, 40)}]: شاخص کل ${formatPct(s.tedpixChangePct, s.isBourseClosed)} | هم‌وزن ${formatPct(s.equalWeightChangePct, s.isBourseClosed)} | دلار ${formatPct(s.usdFreeChangePct)} | طلا ${formatPct(s.gold18kChangePct)} | خلاصه: ${sanitizePromptText(s.memorySummary, 160)}`;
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
روند ۳ بازه اخیر بازار:
${snapshotLines.join('\n')}

وزن اعتبار کانال‌ها (محاسبه‌شده از دقت تاریخی تفکیک‌شده):
- کانال‌های مرجع بورس (وزن بالا): ${formatChannelList(topBourse, 'bourse')}
- کانال‌های مرجع طلا و ارز (وزن بالا): ${formatChannelList(topGoldFx, 'goldFx')}
- کانال‌های پرنویز یا کم‌دقت (هشدار سوگیری هیجانی): ${formatChannelList(noisyChannels, 'overall')}

دستورالعمل وزن‌دهی:
تحلیل کانال‌های مرجع هر حوزه را در اولویت وزن‌دهی قرار دهید و ادعاهای هیجانی کانال‌های کم‌دقت را بدون تایید شواهد واقعی مبنای نتیجه‌گیری قرار ندهید. ارجاع مستقیم به پیام‌های واقعی این بازه همچنان الزامی است.
</historical_market_memory>
`.trim();
  } catch (err) {
    console.error('[buildHistoricalMemoryPromptBlock Non-Blocking Fallback]:', err);
    return '';
  }
}
