import crypto from 'crypto';
import type {
  CodalCategory,
  CodalEvidenceRef,
  CodalLetterItem,
  CodalSuggestedSymbol,
  DailyReport,
  TelegramMessage,
} from '../src/types/index.ts';

export const CODAL_PARSER_VERSION = 'codal_native_v1';
const DEFAULT_CODAL_SEARCH_BASE_URL = 'https://search.codal.ir';
const DEFAULT_CODAL_TIMEOUT_MS = 6500;
const DEFAULT_CODAL_CACHE_TTL_MS = 20 * 60 * 1000;

const ALLOWED_CODAL_HOSTS = new Set([
  'codal.ir',
  'www.codal.ir',
  'search.codal.ir',
  'excel.codal.ir',
  'pdf.codal.ir',
  'files.codal.ir',
  'static.codal.ir',
]);

function getCodalTimeoutMs(): number {
  const raw = Number(process.env.CODAL_TIMEOUT_MS || DEFAULT_CODAL_TIMEOUT_MS);
  if (!Number.isFinite(raw)) return DEFAULT_CODAL_TIMEOUT_MS;
  return Math.max(2000, Math.min(20000, Math.floor(raw)));
}

function getCodalCacheTtlMs(): number {
  const raw = Number(process.env.CODAL_CACHE_TTL_MS || DEFAULT_CODAL_CACHE_TTL_MS);
  if (!Number.isFinite(raw)) return DEFAULT_CODAL_CACHE_TTL_MS;
  return Math.max(60_000, Math.min(6 * 60 * 60 * 1000, Math.floor(raw)));
}

export function isAllowedCodalHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  if (!host) return false;
  if (ALLOWED_CODAL_HOSTS.has(host)) return true;
  if (host.endsWith('.codal.ir') && /^[a-z0-9.-]+$/.test(host) && !host.includes('..')) {
    return true;
  }
  return false;
}

/**
 * Validates optional CODAL_SEARCH_BASE_URL override (for an Iran-routed HTTPS relay proxy)
 * while rejecting private IPs, credentials in URL, or non-http(s) schemes.
 */
export function resolveCodalSearchBaseUrl(): { baseUrl: string; isCustomRelay: boolean } {
  const raw = String(process.env.CODAL_SEARCH_BASE_URL || '').trim();
  if (!raw) {
    return { baseUrl: DEFAULT_CODAL_SEARCH_BASE_URL, isCustomRelay: false };
  }
  try {
    const parsed = new URL(raw);
    const isCodalOfficial = isAllowedCodalHostname(parsed.hostname);
    if (parsed.protocol !== 'https:') {
      return { baseUrl: DEFAULT_CODAL_SEARCH_BASE_URL, isCustomRelay: false };
    }
    if (parsed.username || parsed.password) {
      return { baseUrl: DEFAULT_CODAL_SEARCH_BASE_URL, isCustomRelay: false };
    }
    const lowerHost = parsed.hostname.toLowerCase();
    if (
      lowerHost === 'localhost' ||
      lowerHost === '127.0.0.1' ||
      lowerHost === '0.0.0.0' ||
      lowerHost === '::1' ||
      lowerHost.endsWith('.local') ||
      lowerHost.endsWith('.internal') ||
      /^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(lowerHost)
    ) {
      return { baseUrl: DEFAULT_CODAL_SEARCH_BASE_URL, isCustomRelay: false };
    }
    const cleanOrigin = `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`;
    return { baseUrl: cleanOrigin, isCustomRelay: !isCodalOfficial };
  } catch {
    return { baseUrl: DEFAULT_CODAL_SEARCH_BASE_URL, isCustomRelay: false };
  }
}

/**
 * Only allows safe https: links pointing to codal.ir / *.codal.ir.
 * Rejects javascript:, data:, http:, foreign hosts, and malformed strings.
 */
export function sanitizeAllowedCodalUrl(raw: string | null | undefined): string | undefined {
  const input = String(raw || '').trim();
  if (!input) return undefined;
  let candidate = input;
  if (candidate.startsWith('/')) {
    candidate = `https://www.codal.ir${candidate}`;
  } else if (candidate.startsWith('http://')) {
    candidate = `https://${candidate.slice('http://'.length)}`;
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:') return undefined;
    if (parsed.username || parsed.password) return undefined;
    if (!isAllowedCodalHostname(parsed.hostname)) return undefined;
    const finalUrl = parsed.toString();
    if (finalUrl.length < 12 || finalUrl.length > 512) return undefined;
    return finalUrl;
  } catch {
    return undefined;
  }
}

/**
 * Converts Arabic glyphs / Persian digits / extra whitespace into canonical Persian form
 * suitable for consistent symbol matching on TSE/Codal.
 */
export function normalizePersianText(raw: string): string {
  return String(raw || '')
    .replace(/\u200c/g, '‌')
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/إ|أ|آ/g, 'آ')
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizePersianSymbol(raw: string): string {
  const cleaned = normalizePersianText(raw)
    .replace(/^#+/, '')
    .replace(/[()[\]{}«»"'`،,:؛;.!?/|\\]/g, '')
    .replace(/\s+/g, '')
    .replace(/آ/g, 'ا')
    .trim();
  return cleaned.slice(0, 40);
}

/**
 * Deterministic ASCII-safe Firestore document ID for a Persian symbol
 * (complies with firestore.rules ^[a-zA-Z0-9_\-]+$).
 */
export function computeCodalSymbolDocId(rawSymbol: string): string {
  const normalized = normalizePersianSymbol(rawSymbol);
  const hash = crypto.createHash('sha256').update(normalized || 'empty').digest('hex').slice(0, 16);
  return `sym_${hash}`;
}

export function computeCodalLetterDocId(tracingNo: number): string {
  const clean = Math.max(1, Math.floor(Number(tracingNo) || 0));
  return `cdl_${clean}`;
}

/**
 * Extracts Codal letter code such as ن-۱۰, ن-۲۰, ن-۳۰, ن-۴۲, ن-۵۰..ن-۵۷ from title or explicit field.
 */
export function extractLetterCode(title: string, rawLetterCode?: string | null): string | undefined {
  const candidates = [String(rawLetterCode || ''), String(title || '')];
  for (const src of candidates) {
    const norm = normalizePersianText(src);
    const match = norm.match(/ن\s*[-–—]?\s*(\d{2})/);
    if (match) {
      const code = `ن-${match[1]}`;
      return code.slice(0, 24);
    }
  }
  return undefined;
}

export function detectDisclosureGroup(title: string): 'A' | 'B' | undefined {
  const norm = normalizePersianText(title);
  if (/گروه\s*(?:الف|a\b)/i.test(norm) || /\(الف\)/.test(norm)) {
    return 'A';
  }
  if (/گروه\s*(?:ب|b\b)/i.test(norm) || /\(ب\)/.test(norm)) {
    return 'B';
  }
  return undefined;
}

/**
 * Classifies a Codal filing into one of the 4 priority categories,
 * or returns null if outside our phase scope.
 */
export function classifyCodalLetter(title: string, letterCode?: string): CodalCategory | null {
  const normTitle = normalizePersianText(title);
  const code = letterCode || extractLetterCode(normTitle);

  if (code) {
    if (code === 'ن-20' || code === 'ن-۲0') return 'material_disclosure';
    if (code === 'ن-30') return 'monthly_activity';
    if (code === 'ن-10' || code === 'ن-11' || code === 'ن-12' || code === 'ن-13') {
      return 'financial_statement';
    }
    if (
      code === 'ن-42' ||
      code === 'ن-50' ||
      code === 'ن-51' ||
      code === 'ن-52' ||
      code === 'ن-53' ||
      code === 'ن-54' ||
      code === 'ن-55' ||
      code === 'ن-56' ||
      code === 'ن-57'
    ) {
      return 'assembly_capital';
    }
  }

  if (
    normTitle.includes('افشای اطلاعات بااهمیت') ||
    normTitle.includes('افشای اطلاعات با اهمیت')
  ) {
    return 'material_disclosure';
  }
  if (
    normTitle.includes('گزارش فعالیت ماهانه') ||
    normTitle.includes('فعالیت ماهانه') ||
    normTitle.includes('صورت وضعیت پرتفوی')
  ) {
    return 'monthly_activity';
  }
  if (
    normTitle.includes('اطلاعات و صورتهای مالی') ||
    normTitle.includes('اطلاعات و صورت های مالی') ||
    normTitle.includes('صورتهای مالی') ||
    normTitle.includes('صورت مالی') ||
    normTitle.includes('تفسیر مدیریت')
  ) {
    return 'financial_statement';
  }
  if (
    normTitle.includes('مجمع عمومی') ||
    normTitle.includes('تصمیمات مجمع') ||
    normTitle.includes('آگهی دعوت به مجمع') ||
    normTitle.includes('افزایش سرمایه') ||
    normTitle.includes('حق تقدم') ||
    normTitle.includes('سود هر سهم')
  ) {
    return 'assembly_capital';
  }

  return null;
}

export interface ParsedCodalMetrics {
  periodLabel: string | null;
  monthlyRevenue: number | null;
  cumulativeRevenue: number | null;
  revenueMomPct: number | null;
  revenueYoyPct: number | null;
  epsReported: number | null;
  epsChangePct: number | null;
}

function parseFinitePersianNumber(raw: string | undefined): number | null {
  if (!raw) return null;
  const cleaned = normalizePersianText(raw)
    .replace(/,/g, '')
    .replace(/٬/g, '')
    .replace(/٫/g, '.')
    .replace(/\u2212/g, '-')
    .replace(/^\(([\d.]+)\)$/, '-$1')
    .replace(/\s+/g, '')
    .trim();
  if (!cleaned || !/^-?\d+(?:\.\d+)?$/.test(cleaned)) return null;
  const val = Number(cleaned);
  return Number.isFinite(val) ? val : null;
}

/**
 * Extracts structured numeric metrics from plain filing text/title.
 * Strictly returns null when a figure is absent or ambiguous (never defaults to 0).
 */
export function extractStructuredMetricsFromText(
  title: string,
  plainText = ''
): ParsedCodalMetrics {
  const combined = normalizePersianText(`${title}\n${plainText}`).slice(0, 12000);

  const periodMatch = combined.match(
    /(?:دوره\s*(?:۱|1|۲|2|۳|3|۶|6|۹|9|۱۲|12)\s*ماهه\s*منتهی\s*به\s*[\d/]{8,10}|منتهی\s*به\s*[\d/]{8,10})/
  );
  const periodLabel = periodMatch ? periodMatch[0].slice(0, 80) : null;

  const monthlyRevMatch = combined.match(
    /(?:درآمد\s*(?:عملیاتی|فروش)?\s*ماه(?:انه|یانه| جاری)|جمع\s*فروش\s*ماه)[^0-9\-]{0,28}(-?[\d,]{3,20})/
  );
  const cumRevMatch = combined.match(
    /(?:جمع\s*درآمد\s*(?:تجمعی|از\s*ابتدای\s*سال)|درآمد\s*عملیاتی\s*تجمعی)[^0-9\-]{0,28}(-?[\d,]{3,20})/
  );
  const momMatch = combined.match(
    /(?:تغییر|رشد|کاهش)\s*(?:نسبت\s*به\s*ماه\s*(?:قبل|گذشته)|ماهانه)[^0-9\-]{0,22}(-?\d{1,3}(?:\.\d{1,2})?)\s*%/
  );
  const yoyMatch = combined.match(
    /(?:تغییر|رشد|کاهش)\s*(?:نسبت\s*به\s*مدت\s*مشابه|سالانه|نسبت\s*به\s*دوره\s*مشابه)[^0-9\-]{0,22}(-?\d{1,3}(?:\.\d{1,2})?)\s*%/
  );
  const epsMatch = combined.match(
    /(?:سود\s*(?:\(زیان\)\s*)?هر\s*سهم|EPS)[^0-9\-(\u2212)]{0,24}(\(?-?[\d,]{1,12}\)?)/i
  );
  const epsChangeMatch = combined.match(
    /(?:تغییر\s*سود\s*هر\s*سهم|تغییر\s*EPS)[^0-9\-]{0,20}(-?\d{1,3}(?:\.\d{1,2})?)\s*%/i
  );

  const revenueMomPct = parseFinitePersianNumber(momMatch?.[1]);
  const revenueYoyPct = parseFinitePersianNumber(yoyMatch?.[1]);
  const epsChangePct = parseFinitePersianNumber(epsChangeMatch?.[1]);

  return {
    periodLabel,
    monthlyRevenue: parseFinitePersianNumber(monthlyRevMatch?.[1]),
    cumulativeRevenue: parseFinitePersianNumber(cumRevMatch?.[1]),
    revenueMomPct: revenueMomPct !== null && Math.abs(revenueMomPct) <= 1000 ? revenueMomPct : null,
    revenueYoyPct: revenueYoyPct !== null && Math.abs(revenueYoyPct) <= 2000 ? revenueYoyPct : null,
    epsReported: parseFinitePersianNumber(epsMatch?.[1]),
    epsChangePct: epsChangePct !== null && Math.abs(epsChangePct) <= 2000 ? epsChangePct : null,
  };
}

function parseCodalJalaliToIso(rawJalali: string | undefined): string | undefined {
  const norm = normalizePersianText(rawJalali || '');
  const m = norm.match(/(\d{4})\/(\d{2})\/(\d{2})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (!m) return undefined;
  const jy = Number(m[1]);
  const jm = Number(m[2]);
  const jd = Number(m[3]);
  const hh = Number(m[4] || 12);
  const mm = Number(m[5] || 0);
  const ss = Number(m[6] || 0);
  if (jy < 1390 || jy > 1450 || jm < 1 || jm > 12 || jd < 1 || jd > 31) return undefined;

  // Approximate Jalali -> Gregorian conversion (accurate for Iranian calendar 1300-1499)
  const gyBase = jy + 621;
  const daysInJalali =
    (jm <= 6 ? (jm - 1) * 31 : 186 + (jm - 7) * 30) + (jd - 1);
  const startOfYear = Date.UTC(gyBase, 2, 21, hh, mm, ss);
  const tehranOffsetMs = 3.5 * 60 * 60 * 1000;
  const approxUtc = startOfYear + daysInJalali * 86_400_000 - tehranOffsetMs;
  const iso = new Date(approxUtc).toISOString();
  return iso.slice(0, 64);
}

export interface CodalFetchResult {
  ok: boolean;
  status: 'success' | 'unavailable' | 'error';
  symbol: string;
  letters: CodalLetterItem[];
  totalMatched: number;
  cached: boolean;
  errorMessage?: string;
  retryAfterSec?: number;
  fetchedAt: string;
  isCustomRelay: boolean;
}

/**
 * Shared parser & strict sanitizer for raw Codal search v2 `Letters` arrays.
 * Reused by both direct fetches and the free local Iran sync ingest endpoint.
 */
export function parseCodalSearchLetters(
  rawLetters: unknown[],
  fallbackSymbol: string,
  maxLetters = 20,
  fetchedAt = new Date().toISOString()
): CodalLetterItem[] {
  const symbol = normalizePersianSymbol(fallbackSymbol);
  const mapped: CodalLetterItem[] = [];
  const cap = Math.max(1, Math.min(40, Math.floor(maxLetters)));

  for (const raw of rawLetters) {
    if (mapped.length >= cap) break;
    if (!raw || typeof raw !== 'object') continue;
    const row = raw as Record<string, any>;
    const tracingNo = Math.floor(Number(row.TracingNo || 0));
    if (!Number.isFinite(tracingNo) || tracingNo < 1) continue;

    const title = normalizePersianText(String(row.Title || '')).slice(0, 500);
    if (!title) continue;

    const letterCode = extractLetterCode(title, row.LetterCode || row.UnderSupervision);
    const category = classifyCodalLetter(title, letterCode);
    if (!category) continue;

    const rowSymbol = normalizePersianSymbol(String(row.Symbol || symbol)) || symbol;
    if (!rowSymbol) continue;
    const companyName = normalizePersianText(String(row.CompanyName || '')).slice(0, 200);
    const disclosureGroup =
      category === 'material_disclosure' ? detectDisclosureGroup(title) : undefined;
    const publishedAtJalali = normalizePersianText(String(row.PublishDateTime || '')).slice(0, 64);
    const publishedAtIso = parseCodalJalaliToIso(publishedAtJalali);

    const codalUrl =
      sanitizeAllowedCodalUrl(row.Url) ||
      `https://codal.ir/Reports/Decision.aspx?LetterSerial=${tracingNo}`;
    const pdfUrl = sanitizeAllowedCodalUrl(row.PdfUrl);
    const excelUrl = sanitizeAllowedCodalUrl(row.ExcelUrl);

    const isAudited =
      Boolean(row.IsAudited) ||
      title.includes('حسابرسی شده') ||
      title.includes('حسابرسی‌شده');

    mapped.push({
      id: computeCodalLetterDocId(tracingNo),
      tracingNo,
      symbol: rowSymbol,
      ...(companyName ? { companyName } : {}),
      title,
      ...(letterCode ? { letterCode } : {}),
      category,
      ...(disclosureGroup ? { disclosureGroup } : {}),
      ...(publishedAtJalali ? { publishedAtJalali } : {}),
      ...(publishedAtIso ? { publishedAtIso } : {}),
      isAudited,
      hasPdf: Boolean(row.HasPdf || pdfUrl),
      hasExcel: Boolean(row.HasExcel || excelUrl),
      codalUrl,
      ...(pdfUrl ? { pdfUrl } : {}),
      ...(excelUrl ? { excelUrl } : {}),
      dataOrigin: 'AUTOMATIC',
      freshness: 'ACTIVE',
      fetchedAt,
      metrics: null,
    });
  }

  return mapped;
}

const symbolSearchCache = new Map<string, { expiresAt: number; result: CodalFetchResult }>();

function stripHtmlToPlainText(html: string, maxChars = 12000): string {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxChars);
}

export async function fetchCodalLettersForSymbol(
  rawSymbol: string,
  options?: { forceRefresh?: boolean; maxLetters?: number }
): Promise<CodalFetchResult> {
  const symbol = normalizePersianSymbol(rawSymbol);
  const fetchedAt = new Date().toISOString();
  const { baseUrl, isCustomRelay } = resolveCodalSearchBaseUrl();
  const maxLetters = Math.max(1, Math.min(40, options?.maxLetters ?? 20));

  if (!symbol || symbol.length < 2) {
    return {
      ok: false,
      status: 'error',
      symbol,
      letters: [],
      totalMatched: 0,
      cached: false,
      errorMessage: 'نام نماد معتبر نیست.',
      fetchedAt,
      isCustomRelay,
    };
  }

  const cacheKey = `${symbol}:${maxLetters}`;
  const cachedEntry = symbolSearchCache.get(cacheKey);
  if (!options?.forceRefresh && cachedEntry && cachedEntry.expiresAt > Date.now()) {
    return { ...cachedEntry.result, cached: true };
  }

  const params = new URLSearchParams({
    Audited: 'true',
    AuditorRef: '-1',
    Category: '-1',
    Childs: 'true',
    CompanyState: '-1',
    CompanyType: '-1',
    Consolidatable: 'true',
    IsNotAudited: 'false',
    Length: '-1',
    LetterType: '-1',
    Mains: 'true',
    NotAudited: 'true',
    NotConsolidatable: 'true',
    PageNumber: '1',
    Publisher: 'false',
    Symbol: symbol,
    TracingNo: '-1',
    search: 'true',
  });

  const url = `${baseUrl}/api/search/v2/q?&${params.toString()}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), getCodalTimeoutMs());

  try {
    const res = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'fa-IR,fa;q=0.9,en;q=0.8',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Referer: 'https://codal.ir/',
      },
    });

    const contentType = String(res.headers.get('content-type') || '').toLowerCase();
    const rawBody = await res.text();

    if (!res.ok) {
      const retryAfterHeader = Number(res.headers.get('retry-after') || 0);
      const retryAfterSec =
        res.status === 429 && Number.isFinite(retryAfterHeader) && retryAfterHeader > 0
          ? Math.floor(retryAfterHeader)
          : undefined;
      const result: CodalFetchResult = {
        ok: false,
        status:
          res.status === 403 || res.status === 429 || res.status === 451 || res.status >= 500
            ? 'unavailable'
            : 'error',
        symbol,
        letters: [],
        totalMatched: 0,
        cached: false,
        retryAfterSec,
        errorMessage:
          res.status === 429
            ? `کدال موقتاً درخواست‌ها را محدود کرده است${retryAfterSec ? ` (${retryAfterSec} ثانیه صبر کنید)` : ''}.`
            : res.status === 403 || res.status === 451
            ? 'دسترسی مستقیم سرور به کدال مسدود یا محدود شده است؛ همگام‌سازی از طریق وب‌سرویس BrsApi.ir انجام می‌شود.'
            : `پاسخ کدال ناموفق بود (کد ${res.status}).`,
        fetchedAt,
        isCustomRelay,
      };
      return result;
    }

    if (
      contentType.includes('text/html') ||
      rawBody.trimStart().startsWith('<') ||
      !rawBody.trimStart().startsWith('{')
    ) {
      return {
        ok: false,
        status: 'unavailable',
        symbol,
        letters: [],
        totalMatched: 0,
        cached: false,
        errorMessage:
          'کدال به‌جای داده ساختاریافته JSON، صفحه HTML/چالش برگرداند. دسترسی مستقیم از این سرور در دسترس نیست.',
        fetchedAt,
        isCustomRelay,
      };
    }

    let payload: any;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return {
        ok: false,
        status: 'error',
        symbol,
        letters: [],
        totalMatched: 0,
        cached: false,
        errorMessage: 'قالب JSON دریافتی از کدال قابل پردازش نبود.',
        fetchedAt,
        isCustomRelay,
      };
    }

    const rawLetters: unknown[] = Array.isArray(payload?.Letters) ? payload.Letters : [];
    const mapped = parseCodalSearchLetters(rawLetters, symbol, maxLetters, fetchedAt);

    const result: CodalFetchResult = {
      ok: true,
      status: 'success',
      symbol,
      letters: mapped,
      totalMatched: Number(payload?.Total || mapped.length),
      cached: false,
      fetchedAt,
      isCustomRelay,
    };

    symbolSearchCache.set(cacheKey, {
      expiresAt: Date.now() + getCodalCacheTtlMs(),
      result,
    });
    return result;
  } catch (err: any) {
    const isAbort = err?.name === 'AbortError' || String(err?.message || '').includes('aborted');
    return {
      ok: false,
      status: 'unavailable',
      symbol,
      letters: [],
      totalMatched: 0,
      cached: false,
      errorMessage: isAbort
        ? 'مهلت اتصال به کدال به پایان رسید (کدال از این سرور قابل دسترسی نیست یا کند است).'
        : 'اتصال شبکه به کدال برقرار نشد (ممکن است محدودیت جغرافیایی یا فایروال فعال باشد).',
      fetchedAt,
      isCustomRelay,
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchCodalLetterPlainDetails(codalUrl: string): Promise<{
  ok: boolean;
  plainText: string;
  errorMessage?: string;
}> {
  const safeUrl = sanitizeAllowedCodalUrl(codalUrl);
  if (!safeUrl) {
    return { ok: false, plainText: '', errorMessage: 'آدرس اطلاعیه در دامنه مجاز کدال نیست.' };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), getCodalTimeoutMs());

  try {
    const res = await fetch(safeUrl, {
      method: 'GET',
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        Accept: 'text/html,application/xhtml+xml,text/plain',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Referer: 'https://codal.ir/',
      },
    });

    // Verify final redirected URL is still on an allowed Codal domain
    const finalSafeUrl = sanitizeAllowedCodalUrl(res.url || safeUrl);
    if (!finalSafeUrl) {
      return {
        ok: false,
        plainText: '',
        errorMessage: 'مسیر هدایت‌شده اطلاعیه خارج از دامنه رسمی کدال بود و مسدود شد.',
      };
    }

    if (!res.ok) {
      return {
        ok: false,
        plainText: '',
        errorMessage: `دریافت جزئیات اطلاعیه ناموفق بود (کد ${res.status}).`,
      };
    }

    const html = await res.text();
    const plainText = stripHtmlToPlainText(html, 10000);
    if (plainText.length < 25) {
      return {
        ok: false,
        plainText: '',
        errorMessage: 'متن قابل استخراجی در صفحه اطلاعیه یافت نشد.',
      };
    }
    return { ok: true, plainText };
  } catch {
    return {
      ok: false,
      plainText: '',
      errorMessage: 'اتصال به صفحه جزئیات کدال از این سرور در دسترس نیست.',
    };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Discovers high-frequency Persian stock symbols from user's tracked reports,
 * Telegram messages, and paper trading portfolio positions — avoiding full-market crawl.
 */
export function discoverFrequentSymbolsFromUserData(params: {
  reports: DailyReport[];
  messages: TelegramMessage[];
  paperSymbols: string[];
  watchedSymbols: string[];
}): CodalSuggestedSymbol[] {
  const watchedSet = new Set(params.watchedSymbols.map((s) => normalizePersianSymbol(s)));
  const counts = new Map<string, { count: number; source: 'auto_channel' | 'paper_portfolio'; reason: string }>();

  const bump = (raw: string, weight: number, source: 'auto_channel' | 'paper_portfolio', reason: string) => {
    const sym = normalizePersianSymbol(raw);
    if (!sym || sym.length < 2 || sym.length > 20) return;
    // Skip obvious macro/FX terms that are not Codal equity symbols
    if (/^(دلار|طلا|سکه|یورو|تتر|بورس|شاخص|نفت|درهم|اونس|usd|eur|gold|coin|btc|eth)$/i.test(sym)) {
      return;
    }
    if (/^[a-zA-Z0-9]+$/.test(sym)) return;
    const prev = counts.get(sym);
    if (prev) {
      prev.count += weight;
      if (source === 'paper_portfolio') {
        prev.source = 'paper_portfolio';
        prev.reason = reason;
      }
    } else {
      counts.set(sym, { count: weight, source, reason });
    }
  };

  for (const sym of params.paperSymbols) {
    bump(sym, 5, 'paper_portfolio', 'موجود در سبد آزمایشی');
  }

  for (const r of params.reports.slice(0, 6)) {
    for (const ht of r.hotTickers || []) {
      bump(ht.ticker, Math.max(1, ht.mentionsCount || 1), 'auto_channel', 'نماد پرتکرار در گزارش تحلیلی');
    }
  }

  for (const m of params.messages.slice(0, 120)) {
    for (const tk of m.analysis?.tickers || []) {
      bump(tk, 1, 'auto_channel', 'تکرار در تحلیل پیام‌های تلگرام');
    }
  }

  return Array.from(counts.entries())
    .map(([symbol, info]) => ({
      symbol,
      source: info.source,
      mentionsCount: info.count,
      reason: info.reason,
      alreadyWatched: watchedSet.has(symbol),
    }))
    .sort((a, b) => b.mentionsCount - a.mentionsCount)
    .slice(0, 18);
}

/**
 * Verifies a list of ticker names against cached Codal letters (strictly factual, no invented filings).
 */
export function verifyTickersAgainstCachedLetters(params: {
  tickers: string[];
  letters: CodalLetterItem[];
  codalReachable: boolean | null;
  maxAgeDays?: number;
}): Map<string, CodalEvidenceRef> {
  const checkedAt = new Date().toISOString();
  const maxAgeMs = (params.maxAgeDays ?? 45) * 86_400_000;
  const nowMs = Date.now();
  const result = new Map<string, CodalEvidenceRef>();

  const bySymbol = new Map<string, CodalLetterItem[]>();
  for (const l of params.letters) {
    const key = normalizePersianSymbol(l.symbol);
    if (!key) continue;
    const arr = bySymbol.get(key) || [];
    arr.push(l);
    bySymbol.set(key, arr);
  }

  for (const rawTicker of params.tickers) {
    const key = normalizePersianSymbol(rawTicker);
    if (!key) continue;
    const matched = (bySymbol.get(key) || []).sort((a, b) => {
      const ta = a.publishedAtIso ? Date.parse(a.publishedAtIso) : Date.parse(a.fetchedAt);
      const tb = b.publishedAtIso ? Date.parse(b.publishedAtIso) : Date.parse(b.fetchedAt);
      return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
    });

    const latest = matched[0];
    if (latest) {
      const refMs = latest.publishedAtIso ? Date.parse(latest.publishedAtIso) : Date.parse(latest.fetchedAt);
      const isRecent = Number.isFinite(refMs) ? nowMs - refMs <= maxAgeMs : true;
      if (isRecent) {
        result.set(rawTicker, {
          status: 'VERIFIED_FILING',
          tracingNo: latest.tracingNo,
          title: latest.title.slice(0, 200),
          category: latest.category,
          ...(latest.disclosureGroup ? { disclosureGroup: latest.disclosureGroup } : {}),
          ...(latest.publishedAtJalali ? { publishedAtJalali: latest.publishedAtJalali } : {}),
          codalUrl: sanitizeAllowedCodalUrl(latest.codalUrl),
          checkedAt,
          note: `اطلاعیه رسمی در کدال (کد رهگیری ${latest.tracingNo}) ثبت شده است.`,
        });
        continue;
      }
    }

    if (params.codalReachable === false && matched.length === 0) {
      result.set(rawTicker, {
        status: 'UNAVAILABLE',
        checkedAt,
        note: 'دسترسی مستقیم سرور به کدال برقرار نبود؛ امکان راستی‌آزمایی زنده نیست.',
      });
    } else {
      result.set(rawTicker, {
        status: 'NO_RECENT_FILING',
        checkedAt,
        note: 'اطلاعیه مرتبطی برای این نماد در ۴۵ روز اخیر در کش کدال یافت نشد.',
      });
    }
  }

  return result;
}
