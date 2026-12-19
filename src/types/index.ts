export type MarketCategory = 'BOURSE' | 'GOLD_CURRENCY' | 'POLITICAL_MACRO' | 'COMMODITIES';
export type Sentiment = 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'MIXED';
export type ActionableSignal = 'BUY' | 'SELL' | 'HOLD' | 'WATCH' | 'ALERT';
export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH';
export type WarRiskLevel = 'LOW' | 'MODERATE' | 'HIGH' | 'CRITICAL';
export type ReportTimeRange = '24H' | '7D' | '30D';
export type YouTubeTranscriptStatus = 'verified_transcript' | 'transcript_unavailable';
export type YouTubeAnalysisSource = 'captions' | 'gemini_video_url' | 'manual';
export type YouTubeMarketRelevance = 'relevant' | 'irrelevant' | 'pending';

export interface MarketSentimentDetail {
  sentiment: 'STRONG_BULLISH' | 'BULLISH' | 'NEUTRAL' | 'BEARISH' | 'STRONG_BEARISH';
  score: number; // -100 to +100
  description?: string;
}

export interface WarRiskDetail {
  level: WarRiskLevel;
  score: number; // 0 (Peace/calm) to 100 (Full war/crisis)
  statusText: string;
  impactOnBourse: string;
  impactOnGold: string;
}

export interface BourseMarketStatus {
  isOpen: boolean;
  isWeekendHoliday: boolean; // پنجشنبه و جمعه
  dayOfWeek: string;
  statusLabel: string;
  tradingContext: string;
}

export interface LeadingIndustry {
  name: string;
  reason: string;
  sentiment: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  inflowStatus: string;
  keyTickers: string[];
  saturdayOutlook: string;
}

export interface MessageAnalysis {
  sentiment: Sentiment;
  sentimentScore: number; // -100 to +100
  tickers: string[];
  category: MarketCategory;
  summary: string;
  keyPoints: string[];
  actionableSignal?: ActionableSignal;
  riskLevel: RiskLevel;
  politicalImpact?: string;
  industryFocus?: string;
  marketClosureNotice?: string;
  validityConfidence: number;
  analyzedAt: string;
}

export interface TelegramMessage {
  id: string;
  sourceId: string;
  channelUsername: string;
  channelTitle: string;
  externalMessageId: string;
  text: string;
  publishedAt: string;
  fetchedAt: string;
  postUrl: string;
  contentHash: string;
  sourceType: 'public_telegram' | 'manual';
  channel: string;
  timestamp: string;
  url?: string;
  sender?: string;
  mediaType?: 'text' | 'photo' | 'document';
  views?: string;
  analysis?: MessageAnalysis;
  isAnalyzing?: boolean;
}

export interface SyncResultPayload {
  success: boolean;
  newCount: number;
  duplicateCount: number;
  lastFetchedAt: string;
  status: 'success' | 'error';
  error: string | null;
  channel?: TrackedChannel;
  message?: string;
}

export type WebSourceExtractorType = 'rss' | 'wp_json' | 'html_auto';
export type WebExtractionMethod = 'rss' | 'wp_json' | 'html' | 'manual_url';

export interface ReportEvidenceSource {
  sourceKind?: 'telegram' | 'web' | 'youtube';
  messageDocId?: string;
  articleDocId?: string;
  externalMessageId?: string;
  channelTitle: string;
  channelUsername: string;
  postUrl: string;
  publishedAt: string;
  excerpt?: string;
}

export interface WebSource {
  id: string;
  url: string;
  domain: string;
  title: string;
  category: MarketCategory;
  feedUrl?: string;
  wpCategoryId?: string;
  extractorType: WebSourceExtractorType;
  enabled: boolean;
  articlesCount: number;
  status: 'idle' | 'syncing' | 'success' | 'error';
  errorMessage?: string;
  lastSync?: string;
}

export interface WebArticleAnalysis {
  bourseSentiment: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  bourseScore: number;
  goldSentiment: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  goldScore: number;
  warRiskLevel: WarRiskLevel;
  warRiskSummary: string;
  summary: string;
  keyForecasts: string[];
  mentionedTickers: string[];
  focusedIndustry?: string;
  analyzedAt: string;
}

export interface WebArticle {
  id: string;
  sourceId: string;
  sourceDomain: string;
  sourceTitle: string;
  title: string;
  url: string;
  publishedAt: string;
  daysAgo: number;
  fetchedAt: string;
  contentText: string;
  contentHash: string;
  extractionMethod: WebExtractionMethod;
  analysis?: WebArticleAnalysis;
  isAnalyzing?: boolean;
}

export interface SignalInsightWithEvidence {
  id?: string;
  insight: string;
  category: MarketCategory;
  signalType: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'WATCH';
  independentSourcesCount: number;
  evidence: ReportEvidenceSource[];
}

export interface YouTubeChannel {
  id: string;
  handle: string;
  title: string;
  url: string;
  channelId?: string;
  avatarUrl?: string;
  enabled: boolean;
  lastSync?: string;
  videosCount: number;
  status: 'idle' | 'syncing' | 'success' | 'error';
  errorMessage?: string;
}

export interface YouTubeVideoAnalysis {
  bourseSentiment: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  bourseScore: number;
  goldSentiment: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  goldScore: number;
  warRiskLevel: WarRiskLevel;
  warRiskSummary: string;
  summary: string;
  keyForecasts: string[];
  mentionedTickers: string[];
  focusedIndustry?: string;
  analyzedAt: string;
}

export interface YouTubeVideo {
  id: string;
  sourceChannelId?: string;
  channelHandle: string;
  channelTitle: string;
  title: string;
  url: string;
  publishedAt: string;
  publishedIso?: string;
  daysAgo: number;
  thumbnailUrl?: string;
  hasTranscript: boolean;
  transcriptStatus: YouTubeTranscriptStatus;
  transcriptText?: string;
  marketRelevance?: YouTubeMarketRelevance;
  relevanceReason?: string;
  analysisSource?: YouTubeAnalysisSource;
  analysis?: YouTubeVideoAnalysis;
  isAnalyzing?: boolean;
}

export interface HotTicker {
  ticker: string;
  name?: string;
  sentiment: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  mentionsCount: number;
  independentSourcesCount?: number;
  keyReason: string;
  outlook: string;
  sources?: ReportEvidenceSource[];
}

export type TickerRealityAlignment =
  | 'ALIGNED_VOLUME_CONFIRMED'
  | 'ALIGNED_WEAK_VOLUME'
  | 'DIVERGENT'
  | 'NEUTRAL_REALITY'
  | 'UNAVAILABLE';

export interface HotTickerMarketComparison {
  ticker: string;
  symbolName?: string;
  lastPrice: number | null;
  yesterdayPrice?: number | null;
  changePct: number | null;
  dayVolume: number | null;
  avgVolume20d: number | null;
  volumeRatio: number | null;
  alignment: TickerRealityAlignment;
  alignmentNote: string;
  source?: 'tsetmc_live' | 'unavailable';
}

export interface MarketDivergenceWarning {
  hasDivergence: boolean;
  severity: 'NONE' | 'MODERATE' | 'HIGH';
  headline: string;
  details: string;
}

export interface ReportMarketComparison {
  fetchedAt: string;
  isBourseClosed: boolean;
  tedpixValue: number | null;
  tedpixChangePct: number | null;
  equalWeightValue: number | null;
  equalWeightChangePct: number | null;
  goldEtfSymbol?: string | null;
  goldEtfChangePct?: number | null;
  usdFreePrice?: number | null;
  usdFreeChangePct: number | null;
  gold18kPrice?: number | null;
  gold18kChangePct: number | null;
  goldFxSource: 'tgju_live' | 'gold_etf_proxy' | 'unavailable';
  bourseDivergence: MarketDivergenceWarning;
  goldDivergence: MarketDivergenceWarning;
  tickerComparisons: HotTickerMarketComparison[];
}

export interface DailyReport {
  id: string;
  date: string;
  period: '12_HOURS' | 'DAILY' | 'WEEKLY' | 'MONTHLY';
  timeRange: ReportTimeRange;
  title: string;
  totalMessagesAnalyzed: number;
  totalVideosAnalyzed: number;
  totalWebArticlesAnalyzed?: number;
  inputSignature?: string;
  cached?: boolean;
  stagedSummarizationUsed?: boolean;
  bourseMarketStatus: BourseMarketStatus;
  leadingIndustry: LeadingIndustry;
  bourseSentiment: MarketSentimentDetail;
  goldSentiment: MarketSentimentDetail;
  warRiskIndex: WarRiskDetail;
  executiveSummary: string;
  marketBreakdown: {
    bourseSummary: string;
    goldCurrencySummary: string;
    politicalEconomySummary: string;
  };
  signalsAndInsights: SignalInsightWithEvidence[];
  hotTickers: HotTicker[];
  signalsSummary: {
    bourseBullishCount: number;
    bourseBearishCount: number;
    goldBullishCount: number;
    goldBearishCount: number;
  };
  geopoliticalRisks: string[];
  topOpportunities: string[];
  tomorrowWatchlist: string[];
  actionableStrategy: string;
  youtubeSourcesAnalyzed?: Array<{
    channel: string;
    videoTitle: string;
    publishedAt: string;
    videoUrl?: string;
    analysisSource?: YouTubeAnalysisSource;
  }>;
  webSourcesAnalyzed?: Array<{
    sourceTitle: string;
    sourceDomain: string;
    articleTitle: string;
    publishedAt: string;
    articleUrl: string;
  }>;
  channelStances?: ExtractedChannelStance[];
  marketComparison?: ReportMarketComparison;
  generatedAt: string;
}

export interface ExtractedChannelStance {
  channelId: string;
  channelTitle: string;
  messageCount: number;
  bourseStance: number | null;
  goldFxStance: number | null;
  macroStance: number | null;
}

export interface MarketSnapshotItem {
  id: number;
  userId: string;
  reportId: string;
  periodLabel: string;
  reportTimestamp: string;
  bourseScore: number;
  goldFxScore: number;
  macroRiskScore: number;
  leadingSector: string | null;
  tedpixChangePct: number | null;
  equalWeightChangePct: number | null;
  isBourseClosed: boolean;
  usdFreeChangePct: number | null;
  gold18kChangePct: number | null;
  actualSource: 'manual_eod' | 'api' | 'consensus_fallback';
  memorySummary: string;
  createdAt: string;
}

export interface ChannelScoreItem {
  id: number;
  userId: string;
  channelId: string;
  channelTitle: string;
  overallScore: number;
  previousOverallScore: number | null;
  bourseScore: number;
  goldFxScore: number;
  macroScore: number;
  directionalHitRate: number;
  evaluatedSignals: number;
  bourseSignals: number;
  goldFxSignals: number;
  confidenceTier: 'provisional' | 'verified';
  bourseConfidenceTier: 'provisional' | 'verified';
  goldFxConfidenceTier: 'provisional' | 'verified';
  dominantBias: 'bullish' | 'bearish' | 'neutral';
  promptWeight: number;
  boursePromptWeight: number;
  goldFxPromptWeight: number;
  lastEvaluatedAt: string;
}

export interface ChannelEvaluationHistoryItem {
  id: number;
  reportId: string;
  periodLabel: string | null;
  horizon: '24h' | '3d' | '7d';
  evaluationStatus: 'evaluated' | 'pending_horizon' | 'skipped_holiday';
  messageCount: number;
  bourseStance: number | null;
  goldFxStance: number | null;
  macroStance: number | null;
  realizedBoursePct: number | null;
  realizedGoldFxPct: number | null;
  isContrarianHit: boolean;
  boursePeriodScore: number | null;
  goldFxPeriodScore: number | null;
  macroPeriodScore: number | null;
  periodAccuracyScore: number | null;
  actualSource: string | null;
  reportTimestamp: string;
}

export interface AnalyticsOverviewResponse {
  isEmpty: boolean;
  latestSnapshot: MarketSnapshotItem | null;
  trendDelta: {
    bourseDelta: number;
    goldFxDelta: number;
    macroRiskDelta: number;
    leadingSector: string;
    previousLeadingSector: string | null;
  } | null;
  snapshots: MarketSnapshotItem[];
  channels: ChannelScoreItem[];
}

export interface TrackedChannel {
  id: string;
  username: string;
  title: string;
  category: MarketCategory;
  description?: string;
  enabled: boolean;
  lastSync?: string;
  lastFetchedAt?: string;
  messagesCount: number;
  status: 'idle' | 'syncing' | 'success' | 'error';
  errorMessage?: string;
  avatarColor?: string;
}

export interface SchedulerJobState {
  id: string;
  jobType: 'SCHEDULED_12H';
  status: 'idle' | 'running' | 'completed' | 'failed';
  lockOwner?: string;
  lockedUntilMs: number;
  lastRunId?: string;
  lastStartedAt?: string;
  lastFinishedAt?: string;
  newMessagesCount: number;
  duplicateMessagesCount: number;
  lastReportId?: string;
  lastError?: string;
}

export type PaperAssetClass = 'stock' | 'etf' | 'gold_fx';
export type PaperOrderSide = 'BUY' | 'SELL';
export type PaperOrderStatus = 'PENDING' | 'FILLED' | 'REJECTED_ILLIQUID' | 'CANCELED';
export type PaperOrderSource = 'auto_signal' | 'manual';
export type PaperExitReason = 'TAKE_PROFIT' | 'STOP_LOSS' | 'SIGNAL_SELL';

export interface PaperPortfolio {
  id: number;
  userId: string;
  initialCash: number;
  cash: number;
  minVolumeRatio: number;
  stopLossPct: number;
  takeProfitPct: number;
  trailingPct: number;
  autoSignalOrdersEnabled: boolean;
  executeAfter1230Only: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PaperPosition {
  id: number;
  userId: string;
  symbol: string;
  assetClass: PaperAssetClass;
  quantity: number;
  avgEntryPrice: number;
  entryFee: number;
  currentPrice: number;
  stopLossPrice: number;
  takeProfitPrice: number;
  highestPriceSeen: number;
  unrealizedPnl: number;
  unrealizedPnlPct: number;
  openedAt: string;
  updatedAt: string;
}

export interface PaperOrder {
  id: number;
  userId: string;
  symbol: string;
  assetClass: PaperAssetClass;
  side: PaperOrderSide;
  status: PaperOrderStatus;
  source: PaperOrderSource;
  sourceReportId: string | null;
  requestedAmount: number;
  executedPrice: number | null;
  quantity: number | null;
  commissionPaid: number | null;
  observedVolume: number | null;
  avgVolume20d: number | null;
  volumeRatio: number | null;
  executionNote: string | null;
  createdAt: string;
  executedAt: string | null;
}

export interface PaperTradeHistoryItem {
  id: number;
  userId: string;
  symbol: string;
  assetClass: PaperAssetClass;
  quantity: number;
  entryPrice: number;
  exitPrice: number;
  totalCommission: number;
  netPnl: number;
  netPnlPct: number;
  exitReason: PaperExitReason;
  executionNote?: string | null;
  openedAt: string;
  closedAt: string;
}

export interface PaperMarketTick {
  symbol: string;
  symbolName?: string;
  lastPrice: number;
  yesterdayPrice?: number;
  changePct?: number;
  avgVolume20d: number;
  dayVolume: number;
  thresholdMin: number;
  thresholdMax: number;
  source?: 'tsetmc_live' | 'manual';
  fetchedAt?: string;
}

export interface TehranClockStatus {
  tehranTimeLabel: string;
  tehranHour: number;
  tehranMinute: number;
  isAfter1230: boolean;
  isWeekendHoliday: boolean;
}

export interface PaperDashboardState {
  portfolio: PaperPortfolio;
  positions: PaperPosition[];
  orders: PaperOrder[];
  history: PaperTradeHistoryItem[];
  tehranClock: TehranClockStatus;
}

export type AutoScheduleType = 'news_sync' | 'daily' | 'weekly' | 'monthly';
export type AutoScheduleTriggerSource =
  | 'server_cron'
  | 'cloud_scheduler'
  | 'browser_catchup'
  | 'manual';

export interface AutoScheduleConfig {
  id: number;
  userId: string;
  newsSyncEnabled: boolean;
  newsSyncIntervalHours: number;
  dailyEnabled: boolean;
  dailyHour: number;
  dailyMinute: number;
  weeklyEnabled: boolean;
  weeklyWeekday: number;
  weeklyHour: number;
  weeklyMinute: number;
  monthlyEnabled: boolean;
  monthlyJalaliDay: number;
  monthlyHour: number;
  monthlyMinute: number;
  syncSources: boolean;
  runPaperTrading: boolean;
  lastCheckedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AutoScheduleRunItem {
  id: number;
  userId: string;
  scheduleType: AutoScheduleType;
  periodKey: string;
  timeRange: ReportTimeRange;
  triggerSource: AutoScheduleTriggerSource;
  status: 'running' | 'completed' | 'failed';
  reportId: string | null;
  newMessagesCount: number;
  newWebArticlesCount: number;
  paperSummary: string | null;
  errorMessage: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface AutoScheduleOverview {
  config: AutoScheduleConfig;
  runs: AutoScheduleRunItem[];
  tehranNow: {
    tehranTimeLabel: string;
    jalaliDateLabel: string;
    jalaliYear: number;
    jalaliMonth: number;
    jalaliDay: number;
    weekdayIndex: number;
    weekdayLabelFa: string;
  };
  nextRuns: {
    newsSync: string;
    daily: string;
    weekly: string;
    monthly: string;
  };
}

export type ChatRolePreset = 'bourse_analyst' | 'gold_macro' | 'credibility_auditor';
export type ChatModelChoice = 'gemini-4-hydrogen' | 'gemini-3.5-flash-lite';

export interface ChatContextScope {
  includeReports: boolean;
  includeMessages: boolean;
  includeYouTubeWeb: boolean;
  includeAnalytics: boolean;
  includePaper: boolean;
}

export interface ChatSessionItem {
  id: number;
  userId: string;
  title: string;
  rolePreset: ChatRolePreset;
  modelName: ChatModelChoice;
  contextScope: ChatContextScope;
  createdAt: string;
  updatedAt: string;
  lastMessagePreview?: string;
}

export interface ChatMessageItem {
  id: number;
  sessionId: number;
  role: 'user' | 'model';
  content: string;
  modelUsed: string | null;
  contextSummary: string | null;
  createdAt: string;
}

export interface AudioTranscriptionResult {
  transcript: string;
  modelUsed: string;
  fileName: string;
  mimeType: string;
  charCount: number;
}

