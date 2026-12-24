import type { PaperMarketTick } from '../src/types/index.ts';
import { inferAssetClassFromSymbol } from './paperConstants.ts';
import { getBrsApiTickForSymbol, getBrsApiTicksForSymbols } from './brsApiService.ts';
import { pLimit } from './utils.ts';

const TSETMC_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'fa-IR,fa;q=0.9,en-US;q=0.8',
};

const SHAKHESBAN_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'fa-IR,fa;q=0.9,en-US;q=0.8',
};

// Short circuit TSETMC calls for 5 minutes when network/WAF blocks cdn.tsetmc.com
let tsetmcBlockedUntilMs = 0;

function toLatinDigits(str: string): string {
  return str
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
}

function normalizePersianText(input: string): string {
  return toLatinDigits(input)
    .trim()
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/\u200c/g, '')
    .replace(/^#/, '')
    .replace(/\s+/g, ' ');
}

function parseScaledNumber(rawNum: string | undefined, unit: string | undefined): number {
  if (!rawNum) return 0;
  const cleaned = toLatinDigits(rawNum).replace(/,/g, '').replace(/[٬\s]/g, '');
  const base = Number(cleaned);
  if (!Number.isFinite(base) || base <= 0) return 0;
  const u = (unit || '').trim();
  if (u.includes('میلیارد')) return Math.round(base * 1_000_000_000);
  if (u.includes('میلیون')) return Math.round(base * 1_000_000);
  if (u.includes('هزار')) return Math.round(base * 1_000);
  return Math.round(base);
}

function parsePlainInt(raw: string | undefined): number {
  if (!raw) return 0;
  const cleaned = toLatinDigits(raw).replace(/,/g, '').replace(/[٬\s]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

async function fetchTsetmcJson<T>(url: string, timeoutMs = 3500): Promise<T> {
  const res = await fetch(url, {
    headers: TSETMC_HEADERS,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`TSETMC HTTP ${res.status}`);
  }
  const text = await res.text();
  if (text.trimStart().startsWith('<')) {
    throw new Error('TSETMC returned HTML block page');
  }
  return JSON.parse(text) as T;
}

async function fetchHtml(url: string, timeoutMs = 8000): Promise<string | null> {
  try {
    const res = await fetch(url, {
      headers: SHAKHESBAN_HEADERS,
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

export interface LiveTickFetchResult {
  tick?: PaperMarketTick;
  error?: string;
}

/**
 * Fallback واقعی از سایت شاخص‌بان (زیرمجموعه TGJU) در زمان مسدود بودن cdn.tsetmc.com
 */
async function fetchLiveShakhesbanTick(rawSymbol: string): Promise<LiveTickFetchResult> {
  const cleanSymbol = normalizePersianText(rawSymbol);
  if (!cleanSymbol) {
    return { error: 'نام نماد خالی است.' };
  }

  const assetClass = inferAssetClassFromSymbol(cleanSymbol);
  const kinds: Array<'stock' | 'fund'> =
    assetClass === 'etf' || assetClass === 'gold_fx' ? ['fund', 'stock'] : ['stock', 'fund'];

  const slugVariants = [...new Set([cleanSymbol, cleanSymbol.replace(/\s+/g, '-')])];

  let matchedKind: 'stock' | 'fund' | null = null;
  let matchedSlug = '';
  let mainHtml = '';

  for (const kind of kinds) {
    for (const slug of slugVariants) {
      const url = `https://www.shakhesban.com/markets/${kind}/${encodeURIComponent(slug)}`;
      const html = await fetchHtml(url, 8000);
      if (html && (html.includes('آخرین قیمت') || html.includes('قیمت پایانی'))) {
        matchedKind = kind;
        matchedSlug = slug;
        mainHtml = html;
        break;
      }
    }
    if (matchedKind) break;
  }

  if (!matchedKind || !mainHtml) {
    return { error: `نماد «${rawSymbol}» در فهرست بازار شاخص‌بان یافت نشد.` };
  }

  const body = mainHtml.includes('<body') ? mainHtml.split('<body', 2)[1] : mainHtml;

  const lastPriceMatch = body.match(
    /آخرین قیمت(?:<!-- -->)?:(?:<!-- -->)?\s*<\/span>\s*<span class="value">\s*<span>([\d,۰-۹]+)<\/span>(?:\s*<span class="change\s+(change-up|change-down)[^>]*>([\d.,۰-۹]+)<\/span>)?/
  );
  const closingPriceMatch = body.match(
    /قیمت پایانی(?:<!-- -->)?:(?:<!-- -->)?\s*<\/span>\s*<span class="value">\s*<span>([\d,۰-۹]+)<\/span>/
  );

  const rawLastPrice = parsePlainInt(lastPriceMatch?.[1]);
  const rawClosingPrice = parsePlainInt(closingPriceMatch?.[1]);
  const lastPrice = rawLastPrice > 0 ? rawLastPrice : rawClosingPrice;

  if (!Number.isFinite(lastPrice) || lastPrice <= 0) {
    return { error: `قیمت معتبر برای نماد «${rawSymbol}» در شاخص‌بان ثبت نشده است.` };
  }

  let changePct: number | undefined;
  if (lastPriceMatch?.[3]) {
    const pctNum = Number(toLatinDigits(lastPriceMatch[3]).replace(/,/g, ''));
    if (Number.isFinite(pctNum)) {
      changePct = lastPriceMatch[2] === 'change-down' ? -Math.abs(pctNum) : Math.abs(pctNum);
    }
  }

  const volMatch = body.match(
    /<td class="text-left">حجم<\/td>\s*<td class="text-right">\s*<span class="cell">\s*<span[^>]*>([\d.,۰-۹]+)(?:<!-- -->)?\s*(?:<span class="currency-type">([^<]+)<\/span>)?/
  );
  const dayVolume = parseScaledNumber(volMatch?.[1], volMatch?.[2]);

  const limitMatch = body.match(
    /<td class="text-left">حد قیمت<\/td>\s*<td class="text-right">\s*<span class="cell">\s*<span[^>]*>([\d,۰-۹]+)(?:<!-- -->)?\s*-\s*(?:<!-- -->)?([\d,۰-۹]+)/
  );
  const parsedMin = parsePlainInt(limitMatch?.[1]);
  const parsedMax = parsePlainInt(limitMatch?.[2]);

  const ogTitleMatch = mainHtml.match(/<meta property="og:title" content="([^"]+)"/);
  const symbolName = ogTitleMatch?.[1]
    ? ogTitleMatch[1].replace(/\s*-\s*دریک نگاه.*$/, '').trim()
    : undefined;

  // Fetch 20-day volume & yesterday close from /history
  let yesterdayPrice: number | undefined;
  let avgVolume20d = dayVolume > 0 ? dayVolume : 0;

  const historyUrl = `https://www.shakhesban.com/markets/${matchedKind}/${encodeURIComponent(matchedSlug)}/history`;
  const histHtml = await fetchHtml(historyUrl, 8000);
  if (histHtml) {
    const rows = histHtml.match(/<tr><td class="text-tbl-first[\s\S]*?<\/tr>/g) || [];
    const histCloses: number[] = [];
    const histVolumes: number[] = [];

    for (const row of rows.slice(0, 22)) {
      const cMatch = row.match(/پایانی(?:<!-- -->)?\s*:\s*<\/span>\s*(?:<!-- -->)?\s*([\d,۰-۹]+)/);
      const vMatch = row.match(
        /حجم(?:<!-- -->)?\s*:\s*<\/span>\s*(?:<!-- -->)?\s*([\d.,۰-۹]+)(?:\s*(میلیارد|میلیون|هزار))?/
      );
      const closeVal = parsePlainInt(cMatch?.[1]);
      const volVal = parseScaledNumber(vMatch?.[1], vMatch?.[2]);
      if (closeVal > 0) histCloses.push(closeVal);
      if (volVal > 0) histVolumes.push(volVal);
    }

    if (histCloses.length >= 2) {
      yesterdayPrice = histCloses[1];
    } else if (histCloses.length === 1) {
      yesterdayPrice = histCloses[0];
    }

    const volSample = histVolumes.slice(0, 20);
    if (volSample.length > 0) {
      avgVolume20d = Math.round(volSample.reduce((sum, v) => sum + v, 0) / volSample.length);
    }
  }

  if (yesterdayPrice === undefined && typeof changePct === 'number' && changePct > -99) {
    yesterdayPrice = Math.round(lastPrice / (1 + changePct / 100));
  }
  if (changePct === undefined && yesterdayPrice && yesterdayPrice > 0) {
    changePct = Number((((lastPrice - yesterdayPrice) / yesterdayPrice) * 100).toFixed(2));
  }

  const refPrice = yesterdayPrice && yesterdayPrice > 0 ? yesterdayPrice : lastPrice;
  const thresholdMin = parsedMin > 0 ? parsedMin : Math.round(refPrice * 0.97);
  const thresholdMax = parsedMax > 0 ? parsedMax : Math.round(refPrice * 1.03);

  return {
    tick: {
      symbol: rawSymbol.trim(),
      symbolName,
      lastPrice: Math.round(lastPrice),
      yesterdayPrice: yesterdayPrice ? Math.round(yesterdayPrice) : undefined,
      changePct: changePct ?? 0,
      dayVolume,
      avgVolume20d,
      thresholdMin,
      thresholdMax,
      source: 'tsetmc_live',
      fetchedAt: new Date().toISOString(),
    },
  };
}

/**
 * دریافت مستقیم آخرین قیمت، حجم روز، میانگین حجم ۲۰ روزه و دامنه مجاز از سرویس رسمی TSETMC
 * و در صورت عدم دسترسی شبکه سرور به cdn.tsetmc.com، استفاده خودکار از داده واقعی شاخص‌بان (TGJU).
 */
export async function fetchLiveTsetmcTick(
  rawSymbol: string,
  _userId?: string
): Promise<LiveTickFetchResult> {
  const cleanSymbol = normalizePersianText(rawSymbol);
  if (!cleanSymbol) {
    return { error: 'نام نماد خالی است.' };
  }

  // Primary source: shared BrsApi TSETMC_AllSymbols cache (never calls TSETMC_Symbol)
  try {
    const brsTick = await getBrsApiTickForSymbol(rawSymbol);
    if (brsTick) {
      return { tick: brsTick };
    }
  } catch {
    // Non-blocking fallback to direct TSETMC / Shakhesban
  }

  const canTryTsetmc = Date.now() >= tsetmcBlockedUntilMs;
  if (canTryTsetmc) {
    try {
      const searchUrl = `https://cdn.tsetmc.com/api/Instrument/GetInstrumentSearch/${encodeURIComponent(cleanSymbol)}`;
      const searchData = await fetchTsetmcJson<{ instrumentSearch?: Array<Record<string, any>> }>(
        searchUrl,
        3500
      );

      const candidates = Array.isArray(searchData?.instrumentSearch) ? searchData.instrumentSearch : [];
      const exactMatch =
        candidates.find((c) => normalizePersianText(String(c.lVal18AFC || '')) === cleanSymbol) ||
        candidates.find((c) =>
          normalizePersianText(String(c.lVal18AFC || '')).startsWith(cleanSymbol)
        ) ||
        candidates[0];

      const insCode = exactMatch?.insCode ? String(exactMatch.insCode) : '';
      if (insCode) {
        const [closingRes, infoRes, historyRes] = await Promise.allSettled([
          fetchTsetmcJson<{ closingPriceInfo?: Record<string, any> }>(
            `https://cdn.tsetmc.com/api/ClosingPrice/GetClosingPriceInfo/${encodeURIComponent(insCode)}`,
            4500
          ),
          fetchTsetmcJson<{ instrumentInfo?: Record<string, any> }>(
            `https://cdn.tsetmc.com/api/Instrument/GetInstrumentInfo/${encodeURIComponent(insCode)}`,
            4500
          ),
          fetchTsetmcJson<{ closingPriceDaily?: Array<Record<string, any>> }>(
            `https://cdn.tsetmc.com/api/ClosingPrice/GetClosingPriceDailyList/${encodeURIComponent(insCode)}/25`,
            4500
          ),
        ]);

        const closing =
          closingRes.status === 'fulfilled' ? closingRes.value?.closingPriceInfo : undefined;
        if (closing) {
          const lastPrice = Number(closing.pDrCotVal || closing.pClosing || closing.priceYesterday || 0);
          const dayVolume = Number(closing.qTotTran5J || 0);
          const yesterdayPrice = Number(closing.priceYesterday || lastPrice);

          if (Number.isFinite(lastPrice) && lastPrice > 0) {
            const info = infoRes.status === 'fulfilled' ? infoRes.value?.instrumentInfo : undefined;
            const rawMin = Number(info?.staticThreshold?.psGelStaMin || 0);
            const rawMax = Number(info?.staticThreshold?.psGelStaMax || 0);
            const thresholdMin = rawMin > 0 ? Math.round(rawMin) : Math.round(yesterdayPrice * 0.97);
            const thresholdMax = rawMax > 0 ? Math.round(rawMax) : Math.round(yesterdayPrice * 1.03);

            const dailyList =
              historyRes.status === 'fulfilled' && Array.isArray(historyRes.value?.closingPriceDaily)
                ? historyRes.value.closingPriceDaily
                : [];

            const validVolumes = dailyList
              .slice(0, 21)
              .map((row) => Number(row?.qTotTran5J || 0))
              .filter((vol) => Number.isFinite(vol) && vol > 0)
              .slice(0, 20);

            const avgVolume20d =
              validVolumes.length > 0
                ? Math.round(validVolumes.reduce((sum, v) => sum + v, 0) / validVolumes.length)
                : dayVolume > 0
                  ? dayVolume
                  : 0;

            const changePct =
              yesterdayPrice > 0
                ? Number((((lastPrice - yesterdayPrice) / yesterdayPrice) * 100).toFixed(2))
                : 0;
            const symbolName =
              String(exactMatch?.lVal30 || exactMatch?.lVal18AFC || '').trim() || undefined;

            return {
              tick: {
                symbol: rawSymbol.trim(),
                symbolName,
                lastPrice: Math.round(lastPrice),
                yesterdayPrice: yesterdayPrice > 0 ? Math.round(yesterdayPrice) : undefined,
                changePct,
                dayVolume: Math.round(dayVolume),
                avgVolume20d,
                thresholdMin,
                thresholdMax,
                source: 'tsetmc_live',
                fetchedAt: new Date().toISOString(),
              },
            };
          }
        }
      }
    } catch {
      tsetmcBlockedUntilMs = Date.now() + 5 * 60 * 1000;
    }
  }

  return await fetchLiveShakhesbanTick(rawSymbol);
}

export async function fetchTicksForSymbols(
  symbols: string[],
  userId?: string
): Promise<{
  ticks: Record<string, PaperMarketTick>;
  errors: Record<string, string>;
}> {
  const uniqueSymbols = [...new Set(symbols.map((s) => s.trim()).filter(Boolean))];
  const ticks: Record<string, PaperMarketTick> = {};
  const errors: Record<string, string> = {};

  if (uniqueSymbols.length === 0) {
    return { ticks, errors };
  }

  // First satisfy all symbols in ONE cached TSETMC_AllSymbols lookup
  const missingSymbols: string[] = [];
  try {
    const brsMap = await getBrsApiTicksForSymbols(uniqueSymbols);
    for (const sym of uniqueSymbols) {
      const hit = brsMap.get(sym);
      if (hit) ticks[sym] = hit;
      else missingSymbols.push(sym);
    }
  } catch {
    missingSymbols.push(...uniqueSymbols);
  }

  if (missingSymbols.length === 0) {
    return { ticks, errors };
  }

  const limit = pLimit(3);
  const results = await Promise.all(
    missingSymbols.map((sym) => limit(() => fetchLiveTsetmcTick(sym, userId)))
  );
  missingSymbols.forEach((sym, i) => {
    const res = results[i];
    if (res.tick) {
      ticks[sym] = res.tick;
    } else {
      errors[sym] = res.error || 'خطا در دریافت تیک نماد';
    }
  });

  return { ticks, errors };
}
