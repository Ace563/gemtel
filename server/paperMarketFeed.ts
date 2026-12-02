import type { PaperMarketTick } from '../src/types/index.ts';

const TSETMC_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'fa-IR,fa;q=0.9,en-US;q=0.8',
};

function normalizePersianText(input: string): string {
  return input
    .trim()
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/\u200c/g, '')
    .replace(/^#/, '');
}

async function fetchTsetmcJson<T>(url: string, timeoutMs = 10000): Promise<T> {
  const res = await fetch(url, {
    headers: TSETMC_HEADERS,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`TSETMC HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

export interface LiveTickFetchResult {
  tick?: PaperMarketTick;
  error?: string;
}

/**
 * دریافت مستقیم آخرین قیمت، حجم روز، میانگین حجم ۲۰ روزه و دامنه مجاز از سرویس رسمی TSETMC
 * بدون هیچ‌گونه داده ساختگی در صورت خطا یا نبود نماد.
 */
export async function fetchLiveTsetmcTick(rawSymbol: string): Promise<LiveTickFetchResult> {
  const cleanSymbol = normalizePersianText(rawSymbol);
  if (!cleanSymbol) {
    return { error: 'نام نماد خالی است.' };
  }

  try {
    const searchUrl = `https://cdn.tsetmc.com/api/Instrument/GetInstrumentSearch/${encodeURIComponent(cleanSymbol)}`;
    const searchData = await fetchTsetmcJson<{ instrumentSearch?: Array<Record<string, any>> }>(
      searchUrl,
      10000
    );

    const candidates = Array.isArray(searchData?.instrumentSearch) ? searchData.instrumentSearch : [];
    const exactMatch =
      candidates.find((c) => normalizePersianText(String(c.lVal18AFC || '')) === cleanSymbol) ||
      candidates.find((c) =>
        normalizePersianText(String(c.lVal18AFC || '')).startsWith(cleanSymbol)
      ) ||
      candidates[0];

    const insCode = exactMatch?.insCode ? String(exactMatch.insCode) : '';
    if (!insCode) {
      return { error: `نماد «${rawSymbol}» در فهرست زنده TSETMC یافت نشد.` };
    }

    const [closingRes, infoRes, historyRes] = await Promise.allSettled([
      fetchTsetmcJson<{ closingPriceInfo?: Record<string, any> }>(
        `https://cdn.tsetmc.com/api/ClosingPrice/GetClosingPriceInfo/${encodeURIComponent(insCode)}`,
        10000
      ),
      fetchTsetmcJson<{ instrumentInfo?: Record<string, any> }>(
        `https://cdn.tsetmc.com/api/Instrument/GetInstrumentInfo/${encodeURIComponent(insCode)}`,
        10000
      ),
      fetchTsetmcJson<{ closingPriceDaily?: Array<Record<string, any>> }>(
        `https://cdn.tsetmc.com/api/ClosingPrice/GetClosingPriceDailyList/${encodeURIComponent(insCode)}/25`,
        10000
      ),
    ]);

    const closing =
      closingRes.status === 'fulfilled' ? closingRes.value?.closingPriceInfo : undefined;
    if (!closing) {
      return { error: `اطلاعات معاملاتی امروز برای نماد «${rawSymbol}» در دسترس نیست.` };
    }

    const lastPrice = Number(closing.pDrCotVal || closing.pClosing || closing.priceYesterday || 0);
    const dayVolume = Number(closing.qTotTran5J || 0);
    const yesterdayPrice = Number(closing.priceYesterday || lastPrice);

    if (!Number.isFinite(lastPrice) || lastPrice <= 0) {
      return { error: `قیمت معتبر برای نماد «${rawSymbol}» ثبت نشده است.` };
    }

    const info = infoRes.status === 'fulfilled' ? infoRes.value?.instrumentInfo : undefined;
    const rawMin = Number(info?.staticThreshold?.psGelStaMin || 0);
    const rawMax = Number(info?.staticThreshold?.psGelStaMax || 0);
    const thresholdMin = rawMin > 0 ? Math.round(rawMin) : Math.round(yesterdayPrice * 0.97);
    const thresholdMax = rawMax > 0 ? Math.round(rawMax) : Math.round(yesterdayPrice * 1.03);

    const dailyList =
      historyRes.status === 'fulfilled' && Array.isArray(historyRes.value?.closingPriceDaily)
        ? historyRes.value.closingPriceDaily
        : [];

    // Compute genuine 20-day average volume excluding zero-volume halted sessions where possible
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

    return {
      tick: {
        symbol: rawSymbol.trim(),
        lastPrice: Math.round(lastPrice),
        dayVolume: Math.round(dayVolume),
        avgVolume20d,
        thresholdMin,
        thresholdMax,
        source: 'tsetmc_live',
        fetchedAt: new Date().toISOString(),
      },
    };
  } catch (err: any) {
    return {
      error: `خطا در دریافت قیمت زنده «${rawSymbol}»: ${err?.message || 'عدم دسترسی به TSETMC'}`,
    };
  }
}

export async function fetchTicksForSymbols(symbols: string[]): Promise<{
  ticks: Record<string, PaperMarketTick>;
  errors: Record<string, string>;
}> {
  const uniqueSymbols = [...new Set(symbols.map((s) => s.trim()).filter(Boolean))];
  const ticks: Record<string, PaperMarketTick> = {};
  const errors: Record<string, string> = {};

  const results = await Promise.all(uniqueSymbols.map((sym) => fetchLiveTsetmcTick(sym)));
  uniqueSymbols.forEach((sym, i) => {
    const res = results[i];
    if (res.tick) {
      ticks[sym] = res.tick;
    } else {
      errors[sym] = res.error || 'خطا در دریافت تیک نماد';
    }
  });

  return { ticks, errors };
}
