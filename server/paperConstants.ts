import type { PaperAssetClass, TehranClockStatus } from '../src/types/index.ts';

export type AssetClass = PaperAssetClass;

/**
 * نرخ‌های واقعی کارمزد معاملاتی بازار سرمایه ایران (بورس، صندوق‌های ETF و صندوق‌های طلا/ارز)
 */
export const COMMISSION_RATES: Record<AssetClass, { buy: number; sell: number }> = {
  stock: {
    buy: 0.003712, // مجموع کارمزد کارگزاری، بورس، سپرده‌گذاری، حق نظارت و فناوری خرید سهام
    sell: 0.008802, // مجموع کارمزد فروش سهام + مالیات مقطوع نقل‌وانتقال ۰.۵٪
  },
  etf: {
    buy: 0.00116, // کارمزد استاندارد خرید صندوق‌های سهامی/مختلط قابل معامله
    sell: 0.0011875, // کارمزد استاندارد فروش ETF (معاف از مالیات ۰.۵٪ سهام)
  },
  gold_fx: {
    buy: 0.0012, // کارمزد خرید صندوق‌های کالایی طلا و ارز
    sell: 0.00125, // کارمزد فروش صندوق‌های کالایی طلا
  },
};

/**
 * درصد لغزش قیمتی (Slippage) تخمینی هنگام اجرای سفارش در بازار پیوسته
 */
export const SLIPPAGE_PCT = 0.003;

/**
 * محاسبه دقیق ساعت فعلی تهران و بررسی عبور از ساعت ۱۲:۳۰ (پایان جلسه معاملاتی بورس تهران)
 */
export function getTehranTimeRuleStatus(now: Date = new Date()): TehranClockStatus {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Tehran',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);

  const weekday = parts.find((p) => p.type === 'weekday')?.value || '';
  const hourNum = Number(parts.find((p) => p.type === 'hour')?.value || '0') % 24;
  const minuteNum = Number(parts.find((p) => p.type === 'minute')?.value || '0');

  const isAfter1230 = hourNum > 12 || (hourNum === 12 && minuteNum >= 30);
  const isWeekendHoliday = weekday === 'Thu' || weekday === 'Fri';

  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    tehranTimeLabel: `${pad(hourNum)}:${pad(minuteNum)}`,
    tehranHour: hourNum,
    tehranMinute: minuteNum,
    isAfter1230,
    isWeekendHoliday,
  };
}

/**
 * تشخیص خودکار کلاس دارایی بر اساس نام نماد
 */
export function inferAssetClassFromSymbol(symbol: string): AssetClass {
  const clean = symbol.trim();
  if (/طلا|عیار|کهربا|مثقال|گنج|زرفام|گوهر|ناب|سکه|آلتون|دلار/i.test(clean)) {
    return 'gold_fx';
  }
  if (/اهرم|شتاب|موج|دارا|پالایش|آگاس|کارا|کمند|یاقوت|لبخند|فیروزه|صندوق/i.test(clean)) {
    return 'etf';
  }
  return 'stock';
}
