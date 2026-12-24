import crypto from 'crypto';
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import * as schema from '../src/db/schema.ts';
import type {
  BrsApiEodConfig,
  BrsApiEodOverviewResponse,
  BrsApiEodRankedSymbol,
  BrsApiEodRejectedCandidate,
  BrsApiEodRunItemView,
  BrsApiEodRunView,
  BrsApiEodScoreBreakdown,
  BrsApiEodServiceSummary,
  BrsApiEodSessionOverride,
} from '../src/types/index.ts';
import {
  fetchBrsApiAllSymbols,
  fetchBrsApiCandlestick,
  fetchBrsApiIndices,
  fetchBrsApiSymbolDetail,
  fetchBrsApiSymbolHistory,
  getBrsApiStatusSnapshot,
  isBrsApiConfigured,
  isBrsApiSymbolServiceFresh,
  syncCodalAnnouncementsFromBrsApi,
  type BrsApiFetchFn,
} from './brsApiService.ts';
import { normalizePersianSymbol, normalizePersianText } from './codalService.ts';

export const EOD_TARGET_SERVICES = [
  'TSETMC_Symbol',
  'TSETMC_History',
  'TSETMC_Candlestick',
] as const;

export type EodTargetServiceId = (typeof EOD_TARGET_SERVICES)[number];

const DEFAULT_EOD_RUN_HOUR = 13;
const DEFAULT_EOD_RUN_MINUTE = 45;
const DEFAULT_LEASE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

const TEHRAN_TZ = 'Asia/Tehran';

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export interface TehranScheduleEvaluation {
  tehranNowLabel: string;
  tehranDateKey: string;
  tehranHour: number;
  tehranMinute: number;
  weekday: number; // 0=Sun .. 6=Sat
  isTradingDay: boolean;
  holidayReason: string | null;
  effectiveRunHour: number;
  effectiveRunMinute: number;
  isDueNow: boolean;
  nextRunLabel: string;
}

function getTehranParts(now: Date): {
  dateKey: string;
  hour: number;
  minute: number;
  weekday: number;
  label: string;
} {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: TEHRAN_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hour12: false,
  });
  const parts = formatter.formatToParts(now);
  const pick = (type: string) => parts.find((p) => p.type === type)?.value || '';
  const year = pick('year');
  const month = pick('month');
  const day = pick('day');
  const rawHour = Number(pick('hour'));
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(pick('minute'));
  const wdStr = pick('weekday');
  const weekday = WEEKDAY_MAP[wdStr] ?? 0;
  const dateKey = `${year}-${month}-${day}`;
  const hh = String(hour).padStart(2, '0');
  const mm = String(minute).padStart(2, '0');
  return {
    dateKey,
    hour,
    minute,
    weekday,
    label: `${dateKey} ${hh}:${mm} IRST`,
  };
}

function formatRunTime(hour: number, minute: number): string {
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function safeParseHolidays(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const unique = new Set<string>();
    for (const item of parsed) {
      const s = String(item || '').trim();
      if (DATE_KEY_RE.test(s)) unique.add(s);
    }
    return Array.from(unique).sort();
  } catch {
    return [];
  }
}

function safeParseSessionOverrides(
  raw: string | null | undefined
): Record<string, BrsApiEodSessionOverride> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, BrsApiEodSessionOverride> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (!DATE_KEY_RE.test(k) || !v || typeof v !== 'object') continue;
      const obj = v as Record<string, unknown>;
      const entry: BrsApiEodSessionOverride = {};
      if (typeof obj.closed === 'boolean') entry.closed = obj.closed;
      if (typeof obj.runHour === 'number' && Number.isInteger(obj.runHour) && obj.runHour >= 0 && obj.runHour <= 23) {
        entry.runHour = obj.runHour;
      }
      if (typeof obj.runMinute === 'number' && Number.isInteger(obj.runMinute) && obj.runMinute >= 0 && obj.runMinute <= 59) {
        entry.runMinute = obj.runMinute;
      }
      if (typeof obj.note === 'string' && obj.note.trim()) {
        entry.note = obj.note.trim().slice(0, 160);
      }
      out[k] = entry;
    }
    return out;
  } catch {
    return {};
  }
}

export async function getOrCreateEodConfig(): Promise<BrsApiEodConfig> {
  const existing = await db
    .select()
    .from(schema.brsapiEodConfig)
    .where(eq(schema.brsapiEodConfig.id, 'default'))
    .limit(1);

  if (existing[0]) {
    const row = existing[0];
    return {
      enabled: Boolean(row.enabled),
      runHour: row.runHour,
      runMinute: row.runMinute,
      holidays: safeParseHolidays(row.holidaysJson),
      sessionOverrides: safeParseSessionOverrides(row.sessionOverridesJson),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  const inserted = await db
    .insert(schema.brsapiEodConfig)
    .values({
      id: 'default',
      enabled: true,
      runHour: DEFAULT_EOD_RUN_HOUR,
      runMinute: DEFAULT_EOD_RUN_MINUTE,
      holidaysJson: '[]',
      sessionOverridesJson: '{}',
    })
    .onConflictDoNothing()
    .returning();

  const row = inserted[0];
  if (row) {
    return {
      enabled: Boolean(row.enabled),
      runHour: row.runHour,
      runMinute: row.runMinute,
      holidays: [],
      sessionOverrides: {},
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  // Concurrent insert race fallback
  const reread = await db
    .select()
    .from(schema.brsapiEodConfig)
    .where(eq(schema.brsapiEodConfig.id, 'default'))
    .limit(1);
  const r = reread[0];
  return {
    enabled: Boolean(r?.enabled ?? true),
    runHour: r?.runHour ?? DEFAULT_EOD_RUN_HOUR,
    runMinute: r?.runMinute ?? DEFAULT_EOD_RUN_MINUTE,
    holidays: safeParseHolidays(r?.holidaysJson),
    sessionOverrides: safeParseSessionOverrides(r?.sessionOverridesJson),
    updatedAt: r?.updatedAt?.toISOString() || new Date().toISOString(),
  };
}

export async function updateEodConfig(patch: {
  enabled?: boolean;
  runHour?: number;
  runMinute?: number;
  holidays?: string[];
  sessionOverrides?: Record<string, BrsApiEodSessionOverride>;
}): Promise<BrsApiEodConfig> {
  const current = await getOrCreateEodConfig();

  const enabled = typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled;
  const runHour =
    typeof patch.runHour === 'number' && Number.isInteger(patch.runHour)
      ? Math.max(0, Math.min(23, patch.runHour))
      : current.runHour;
  const runMinute =
    typeof patch.runMinute === 'number' && Number.isInteger(patch.runMinute)
      ? Math.max(0, Math.min(59, patch.runMinute))
      : current.runMinute;

  let holidays = current.holidays;
  if (Array.isArray(patch.holidays)) {
    holidays = safeParseHolidays(JSON.stringify(patch.holidays));
  }

  let sessionOverrides = current.sessionOverrides;
  if (patch.sessionOverrides && typeof patch.sessionOverrides === 'object') {
    sessionOverrides = safeParseSessionOverrides(JSON.stringify(patch.sessionOverrides));
  }

  const updated = await db
    .update(schema.brsapiEodConfig)
    .set({
      enabled,
      runHour,
      runMinute,
      holidaysJson: JSON.stringify(holidays),
      sessionOverridesJson: JSON.stringify(sessionOverrides),
      updatedAt: new Date(),
    })
    .where(eq(schema.brsapiEodConfig.id, 'default'))
    .returning();

  const row = updated[0];
  return {
    enabled: Boolean(row?.enabled ?? enabled),
    runHour: row?.runHour ?? runHour,
    runMinute: row?.runMinute ?? runMinute,
    holidays,
    sessionOverrides,
    updatedAt: row?.updatedAt?.toISOString() || new Date().toISOString(),
  };
}

function checkDayStatus(
  dateKey: string,
  weekday: number,
  config: BrsApiEodConfig
): {
  isTradingDay: boolean;
  holidayReason: string | null;
  effectiveRunHour: number;
  effectiveRunMinute: number;
} {
  const override = config.sessionOverrides[dateKey];
  if (override?.closed === true) {
    return {
      isTradingDay: false,
      holidayReason: override.note || 'تعطیلی ثبت‌شده در تنظیمات جلسه معاملاتی',
      effectiveRunHour: override.runHour ?? config.runHour,
      effectiveRunMinute: override.runMinute ?? config.runMinute,
    };
  }

  const isWeekend = weekday === 4 || weekday === 5; // Thu / Fri in Iran
  if (override?.closed !== false && isWeekend) {
    return {
      isTradingDay: false,
      holidayReason: weekday === 4 ? 'پنج‌شنبه (تعطیل پایان هفته بازار)' : 'جمعه (تعطیل پایان هفته بازار)',
      effectiveRunHour: config.runHour,
      effectiveRunMinute: config.runMinute,
    };
  }

  if (override?.closed !== false && config.holidays.includes(dateKey)) {
    return {
      isTradingDay: false,
      holidayReason: override?.note || 'تعطیل رسمی بازار',
      effectiveRunHour: config.runHour,
      effectiveRunMinute: config.runMinute,
    };
  }

  return {
    isTradingDay: true,
    holidayReason: null,
    effectiveRunHour: override?.runHour ?? config.runHour,
    effectiveRunMinute: override?.runMinute ?? config.runMinute,
  };
}

export function evaluateTehranTradingSchedule(
  now: Date,
  config: BrsApiEodConfig
): TehranScheduleEvaluation {
  const tehran = getTehranParts(now);
  const todayStatus = checkDayStatus(tehran.dateKey, tehran.weekday, config);
  const nowMinutes = tehran.hour * 60 + tehran.minute;
  const targetMinutes = todayStatus.effectiveRunHour * 60 + todayStatus.effectiveRunMinute;
  const isDueNow = Boolean(config.enabled && todayStatus.isTradingDay && nowMinutes >= targetMinutes);

  let nextRunLabel = 'غیرفعال';
  if (config.enabled) {
    if (todayStatus.isTradingDay && nowMinutes < targetMinutes) {
      nextRunLabel = `${tehran.dateKey} ساعت ${formatRunTime(
        todayStatus.effectiveRunHour,
        todayStatus.effectiveRunMinute
      )} IRST`;
    } else {
      // Find next valid trading day within 21 days
      for (let offset = 1; offset <= 21; offset++) {
        const probe = new Date(now.getTime() + offset * 24 * 60 * 60 * 1000);
        const probeParts = getTehranParts(probe);
        const probeStatus = checkDayStatus(probeParts.dateKey, probeParts.weekday, config);
        if (probeStatus.isTradingDay) {
          nextRunLabel = `${probeParts.dateKey} ساعت ${formatRunTime(
            probeStatus.effectiveRunHour,
            probeStatus.effectiveRunMinute
          )} IRST`;
          break;
        }
      }
    }
  }

  return {
    tehranNowLabel: tehran.label,
    tehranDateKey: tehran.dateKey,
    tehranHour: tehran.hour,
    tehranMinute: tehran.minute,
    weekday: tehran.weekday,
    isTradingDay: todayStatus.isTradingDay,
    holidayReason: todayStatus.holidayReason,
    effectiveRunHour: todayStatus.effectiveRunHour,
    effectiveRunMinute: todayStatus.effectiveRunMinute,
    isDueNow,
    nextRunLabel,
  };
}

function normalizeCandidateText(raw: string): string {
  const norm = normalizePersianSymbol(raw || '')
    .replace(/[\u200c\u200d\u200e\u200f\s\-_./()\[\]{}:؛،,«»"'`#]+/g, '')
    .replace(/[0-9۰-۹٠-٩]+/g, '')
    .trim();
  return norm;
}

function computeNewsFingerprint(text: string): string {
  const clean = normalizePersianText(text || '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/@\w+/g, '')
    .replace(/[^\u0600-\u06FFa-zA-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
  if (clean.length < 18) return '';
  return crypto.createHash('sha1').update(clean).digest('hex').slice(0, 16);
}

interface RawCandidateAccumulator {
  rawInput: string;
  normalized: string;
  portfolio: number;
  codalWatchlist: number;
  reports: number;
  sectorLeader: number;
  newsEvents: Map<string, Set<string>>; // fingerprint -> independent source keys
  reasons: Set<string>;
  nonNewsSources: Set<string>;
}

function extractTickersFromJsonObject(raw: unknown): string[] {
  if (!raw || typeof raw !== 'object') return [];
  const out: string[] = [];
  const obj = raw as Record<string, unknown>;
  const listFields = ['hotTickers', 'tickers', 'symbols', 'mentionedSymbols', 'relatedSymbols'];
  for (const field of listFields) {
    const val = obj[field];
    if (Array.isArray(val)) {
      for (const item of val) {
        if (typeof item === 'string' && item.trim()) {
          out.push(item.trim());
        } else if (item && typeof item === 'object') {
          const sym = (item as Record<string, unknown>).symbol || (item as Record<string, unknown>).ticker;
          if (typeof sym === 'string' && sym.trim()) out.push(sym.trim());
        }
      }
    }
  }
  return out;
}

function extractLeadingSectorNames(raw: unknown): string[] {
  if (!raw || typeof raw !== 'object') return [];
  const obj = raw as Record<string, unknown>;
  const out: string[] = [];
  const li = obj.leadingIndustry;
  if (li && typeof li === 'object') {
    const name = (li as Record<string, unknown>).name;
    if (typeof name === 'string' && name.trim().length >= 3) out.push(name.trim());
  }
  const fi = obj.focusedIndustry;
  if (typeof fi === 'string' && fi.trim().length >= 3) out.push(fi.trim());
  return out;
}

function isValidTickerTokenLength(norm: string): boolean {
  return norm.length >= 2 && norm.length <= 16;
}

export async function buildSmartEodSymbolQueue(maxSymbols = 17): Promise<{
  queue: BrsApiEodRankedSymbol[];
  rejected: BrsApiEodRejectedCandidate[];
  allSymbolsCachedCount: number;
}> {
  const safeMax = Math.max(1, Math.min(50, Math.floor(maxSymbols)));
  const cutoff72h = new Date(Date.now() - 72 * 60 * 60 * 1000).toISOString();

  const [
    positions,
    pendingOrders,
    codalWatch,
    reports,
    messages,
    ytVideos,
    webArticles,
    allSymbolsRows,
  ] = await Promise.all([
    db
      .select({ symbol: schema.paperPositions.symbol, quantity: schema.paperPositions.quantity })
      .from(schema.paperPositions)
      .where(gt(schema.paperPositions.quantity, 0)),
    db
      .select({ symbol: schema.paperOrders.symbol })
      .from(schema.paperOrders)
      .where(eq(schema.paperOrders.status, 'PENDING')),
    db
      .select({ symbol: schema.pgCodalWatchlist.symbol })
      .from(schema.pgCodalWatchlist)
      .where(eq(schema.pgCodalWatchlist.enabled, true)),
    db
      .select({
        id: schema.pgReports.id,
        generatedAt: schema.pgReports.generatedAt,
        payloadJson: schema.pgReports.payloadJson,
      })
      .from(schema.pgReports)
      .orderBy(desc(schema.pgReports.generatedAt))
      .limit(10),
    db
      .select({
        sourceId: schema.pgMessages.sourceId,
        channelUsername: schema.pgMessages.channelUsername,
        text: schema.pgMessages.text,
        publishedAt: schema.pgMessages.publishedAt,
        contentHash: schema.pgMessages.contentHash,
        analysisIndustryFocus: schema.pgMessages.analysisIndustryFocus,
        analysisDetailsJson: schema.pgMessages.analysisDetailsJson,
      })
      .from(schema.pgMessages)
      .orderBy(desc(schema.pgMessages.publishedAt))
      .limit(250),
    db
      .select({
        channelHandle: schema.pgYtVideos.channelHandle,
        title: schema.pgYtVideos.title,
        publishedAt: schema.pgYtVideos.publishedAt,
        analysisJson: schema.pgYtVideos.analysisJson,
      })
      .from(schema.pgYtVideos)
      .orderBy(desc(schema.pgYtVideos.publishedAt))
      .limit(80),
    db
      .select({
        sourceDomain: schema.pgWebArticles.sourceDomain,
        title: schema.pgWebArticles.title,
        excerpt: schema.pgWebArticles.excerpt,
        publishedAt: schema.pgWebArticles.publishedAt,
        contentHash: schema.pgWebArticles.contentHash,
        analysisJson: schema.pgWebArticles.analysisJson,
      })
      .from(schema.pgWebArticles)
      .orderBy(desc(schema.pgWebArticles.publishedAt))
      .limit(120),
    db
      .select({
        symbol: schema.brsapiAllSymbolsCache.symbol,
        rawSymbol: schema.brsapiAllSymbolsCache.rawSymbol,
        symbolName: schema.brsapiAllSymbolsCache.symbolName,
        insCode: schema.brsapiAllSymbolsCache.insCode,
        isin: schema.brsapiAllSymbolsCache.isin,
        sectorName: schema.brsapiAllSymbolsCache.sectorName,
        dayValue: schema.brsapiAllSymbolsCache.dayValue,
      })
      .from(schema.brsapiAllSymbolsCache),
  ]);

  const candidates = new Map<string, RawCandidateAccumulator>();
  const sectorInterest = new Map<string, number>();

  const ensureCandidate = (rawInput: string): RawCandidateAccumulator | null => {
    const cleanRaw = String(rawInput || '').trim();
    const norm = normalizeCandidateText(cleanRaw);
    if (!isValidTickerTokenLength(norm)) return null;
    let acc = candidates.get(norm);
    if (!acc) {
      acc = {
        rawInput: cleanRaw,
        normalized: norm,
        portfolio: 0,
        codalWatchlist: 0,
        reports: 0,
        sectorLeader: 0,
        newsEvents: new Map(),
        reasons: new Set(),
        nonNewsSources: new Set(),
      };
      candidates.set(norm, acc);
    }
    return acc;
  };

  // 1) Paper portfolio positions (+100) and pending orders (+90)
  for (const pos of positions) {
    const acc = ensureCandidate(pos.symbol);
    if (!acc) continue;
    acc.portfolio = Math.max(acc.portfolio, 100);
    acc.nonNewsSources.add('paper_position');
    acc.reasons.add('موقعیت باز در سبد آزمایشی');
  }
  for (const ord of pendingOrders) {
    const acc = ensureCandidate(ord.symbol);
    if (!acc) continue;
    acc.portfolio = Math.max(acc.portfolio, 90);
    acc.nonNewsSources.add('paper_order');
    acc.reasons.add('سفارش در انتظار در سبد آزمایشی');
  }

  // 2) Codal watchlist (+60)
  for (const cw of codalWatch) {
    const acc = ensureCandidate(cw.symbol);
    if (!acc) continue;
    acc.codalWatchlist = Math.max(acc.codalWatchlist, 60);
    acc.nonNewsSources.add('codal_watchlist');
    acc.reasons.add('واچ‌لیست کدال');
  }

  // 3) Reports hotTickers & leading industries
  for (const rep of reports) {
    try {
      const payload = JSON.parse(rep.payloadJson);
      for (const ticker of extractTickersFromJsonObject(payload)) {
        const acc = ensureCandidate(ticker);
        if (!acc) continue;
        acc.reports = Math.min(45, acc.reports + 15);
        acc.nonNewsSources.add(`report:${rep.id}`);
        acc.reasons.add('نماد داغ در گزارش تحلیلی');
      }
      for (const sec of extractLeadingSectorNames(payload)) {
        const normSec = normalizePersianText(sec).trim();
        if (normSec.length >= 3) {
          sectorInterest.set(normSec, (sectorInterest.get(normSec) || 0) + 1);
        }
      }
    } catch {}
  }

  // 4) News deduplicated by content fingerprint + independent source
  const recordNewsHit = (
    rawTicker: string,
    fingerprint: string,
    sourceKey: string,
    label: string
  ) => {
    const acc = ensureCandidate(rawTicker);
    if (!acc) return;
    const fp = fingerprint || `src:${sourceKey}:${acc.normalized}`;
    let srcSet = acc.newsEvents.get(fp);
    if (!srcSet) {
      srcSet = new Set();
      acc.newsEvents.set(fp, srcSet);
    }
    srcSet.add(sourceKey);
    acc.reasons.add(label);
  };

  for (const msg of messages) {
    if (msg.publishedAt && msg.publishedAt < cutoff72h) continue;
    const fp = msg.contentHash || computeNewsFingerprint(msg.text);
    const sourceKey = `tg:${(msg.channelUsername || msg.sourceId || 'unknown').toLowerCase()}`;
    if (msg.analysisIndustryFocus) {
      const normSec = normalizePersianText(msg.analysisIndustryFocus).trim();
      if (normSec.length >= 3) sectorInterest.set(normSec, (sectorInterest.get(normSec) || 0) + 1);
    }
    if (msg.analysisDetailsJson) {
      try {
        const details = JSON.parse(msg.analysisDetailsJson);
        for (const t of extractTickersFromJsonObject(details)) {
          recordNewsHit(t, fp, sourceKey, 'ذکر در اخبار تلگرام (۷۲ ساعت اخیر)');
        }
        for (const sec of extractLeadingSectorNames(details)) {
          const normSec = normalizePersianText(sec).trim();
          if (normSec.length >= 3) sectorInterest.set(normSec, (sectorInterest.get(normSec) || 0) + 1);
        }
      } catch {}
    }
  }

  for (const vid of ytVideos) {
    if (vid.publishedAt && vid.publishedAt < cutoff72h) continue;
    if (!vid.analysisJson) continue;
    const fp = computeNewsFingerprint(vid.title);
    const sourceKey = `yt:${(vid.channelHandle || 'unknown').toLowerCase()}`;
    try {
      const analysis = JSON.parse(vid.analysisJson);
      for (const t of extractTickersFromJsonObject(analysis)) {
        recordNewsHit(t, fp, sourceKey, 'ذکر در تحلیل یوتیوب');
      }
      for (const sec of extractLeadingSectorNames(analysis)) {
        const normSec = normalizePersianText(sec).trim();
        if (normSec.length >= 3) sectorInterest.set(normSec, (sectorInterest.get(normSec) || 0) + 1);
      }
    } catch {}
  }

  for (const art of webArticles) {
    if (art.publishedAt && art.publishedAt < cutoff72h) continue;
    if (!art.analysisJson) continue;
    const fp = art.contentHash || computeNewsFingerprint(`${art.title} ${art.excerpt}`);
    const sourceKey = `web:${(art.sourceDomain || 'unknown').toLowerCase()}`;
    try {
      const analysis = JSON.parse(art.analysisJson);
      for (const t of extractTickersFromJsonObject(analysis)) {
        recordNewsHit(t, fp, sourceKey, 'ذکر در اخبار وب');
      }
      for (const sec of extractLeadingSectorNames(analysis)) {
        const normSec = normalizePersianText(sec).trim();
        if (normSec.length >= 3) sectorInterest.set(normSec, (sectorInterest.get(normSec) || 0) + 1);
      }
    } catch {}
  }

  // 5) Sector leader expansion from cached AllSymbols (top 2 by dayValue per leading sector)
  if (allSymbolsRows.length > 0 && sectorInterest.size > 0) {
    const topSectors = Array.from(sectorInterest.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3);
    for (const [secNorm] of topSectors) {
      const matching = allSymbolsRows
        .filter((row) => {
          const rSec = normalizePersianText(row.sectorName || '').trim();
          return rSec && (rSec.includes(secNorm) || secNorm.includes(rSec));
        })
        .sort((a, b) => (Number(b.dayValue) || 0) - (Number(a.dayValue) || 0))
        .slice(0, 2);
      for (const leader of matching) {
        const acc = ensureCandidate(leader.rawSymbol || leader.symbol);
        if (!acc) continue;
        acc.sectorLeader = Math.max(acc.sectorLeader, 25);
        acc.nonNewsSources.add(`sector:${secNorm}`);
        acc.reasons.add(`لیدر نقدشونده صنعت (${leader.sectorName || secNorm})`);
      }
    }
  }

  // Build strict lookup maps from AllSymbols cache
  type AllSymbolRow = (typeof allSymbolsRows)[number];
  const byNormalizedSymbol = new Map<string, AllSymbolRow[]>();
  const allSymbolsCachedCount = allSymbolsRows.length;
  for (const row of allSymbolsRows) {
    const key = normalizeCandidateText(row.symbol || row.rawSymbol);
    if (!key) continue;
    const list = byNormalizedSymbol.get(key) || [];
    list.push(row);
    byNormalizedSymbol.set(key, list);
  }

  const ranked: BrsApiEodRankedSymbol[] = [];
  const rejected: BrsApiEodRejectedCandidate[] = [];

  for (const acc of candidates.values()) {
    // Anti-duplication news score:
    // Each unique content fingerprint counts ONCE (max 3 unique events × 10 = 30 pts)
    // Multi-source corroboration of distinct sources adds up to +10 pts total
    const uniqueEventCount = acc.newsEvents.size;
    const distinctNewsSources = new Set<string>();
    for (const srcSet of acc.newsEvents.values()) {
      for (const s of srcSet) distinctNewsSources.add(s);
    }
    const newsScore = Math.min(30, uniqueEventCount * 10) + Math.min(10, Math.max(0, distinctNewsSources.size - 1) * 5);

    const breakdown: BrsApiEodScoreBreakdown = {
      portfolio: acc.portfolio,
      codalWatchlist: acc.codalWatchlist,
      reports: acc.reports,
      uniqueNewsEvents: newsScore,
      sectorLeader: acc.sectorLeader,
    };

    const totalScore =
      breakdown.portfolio +
      breakdown.codalWatchlist +
      breakdown.reports +
      breakdown.uniqueNewsEvents +
      breakdown.sectorLeader;

    const independentSourcesCount = acc.nonNewsSources.size + distinctNewsSources.size;

    let canonicalSymbol = acc.normalized;
    let rawSymbol = acc.rawInput;
    let symbolName: string | null = null;
    let sectorName: string | null = null;
    let insCode: string | null = null;
    let isin: string | null = null;

    if (allSymbolsCachedCount > 0) {
      const matches = byNormalizedSymbol.get(acc.normalized) || [];
      if (matches.length === 0) {
        rejected.push({
          rawInput: acc.rawInput,
          normalized: acc.normalized,
          reason: 'در کش AllSymbols یافت نشد (نام نامعتبر یا منقضی)',
        });
        continue;
      }
      if (matches.length > 1) {
        // Disambiguate only if unique insCode collapses duplicates; otherwise reject ambiguity
        const uniqueIns = new Set(matches.map((m) => m.insCode).filter(Boolean));
        if (uniqueIns.size > 1) {
          rejected.push({
            rawInput: acc.rawInput,
            normalized: acc.normalized,
            reason: `ابهام نام نماد (${uniqueIns.size} شناسه insCode متفاوت در بازار)`,
          });
          continue;
        }
      }
      const matched = matches[0];
      canonicalSymbol = matched.symbol;
      rawSymbol = matched.rawSymbol;
      symbolName = matched.symbolName ?? null;
      sectorName = matched.sectorName ?? null;
      insCode = matched.insCode ?? null;
      isin = matched.isin ?? null;
    }

    ranked.push({
      symbol: canonicalSymbol,
      rawSymbol,
      symbolName,
      sectorName,
      insCode,
      isin,
      totalScore,
      independentSourcesCount,
      reasons: Array.from(acc.reasons).slice(0, 5),
      breakdown,
      cacheFresh: {
        TSETMC_Symbol: false,
        TSETMC_History: false,
        TSETMC_Candlestick: false,
      },
    });
  }

  ranked.sort((a, b) => {
    if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
    if (b.independentSourcesCount !== a.independentSourcesCount) {
      return b.independentSourcesCount - a.independentSourcesCount;
    }
    return a.symbol.localeCompare(b.symbol, 'fa');
  });

  const topQueue = ranked.slice(0, safeMax);

  // Check independent cache freshness for each (symbol, service)
  await Promise.all(
    topQueue.map(async (item) => {
      const [symFresh, histFresh, candleFresh] = await Promise.all([
        isBrsApiSymbolServiceFresh(item.symbol, 'TSETMC_Symbol'),
        isBrsApiSymbolServiceFresh(item.symbol, 'TSETMC_History'),
        isBrsApiSymbolServiceFresh(item.symbol, 'TSETMC_Candlestick', 3),
      ]);
      item.cacheFresh = {
        TSETMC_Symbol: symFresh,
        TSETMC_History: histFresh,
        TSETMC_Candlestick: candleFresh,
      };
    })
  );

  return {
    queue: topQueue,
    rejected: rejected.slice(0, 40),
    allSymbolsCachedCount,
  };
}

export interface ExecuteBrsApiEodOptions {
  triggerSource: 'server_cron' | 'manual_now' | 'manual_force';
  triggeredByUid?: string | null;
  nowOverride?: Date;
  fetchImpl?: BrsApiFetchFn;
  apiKeyOverride?: string;
  allowMissingKeyForTest?: boolean;
  maxItemsToProcessForTest?: number;
  leaseTtlMsOverride?: number;
  skipBaseRefreshForTest?: boolean;
  customQueueForTest?: BrsApiEodRankedSymbol[];
  workerIdOverride?: string;
  skipHolidayCheckForTest?: boolean;
  ignoreEnabledForTest?: boolean;
}

export interface ExecuteBrsApiEodResult {
  runId: number | null;
  status: string;
  alreadyCompleted?: boolean;
  locked?: boolean;
  resumed?: boolean;
  skippedReason?: string;
  processedItems: number;
  errorCode?: string | null;
}

function emptyServiceSummary(): BrsApiEodServiceSummary {
  return {
    succeeded: 0,
    cacheHit: 0,
    failed: 0,
    skippedBudget: 0,
    skippedRateLimit: 0,
    skippedTimeout: 0,
    errorsByCode: {},
  };
}

function bumpError(summary: BrsApiEodServiceSummary, code: string) {
  summary.errorsByCode[code] = (summary.errorsByCode[code] || 0) + 1;
}

export async function executeBrsApiEodRun(
  options: ExecuteBrsApiEodOptions
): Promise<ExecuteBrsApiEodResult> {
  const now = options.nowOverride || new Date();
  const config = await getOrCreateEodConfig();
  const schedule = evaluateTehranTradingSchedule(now, config);
  const isForceRun = options.triggerSource === 'manual_force';
  const leaseTtlMs = Math.max(200, options.leaseTtlMsOverride ?? DEFAULT_LEASE_TTL_MS);
  const workerId =
    options.workerIdOverride || `worker_${process.pid}_${crypto.randomBytes(4).toString('hex')}`;

  if (options.triggerSource === 'server_cron' && !config.enabled && !options.ignoreEnabledForTest) {
    return {
      runId: null,
      status: 'disabled',
      skippedReason: 'اجرای خودکار EOD در تنظیمات غیرفعال است.',
      processedItems: 0,
    };
  }

  if (
    options.triggerSource === 'server_cron' &&
    !schedule.isDueNow &&
    !options.skipHolidayCheckForTest &&
    !options.ignoreEnabledForTest
  ) {
    return {
      runId: null,
      status: schedule.isTradingDay ? 'not_due' : 'skipped_holiday',
      skippedReason: schedule.isTradingDay
        ? `هنوز زمان اجرا (${formatRunTime(schedule.effectiveRunHour, schedule.effectiveRunMinute)} IRST) نرسیده است.`
        : schedule.holidayReason || 'روز تعطیل بازار',
      processedItems: 0,
    };
  }

  // Record explicit holiday skip for manual_now if requested on holiday (unless test bypasses)
  if (!isForceRun && !schedule.isTradingDay && !options.skipHolidayCheckForTest) {
    const reason = schedule.holidayReason || 'روز تعطیل بازار';
    const existing = await db
      .select({ id: schema.brsapiEodRuns.id, status: schema.brsapiEodRuns.status })
      .from(schema.brsapiEodRuns)
      .where(eq(schema.brsapiEodRuns.dailyUniqueKey, schedule.tehranDateKey))
      .limit(1);
    if (existing[0]) {
      return {
        runId: existing[0].id,
        status: existing[0].status,
        alreadyCompleted: true,
        skippedReason: reason,
        processedItems: 0,
      };
    }
    const inserted = await db
      .insert(schema.brsapiEodRuns)
      .values({
        tehranDateKey: schedule.tehranDateKey,
        runKind: 'daily_auto',
        dailyUniqueKey: schedule.tehranDateKey,
        triggerSource: options.triggerSource,
        triggeredByUid: options.triggeredByUid ?? null,
        status: 'skipped_holiday',
        errorCode: null,
        errorMessage: reason,
        finishedAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: schema.brsapiEodRuns.id });
    return {
      runId: inserted[0]?.id ?? null,
      status: 'skipped_holiday',
      skippedReason: reason,
      processedItems: 0,
    };
  }

  // Distributed PostgreSQL lock & restart recovery claim (always uses real wall-clock time for leases)
  const leaseNow = new Date();
  const leaseExpiresAt = new Date(leaseNow.getTime() + leaseTtlMs);
  const claim = await db.transaction(async (tx) => {
    // Also prevent concurrent manual_force overlapping any active leased run
    if (isForceRun) {
      const activeRuns = await tx
        .select({
          id: schema.brsapiEodRuns.id,
          leaseExpiresAt: schema.brsapiEodRuns.leaseExpiresAt,
        })
        .from(schema.brsapiEodRuns)
        .where(eq(schema.brsapiEodRuns.status, 'in_progress'))
        .for('update');
      const liveLock = activeRuns.find(
        (r) => r.leaseExpiresAt && r.leaseExpiresAt.getTime() > leaseNow.getTime()
      );
      if (liveLock) {
        return { kind: 'locked' as const, runId: liveLock.id };
      }

      const [created] = await tx
        .insert(schema.brsapiEodRuns)
        .values({
          tehranDateKey: schedule.tehranDateKey,
          runKind: 'manual_force',
          dailyUniqueKey: null,
          triggerSource: 'manual_force',
          triggeredByUid: options.triggeredByUid ?? null,
          status: 'in_progress',
          leaseOwner: workerId,
          leaseExpiresAt,
          startedAt: leaseNow,
          updatedAt: leaseNow,
        })
        .returning({ id: schema.brsapiEodRuns.id });
      return { kind: 'created' as const, runId: created.id, resumed: false };
    }

    // Daily shared lock (`daily_unique_key = tehranDateKey`)
    // Try inserting row first (safe under concurrent workers via unique index)
    await tx
      .insert(schema.brsapiEodRuns)
      .values({
        tehranDateKey: schedule.tehranDateKey,
        runKind: 'daily_auto',
        dailyUniqueKey: schedule.tehranDateKey,
        triggerSource: options.triggerSource,
        triggeredByUid: options.triggeredByUid ?? null,
        status: 'in_progress',
        leaseOwner: workerId,
        leaseExpiresAt,
        startedAt: leaseNow,
        updatedAt: leaseNow,
      })
      .onConflictDoNothing();

    // Lock the single daily row FOR UPDATE
    const lockedRows = await tx
      .select()
      .from(schema.brsapiEodRuns)
      .where(eq(schema.brsapiEodRuns.dailyUniqueKey, schedule.tehranDateKey))
      .for('update');
    const row = lockedRows[0];
    if (!row) {
      return { kind: 'locked' as const, runId: null };
    }

    // If we just created it ourselves (leaseOwner matches)
    if (row.leaseOwner === workerId && row.status === 'in_progress') {
      return { kind: 'created' as const, runId: row.id, resumed: false };
    }

    // Already finished today -> NEVER re-run daily_auto
    if (
      row.status === 'completed' ||
      row.status === 'skipped_holiday'
    ) {
      return { kind: 'completed' as const, runId: row.id, status: row.status };
    }

    // Active unexpired lease held by another worker -> do not overlap
    if (
      row.status === 'in_progress' &&
      row.leaseExpiresAt &&
      row.leaseExpiresAt.getTime() > leaseNow.getTime() &&
      row.leaseOwner !== workerId
    ) {
      return { kind: 'locked' as const, runId: row.id };
    }

    // Take over expired lease (restart recovery) or retry incomplete non-completed run
    const existingItemsCount = await tx
      .select({ cnt: sql<number>`count(*)::int` })
      .from(schema.brsapiEodRunItems)
      .where(eq(schema.brsapiEodRunItems.runId, row.id));
    const hasExistingItems = Number(existingItemsCount[0]?.cnt || 0) > 0;

    await tx
      .update(schema.brsapiEodRuns)
      .set({
        status: 'in_progress',
        leaseOwner: workerId,
        leaseExpiresAt,
        updatedAt: leaseNow,
        errorCode: null,
        errorMessage: null,
      })
      .where(eq(schema.brsapiEodRuns.id, row.id));

    return {
      kind: 'claimed' as const,
      runId: row.id,
      resumed: hasExistingItems,
    };
  });

  if (claim.kind === 'locked') {
    return {
      runId: claim.runId,
      status: 'locked',
      locked: true,
      skippedReason: 'یک اجرای EOD هم‌اکنون در حال انجام است.',
      processedItems: 0,
    };
  }
  if (claim.kind === 'completed') {
    return {
      runId: claim.runId,
      status: claim.status,
      alreadyCompleted: true,
      skippedReason: 'اجرای روزانه امروز قبلاً تکمیل شده است.',
      processedItems: 0,
    };
  }

  const runId = claim.runId;
  const resumed = claim.resumed;

  // Check BRSAPI_KEY configuration (only missing key yields skipped_not_configured)
  const hasApiKey = Boolean(options.apiKeyOverride || isBrsApiConfigured() || options.allowMissingKeyForTest);
  if (!hasApiKey) {
    const codalIndependentNote =
      'عدم تنظیم BRSAPI_KEY مانع مسیر مستقل کدال (در صورت استفاده بدون کلید) نمی‌شود.';
    await db
      .update(schema.brsapiEodRuns)
      .set({
        status: 'skipped_not_configured',
        errorCode: 'not_configured',
        errorMessage: 'متغیر محیطی BRSAPI_KEY در Secrets سرور تنظیم نشده است.',
        summaryJson: JSON.stringify({
          baseRefresh: {
            indexOk: false,
            indexErrorCode: 'not_configured',
            allSymbolsOk: false,
            allSymbolsErrorCode: 'not_configured',
            codalStatus: 'skipped_not_configured',
            codalErrorCode: 'not_configured',
            codalIndependentNote,
          },
          services: {},
          totalRequestsSent: 0,
        }),
        leaseOwner: null,
        leaseExpiresAt: null,
        finishedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(schema.brsapiEodRuns.id, runId));

    return {
      runId,
      status: 'skipped_not_configured',
      errorCode: 'not_configured',
      processedItems: 0,
    };
  }

  // Load or build queue + persist run items (ONLY on fresh run, never reset succeeded items on resume)
  const baseRefreshSummary: {
    indexOk?: boolean;
    indexErrorCode?: string | null;
    allSymbolsOk?: boolean;
    allSymbolsErrorCode?: string | null;
    codalStatus?: string;
    codalErrorCode?: string | null;
    codalIndependentNote?: string | null;
  } = {};

  if (!resumed) {
    // 1) Base services refresh (preserves their existing dailyLimit & policies!)
    if (!options.skipBaseRefreshForTest) {
      const idxRes = await fetchBrsApiIndices({ force: false, mode: 'auto' }).catch((e) => ({
        error: e instanceof Error ? e.message : 'index_error',
        fromCache: false,
      }));
      baseRefreshSummary.indexOk = !idxRes.error;
      baseRefreshSummary.indexErrorCode = idxRes.error ? 'http_error' : null;

      const allRes = await fetchBrsApiAllSymbols({ force: false, mode: 'auto' }).catch((e) => ({
        ok: false,
        error: e instanceof Error ? e.message : 'all_symbols_error',
      }));
      baseRefreshSummary.allSymbolsOk = Boolean(allRes.ok);
      baseRefreshSummary.allSymbolsErrorCode = allRes.ok ? null : 'http_error';

      const codalRes = await syncCodalAnnouncementsFromBrsApi({
        mode: 'auto',
        maxPages: 1,
        resumeFromCheckpoint: true,
      }).catch((e) => ({
        ok: false,
        status: 'error',
        errorMessage: e instanceof Error ? e.message : 'codal_error',
      }));
      baseRefreshSummary.codalStatus = codalRes.status;
      baseRefreshSummary.codalErrorCode = codalRes.ok ? null : codalRes.status;
    }

    // 2) Smart ranked queue (up to 17 symbols matching autoCap)
    const built = options.customQueueForTest
      ? {
          queue: options.customQueueForTest,
          rejected: [] as BrsApiEodRejectedCandidate[],
          allSymbolsCachedCount: options.customQueueForTest.length,
        }
      : await buildSmartEodSymbolQueue(17);

    await db
      .update(schema.brsapiEodRuns)
      .set({
        queueJson: JSON.stringify(built.queue),
        rejectedJson: JSON.stringify(built.rejected),
        updatedAt: new Date(),
      })
      .where(eq(schema.brsapiEodRuns.id, runId));

    // Seed pending items: for each ranked symbol × each of the 3 independent services
    const seedItems: Array<typeof schema.brsapiEodRunItems.$inferInsert> = [];
    built.queue.forEach((sym, rankIdx) => {
      for (const serviceId of EOD_TARGET_SERVICES) {
        seedItems.push({
          runId,
          symbol: sym.symbol,
          rawSymbol: sym.rawSymbol,
          insCode: sym.insCode,
          isin: sym.isin,
          serviceId,
          priorityRank: rankIdx,
          status: 'pending',
        });
      }
    });

    if (seedItems.length > 0) {
      await db.insert(schema.brsapiEodRunItems).values(seedItems).onConflictDoNothing();
    }
  }

  // Process ONLY pending items (re-ordered by priorityRank then service order)
  const pendingItems = await db
    .select()
    .from(schema.brsapiEodRunItems)
    .where(and(eq(schema.brsapiEodRunItems.runId, runId), eq(schema.brsapiEodRunItems.status, 'pending')))
    .orderBy(schema.brsapiEodRunItems.priorityRank, schema.brsapiEodRunItems.id);

  // Per-service circuit flags so one service hitting quota/rate-limit does NOT block others
  const serviceHalted = new Map<EodTargetServiceId, 'budget' | 'rate_limit'>();
  let processedItems = 0;
  let stoppedForTest = false;

  for (const item of pendingItems) {
    if (
      typeof options.maxItemsToProcessForTest === 'number' &&
      processedItems >= options.maxItemsToProcessForTest
    ) {
      stoppedForTest = true;
      break;
    }

    // Renew lease on every item so long runs stay locked safely
    await db
      .update(schema.brsapiEodRuns)
      .set({ leaseExpiresAt: new Date(Date.now() + leaseTtlMs), updatedAt: new Date() })
      .where(and(eq(schema.brsapiEodRuns.id, runId), eq(schema.brsapiEodRuns.leaseOwner, workerId)));

    const serviceId = item.serviceId as EodTargetServiceId;
    const haltedReason = serviceHalted.get(serviceId);
    if (haltedReason) {
      await db
        .update(schema.brsapiEodRunItems)
        .set({
          status: haltedReason === 'budget' ? 'skipped_budget' : 'skipped_rate_limit',
          errorCode: haltedReason === 'budget' ? 'reserved_for_manual' : 'rate_limit_5min',
          errorMessage:
            haltedReason === 'budget'
              ? 'سهمیه خودکار این سرویس به پایان رسید (رزرو دستی محفوظ است).'
              : 'محدودیت نرخ درخواست ۵دقیقه‌ای برای این سرویس فعال شد.',
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(schema.brsapiEodRunItems.id, item.id));
      processedItems++;
      continue;
    }

    // Requirement 3: independent cache freshness check per (symbol, serviceId)
    const fresh = await isBrsApiSymbolServiceFresh(
      item.symbol,
      serviceId,
      serviceId === 'TSETMC_Candlestick' ? 3 : 3
    );
    if (fresh) {
      await db
        .update(schema.brsapiEodRunItems)
        .set({
          status: 'cache_hit',
          fromCache: true,
          errorCode: null,
          errorMessage: null,
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(schema.brsapiEodRunItems.id, item.id));
      processedItems++;
      continue;
    }

    const fetchOpts = {
      mode: 'auto' as const,
      origin: 'auto_eod' as const,
      forceRefresh: false,
      insCode: item.insCode,
      isin: item.isin,
      fetchImpl: options.fetchImpl,
      apiKeyOverride: options.apiKeyOverride,
      allowMissingKeyForTest: options.allowMissingKeyForTest,
      nowOverride: options.nowOverride,
    };

    let result: {
      ok: boolean;
      data?: { fromCache?: boolean };
      error?: string;
      quotaReason?: string;
      httpStatus?: number;
    };

    if (serviceId === 'TSETMC_Symbol') {
      result = await fetchBrsApiSymbolDetail(item.symbol, fetchOpts);
    } else if (serviceId === 'TSETMC_History') {
      result = await fetchBrsApiSymbolHistory(item.symbol, fetchOpts);
    } else {
      result = await fetchBrsApiCandlestick(item.symbol, 3, fetchOpts);
    }

    if (result.ok) {
      const fromCache = Boolean(result.data?.fromCache);
      await db
        .update(schema.brsapiEodRunItems)
        .set({
          status: fromCache ? 'cache_hit' : 'succeeded',
          fromCache,
          httpStatus: result.httpStatus ?? (fromCache ? null : 200),
          errorCode: null,
          errorMessage: null,
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(schema.brsapiEodRunItems.id, item.id));
    } else {
      const code = result.quotaReason || 'http_error';
      let itemStatus = 'failed';
      if (code === 'reserved_for_manual' || code === 'daily_quota_exhausted') {
        itemStatus = 'skipped_budget';
        serviceHalted.set(serviceId, 'budget');
      } else if (code === 'rate_limit_5min' || code === 'rate_limited_429') {
        itemStatus = 'skipped_rate_limit';
        serviceHalted.set(serviceId, 'rate_limit');
      } else if (code === 'timeout') {
        // Requirement 5: NO automatic retry on ambiguous timeout
        itemStatus = 'skipped_timeout';
      }

      await db
        .update(schema.brsapiEodRunItems)
        .set({
          status: itemStatus,
          httpStatus: result.httpStatus ?? null,
          errorCode: code,
          errorMessage: result.error || code,
          fromCache: false,
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(schema.brsapiEodRunItems.id, item.id));
    }
    processedItems++;
  }

  // If test intentionally paused mid-run, keep status 'in_progress' (with lease intact until expired)
  if (stoppedForTest) {
    return {
      runId,
      status: 'in_progress',
      resumed,
      processedItems,
    };
  }

  // Compute exact final summary from persisted run items
  const allItems = await db
    .select()
    .from(schema.brsapiEodRunItems)
    .where(eq(schema.brsapiEodRunItems.runId, runId));

  const servicesSummary: Record<string, BrsApiEodServiceSummary> = {};
  let totalSucceeded = 0;
  let totalCacheHit = 0;
  let totalFailed = 0;
  let totalBudget = 0;
  let totalRateLimit = 0;
  let totalTimeout = 0;
  let totalRequestsSent = 0;

  for (const svcId of EOD_TARGET_SERVICES) {
    servicesSummary[svcId] = emptyServiceSummary();
  }

  for (const it of allItems) {
    const s = servicesSummary[it.serviceId] || (servicesSummary[it.serviceId] = emptyServiceSummary());
    if (it.status === 'succeeded') {
      s.succeeded++;
      totalSucceeded++;
      totalRequestsSent++;
    } else if (it.status === 'cache_hit') {
      s.cacheHit++;
      totalCacheHit++;
    } else if (it.status === 'skipped_budget') {
      s.skippedBudget++;
      totalBudget++;
      if (it.errorCode) bumpError(s, it.errorCode);
    } else if (it.status === 'skipped_rate_limit') {
      s.skippedRateLimit++;
      totalRateLimit++;
      if (it.errorCode) bumpError(s, it.errorCode);
    } else if (it.status === 'skipped_timeout') {
      s.skippedTimeout++;
      totalTimeout++;
      totalRequestsSent++;
      bumpError(s, 'timeout');
    } else if (it.status === 'failed') {
      s.failed++;
      totalFailed++;
      if (it.errorCode && !['not_configured', 'service_disabled'].includes(it.errorCode)) {
        totalRequestsSent++;
      }
      if (it.errorCode) bumpError(s, it.errorCode);
    }
  }

  let finalStatus = 'completed';
  if (allItems.length === 0) {
    finalStatus = 'completed';
  } else if (totalBudget > 0 && totalSucceeded + totalCacheHit === 0) {
    finalStatus = 'paused_budget';
  } else if (totalRateLimit > 0 && totalSucceeded + totalCacheHit === 0) {
    finalStatus = 'paused_rate_limit';
  } else if (totalFailed + totalBudget + totalRateLimit + totalTimeout > 0) {
    finalStatus = totalSucceeded + totalCacheHit > 0 ? 'partial' : 'failed';
  }

  await db
    .update(schema.brsapiEodRuns)
    .set({
      status: finalStatus,
      summaryJson: JSON.stringify({
        baseRefresh: baseRefreshSummary,
        services: servicesSummary,
        totalRequestsSent,
      }),
      leaseOwner: null,
      leaseExpiresAt: null,
      finishedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(schema.brsapiEodRuns.id, runId));

  return {
    runId,
    status: finalStatus,
    resumed,
    processedItems,
  };
}

function mapRunRow(
  row: typeof schema.brsapiEodRuns.$inferSelect,
  items?: BrsApiEodRunItemView[]
): BrsApiEodRunView {
  let queue: BrsApiEodRankedSymbol[] = [];
  let rejected: BrsApiEodRejectedCandidate[] = [];
  let summary: BrsApiEodRunView['summary'] = {};
  try {
    queue = JSON.parse(row.queueJson || '[]');
  } catch {}
  try {
    rejected = JSON.parse(row.rejectedJson || '[]');
  } catch {}
  try {
    summary = JSON.parse(row.summaryJson || '{}');
  } catch {}
  return {
    id: row.id,
    tehranDateKey: row.tehranDateKey,
    runKind: row.runKind === 'manual_force' ? 'manual_force' : 'daily_auto',
    triggerSource: row.triggerSource,
    status: row.status,
    errorCode: row.errorCode ?? null,
    errorMessage: row.errorMessage ?? null,
    queue,
    rejected,
    summary,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
    items,
  };
}

export async function getBrsApiEodOverview(): Promise<BrsApiEodOverviewResponse> {
  const [config, statusSnap, preview, runRows] = await Promise.all([
    getOrCreateEodConfig(),
    getBrsApiStatusSnapshot(),
    buildSmartEodSymbolQueue(17),
    db.select().from(schema.brsapiEodRuns).orderBy(desc(schema.brsapiEodRuns.id)).limit(15),
  ]);

  const schedule = evaluateTehranTradingSchedule(new Date(), config);

  // Load item details for the 3 most recent runs
  const runs: BrsApiEodRunView[] = [];
  for (let i = 0; i < runRows.length; i++) {
    const r = runRows[i];
    let items: BrsApiEodRunItemView[] | undefined;
    if (i < 3) {
      const itemRows = await db
        .select()
        .from(schema.brsapiEodRunItems)
        .where(eq(schema.brsapiEodRunItems.runId, r.id))
        .orderBy(schema.brsapiEodRunItems.priorityRank, schema.brsapiEodRunItems.id);
      items = itemRows.map((it) => ({
        symbol: it.symbol,
        rawSymbol: it.rawSymbol,
        insCode: it.insCode ?? null,
        serviceId: it.serviceId,
        status: it.status,
        httpStatus: it.httpStatus ?? null,
        errorCode: it.errorCode ?? null,
        errorMessage: it.errorMessage ?? null,
        fromCache: Boolean(it.fromCache),
        completedAt: it.completedAt ? it.completedAt.toISOString() : null,
      }));
    }
    runs.push(mapRunRow(r, items));
  }

  return {
    success: true,
    configured: statusSnap.configured,
    config,
    schedule: {
      tehranNowLabel: schedule.tehranNowLabel,
      tehranDateKey: schedule.tehranDateKey,
      isTradingDay: schedule.isTradingDay,
      holidayReason: schedule.holidayReason,
      effectiveRunHour: schedule.effectiveRunHour,
      effectiveRunMinute: schedule.effectiveRunMinute,
      nextRunLabel: schedule.nextRunLabel,
    },
    quotas: statusSnap.services.filter((s) => s.enabled),
    previewQueue: preview.queue,
    previewRejected: preview.rejected,
    allSymbolsCachedCount: preview.allSymbolsCachedCount,
    runs,
  };
}
