import type { BourseMarketStatus } from '../types';

/**
 * Calculates current Tehran Stock Exchange trading status according to the Iranian calendar and trading hours.
 * Iranian trading days: Saturday (شنبه) to Wednesday (چهارشنبه), 09:00 to 12:30 (with pre-market from 08:30 to 09:00).
 * Thursdays (پنجشنبه) and Fridays (جمعه) are weekend holidays for the stock exchange.
 */
export function getTehranMarketStatus(targetDate = new Date()): BourseMarketStatus {
  // Iran Standard Time (UTC + 3:30)
  const utc = targetDate.getTime() + targetDate.getTimezoneOffset() * 60000;
  const tehranTime = new Date(utc + 3.5 * 3600000);

  const day = tehranTime.getDay(); // 0 = Sunday, 1 = Monday, 2 = Tuesday, 3 = Wednesday, 4 = Thursday, 5 = Friday, 6 = Saturday
  const hours = tehranTime.getHours();
  const minutes = tehranTime.getMinutes();
  const timeInMinutes = hours * 60 + minutes;

  const dayNames: Record<number, string> = {
    6: 'شنبه',
    0: 'یکشنبه',
    1: 'دوشنبه',
    2: 'سه‌شنبه',
    3: 'چهارشنبه',
    4: 'پنجشنبه',
    5: 'جمعه',
  };

  const dayOfWeek = dayNames[day] || 'نامشخص';
  const isWeekendHoliday = day === 4 || day === 5; // پنجشنبه و جمعه

  // Trading sessions in TSE:
  // Pre-market: 08:30 - 09:00 (510 to 540 min)
  // Continuous trading: 09:00 - 12:30 (540 to 750 min)
  const isPreMarket = !isWeekendHoliday && timeInMinutes >= 510 && timeInMinutes < 540;
  const isContinuousTrading = !isWeekendHoliday && timeInMinutes >= 540 && timeInMinutes <= 750;

  if (isWeekendHoliday) {
    return {
      isOpen: false,
      isWeekendHoliday: true,
      dayOfWeek,
      statusLabel: `تعطیلات آخر هفته بورس (${dayOfWeek}) - بازار بسته است`,
      tradingContext: `روزهای پنجشنبه و جمعه تالار معاملات بورس تهران تعطیل است. تحلیل‌ها بر ارزیابی عملکرد هفتگی صنایع، گزارش‌های کدال، اثر نوسانات طلا و ارز آزاد در تعطیلات، و سناریوهای بازگشایی روز شنبه متمرکز هستند.`,
    };
  }

  if (isPreMarket) {
    return {
      isOpen: true,
      isWeekendHoliday: false,
      dayOfWeek,
      statusLabel: `پیش‌گشایش بورس (${dayOfWeek} ۰۸:۳۰ الی ۰۹:۰۰)`,
      tradingContext: `سفارش‌گیری اولیه و کشف نرخ نمادها در تالار معاملات در حال انجام است.`,
    };
  }

  if (isContinuousTrading) {
    return {
      isOpen: true,
      isWeekendHoliday: false,
      dayOfWeek,
      statusLabel: `معاملات بورس فعال است (${dayOfWeek} ۰۹:۰۰ الی ۱۲:۳۰)`,
      tradingContext: `معاملات پیوسته سهام در حال انجام است. ورود و خروج پول حقیقی و تحرکات صنایع پیشرو رصد می‌شود.`,
    };
  }

  return {
    isOpen: false,
    isWeekendHoliday: false,
    dayOfWeek,
    statusLabel: `پایان معاملات روز ${dayOfWeek} (خارج از ساعات بازار)`,
    tradingContext: `معاملات روز ${dayOfWeek} خاتمه یافته است. بررسی اطلاعیه‌های کدال، اخبار پس از بازار و آماده‌سازی برای معاملات فردا.`,
  };
}
