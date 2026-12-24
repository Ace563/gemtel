import { and, desc, eq, ne, sql } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import * as schema from '../src/db/schema.ts';
import type {
  CodalCategory,
  CodalFreshness,
  CodalLetterItem,
  CodalWatchSymbolItem,
  DailyReport,
  MarketCategory,
  SchedulerJobState,
  SignalInsightWithEvidence,
  TelegramMessage,
  TrackedChannel,
  WebArticle,
  WebArticleAnalysis,
  WebSource,
  YouTubeChannel,
  YouTubeMarketRelevance,
  YouTubeVideo,
  YouTubeVideoAnalysis,
} from '../src/types/index.ts';
import { sanitizeFirestoreId, type FirestoreAuthContext, type FirestoreOutboxDoc } from './firestoreStore.ts';

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

// ---------------- USER PROFILE ----------------

export async function ensureUserProfileDoc(authCtx: FirestoreAuthContext): Promise<void> {
  const email =
    authCtx.mode === 'user_token' && authCtx.email
      ? authCtx.email
      : `${authCtx.uid}@firebase.local`;
  const displayName =
    authCtx.mode === 'user_token'
      ? (authCtx.displayName || authCtx.email?.split('@')[0] || 'کاربر داشبورد').slice(0, 120)
      : undefined;

  await db
    .insert(schema.users)
    .values({
      uid: authCtx.uid,
      email,
      displayName: displayName ?? null,
    })
    .onConflictDoUpdate({
      target: schema.users.uid,
      set: {
        email,
        ...(displayName ? { displayName } : {}),
        updatedAt: new Date(),
      },
    });
}

export async function getUserDefaultWebSourceDismissed(
  authCtx: FirestoreAuthContext
): Promise<boolean> {
  await ensureUserProfileDoc(authCtx);
  const [row] = await db
    .select({ dismissed: schema.users.dismissedDefaultWebSource })
    .from(schema.users)
    .where(eq(schema.users.uid, authCtx.uid))
    .limit(1);
  return Boolean(row?.dismissed);
}

export async function setUserDefaultWebSourceDismissed(
  dismissed: boolean,
  authCtx: FirestoreAuthContext
): Promise<void> {
  await ensureUserProfileDoc(authCtx);
  await db
    .update(schema.users)
    .set({ dismissedDefaultWebSource: Boolean(dismissed), updatedAt: new Date() })
    .where(eq(schema.users.uid, authCtx.uid));
}

// ---------------- CHANNELS ----------------

export async function listChannelsFromFirestore(
  authCtx: FirestoreAuthContext
): Promise<TrackedChannel[]> {
  await ensureUserProfileDoc(authCtx);
  const rows = await db
    .select()
    .from(schema.pgChannels)
    .where(eq(schema.pgChannels.userId, authCtx.uid))
    .orderBy(desc(schema.pgChannels.createdAt));

  return rows.map((d) => ({
    id: d.id,
    username: d.username,
    title: d.title || d.username,
    category: (d.category || 'BOURSE') as TrackedChannel['category'],
    description: d.description || undefined,
    enabled: Boolean(d.enabled),
    messagesCount: Number(d.messagesCount || 0),
    status: (d.status || 'idle') as TrackedChannel['status'],
    errorMessage: d.errorMessage || undefined,
    lastFetchedAt: d.lastFetchedAt || undefined,
    lastSync: d.lastFetchedAt || undefined,
  }));
}

export async function upsertChannelInFirestore(
  channel: TrackedChannel,
  authCtx: FirestoreAuthContext
): Promise<void> {
  await ensureUserProfileDoc(authCtx);
  const cleanId = sanitizeFirestoreId(channel.id);
  const username = (channel.username.startsWith('@') ? channel.username : `@${channel.username}`).slice(0, 68);
  const title = (channel.title || channel.username).slice(0, 200);
  const category = ['BOURSE', 'GOLD_CURRENCY', 'POLITICAL_MACRO', 'COMMODITIES'].includes(channel.category)
    ? channel.category
    : 'BOURSE';
  const status = ['idle', 'syncing', 'success', 'error'].includes(channel.status)
    ? channel.status
    : 'idle';
  const lastFetchedAt = channel.lastFetchedAt || channel.lastSync || null;

  await db
    .insert(schema.pgChannels)
    .values({
      userId: authCtx.uid,
      id: cleanId,
      username,
      title,
      category,
      description: channel.description ? channel.description.slice(0, 500) : null,
      enabled: Boolean(channel.enabled),
      messagesCount: Math.max(0, Math.min(1000000, Math.floor(channel.messagesCount || 0))),
      status,
      errorMessage: (channel.errorMessage || '').slice(0, 500),
      lastFetchedAt: lastFetchedAt ? String(lastFetchedAt).slice(0, 64) : null,
    })
    .onConflictDoUpdate({
      target: [schema.pgChannels.userId, schema.pgChannels.id],
      set: {
        title,
        messagesCount: Math.max(0, Math.min(1000000, Math.floor(channel.messagesCount || 0))),
        status,
        errorMessage: (channel.errorMessage || '').slice(0, 500),
        lastFetchedAt: String(lastFetchedAt || new Date().toISOString()).slice(0, 64),
        updatedAt: new Date(),
      },
    });
}

export async function toggleChannelEnabledInFirestore(
  channelId: string,
  enabled: boolean,
  authCtx: FirestoreAuthContext
): Promise<void> {
  const cleanId = sanitizeFirestoreId(channelId);
  await db
    .update(schema.pgChannels)
    .set({ enabled: Boolean(enabled), updatedAt: new Date() })
    .where(and(eq(schema.pgChannels.userId, authCtx.uid), eq(schema.pgChannels.id, cleanId)));
}

export async function deleteChannelInFirestore(
  channelId: string,
  authCtx: FirestoreAuthContext
): Promise<void> {
  const cleanId = sanitizeFirestoreId(channelId);
  await db
    .delete(schema.pgChannels)
    .where(and(eq(schema.pgChannels.userId, authCtx.uid), eq(schema.pgChannels.id, cleanId)));
}

// ---------------- MESSAGES ----------------

function mapPgMessage(d: typeof schema.pgMessages.$inferSelect): TelegramMessage {
  const details = safeJsonParse<any>(d.analysisDetailsJson, {});
  const hasAnalysis = Boolean(d.analysisSentiment || d.analysisSummary);
  const analysis = hasAnalysis
    ? {
        sentiment: (d.analysisSentiment || 'NEUTRAL') as any,
        sentimentScore: Number(d.analysisScore ?? 0),
        category: (d.analysisCategory || 'BOURSE') as any,
        summary: String(d.analysisSummary || ''),
        actionableSignal: d.analysisSignal as any,
        riskLevel: (d.analysisRiskLevel || 'MEDIUM') as any,
        industryFocus: d.analysisIndustryFocus || undefined,
        analyzedAt: d.analyzedAt || d.fetchedAt,
        tickers: Array.isArray(details.tickers) ? details.tickers : [],
        keyPoints: Array.isArray(details.keyPoints) ? details.keyPoints : [],
        politicalImpact: details.politicalImpact,
        marketClosureNotice: details.marketClosureNotice,
        validityConfidence: Number(details.validityConfidence ?? 80),
      }
    : undefined;

  return {
    id: d.id,
    sourceId: d.sourceId,
    channelUsername: d.channelUsername,
    channelTitle: d.channelTitle || d.channelUsername,
    externalMessageId: d.externalMessageId,
    text: d.text || '',
    publishedAt: d.publishedAt,
    fetchedAt: d.fetchedAt,
    postUrl: d.postUrl,
    contentHash: d.contentHash,
    sourceType: d.sourceType === 'manual' ? 'manual' : 'public_telegram',
    channel: d.channelUsername,
    timestamp: d.publishedAt,
    url: d.postUrl,
    sender: d.channelTitle || d.channelUsername,
    mediaType: (d.mediaType || 'text') as TelegramMessage['mediaType'],
    views: d.views || undefined,
    analysis,
  };
}

export async function listMessagesFromFirestore(
  authCtx: FirestoreAuthContext,
  limit = 1000
): Promise<TelegramMessage[]> {
  await ensureUserProfileDoc(authCtx);
  const rows = await db
    .select()
    .from(schema.pgMessages)
    .where(eq(schema.pgMessages.userId, authCtx.uid))
    .orderBy(desc(schema.pgMessages.publishedAt))
    .limit(Math.max(1, Math.min(2000, limit)));

  return rows.map(mapPgMessage);
}

function buildPgMessageValues(msg: TelegramMessage, userId: string) {
  const cleanId = sanitizeFirestoreId(msg.id);
  const cleanSourceId = sanitizeFirestoreId(
    msg.sourceId || msg.channelUsername.replace(/^@/, '').toLowerCase()
  );
  const validSignals = ['BUY', 'SELL', 'HOLD', 'WATCH', 'ALERT'];
  const validSentiments = ['BULLISH', 'BEARISH', 'NEUTRAL', 'MIXED'];
  const validCategories = ['BOURSE', 'GOLD_CURRENCY', 'POLITICAL_MACRO', 'COMMODITIES'];
  const validRisks = ['LOW', 'MEDIUM', 'HIGH'];

  return {
    userId,
    id: cleanId,
    sourceId: cleanSourceId,
    channelUsername: (msg.channelUsername.startsWith('@')
      ? msg.channelUsername
      : `@${msg.channelUsername}`
    ).slice(0, 68),
    channelTitle: (msg.channelTitle || msg.channelUsername).slice(0, 200),
    externalMessageId: sanitizeFirestoreId(String(msg.externalMessageId || '1')).slice(0, 64),
    text: (msg.text || '').slice(0, 25000),
    publishedAt: String(msg.publishedAt).slice(0, 64),
    fetchedAt: String(msg.fetchedAt).slice(0, 64),
    postUrl: String(msg.postUrl).slice(0, 256),
    contentHash: String(msg.contentHash).slice(0, 64),
    sourceType: msg.sourceType === 'manual' ? 'manual' : 'public_telegram',
    mediaType:
      msg.mediaType && ['text', 'photo', 'document'].includes(msg.mediaType)
        ? msg.mediaType
        : 'text',
    views: msg.views ? String(msg.views).slice(0, 64) : null,
    analysisSentiment: msg.analysis
      ? validSentiments.includes(msg.analysis.sentiment)
        ? msg.analysis.sentiment
        : 'NEUTRAL'
      : null,
    analysisScore: msg.analysis
      ? Math.max(-100, Math.min(100, Math.round(msg.analysis.sentimentScore || 0)))
      : null,
    analysisCategory: msg.analysis
      ? validCategories.includes(msg.analysis.category)
        ? msg.analysis.category
        : 'BOURSE'
      : null,
    analysisSummary: msg.analysis ? (msg.analysis.summary || '').slice(0, 1500) : null,
    analysisSignal:
      msg.analysis?.actionableSignal && validSignals.includes(msg.analysis.actionableSignal)
        ? msg.analysis.actionableSignal
        : null,
    analysisRiskLevel: msg.analysis
      ? validRisks.includes(msg.analysis.riskLevel)
        ? msg.analysis.riskLevel
        : 'MEDIUM'
      : null,
    analysisIndustryFocus: msg.analysis?.industryFocus
      ? msg.analysis.industryFocus.slice(0, 200)
      : null,
    analyzedAt: msg.analysis
      ? String(msg.analysis.analyzedAt || new Date().toISOString()).slice(0, 64)
      : null,
    analysisDetailsJson: msg.analysis
      ? JSON.stringify({
          tickers: msg.analysis.tickers || [],
          keyPoints: msg.analysis.keyPoints || [],
          politicalImpact: msg.analysis.politicalImpact,
          marketClosureNotice: msg.analysis.marketClosureNotice,
          validityConfidence: msg.analysis.validityConfidence ?? 80,
        }).slice(0, 4000)
      : null,
  };
}

export async function createMessageInFirestore(
  msg: TelegramMessage,
  authCtx: FirestoreAuthContext
): Promise<boolean> {
  await ensureUserProfileDoc(authCtx);
  const values = buildPgMessageValues(msg, authCtx.uid);
  const inserted = await db
    .insert(schema.pgMessages)
    .values(values)
    .onConflictDoNothing({ target: [schema.pgMessages.userId, schema.pgMessages.id] })
    .returning({ id: schema.pgMessages.id });
  return inserted.length > 0;
}

export async function createMessagesBatchInFirestore(
  messages: TelegramMessage[],
  authCtx: FirestoreAuthContext
): Promise<{ newCount: number; duplicateCount: number }> {
  if (messages.length === 0) return { newCount: 0, duplicateCount: 0 };
  await ensureUserProfileDoc(authCtx);
  let newCount = 0;
  let duplicateCount = 0;
  for (let i = 0; i < messages.length; i += 100) {
    const chunk = messages.slice(i, i + 100).map((m) => buildPgMessageValues(m, authCtx.uid));
    const inserted = await db
      .insert(schema.pgMessages)
      .values(chunk)
      .onConflictDoNothing({ target: [schema.pgMessages.userId, schema.pgMessages.id] })
      .returning({ id: schema.pgMessages.id });
    newCount += inserted.length;
    duplicateCount += chunk.length - inserted.length;
  }
  return { newCount, duplicateCount };
}

export async function updateMessageAnalysisInFirestore(
  messageId: string,
  analysis: NonNullable<TelegramMessage['analysis']>,
  authCtx: FirestoreAuthContext
): Promise<void> {
  const cleanId = sanitizeFirestoreId(messageId);
  const validSignals = ['BUY', 'SELL', 'HOLD', 'WATCH', 'ALERT'];
  const validSentiments = ['BULLISH', 'BEARISH', 'NEUTRAL', 'MIXED'];
  const validCategories = ['BOURSE', 'GOLD_CURRENCY', 'POLITICAL_MACRO', 'COMMODITIES'];
  const validRisks = ['LOW', 'MEDIUM', 'HIGH'];

  await db
    .update(schema.pgMessages)
    .set({
      analysisSentiment: validSentiments.includes(analysis.sentiment)
        ? analysis.sentiment
        : 'NEUTRAL',
      analysisScore: Math.max(-100, Math.min(100, Math.round(analysis.sentimentScore || 0))),
      analysisCategory: validCategories.includes(analysis.category)
        ? analysis.category
        : 'BOURSE',
      analysisSummary: (analysis.summary || '').slice(0, 1500),
      analysisSignal:
        analysis.actionableSignal && validSignals.includes(analysis.actionableSignal)
          ? analysis.actionableSignal
          : null,
      analysisRiskLevel: validRisks.includes(analysis.riskLevel) ? analysis.riskLevel : 'MEDIUM',
      analysisIndustryFocus: analysis.industryFocus ? analysis.industryFocus.slice(0, 200) : null,
      analyzedAt: String(analysis.analyzedAt || new Date().toISOString()).slice(0, 64),
      analysisDetailsJson: JSON.stringify({
        tickers: analysis.tickers || [],
        keyPoints: analysis.keyPoints || [],
        politicalImpact: analysis.politicalImpact,
        marketClosureNotice: analysis.marketClosureNotice,
        validityConfidence: analysis.validityConfidence ?? 80,
      }).slice(0, 4000),
      updatedAt: new Date(),
    })
    .where(and(eq(schema.pgMessages.userId, authCtx.uid), eq(schema.pgMessages.id, cleanId)));
}

export async function deleteMessageInFirestore(
  messageId: string,
  authCtx: FirestoreAuthContext
): Promise<void> {
  const cleanId = sanitizeFirestoreId(messageId);
  await db
    .delete(schema.pgMessages)
    .where(and(eq(schema.pgMessages.userId, authCtx.uid), eq(schema.pgMessages.id, cleanId)));
}

// ---------------- REPORTS & SIGNALS ----------------

function mapPgReport(
  row: typeof schema.pgReports.$inferSelect,
  signalsByReport?: Map<string, SignalInsightWithEvidence[]>
): DailyReport {
  const full = safeJsonParse<any>(row.payloadJson, {});
  // Support both full DailyReport JSON (new PG native) and Firestore-migrated extra JSON
  if (full && typeof full.title === 'string' && full.bourseSentiment) {
    return {
      ...full,
      id: row.id,
      signalsAndInsights:
        Array.isArray(full.signalsAndInsights) && full.signalsAndInsights.length > 0
          ? full.signalsAndInsights
          : signalsByReport?.get(row.id) || [],
    } as DailyReport;
  }

  return {
    id: row.id,
    date: String(full.date || row.generatedAt.slice(0, 10)),
    period: full.period || 'DAILY',
    timeRange: (row.timeRange || '24H') as DailyReport['timeRange'],
    title: String(full.title || 'گزارش تحلیلی بازار'),
    totalMessagesAnalyzed: Number(full.totalMessagesAnalyzed ?? row.messageCount ?? 0),
    totalVideosAnalyzed: Number(full.totalVideosAnalyzed ?? 0),
    totalWebArticlesAnalyzed: Number(full.totalWebArticlesAnalyzed ?? 0),
    inputSignature: String(full.inputSignature || ''),
    cached: Boolean(full.cached),
    stagedSummarizationUsed: Boolean(full.stagedSummarizationUsed),
    bourseMarketStatus: full.bourseMarketStatus || {
      isOpen: true,
      isWeekendHoliday: false,
      dayOfWeek: '',
      statusLabel: 'وضعیت بازار',
      tradingContext: '',
    },
    leadingIndustry: full.leadingIndustry || { name: 'نامشخص', summary: '', momentum: 'NEUTRAL' },
    warRiskIndex: full.warRiskIndex || {
      level: (row.warRiskLevel || 'MODERATE') as any,
      score: Number(row.warRiskScore ?? 40),
      statusText: '',
      impactOnBourse: '',
      impactOnGold: '',
    },
    bourseSentiment: full.bourseSentiment || {
      sentiment: (row.bourseSentiment || 'NEUTRAL') as any,
      score: Number(row.bourseScore ?? 0),
      summary: '',
    },
    goldSentiment: full.goldSentiment || {
      sentiment: (row.goldSentiment || 'NEUTRAL') as any,
      score: Number(row.goldScore ?? 0),
      summary: '',
    },
    signalsAndInsights:
      Array.isArray(full.signalsAndInsights) && full.signalsAndInsights.length > 0
        ? full.signalsAndInsights
        : signalsByReport?.get(row.id) || [],
    hotTickers: Array.isArray(full.hotTickers) ? full.hotTickers : [],
    signalsSummary: full.signalsSummary,
    geopoliticalRisks: Array.isArray(full.geopoliticalRisks) ? full.geopoliticalRisks : [],
    topOpportunities: Array.isArray(full.topOpportunities) ? full.topOpportunities : [],
    tomorrowWatchlist: Array.isArray(full.tomorrowWatchlist) ? full.tomorrowWatchlist : [],
    youtubeSourcesAnalyzed: Array.isArray(full.youtubeSourcesAnalyzed)
      ? full.youtubeSourcesAnalyzed
      : [],
    webSourcesAnalyzed: Array.isArray(full.webSourcesAnalyzed) ? full.webSourcesAnalyzed : [],
    channelStances: Array.isArray(full.channelStances) ? full.channelStances : undefined,
    marketComparison: full.marketComparison || undefined,
    generatedAt: row.generatedAt,
  } as DailyReport;
}

export async function listReportsFromFirestore(
  authCtx: FirestoreAuthContext,
  limit = 60
): Promise<DailyReport[]> {
  await ensureUserProfileDoc(authCtx);
  const [reportRows, signalRows] = await Promise.all([
    db
      .select()
      .from(schema.pgReports)
      .where(eq(schema.pgReports.userId, authCtx.uid))
      .orderBy(desc(schema.pgReports.generatedAt))
      .limit(Math.max(1, Math.min(200, limit))),
    db
      .select()
      .from(schema.pgSignals)
      .where(eq(schema.pgSignals.userId, authCtx.uid))
      .orderBy(desc(schema.pgSignals.createdAt))
      .limit(500),
  ]);

  const signalsByReport = new Map<string, SignalInsightWithEvidence[]>();
  for (const s of signalRows) {
    const list = signalsByReport.get(s.reportId) || [];
    list.push({
      id: s.id,
      insight: s.insight,
      category: (s.category || 'BOURSE') as any,
      signalType: (s.signalType || 'WATCH') as any,
      independentSourcesCount: Number(s.independentSourcesCount || 1),
      evidence: [
        {
          messageDocId: s.primaryMessageDocId,
          externalMessageId: s.primaryExternalMessageId,
          channelUsername: s.primaryChannelUsername,
          channelTitle: s.primaryChannelTitle,
          postUrl: s.primaryPostUrl,
          publishedAt: s.primaryPublishedAt,
          excerpt: s.primaryExcerpt || '',
        },
      ],
    });
    signalsByReport.set(s.reportId, list);
  }

  return reportRows.map((r) => mapPgReport(r, signalsByReport));
}

export async function getUserStatsSummaryFromFirestore(authCtx: FirestoreAuthContext): Promise<{
  totalChannels: number;
  totalMessages: number;
  totalReports: number;
  latestReport: DailyReport | null;
}> {
  await ensureUserProfileDoc(authCtx);
  const [chCount, msgCount, repCount, latestRows] = await Promise.all([
    db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(schema.pgChannels)
      .where(eq(schema.pgChannels.userId, authCtx.uid)),
    db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(schema.pgMessages)
      .where(eq(schema.pgMessages.userId, authCtx.uid)),
    db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(schema.pgReports)
      .where(eq(schema.pgReports.userId, authCtx.uid)),
    db
      .select()
      .from(schema.pgReports)
      .where(eq(schema.pgReports.userId, authCtx.uid))
      .orderBy(desc(schema.pgReports.generatedAt))
      .limit(1),
  ]);

  return {
    totalChannels: Number(chCount[0]?.cnt ?? 0),
    totalMessages: Number(msgCount[0]?.cnt ?? 0),
    totalReports: Number(repCount[0]?.cnt ?? 0),
    latestReport: latestRows[0] ? mapPgReport(latestRows[0]) : null,
  };
}

export async function updateReportMarketComparisonInFirestore(
  report: DailyReport,
  authCtx: FirestoreAuthContext
): Promise<void> {
  await ensureUserProfileDoc(authCtx);
  const cleanReportId = sanitizeFirestoreId(report.id);
  const validWarRiskLevels = ['LOW', 'MODERATE', 'HIGH', 'CRITICAL'];
  const safeWarRiskLevel = validWarRiskLevels.includes(report.warRiskIndex?.level)
    ? report.warRiskIndex.level
    : 'MODERATE';

  await db
    .insert(schema.pgReports)
    .values({
      userId: authCtx.uid,
      id: cleanReportId,
      timeRange: String(report.timeRange || '24H'),
      generatedAt: String(report.generatedAt || new Date().toISOString()),
      messageCount: Number(report.totalMessagesAnalyzed || 0),
      bourseScore: Math.round(Number(report.bourseSentiment?.score ?? 0)),
      bourseSentiment: String(report.bourseSentiment?.sentiment || 'NEUTRAL'),
      goldScore: Math.round(Number(report.goldSentiment?.score ?? 0)),
      goldSentiment: String(report.goldSentiment?.sentiment || 'NEUTRAL'),
      warRiskScore: Math.round(Number(report.warRiskIndex?.score ?? 40)),
      warRiskLevel: safeWarRiskLevel,
      payloadJson: JSON.stringify(report),
    })
    .onConflictDoUpdate({
      target: [schema.pgReports.userId, schema.pgReports.id],
      set: {
        payloadJson: JSON.stringify(report),
        updatedAt: new Date(),
      },
    });
}

export async function saveReportWithOutboxAndSignalsToFirestore(
  report: DailyReport,
  outboxPayloadJson: string,
  maxRetries: number,
  authCtx: FirestoreAuthContext
): Promise<{ reportId: string; outboxId: string }> {
  await ensureUserProfileDoc(authCtx);
  const cleanReportId = sanitizeFirestoreId(report.id);
  const outboxId = sanitizeFirestoreId(`outbox_${cleanReportId}`);
  const validWarRiskLevels = ['LOW', 'MODERATE', 'HIGH', 'CRITICAL'];
  const safeWarRiskLevel = validWarRiskLevels.includes(report.warRiskIndex?.level)
    ? report.warRiskIndex.level
    : 'MODERATE';

  await db.transaction(async (tx) => {
    await tx
      .insert(schema.pgReports)
      .values({
        userId: authCtx.uid,
        id: cleanReportId,
        timeRange: String(report.timeRange || '24H'),
        generatedAt: String(report.generatedAt || new Date().toISOString()),
        messageCount: Number(report.totalMessagesAnalyzed || 0),
        bourseScore: Math.round(Number(report.bourseSentiment?.score ?? 0)),
        bourseSentiment: String(report.bourseSentiment?.sentiment || 'NEUTRAL'),
        goldScore: Math.round(Number(report.goldSentiment?.score ?? 0)),
        goldSentiment: String(report.goldSentiment?.sentiment || 'NEUTRAL'),
        warRiskScore: Math.round(Number(report.warRiskIndex?.score ?? 40)),
        warRiskLevel: safeWarRiskLevel,
        payloadJson: JSON.stringify(report),
      })
      .onConflictDoUpdate({
        target: [schema.pgReports.userId, schema.pgReports.id],
        set: {
          timeRange: String(report.timeRange || '24H'),
          messageCount: Number(report.totalMessagesAnalyzed || 0),
          bourseScore: Math.round(Number(report.bourseSentiment?.score ?? 0)),
          bourseSentiment: String(report.bourseSentiment?.sentiment || 'NEUTRAL'),
          goldScore: Math.round(Number(report.goldSentiment?.score ?? 0)),
          goldSentiment: String(report.goldSentiment?.sentiment || 'NEUTRAL'),
          warRiskScore: Math.round(Number(report.warRiskIndex?.score ?? 40)),
          warRiskLevel: safeWarRiskLevel,
          payloadJson: JSON.stringify(report),
          updatedAt: new Date(),
        },
      });

    await tx
      .insert(schema.pgOutboxItems)
      .values({
        userId: authCtx.uid,
        id: outboxId,
        reportId: cleanReportId,
        timeRange: String(report.timeRange || '24H'),
        status: 'PENDING',
        attempts: 0,
        maxRetries: Math.max(1, Math.min(20, Math.floor(maxRetries || 5))),
        nextRetryAtMs: 0,
        leaseUntilMs: 0,
        payloadJson: outboxPayloadJson,
      })
      .onConflictDoNothing({ target: [schema.pgOutboxItems.userId, schema.pgOutboxItems.id] });

    if (Array.isArray(report.signalsAndInsights)) {
      for (let i = 0; i < Math.min(report.signalsAndInsights.length, 30); i++) {
        const sig = report.signalsAndInsights[i];
        const primary = sig.evidence?.[0];
        if (!primary) continue;
        const sigId = sanitizeFirestoreId(`sig_${cleanReportId}_${sig.id || i}`);
        await tx
          .insert(schema.pgSignals)
          .values({
            userId: authCtx.uid,
            id: sigId,
            reportId: cleanReportId,
            insight: String(sig.insight || '').slice(0, 1200),
            category: String(sig.category || 'BOURSE'),
            signalType: String(sig.signalType || 'WATCH'),
            independentSourcesCount: Math.max(1, Number(sig.independentSourcesCount || 1)),
            primaryMessageDocId: String(primary.messageDocId || ''),
            primaryExternalMessageId: String(primary.externalMessageId || ''),
            primaryChannelUsername: String(primary.channelUsername || ''),
            primaryChannelTitle: String(primary.channelTitle || ''),
            primaryPostUrl: String(primary.postUrl || ''),
            primaryPublishedAt: String(primary.publishedAt || ''),
            primaryExcerpt: String(primary.excerpt || '').slice(0, 1000),
          })
          .onConflictDoNothing({ target: [schema.pgSignals.userId, schema.pgSignals.id] });
      }
    }
  });

  return { reportId: cleanReportId, outboxId };
}

// ---------------- YOUTUBE CHANNELS & VIDEOS ----------------

export async function listYTChannelsFromFirestore(
  authCtx: FirestoreAuthContext
): Promise<YouTubeChannel[]> {
  await ensureUserProfileDoc(authCtx);
  const rows = await db
    .select()
    .from(schema.pgYtChannels)
    .where(eq(schema.pgYtChannels.userId, authCtx.uid))
    .orderBy(desc(schema.pgYtChannels.createdAt));

  return rows.map((d) => ({
    id: d.id,
    handle: d.handle,
    channelId: d.channelId || undefined,
    title: d.title || d.handle,
    url: d.url,
    enabled: Boolean(d.enabled),
    videosCount: Number(d.videosCount || 0),
    status: (d.status || 'idle') as YouTubeChannel['status'],
    errorMessage: d.errorMessage || undefined,
    lastSync: d.lastSync || undefined,
  }));
}

export async function upsertYTChannelInFirestore(
  ch: YouTubeChannel,
  authCtx: FirestoreAuthContext
): Promise<void> {
  await ensureUserProfileDoc(authCtx);
  const cleanId = sanitizeFirestoreId(ch.id);
  const status = ['idle', 'syncing', 'success', 'error'].includes(ch.status) ? ch.status : 'idle';

  await db
    .insert(schema.pgYtChannels)
    .values({
      userId: authCtx.uid,
      id: cleanId,
      handle: String(ch.handle).slice(0, 120),
      channelId: ch.channelId ? String(ch.channelId).slice(0, 120) : null,
      title: String(ch.title || ch.handle).slice(0, 200),
      url: String(ch.url).slice(0, 300),
      enabled: Boolean(ch.enabled),
      videosCount: Math.max(0, Math.floor(ch.videosCount || 0)),
      status,
      errorMessage: String(ch.errorMessage || '').slice(0, 500),
      lastSync: ch.lastSync ? String(ch.lastSync).slice(0, 64) : null,
    })
    .onConflictDoUpdate({
      target: [schema.pgYtChannels.userId, schema.pgYtChannels.id],
      set: {
        channelId: ch.channelId ? String(ch.channelId).slice(0, 120) : null,
        title: String(ch.title || ch.handle).slice(0, 200),
        enabled: Boolean(ch.enabled),
        videosCount: Math.max(0, Math.floor(ch.videosCount || 0)),
        status,
        errorMessage: String(ch.errorMessage || '').slice(0, 500),
        lastSync: String(ch.lastSync || new Date().toISOString()).slice(0, 64),
        updatedAt: new Date(),
      },
    });
}

export async function deleteYTChannelInFirestore(
  channelId: string,
  authCtx: FirestoreAuthContext
): Promise<void> {
  const cleanId = sanitizeFirestoreId(channelId);
  await db
    .delete(schema.pgYtChannels)
    .where(and(eq(schema.pgYtChannels.userId, authCtx.uid), eq(schema.pgYtChannels.id, cleanId)));
}

function mapPgYTVideo(d: typeof schema.pgYtVideos.$inferSelect): YouTubeVideo {
  const analysis = safeJsonParse<YouTubeVideoAnalysis | undefined>(d.analysisJson, undefined);
  const transcriptText = d.transcript || undefined;
  const hasTranscript = Boolean(transcriptText && transcriptText.trim().length > 0);
  const transcriptStatus: YouTubeVideo['transcriptStatus'] =
    d.transcriptSource === 'verified_transcript' || hasTranscript
      ? 'verified_transcript'
      : 'transcript_unavailable';

  return {
    id: d.id,
    sourceChannelId: d.sourceChannelId || undefined,
    channelHandle: d.channelHandle,
    channelTitle: d.channelTitle,
    title: d.title,
    url: d.url,
    thumbnailUrl: d.thumbnailUrl || undefined,
    publishedAt: d.publishedLabel || d.publishedAt || '',
    publishedIso: d.publishedAt || undefined,
    daysAgo: d.daysAgo ?? 0,
    hasTranscript,
    transcriptStatus,
    transcriptText,
    marketRelevance: (d.marketRelevance || undefined) as YouTubeMarketRelevance | undefined,
    relevanceReason: d.relevanceReason || undefined,
    analysisSource: (d.analysisSource || undefined) as YouTubeVideo['analysisSource'],
    analysis,
  };
}

export async function listYTVideosFromFirestore(
  authCtx: FirestoreAuthContext,
  limit = 400
): Promise<YouTubeVideo[]> {
  await ensureUserProfileDoc(authCtx);
  const rows = await db
    .select()
    .from(schema.pgYtVideos)
    .where(eq(schema.pgYtVideos.userId, authCtx.uid))
    .orderBy(desc(schema.pgYtVideos.createdAt))
    .limit(Math.max(1, Math.min(1000, limit)));

  const videos = rows.map(mapPgYTVideo);
  videos.sort((a, b) => (a.daysAgo ?? 0) - (b.daysAgo ?? 0));
  return videos;
}

export async function createYTVideoInFirestore(
  video: YouTubeVideo,
  sourceChannelId: string,
  authCtx: FirestoreAuthContext
): Promise<boolean> {
  await ensureUserProfileDoc(authCtx);
  const cleanId = sanitizeFirestoreId(video.id);
  const inserted = await db
    .insert(schema.pgYtVideos)
    .values({
      userId: authCtx.uid,
      id: cleanId,
      sourceChannelId: sanitizeFirestoreId(sourceChannelId || video.sourceChannelId || video.channelHandle),
      videoId: String(video.id).slice(0, 64),
      channelHandle: String(video.channelHandle).slice(0, 120),
      channelTitle: String(video.channelTitle || video.channelHandle).slice(0, 200),
      title: String(video.title || '').slice(0, 400),
      url: String(video.url || '').slice(0, 512),
      thumbnailUrl: video.thumbnailUrl ? String(video.thumbnailUrl).slice(0, 512) : null,
      publishedLabel: video.publishedAt ? String(video.publishedAt).slice(0, 120) : null,
      publishedAt: video.publishedIso ? String(video.publishedIso).slice(0, 64) : null,
      daysAgo: typeof video.daysAgo === 'number' ? Math.max(0, Math.floor(video.daysAgo)) : 0,
      durationText: null,
      transcript: video.transcriptText ? String(video.transcriptText).slice(0, 120000) : null,
      transcriptSource:
        video.transcriptStatus || (video.hasTranscript ? 'verified_transcript' : 'transcript_unavailable'),
      marketRelevance: video.marketRelevance || null,
      relevanceReason: video.relevanceReason ? String(video.relevanceReason).slice(0, 500) : null,
      analysisSource: video.analysisSource || null,
      analysisJson: video.analysis ? JSON.stringify(video.analysis) : null,
    })
    .onConflictDoNothing({ target: [schema.pgYtVideos.userId, schema.pgYtVideos.id] })
    .returning({ id: schema.pgYtVideos.id });

  return inserted.length > 0;
}

export async function updateYTVideoAnalysisInFirestore(
  videoId: string,
  analysis: YouTubeVideoAnalysis,
  analysisSource: 'captions' | 'gemini_video_url' | 'manual',
  authCtx: FirestoreAuthContext,
  relevance?: { marketRelevance: YouTubeMarketRelevance; relevanceReason?: string }
): Promise<void> {
  const cleanId = sanitizeFirestoreId(videoId);
  await db
    .update(schema.pgYtVideos)
    .set({
      analysisJson: JSON.stringify(analysis),
      analysisSource,
      ...(relevance
        ? {
            marketRelevance: relevance.marketRelevance,
            relevanceReason: relevance.relevanceReason
              ? String(relevance.relevanceReason).slice(0, 500)
              : null,
          }
        : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(schema.pgYtVideos.userId, authCtx.uid), eq(schema.pgYtVideos.id, cleanId)));
}

export async function upgradeYTVideoTranscriptInFirestore(
  videoId: string,
  transcriptText: string,
  authCtx: FirestoreAuthContext,
  relevance?: { marketRelevance?: YouTubeMarketRelevance; relevanceReason?: string }
): Promise<void> {
  const cleanTranscript = String(transcriptText || '').trim().slice(0, 120000);
  if (cleanTranscript.length < 40) {
    throw new Error('متن زیرنویس برای ثبت رسمی باید حداقل ۴۰ کاراکتر باشد.');
  }
  const cleanId = sanitizeFirestoreId(videoId);
  await db
    .update(schema.pgYtVideos)
    .set({
      transcript: cleanTranscript,
      transcriptSource: 'captions',
      ...(relevance?.marketRelevance ? { marketRelevance: relevance.marketRelevance } : {}),
      ...(relevance?.relevanceReason !== undefined
        ? { relevanceReason: String(relevance.relevanceReason || '').slice(0, 500) }
        : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(schema.pgYtVideos.userId, authCtx.uid), eq(schema.pgYtVideos.id, cleanId)));
}

export async function updateYTVideoRelevanceInFirestore(
  videoId: string,
  marketRelevance: YouTubeMarketRelevance,
  relevanceReason: string,
  authCtx: FirestoreAuthContext
): Promise<void> {
  const cleanId = sanitizeFirestoreId(videoId);
  await db
    .update(schema.pgYtVideos)
    .set({
      marketRelevance,
      relevanceReason: String(relevanceReason || '').slice(0, 500),
      updatedAt: new Date(),
    })
    .where(and(eq(schema.pgYtVideos.userId, authCtx.uid), eq(schema.pgYtVideos.id, cleanId)));
}

// ---------------- SCHEDULER JOB STATE & ATOMIC LOCK ----------------

const JOB_DOC_ID = 'scheduled_12h';

export async function getSchedulerJobState(
  authCtx: FirestoreAuthContext
): Promise<SchedulerJobState> {
  await ensureUserProfileDoc(authCtx);
  const [doc] = await db
    .select()
    .from(schema.pgSchedulerJobs)
    .where(
      and(eq(schema.pgSchedulerJobs.userId, authCtx.uid), eq(schema.pgSchedulerJobs.id, JOB_DOC_ID))
    )
    .limit(1);

  if (!doc) {
    return {
      id: JOB_DOC_ID,
      jobType: 'SCHEDULED_12H',
      status: 'idle',
      lockedUntilMs: 0,
      newMessagesCount: 0,
      duplicateMessagesCount: 0,
    };
  }

  return {
    id: doc.id,
    jobType: 'SCHEDULED_12H',
    status: (doc.status || 'idle') as SchedulerJobState['status'],
    lockOwner: doc.lockOwner || undefined,
    lockedUntilMs: Number(doc.lockedUntilMs || 0),
    lastRunId: doc.lastRunId || undefined,
    lastStartedAt: doc.lastStartedAt || undefined,
    lastFinishedAt: doc.lastFinishedAt || undefined,
    newMessagesCount: Number(doc.newMessagesCount || 0),
    duplicateMessagesCount: Number(doc.duplicateMessagesCount || 0),
    lastReportId: doc.lastReportId || undefined,
    lastError: doc.lastError || undefined,
  };
}

export async function acquireSchedulerLock(
  runId: string,
  leaseMs: number,
  authCtx: FirestoreAuthContext
): Promise<{ acquired: boolean; reason?: string; state: SchedulerJobState }> {
  await ensureUserProfileDoc(authCtx);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const lockedUntilMs = nowMs + leaseMs;

  return db.transaction(async (tx) => {
    await tx
      .insert(schema.pgSchedulerJobs)
      .values({
        userId: authCtx.uid,
        id: JOB_DOC_ID,
        jobType: 'SCHEDULED_12H',
        status: 'idle',
        lockedUntilMs: 0,
      })
      .onConflictDoNothing({
        target: [schema.pgSchedulerJobs.userId, schema.pgSchedulerJobs.id],
      });

    const lockResult = await tx.execute(sql`
      SELECT id, status, lock_owner, locked_until_ms, last_run_id, last_started_at, last_finished_at,
             new_messages_count, duplicate_messages_count, last_report_id, last_error
      FROM pg_scheduler_jobs
      WHERE user_id = ${authCtx.uid} AND id = ${JOB_DOC_ID}
      FOR UPDATE
    `);

    const row = (lockResult.rows[0] || {}) as Record<string, any>;
    if (row.status === 'running' && Number(row.locked_until_ms || 0) > nowMs) {
      return {
        acquired: false,
        reason: 'یک اجرای همزمان از جاب ۱۲ ساعته در حال اجراست.',
        state: {
          id: JOB_DOC_ID,
          jobType: 'SCHEDULED_12H',
          status: 'running',
          lockOwner: row.lock_owner ? String(row.lock_owner) : undefined,
          lockedUntilMs: Number(row.locked_until_ms || 0),
          lastRunId: row.last_run_id ? String(row.last_run_id) : undefined,
          lastStartedAt: row.last_started_at ? String(row.last_started_at) : undefined,
          lastFinishedAt: row.last_finished_at ? String(row.last_finished_at) : undefined,
          newMessagesCount: Number(row.new_messages_count || 0),
          duplicateMessagesCount: Number(row.duplicate_messages_count || 0),
          lastReportId: row.last_report_id ? String(row.last_report_id) : undefined,
          lastError: row.last_error ? String(row.last_error) : undefined,
        },
      };
    }

    await tx
      .update(schema.pgSchedulerJobs)
      .set({
        status: 'running',
        lockOwner: runId,
        lockedUntilMs,
        lastRunId: runId,
        lastStartedAt: nowIso,
        lastError: '',
        updatedAt: new Date(),
      })
      .where(
        and(eq(schema.pgSchedulerJobs.userId, authCtx.uid), eq(schema.pgSchedulerJobs.id, JOB_DOC_ID))
      );

    return {
      acquired: true,
      state: {
        id: JOB_DOC_ID,
        jobType: 'SCHEDULED_12H',
        status: 'running',
        lockOwner: runId,
        lockedUntilMs,
        lastRunId: runId,
        lastStartedAt: nowIso,
        newMessagesCount: Number(row.new_messages_count || 0),
        duplicateMessagesCount: Number(row.duplicate_messages_count || 0),
      },
    };
  });
}

export async function releaseSchedulerLock(
  runId: string,
  outcome: {
    status: 'completed' | 'failed';
    newMessagesCount: number;
    duplicateMessagesCount: number;
    lastReportId?: string;
    lastError?: string;
  },
  authCtx: FirestoreAuthContext
): Promise<void> {
  await db
    .update(schema.pgSchedulerJobs)
    .set({
      status: outcome.status,
      lockedUntilMs: 0,
      lastFinishedAt: new Date().toISOString(),
      newMessagesCount: Math.max(0, Math.floor(outcome.newMessagesCount)),
      duplicateMessagesCount: Math.max(0, Math.floor(outcome.duplicateMessagesCount)),
      ...(outcome.lastReportId !== undefined
        ? { lastReportId: outcome.lastReportId.slice(0, 128) }
        : {}),
      lastError: (outcome.lastError || '').slice(0, 500),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(schema.pgSchedulerJobs.userId, authCtx.uid),
        eq(schema.pgSchedulerJobs.id, JOB_DOC_ID),
        eq(schema.pgSchedulerJobs.lockOwner, runId)
      )
    );
}

// ---------------- WEB SOURCES & ARTICLES ----------------

export async function listWebSourcesFromFirestore(
  authCtx: FirestoreAuthContext
): Promise<WebSource[]> {
  await ensureUserProfileDoc(authCtx);
  const rows = await db
    .select()
    .from(schema.pgWebSources)
    .where(eq(schema.pgWebSources.userId, authCtx.uid))
    .orderBy(desc(schema.pgWebSources.createdAt));

  return rows.map((d) => ({
    id: d.id,
    url: d.url,
    domain: d.domain,
    title: d.title || d.domain,
    category: (d.category || 'BOURSE') as MarketCategory,
    feedUrl: d.feedUrl || undefined,
    wpCategoryId: d.wpCategoryId || undefined,
    extractorType: (d.extractorType || 'html_auto') as WebSource['extractorType'],
    enabled: Boolean(d.enabled),
    articlesCount: Number(d.articlesCount || 0),
    status: (d.status || 'idle') as WebSource['status'],
    errorMessage: d.errorMessage || undefined,
    lastSync: d.lastSync || undefined,
  }));
}

export async function upsertWebSourceInFirestore(
  src: WebSource,
  authCtx: FirestoreAuthContext
): Promise<void> {
  await ensureUserProfileDoc(authCtx);
  const cleanId = sanitizeFirestoreId(src.id);
  const status = ['idle', 'syncing', 'success', 'error'].includes(src.status) ? src.status : 'idle';

  await db
    .insert(schema.pgWebSources)
    .values({
      userId: authCtx.uid,
      id: cleanId,
      url: String(src.url).slice(0, 512),
      domain: String(src.domain).slice(0, 200),
      title: String(src.title || src.domain).slice(0, 200),
      category: String(src.category || 'BOURSE'),
      feedUrl: src.feedUrl ? String(src.feedUrl).slice(0, 512) : null,
      wpCategoryId: src.wpCategoryId ? String(src.wpCategoryId).slice(0, 64) : null,
      extractorType: src.extractorType || 'html_auto',
      enabled: Boolean(src.enabled),
      articlesCount: Math.max(0, Math.floor(src.articlesCount || 0)),
      status,
      errorMessage: String(src.errorMessage || '').slice(0, 500),
      lastSync: src.lastSync ? String(src.lastSync).slice(0, 64) : null,
    })
    .onConflictDoUpdate({
      target: [schema.pgWebSources.userId, schema.pgWebSources.id],
      set: {
        title: String(src.title || src.domain).slice(0, 200),
        feedUrl: src.feedUrl ? String(src.feedUrl).slice(0, 512) : null,
        wpCategoryId: src.wpCategoryId ? String(src.wpCategoryId).slice(0, 64) : null,
        extractorType: src.extractorType || 'html_auto',
        enabled: Boolean(src.enabled),
        articlesCount: Math.max(0, Math.floor(src.articlesCount || 0)),
        status,
        errorMessage: String(src.errorMessage || '').slice(0, 500),
        lastSync: String(src.lastSync || new Date().toISOString()).slice(0, 64),
        updatedAt: new Date(),
      },
    });
}

export async function toggleWebSourceInFirestore(
  sourceId: string,
  enabled: boolean,
  authCtx: FirestoreAuthContext
): Promise<void> {
  const cleanId = sanitizeFirestoreId(sourceId);
  await db
    .update(schema.pgWebSources)
    .set({ enabled: Boolean(enabled), updatedAt: new Date() })
    .where(and(eq(schema.pgWebSources.userId, authCtx.uid), eq(schema.pgWebSources.id, cleanId)));
}

export async function deleteWebSourceInFirestore(
  sourceId: string,
  authCtx: FirestoreAuthContext
): Promise<void> {
  const cleanId = sanitizeFirestoreId(sourceId);
  await db
    .delete(schema.pgWebSources)
    .where(and(eq(schema.pgWebSources.userId, authCtx.uid), eq(schema.pgWebSources.id, cleanId)));
}

function mapPgWebArticle(d: typeof schema.pgWebArticles.$inferSelect): WebArticle {
  const analysis = safeJsonParse<WebArticleAnalysis | undefined>(d.analysisJson, undefined);
  const pubMs = Date.parse(d.publishedAt);
  const daysAgo = Number.isFinite(pubMs)
    ? Math.max(0, Math.floor((Date.now() - pubMs) / (24 * 60 * 60 * 1000)))
    : 0;
  return {
    id: d.id,
    sourceId: d.sourceId,
    sourceDomain: d.sourceDomain,
    sourceTitle: d.sourceTitle,
    title: d.title,
    url: d.url,
    publishedAt: d.publishedAt,
    daysAgo,
    fetchedAt: d.fetchedAt,
    contentText: d.fullText || d.excerpt || '',
    contentHash: d.contentHash,
    extractionMethod: (d.extractionMethod || 'html') as WebArticle['extractionMethod'],
    analysis,
  };
}

export async function listWebArticlesFromFirestore(
  authCtx: FirestoreAuthContext,
  limit = 400
): Promise<WebArticle[]> {
  await ensureUserProfileDoc(authCtx);
  const rows = await db
    .select()
    .from(schema.pgWebArticles)
    .where(eq(schema.pgWebArticles.userId, authCtx.uid))
    .orderBy(desc(schema.pgWebArticles.publishedAt))
    .limit(Math.max(1, Math.min(1000, limit)));
  return rows.map(mapPgWebArticle);
}

export async function createWebArticleInFirestore(
  article: WebArticle,
  authCtx: FirestoreAuthContext
): Promise<boolean> {
  await ensureUserProfileDoc(authCtx);
  const cleanId = sanitizeFirestoreId(article.id);
  const contentText = String(article.contentText || '');
  const inserted = await db
    .insert(schema.pgWebArticles)
    .values({
      userId: authCtx.uid,
      id: cleanId,
      sourceId: sanitizeFirestoreId(article.sourceId),
      sourceDomain: String(article.sourceDomain).slice(0, 200),
      sourceTitle: String(article.sourceTitle).slice(0, 200),
      title: String(article.title).slice(0, 500),
      url: String(article.url).slice(0, 512),
      publishedAt: String(article.publishedAt).slice(0, 64),
      fetchedAt: String(article.fetchedAt).slice(0, 64),
      excerpt: contentText.slice(0, 600),
      fullText: contentText.slice(0, 60000),
      contentHash: String(article.contentHash).slice(0, 64),
      extractionMethod: article.extractionMethod || 'html',
      analysisJson: article.analysis ? JSON.stringify(article.analysis) : null,
    })
    .onConflictDoNothing({ target: [schema.pgWebArticles.userId, schema.pgWebArticles.id] })
    .returning({ id: schema.pgWebArticles.id });

  return inserted.length > 0;
}

export async function updateWebArticleAnalysisInFirestore(
  articleId: string,
  analysis: WebArticleAnalysis,
  authCtx: FirestoreAuthContext
): Promise<void> {
  const cleanId = sanitizeFirestoreId(articleId);
  await db
    .update(schema.pgWebArticles)
    .set({
      analysisJson: JSON.stringify(analysis),
      updatedAt: new Date(),
    })
    .where(and(eq(schema.pgWebArticles.userId, authCtx.uid), eq(schema.pgWebArticles.id, cleanId)));
}

// ---------------- SQL OUTBOX ----------------

export async function listPendingOutboxItemsFromFirestore(
  authCtx: FirestoreAuthContext,
  limit = 20
): Promise<FirestoreOutboxDoc[]> {
  await ensureUserProfileDoc(authCtx);
  const rows = await db
    .select()
    .from(schema.pgOutboxItems)
    .where(
      and(
        eq(schema.pgOutboxItems.userId, authCtx.uid),
        ne(schema.pgOutboxItems.status, 'SYNCED'),
        ne(schema.pgOutboxItems.status, 'DEAD_LETTER')
      )
    )
    .limit(Math.max(1, Math.min(100, limit)));

  return rows.map((d) => ({
    id: d.id,
    ownerId: d.userId,
    reportId: d.reportId,
    status: d.status === 'PROCESSING' ? 'PROCESSING' : 'PENDING',
    retryCount: Number(d.attempts || 0),
    maxRetries: Number(d.maxRetries || 5),
    nextRetryAtMs: Number(d.nextRetryAtMs || 0),
    leaseOwner: d.leaseOwner || undefined,
    leaseUntilMs: Number(d.leaseUntilMs || 0),
    lastErrorMessage: d.lastError || undefined,
    payloadJson: d.payloadJson || '{}',
    syncedAt: d.syncedAt || undefined,
  }));
}

export async function claimOutboxLeaseInFirestore(
  outboxId: string,
  workerId: string,
  leaseMs: number,
  nowMs: number,
  authCtx: FirestoreAuthContext
): Promise<boolean> {
  const cleanId = sanitizeFirestoreId(outboxId);
  return db.transaction(async (tx) => {
    const res = await tx.execute(sql`
      SELECT status, lease_until_ms, next_retry_at_ms
      FROM pg_outbox_items
      WHERE user_id = ${authCtx.uid} AND id = ${cleanId}
      FOR UPDATE
    `);
    const row = res.rows[0] as Record<string, any> | undefined;
    if (!row) return false;
    if (row.status === 'SYNCED' || row.status === 'DEAD_LETTER') return false;
    if (row.status === 'PROCESSING' && Number(row.lease_until_ms || 0) > nowMs) return false;
    if (Number(row.next_retry_at_ms || 0) > nowMs) return false;

    await tx
      .update(schema.pgOutboxItems)
      .set({
        status: 'PROCESSING',
        leaseOwner: workerId,
        leaseUntilMs: nowMs + leaseMs,
        updatedAt: new Date(),
      })
      .where(and(eq(schema.pgOutboxItems.userId, authCtx.uid), eq(schema.pgOutboxItems.id, cleanId)));
    return true;
  });
}

export async function markOutboxSyncedInFirestore(
  outboxId: string,
  _workerId: string,
  syncedAtIso: string,
  authCtx: FirestoreAuthContext
): Promise<void> {
  const cleanId = sanitizeFirestoreId(outboxId);
  await db
    .update(schema.pgOutboxItems)
    .set({
      status: 'SYNCED',
      leaseUntilMs: 0,
      syncedAt: syncedAtIso,
      updatedAt: new Date(),
    })
    .where(and(eq(schema.pgOutboxItems.userId, authCtx.uid), eq(schema.pgOutboxItems.id, cleanId)));
}

export async function markOutboxFailedInFirestore(
  params: {
    outboxId: string;
    workerId: string;
    nextStatus: 'PENDING' | 'DEAD_LETTER';
    retryCount: number;
    nextRetryAtMs: number;
    errorCategory: 'DB_ERROR' | 'MARKET_FEED_ERROR' | 'SCORING_ERROR';
    errorMessage: string;
  },
  authCtx: FirestoreAuthContext
): Promise<void> {
  const cleanId = sanitizeFirestoreId(params.outboxId);
  await db
    .update(schema.pgOutboxItems)
    .set({
      status: params.nextStatus,
      attempts: params.retryCount,
      nextRetryAtMs: params.nextRetryAtMs,
      leaseUntilMs: 0,
      lastError: `[${params.errorCategory}] ${String(params.errorMessage || '').slice(0, 480)}`,
      updatedAt: new Date(),
    })
    .where(and(eq(schema.pgOutboxItems.userId, authCtx.uid), eq(schema.pgOutboxItems.id, cleanId)));
}

// ---------------- CODAL WATCHLIST & LETTERS ----------------

export async function listCodalWatchlistFromFirestore(
  authCtx: FirestoreAuthContext
): Promise<CodalWatchSymbolItem[]> {
  await ensureUserProfileDoc(authCtx);
  const [rows, counts] = await Promise.all([
    db
      .select()
      .from(schema.pgCodalWatchlist)
      .where(eq(schema.pgCodalWatchlist.userId, authCtx.uid))
      .orderBy(desc(schema.pgCodalWatchlist.createdAt)),
    db
      .select({
        symbol: schema.pgCodalLetters.symbol,
        cnt: sql<number>`count(*)::int`,
      })
      .from(schema.pgCodalLetters)
      .where(eq(schema.pgCodalLetters.userId, authCtx.uid))
      .groupBy(schema.pgCodalLetters.symbol),
  ]);

  const countMap = new Map<string, number>();
  for (const c of counts) {
    countMap.set(c.symbol, Number(c.cnt || 0));
  }

  return rows.map((d) => ({
    id: d.id,
    symbol: d.symbol,
    companyName: d.companyName || undefined,
    source: (d.source || 'manual') as CodalWatchSymbolItem['source'],
    enabled: Boolean(d.enabled),
    lastSyncedAt: d.lastSyncedAt || undefined,
    lastSyncStatus: d.lastError ? 'error' : d.lastSyncedAt ? 'success' : 'idle',
    lastError: d.lastError || undefined,
    lettersCount: countMap.get(d.symbol) ?? 0,
    createdAt: d.createdAt.toISOString(),
  }));
}

export async function upsertCodalWatchSymbolInFirestore(
  item: CodalWatchSymbolItem,
  authCtx: FirestoreAuthContext
): Promise<void> {
  await ensureUserProfileDoc(authCtx);
  const cleanId = sanitizeFirestoreId(item.id);
  await db
    .insert(schema.pgCodalWatchlist)
    .values({
      userId: authCtx.uid,
      id: cleanId,
      symbol: String(item.symbol).slice(0, 40),
      companyName: item.companyName ? String(item.companyName).slice(0, 200) : null,
      source: item.source || 'manual',
      enabled: Boolean(item.enabled),
      lastSyncedAt: item.lastSyncedAt ? String(item.lastSyncedAt).slice(0, 64) : null,
      lastError: item.lastError ? String(item.lastError).slice(0, 500) : null,
    })
    .onConflictDoUpdate({
      target: [schema.pgCodalWatchlist.userId, schema.pgCodalWatchlist.id],
      set: {
        symbol: String(item.symbol).slice(0, 40),
        companyName: item.companyName ? String(item.companyName).slice(0, 200) : null,
        enabled: Boolean(item.enabled),
        lastSyncedAt: item.lastSyncedAt ? String(item.lastSyncedAt).slice(0, 64) : null,
        lastError: item.lastError ? String(item.lastError).slice(0, 500) : null,
        updatedAt: new Date(),
      },
    });
}

export async function deleteCodalWatchSymbolInFirestore(
  symbolId: string,
  authCtx: FirestoreAuthContext
): Promise<void> {
  const cleanId = sanitizeFirestoreId(symbolId);
  await db
    .delete(schema.pgCodalWatchlist)
    .where(
      and(eq(schema.pgCodalWatchlist.userId, authCtx.uid), eq(schema.pgCodalWatchlist.id, cleanId))
    );
}

export async function listCodalLettersFromFirestore(
  authCtx: FirestoreAuthContext,
  limitCount = 250
): Promise<CodalLetterItem[]> {
  await ensureUserProfileDoc(authCtx);
  const rows = await db
    .select()
    .from(schema.pgCodalLetters)
    .where(eq(schema.pgCodalLetters.userId, authCtx.uid))
    .limit(Math.max(1, Math.min(500, limitCount)));

  const letters: CodalLetterItem[] = rows.map((d) => ({
    id: d.id,
    tracingNo: Number(d.tracingNo),
    symbol: d.symbol,
    companyName: d.companyName || undefined,
    title: d.title,
    letterCode: d.letterCode || undefined,
    category: (d.category || 'OTHER') as CodalCategory,
    disclosureGroup: (d.disclosureGroup === 'A' || d.disclosureGroup === 'B'
      ? d.disclosureGroup
      : undefined) as 'A' | 'B' | undefined,
    publishedAtJalali: d.publishedAtJalali || undefined,
    publishedAtIso: d.publishedAtIso || undefined,
    isAudited: Boolean(d.isAudited),
    hasPdf: Boolean(d.hasPdf),
    hasExcel: Boolean(d.hasExcel),
    codalUrl: d.codalUrl,
    pdfUrl: d.pdfUrl || undefined,
    excelUrl: d.excelUrl || undefined,
    dataOrigin: (d.dataOrigin === 'MANUAL_CALIBRATION' ? 'MANUAL_CALIBRATION' : 'AUTOMATIC') as
      | 'AUTOMATIC'
      | 'MANUAL_CALIBRATION',
    freshness: (d.freshness || 'FRESH') as CodalFreshness,
    fetchedAt: d.fetchedAt,
    aiSummary: d.aiSummary || undefined,
  }));

  letters.sort((a, b) => {
    const ta = a.publishedAtIso ? Date.parse(a.publishedAtIso) : Date.parse(a.fetchedAt);
    const tb = b.publishedAtIso ? Date.parse(b.publishedAtIso) : Date.parse(b.fetchedAt);
    return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
  });
  return letters;
}

export async function upsertCodalLetterInFirestore(
  letter: CodalLetterItem,
  authCtx: FirestoreAuthContext
): Promise<'created' | 'updated'> {
  await ensureUserProfileDoc(authCtx);
  const cleanId = sanitizeFirestoreId(letter.id);
  const existing = await db
    .select({ id: schema.pgCodalLetters.id })
    .from(schema.pgCodalLetters)
    .where(and(eq(schema.pgCodalLetters.userId, authCtx.uid), eq(schema.pgCodalLetters.id, cleanId)))
    .limit(1);

  await db
    .insert(schema.pgCodalLetters)
    .values({
      userId: authCtx.uid,
      id: cleanId,
      tracingNo: Math.max(1, Math.floor(letter.tracingNo)),
      symbol: String(letter.symbol).slice(0, 40),
      companyName: letter.companyName ? String(letter.companyName).slice(0, 200) : null,
      title: String(letter.title).slice(0, 500),
      letterCode: letter.letterCode ? String(letter.letterCode).slice(0, 40) : null,
      category: letter.category || 'OTHER',
      disclosureGroup:
        letter.disclosureGroup === 'A' || letter.disclosureGroup === 'B'
          ? letter.disclosureGroup
          : null,
      publishedAtJalali: letter.publishedAtJalali ? String(letter.publishedAtJalali).slice(0, 64) : null,
      publishedAtIso: letter.publishedAtIso ? String(letter.publishedAtIso).slice(0, 64) : null,
      isAudited: Boolean(letter.isAudited),
      hasPdf: Boolean(letter.hasPdf),
      hasExcel: Boolean(letter.hasExcel),
      codalUrl: String(letter.codalUrl || '').slice(0, 512),
      pdfUrl: letter.pdfUrl ? String(letter.pdfUrl).slice(0, 512) : null,
      excelUrl: letter.excelUrl ? String(letter.excelUrl).slice(0, 512) : null,
      dataOrigin: letter.dataOrigin === 'MANUAL_CALIBRATION' ? 'MANUAL_CALIBRATION' : 'AUTOMATIC',
      freshness: letter.freshness || 'FRESH',
      fetchedAt: String(letter.fetchedAt || new Date().toISOString()).slice(0, 64),
      aiSummary: letter.aiSummary ? String(letter.aiSummary).slice(0, 3500) : null,
    })
    .onConflictDoUpdate({
      target: [schema.pgCodalLetters.userId, schema.pgCodalLetters.id],
      set: {
        title: String(letter.title).slice(0, 500),
        companyName: letter.companyName ? String(letter.companyName).slice(0, 200) : null,
        category: letter.category || 'OTHER',
        freshness: letter.freshness || 'FRESH',
        fetchedAt: String(letter.fetchedAt || new Date().toISOString()).slice(0, 64),
        ...(letter.aiSummary ? { aiSummary: String(letter.aiSummary).slice(0, 3500) } : {}),
        updatedAt: new Date(),
      },
    });

  return existing.length > 0 ? 'updated' : 'created';
}

export async function updateCodalLetterAiSummaryInFirestore(
  letterId: string,
  aiSummary: string,
  authCtx: FirestoreAuthContext
): Promise<void> {
  const cleanId = sanitizeFirestoreId(letterId);
  await db
    .update(schema.pgCodalLetters)
    .set({ aiSummary: String(aiSummary || '').slice(0, 3500), updatedAt: new Date() })
    .where(and(eq(schema.pgCodalLetters.userId, authCtx.uid), eq(schema.pgCodalLetters.id, cleanId)));
}

export async function updateReportCodalVerificationInFirestore(
  report: DailyReport,
  authCtx: FirestoreAuthContext
): Promise<void> {
  await updateReportMarketComparisonInFirestore(report, authCtx);
}
