import type {
  DailyReport,
  HotTickerMarketComparison,
  MarketDivergenceWarning,
  PaperMarketTick,
  ReportMarketComparison,
  TickerRealityAlignment,
} from '../src/types/index.ts';
import { getTehranTimeRuleStatus } from './paperConstants.ts';
import { fetchLiveTsetmcTick, fetchTicksForSymbols } from './paperMarketFeed.ts';
import { fetchBrsApiIndices } from './brsApiService.ts';

const MARKET_HTTP_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Accept: 'application/json, text/html, text/plain, */*',
  'Accept-Language': 'fa-IR,fa;q=0.9,en-US;q=0.8',
};

function toLatinDigits(str: string): string {
  return str
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
}

function normalizePersian(input: string): string {
  return toLatinDigits(input)
    .trim()
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/\u200c/g, ' ')
    .replace(/\s+/g, ' ');
}

function parseLocaleNumber(raw: string | number | null | undefined): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== 'string') return null;
  let cleaned = toLatinDigits(raw).replace(/,/g, '').replace(/[٪%٬\s]/g, '');
  if (!cleaned) return null;
  // Handle RTL trailing minus e.g. "1.25-"
  if (cleaned.endsWith('-') && !cleaned.startsWith('-')) {
    cleaned = '-' + cleaned.slice(0, -1);
  }
  const match = cleaned.match(/-?\d+(?:\.\d+)?/);
  if (!match) return null;
  const num = Number(match[0]);
  return Number.isFinite(num) ? num : null;
}

export interface LiveMarketMacroSnapshot {
  fetchedAt: string;
  isBourseClosed: boolean;
  tedpixValue: number | null;
  tedpixChangePct: number | null;
  equalWeightValue: number | null;
  equalWeightChangePct: number | null;
  usdFreePrice: number | null;
  usdFreeChangePct: number | null;
  gold18kPrice: number | null;
  gold18kChangePct: number | null;
  goldEtfSymbol: string | null;
  goldEtfChangePct: number | null;
  goldFxSource: 'tgju_live' | 'gold_etf_proxy' | 'unavailable';
  warnings: string[];
}

function extractIndexMetrics(row: Record<string, any>): {
  value: number | null;
  changePct: number | null;
} {
  const val = parseLocaleNumber(row.xDrNivJIdx004 ?? row.indexValue);
  let pct = parseLocaleNumber(row.xVarIdxJRfV ?? row.indexChangePercent);
  const delta = parseLocaleNumber(row.indexChange ?? row.xNivInuClMresIbs);
  if ((pct === null || pct === 0) && val !== null && delta !== null && delta !== 0 && val !== delta) {
    const prev = val - delta;
    if (prev > 0) {
      pct = Number(((delta / prev) * 100).toFixed(2));
    }
  }
  return {
    value: val !== null && val > 0 ? Number(val.toFixed(2)) : null,
    changePct: pct !== null ? Number(pct.toFixed(2)) : null,
  };
}

export async function fetchTsetmcMarketIndices(_userId?: string): Promise<{
  tedpixValue: number | null;
  tedpixChangePct: number | null;
  equalWeightValue: number | null;
  equalWeightChangePct: number | null;
  error?: string;
}> {
  let tedpixValue: number | null = null;
  let tedpixChangePct: number | null = null;
  let equalWeightValue: number | null = null;
  let equalWeightChangePct: number | null = null;
  let lastErr: string | undefined;

  // Primary source: BrsApi.ir TSETMC_Index with persistent PostgreSQL cache & quota guard
  try {
    const brsIdx = await fetchBrsApiIndices({ force: false, mode: 'auto' });
    if (brsIdx.tedpixValue !== null) tedpixValue = brsIdx.tedpixValue;
    if (brsIdx.tedpixChangePct !== null) tedpixChangePct = brsIdx.tedpixChangePct;
    if (brsIdx.equalWeightValue !== null) equalWeightValue = brsIdx.equalWeightValue;
    if (brsIdx.equalWeightChangePct !== null) equalWeightChangePct = brsIdx.equalWeightChangePct;
    if (brsIdx.error) lastErr = brsIdx.error;
  } catch (err: any) {
    lastErr = err?.message || 'خطا در دریافت شاخص‌های BrsApi';
  }

  if (tedpixChangePct !== null && equalWeightChangePct !== null) {
    return {
      tedpixValue,
      tedpixChangePct,
      equalWeightValue,
      equalWeightChangePct,
    };
  }

  const endpoints = [
    'https://cdn.tsetmc.com/api/Index/GetIndexB1LastAll/SelectedIndexes/1',
    'https://cdn.tsetmc.com/api/Index/GetIndexB1LastAll/All/1',
  ];

  for (const url of endpoints) {
    if (tedpixChangePct !== null && equalWeightChangePct !== null) break;
    try {
      const res = await fetch(url, {
        headers: MARKET_HTTP_HEADERS,
        signal: AbortSignal.timeout(3500),
      });
      if (!res.ok) {
        lastErr = `TSETMC Index HTTP ${res.status}`;
        continue;
      }
      const rawText = await res.text();
      if (rawText.trimStart().startsWith('<')) {
        lastErr = 'TSETMC returned HTML block page';
        break;
      }
      const data = JSON.parse(rawText) as { indexB1?: Array<Record<string, any>> };
      const rows = Array.isArray(data?.indexB1) ? data.indexB1 : [];
      for (const row of rows) {
        const insCode = String(row.insCode || '').trim();
        const name = normalizePersian(String(row.lVal30 || row.lVal18AFC || ''));
        const isTedpix =
          insCode === '32097828799138957' ||
          (name.includes('شاخص کل') && !name.includes('هم وزن'));
        const isEqualWeight =
          insCode === '67130298613737946' ||
          name.includes('شاخص کل (هم وزن)') ||
          (name.includes('شاخص') && name.includes('هم وزن') && !name.includes('قیمت'));

        if (isTedpix && tedpixChangePct === null) {
          const metrics = extractIndexMetrics(row);
          if (metrics.value !== null) tedpixValue = metrics.value;
          if (metrics.changePct !== null) tedpixChangePct = metrics.changePct;
        }
        if (isEqualWeight && equalWeightChangePct === null) {
          const metrics = extractIndexMetrics(row);
          if (metrics.value !== null) equalWeightValue = metrics.value;
          if (metrics.changePct !== null) equalWeightChangePct = metrics.changePct;
        }
      }
    } catch (err: any) {
      lastErr = err?.message || 'خطا در دریافت شاخص‌های TSETMC';
    }
  }

  if (tedpixChangePct === null || equalWeightChangePct === null) {
    try {
      const res = await fetch('https://www.shakhesban.com/', {
        headers: MARKET_HTTP_HEADERS,
        signal: AbortSignal.timeout(7000),
      });
      if (res.ok) {
        const html = await res.text();
        const parseShakhesbanIndex = (anchorText: string) => {
          const idx = html.indexOf(anchorText);
          if (idx === -1) return null;
          const slice = html.slice(idx, idx + 700);
          const m = slice.match(
            /<span dir="ltr">([\d.,۰-۹]+)(?:<span class="currency-type">\s*(?:<!-- -->)?(میلیون|هزار)?<\/span>)?\s*(?:<!-- -->)?\s*<span class="change\s+(change-up|change-down)">([\d.,۰-۹]+)<\/span>/
          );
          if (!m) return null;
          let val = parseLocaleNumber(m[1]);
          const unit = (m[2] || '').trim();
          const deltaAbs = parseLocaleNumber(m[4]);
          if (val === null || deltaAbs === null) return null;
          if (unit === 'میلیون') val = val * 1_000_000;
          else if (unit === 'هزار') val = val * 1_000;
          const signedDelta = m[3] === 'change-down' ? -Math.abs(deltaAbs) : Math.abs(deltaAbs);
          const prev = val - signedDelta;
          const pct = prev > 0 ? Number(((signedDelta / prev) * 100).toFixed(2)) : null;
          return {
            value: Number(val.toFixed(2)),
            changePct: pct,
          };
        };

        if (tedpixChangePct === null) {
          const ted = parseShakhesbanIndex('کل بورس</a>');
          if (ted) {
            tedpixValue = ted.value;
            tedpixChangePct = ted.changePct;
          }
        }
        if (equalWeightChangePct === null) {
          const ew = parseShakhesbanIndex('کل هم وزن</a>');
          if (ew) {
            equalWeightValue = ew.value;
            equalWeightChangePct = ew.changePct;
          }
        }
      }
    } catch (sbErr: any) {
      if (!lastErr) lastErr = sbErr?.message;
    }
  }

  return {
    tedpixValue,
    tedpixChangePct,
    equalWeightValue,
    equalWeightChangePct,
    error: tedpixChangePct === null && equalWeightChangePct === null ? lastErr : undefined,
  };
}

function parseTgjuMarketRow(
  html: string,
  slug: string
): { price: number | null; changePct: number | null } {
  const rowRegex = new RegExp(
    `<tr[^>]*data-market-row=["']${slug}["'][^>]*>([\\s\\S]*?)<\\/tr>`,
    'i'
  );
  const rowMatch = html.match(rowRegex);
  if (!rowMatch) return { price: null, changePct: null };

  const rowTag = rowMatch[0];
  const inner = rowMatch[1];

  // Try attribute data-price first if present
  const attrPrice = rowTag.match(/data-price=["']([^"']+)["']/i)?.[1];
  const nfPrice = inner.match(/<td[^>]*class=["'][^"']*\bnf\b[^"']*["'][^>]*>([\s\S]*?)<\/td>/i)?.[1];
  const rawPriceText = attrPrice || (nfPrice ? nfPrice.replace(/<[^>]+>/g, ' ') : '');
  const price = parseLocaleNumber(rawPriceText);

  // Extract change percentage cell (commonly has class "low" / "high" or dt-change)
  let changePct: number | null = null;
  const attrChange = rowTag.match(/data-change=["']([^"']+)["']/i)?.[1];
  if (attrChange) {
    changePct = parseLocaleNumber(attrChange);
  }

  if (changePct === null) {
    const pctCellMatch = inner.match(
      /<td[^>]*class=["'][^"']*(?:dt-change|low|high)[^"']*["'][^>]*>([\s\S]*?)<\/td>/i
    );
    if (pctCellMatch) {
      const cellAttrs = pctCellMatch[0];
      const cellText = pctCellMatch[1].replace(/<[^>]+>/g, ' ').trim();
      const pctMatch = cellText.match(/\(?([+-]?\s*[0-9۰-۹.,]+-?)\s*[%٪]\)?/);
      const parsed = parseLocaleNumber(pctMatch ? pctMatch[1] : cellText);
      if (parsed !== null) {
        const isLowClass = /\blow\b/i.test(cellAttrs) && !cellText.includes('+');
        changePct = isLowClass && parsed > 0 ? -parsed : parsed;
      }
    }
  }

  if (changePct === null) {
    const anyPct = inner.replace(/<[^>]+>/g, ' ').match(/([+-]?\s*[0-9۰-۹.,]+-?)\s*[%٪]/);
    if (anyPct) {
      changePct = parseLocaleNumber(anyPct[1]);
    }
  }

  return {
    price: price !== null && price > 0 ? Math.round(price) : null,
    changePct: changePct !== null ? Number(changePct.toFixed(2)) : null,
  };
}

export async function fetchLiveGoldAndUsdRates(): Promise<{
  usdFreePrice: number | null;
  usdFreeChangePct: number | null;
  gold18kPrice: number | null;
  gold18kChangePct: number | null;
  goldEtfSymbol: string | null;
  goldEtfChangePct: number | null;
  goldFxSource: 'tgju_live' | 'gold_etf_proxy' | 'unavailable';
  warning?: string;
}> {
  let usdFreePrice: number | null = null;
  let usdFreeChangePct: number | null = null;
  let gold18kPrice: number | null = null;
  let gold18kChangePct: number | null = null;
  let tgjuWarning: string | undefined;

  try {
    const res = await fetch('https://www.tgju.org/', {
      headers: MARKET_HTTP_HEADERS,
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) {
      const html = await res.text();
      const usdRow = parseTgjuMarketRow(html, 'price_dollar_rl');
      const goldRow = parseTgjuMarketRow(html, 'geram18');
      usdFreePrice = usdRow.price;
      usdFreeChangePct = usdRow.changePct;
      gold18kPrice = goldRow.price;
      gold18kChangePct = goldRow.changePct;
    } else {
      tgjuWarning = `TGJU HTTP ${res.status}`;
    }
  } catch (err: any) {
    tgjuWarning = err?.message || 'عدم دسترسی شبکه به TGJU';
  }

  if (usdFreeChangePct !== null || gold18kChangePct !== null) {
    return {
      usdFreePrice,
      usdFreeChangePct,
      gold18kPrice,
      gold18kChangePct,
      goldEtfSymbol: null,
      goldEtfChangePct: null,
      goldFxSource: 'tgju_live',
    };
  }

  // Fallback to TSETMC real gold ETF (e.g. عیار / کهربا / طلا) as market-traded proxy
  for (const etfSym of ['عیار', 'کهربا', 'طلا']) {
    const res = await fetchLiveTsetmcTick(etfSym);
    if (res.tick && typeof res.tick.changePct === 'number') {
      return {
        usdFreePrice: null,
        usdFreeChangePct: null,
        gold18kPrice: null,
        gold18kChangePct: null,
        goldEtfSymbol: etfSym,
        goldEtfChangePct: res.tick.changePct,
        goldFxSource: 'gold_etf_proxy',
        warning:
          'نرخ لحظه‌ای دلار و طلای ۱۸ عیار از منبع بیرونی در دسترس نبود؛ از صندوق طلای بورس (معادل واقعی بازار) به‌عنوان شاخص کمکی استفاده شد.',
      };
    }
  }

  return {
    usdFreePrice: null,
    usdFreeChangePct: null,
    gold18kPrice: null,
    gold18kChangePct: null,
    goldEtfSymbol: null,
    goldEtfChangePct: null,
    goldFxSource: 'unavailable',
    warning: tgjuWarning
      ? `دریافت نرخ آزاد دلار و طلا ناموفق بود (${tgjuWarning}). می‌توانید مقادیر را به‌صورت دستی ثبت کنید.`
      : 'دریافت نرخ آزاد دلار و طلا در حال حاضر ممکن نشد.',
  };
}

export async function fetchLiveMarketMacroSnapshot(
  userId?: string
): Promise<LiveMarketMacroSnapshot> {
  const clock = getTehranTimeRuleStatus();
  const [indicesRes, goldFxRes] = await Promise.all([
    fetchTsetmcMarketIndices(userId),
    fetchLiveGoldAndUsdRates(),
  ]);

  const warnings: string[] = [];
  if (indicesRes.error) warnings.push(indicesRes.error);
  if (goldFxRes.warning) warnings.push(goldFxRes.warning);

  return {
    fetchedAt: new Date().toISOString(),
    isBourseClosed: clock.isWeekendHoliday,
    tedpixValue: indicesRes.tedpixValue,
    tedpixChangePct: indicesRes.tedpixChangePct,
    equalWeightValue: indicesRes.equalWeightValue,
    equalWeightChangePct: indicesRes.equalWeightChangePct,
    usdFreePrice: goldFxRes.usdFreePrice,
    usdFreeChangePct: goldFxRes.usdFreeChangePct,
    gold18kPrice: goldFxRes.gold18kPrice,
    gold18kChangePct: goldFxRes.gold18kChangePct,
    goldEtfSymbol: goldFxRes.goldEtfSymbol,
    goldEtfChangePct: goldFxRes.goldEtfChangePct,
    goldFxSource: goldFxRes.goldFxSource,
    warnings,
  };
}

function evaluateBourseDivergence(
  report: DailyReport,
  macro: LiveMarketMacroSnapshot
): MarketDivergenceWarning {
  const boursePctValues = [macro.tedpixChangePct, macro.equalWeightChangePct].filter(
    (v): v is number => v !== null
  );

  if (macro.isBourseClosed && boursePctValues.length === 0) {
    return {
      hasDivergence: false,
      severity: 'NONE',
      headline: 'بازار سهام در تعطیلی است',
      details: 'در روزهای تعطیل رسمی/آخر هفته شاخص لحظه‌ای باز برای مقایسه ثبت نمی‌شود.',
    };
  }

  if (boursePctValues.length === 0) {
    return {
      hasDivergence: false,
      severity: 'NONE',
      headline: 'داده شاخص بورس دریافت نشد',
      details: 'امکان دریافت تغییرات شاخص کل و هم‌وزن از TSETMC در این لحظه وجود نداشت.',
    };
  }

  const avgIdxPct = Number(
    (boursePctValues.reduce((sum, v) => sum + v, 0) / boursePctValues.length).toFixed(2)
  );
  const sentimentScore = Number(report.bourseSentiment?.score ?? 0);
  const tedpixLabel =
    macro.tedpixChangePct !== null
      ? `شاخص کل ${macro.tedpixChangePct > 0 ? '+' : ''}${macro.tedpixChangePct.toFixed(2)}٪`
      : `میانگین شاخص ${avgIdxPct > 0 ? '+' : ''}${avgIdxPct.toFixed(2)}٪`;

  if (sentimentScore >= 25 && avgIdxPct <= -0.35) {
    const high = sentimentScore >= 45 && avgIdxPct <= -0.6;
    return {
      hasDivergence: true,
      severity: high ? 'HIGH' : 'MODERATE',
      headline: `واگرایی منفی در بورس: سنتیمنت صعودی (+${sentimentScore}) در برابر افت بازار`,
      details: `با وجود فضای مثبت خبری (+${sentimentScore})، ${tedpixLabel} ثبت شده است؛ احتمال تخلیه هیجان یا چرخش عرضه وجود دارد.`,
    };
  }

  if (sentimentScore <= -25 && avgIdxPct >= 0.35) {
    const high = sentimentScore <= -45 && avgIdxPct >= 0.6;
    return {
      hasDivergence: true,
      severity: high ? 'HIGH' : 'MODERATE',
      headline: `واگرایی مثبت در بورس: سنتیمنت نزولی (${sentimentScore}) در برابر رشد بازار`,
      details: `با وجود فضای منفی خبری (${sentimentScore})، ${tedpixLabel} رشد داشته است؛ بازار در حال جذب اخبار منفی و جمع‌آوری تقاضاست.`,
    };
  }

  return {
    hasDivergence: false,
    severity: 'NONE',
    headline: 'هم‌جهتی فضای خبری بورس با رفتار شاخص',
    details: `امتیاز خبری بورس (${sentimentScore > 0 ? '+' : ''}${sentimentScore}) با وضعیت ${tedpixLabel} در تضاد معناداری نیست.`,
  };
}

function evaluateGoldDivergence(
  report: DailyReport,
  macro: LiveMarketMacroSnapshot
): MarketDivergenceWarning {
  let realizedPct: number | null = null;
  let sourceLabel = '';

  if (macro.gold18kChangePct !== null) {
    realizedPct = macro.gold18kChangePct;
    sourceLabel = 'طلای ۱۸ عیار';
  } else if (macro.usdFreeChangePct !== null) {
    realizedPct = macro.usdFreeChangePct;
    sourceLabel = 'دلار آزاد';
  } else if (macro.goldEtfChangePct !== null) {
    realizedPct = macro.goldEtfChangePct;
    sourceLabel = `صندوق طلای ${macro.goldEtfSymbol || 'بورس'}`;
  }

  if (realizedPct === null) {
    return {
      hasDivergence: false,
      severity: 'NONE',
      headline: 'نرخ زنده طلا و ارز در دسترس نیست',
      details: 'تغییرات لحظه‌ای طلا یا دلار آزاد از منابع شبکه دریافت نشد.',
    };
  }

  const goldScore = Number(report.goldSentiment?.score ?? 0);
  const pctStr = `${realizedPct > 0 ? '+' : ''}${realizedPct.toFixed(2)}٪`;

  if (goldScore >= 25 && realizedPct <= -0.4) {
    const high = goldScore >= 45 && realizedPct <= -0.8;
    return {
      hasDivergence: true,
      severity: high ? 'HIGH' : 'MODERATE',
      headline: `واگرایی در بازار طلا/ارز: سنتیمنت صعودی (+${goldScore}) در برابر افت ${sourceLabel}`,
      details: `فضای خبری طلا و ارز صعودی (+${goldScore}) است اما ${sourceLabel} بازده ${pctStr} نشان می‌دهد.`,
    };
  }

  if (goldScore <= -25 && realizedPct >= 0.4) {
    const high = goldScore <= -45 && realizedPct >= 0.8;
    return {
      hasDivergence: true,
      severity: high ? 'HIGH' : 'MODERATE',
      headline: `واگرایی در بازار طلا/ارز: سنتیمنت نزولی (${goldScore}) در برابر رشد ${sourceLabel}`,
      details: `فضای خبری طلا و ارز منفی (${goldScore}) است اما ${sourceLabel} رشد ${pctStr} را ثبت کرده است.`,
    };
  }

  return {
    hasDivergence: false,
    severity: 'NONE',
    headline: `هم‌راستایی نسبی اخبار طلا و ${sourceLabel}`,
    details: `امتیاز خبری طلا (${goldScore > 0 ? '+' : ''}${goldScore}) با تغییر ${pctStr} در ${sourceLabel} همسو است.`,
  };
}

function classifyTickerAlignment(
  expectedSentiment: 'BULLISH' | 'BEARISH' | 'NEUTRAL',
  changePct: number | null,
  volumeRatio: number | null
): { alignment: TickerRealityAlignment; note: string } {
  if (changePct === null) {
    return {
      alignment: 'UNAVAILABLE',
      note: 'داده معاملاتی TSETMC برای این نماد یافت نشد',
    };
  }

  if (expectedSentiment === 'BULLISH') {
    if (changePct >= 0.4) {
      if (volumeRatio !== null && volumeRatio >= 0.8) {
        return {
          alignment: 'ALIGNED_VOLUME_CONFIRMED',
          note: 'همسو با رشد قیمت و تایید حجم معاملات',
        };
      }
      return {
        alignment: 'ALIGNED_WEAK_VOLUME',
        note: 'رشد قیمت همسو اما با حجم کمتر از میانگین ۲۰ روزه',
      };
    }
    if (changePct <= -0.4) {
      return {
        alignment: 'DIVERGENT',
        note: 'واگرایی: سیگنال صعودی در برابر افت واقعی قیمت',
      };
    }
    return {
      alignment: 'NEUTRAL_REALITY',
      note: 'نوسان محدود و خنثی قیمتی در بازار واقعی',
    };
  }

  if (expectedSentiment === 'BEARISH') {
    if (changePct <= -0.4) {
      if (volumeRatio !== null && volumeRatio >= 0.8) {
        return {
          alignment: 'ALIGNED_VOLUME_CONFIRMED',
          note: 'همسو با افت قیمت و تایید فشار حجم معاملات',
        };
      }
      return {
        alignment: 'ALIGNED_WEAK_VOLUME',
        note: 'افت قیمت همسو اما با حجم کم‌رمق معاملات',
      };
    }
    if (changePct >= 0.4) {
      return {
        alignment: 'DIVERGENT',
        note: 'واگرایی: سیگنال نزولی در برابر رشد واقعی قیمت',
      };
    }
    return {
      alignment: 'NEUTRAL_REALITY',
      note: 'نوسان محدود و خنثی قیمتی در بازار واقعی',
    };
  }

  return {
    alignment: 'NEUTRAL_REALITY',
    note:
      Math.abs(changePct) >= 1.2
        ? `نوسان ${changePct > 0 ? 'مثبت' : 'منفی'} قابل توجه با وجود دیدگاه خنثی`
        : 'رفتار متعادل قیمت متناسب با برآورد خنثی',
  };
}

export async function buildReportMarketComparison(
  report: DailyReport,
  userId?: string
): Promise<ReportMarketComparison> {
  const tickerSentimentMap = new Map<string, 'BULLISH' | 'BEARISH' | 'NEUTRAL'>();
  const orderedTickers: string[] = [];

  const pushTicker = (raw: string, sentiment: 'BULLISH' | 'BEARISH' | 'NEUTRAL') => {
    const clean = raw.trim().replace(/^#/, '');
    if (!clean || tickerSentimentMap.has(clean) || orderedTickers.length >= 12) return;
    tickerSentimentMap.set(clean, sentiment);
    orderedTickers.push(clean);
  };

  for (const ht of report.hotTickers || []) {
    pushTicker(ht.ticker, ht.sentiment || 'NEUTRAL');
  }
  const industrySentiment = report.leadingIndustry?.sentiment || 'NEUTRAL';
  for (const sym of (report.leadingIndustry?.keyTickers || []).slice(0, 4)) {
    pushTicker(sym, industrySentiment);
  }

  const [macro, ticksRes] = await Promise.all([
    fetchLiveMarketMacroSnapshot(userId),
    orderedTickers.length > 0
      ? fetchTicksForSymbols(orderedTickers, userId)
      : Promise.resolve<{
          ticks: Record<string, PaperMarketTick>;
          errors: Record<string, string>;
        }>({ ticks: {}, errors: {} }),
  ]);

  const tickerComparisons: HotTickerMarketComparison[] = orderedTickers.map((ticker) => {
    const tick = ticksRes.ticks[ticker];
    const sentiment = tickerSentimentMap.get(ticker) || 'NEUTRAL';

    if (!tick) {
      return {
        ticker,
        lastPrice: null,
        yesterdayPrice: null,
        changePct: null,
        dayVolume: null,
        avgVolume20d: null,
        volumeRatio: null,
        alignment: 'UNAVAILABLE',
        alignmentNote: ticksRes.errors[ticker] || 'داده معاملاتی در TSETMC یافت نشد',
        source: 'unavailable',
      };
    }

    const volumeRatio =
      tick.avgVolume20d > 0 ? Number((tick.dayVolume / tick.avgVolume20d).toFixed(2)) : null;
    const changePct = typeof tick.changePct === 'number' ? tick.changePct : null;
    const classified = classifyTickerAlignment(sentiment, changePct, volumeRatio);

    return {
      ticker,
      symbolName: tick.symbolName,
      lastPrice: tick.lastPrice,
      yesterdayPrice: tick.yesterdayPrice ?? null,
      changePct,
      dayVolume: tick.dayVolume,
      avgVolume20d: tick.avgVolume20d,
      volumeRatio,
      alignment: classified.alignment,
      alignmentNote: classified.note,
      source: 'tsetmc_live',
    };
  });

  return {
    fetchedAt: macro.fetchedAt,
    isBourseClosed: macro.isBourseClosed,
    tedpixValue: macro.tedpixValue,
    tedpixChangePct: macro.tedpixChangePct,
    equalWeightValue: macro.equalWeightValue,
    equalWeightChangePct: macro.equalWeightChangePct,
    goldEtfSymbol: macro.goldEtfSymbol,
    goldEtfChangePct: macro.goldEtfChangePct,
    usdFreePrice: macro.usdFreePrice,
    usdFreeChangePct: macro.usdFreeChangePct,
    gold18kPrice: macro.gold18kPrice,
    gold18kChangePct: macro.gold18kChangePct,
    goldFxSource: macro.goldFxSource,
    bourseDivergence: evaluateBourseDivergence(report, macro),
    goldDivergence: evaluateGoldDivergence(report, macro),
    tickerComparisons,
  };
}
