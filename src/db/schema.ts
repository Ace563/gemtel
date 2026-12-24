import { relations } from 'drizzle-orm';
import {
  pgTable,
  serial,
  text,
  integer,
  real,
  boolean,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  uid: text('uid').primaryKey(),
  email: text('email').notNull(),
  displayName: text('display_name'),
  dismissedDefaultWebSource: boolean('dismissed_default_web_source').default(false).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const marketSnapshots = pgTable(
  'market_snapshots',
  {
    id: serial('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.uid, { onDelete: 'cascade' }),
    reportId: text('report_id').notNull(),
    periodLabel: text('period_label').notNull(),
    reportTimestamp: timestamp('report_timestamp').notNull(),

    // Consensus scores extracted from Gemini report (-100 to +100)
    bourseScore: real('bourse_score').notNull(),
    goldFxScore: real('gold_fx_score').notNull(),
    macroRiskScore: real('macro_risk_score').notNull(),
    leadingSector: text('leading_sector'),

    // Realized End-of-Day market returns (%) after the report
    tedpixChangePct: real('tedpix_change_pct'),
    equalWeightChangePct: real('equal_weight_change_pct'),
    isBourseClosed: boolean('is_bourse_closed').default(false).notNull(),
    usdFreeChangePct: real('usd_free_change_pct'),
    gold18kChangePct: real('gold_18k_change_pct'),

    actualSource: text('actual_source').default('consensus_fallback').notNull(), // 'manual_eod' | 'api' | 'consensus_fallback'
    dataOrigin: text('data_origin').default('AUTOMATIC').notNull(), // 'AUTOMATIC' | 'MANUAL_CALIBRATION'
    algorithmVersion: text('algorithm_version').default('phase1_v1').notNull(),
    bourseSessionStatus: text('bourse_session_status').default('UNKNOWN').notNull(), // 'OPEN' | 'CLOSED' | 'UNKNOWN'
    bourseDataAt: timestamp('bourse_data_at'),
    bourseFreshness: text('bourse_freshness').default('UNAVAILABLE').notNull(), // 'ACTIVE' | 'STALE' | 'UNAVAILABLE'
    goldFxDataAt: timestamp('gold_fx_data_at'),
    goldFxFreshness: text('gold_fx_freshness').default('UNAVAILABLE').notNull(), // 'ACTIVE' | 'STALE' | 'UNAVAILABLE'
    memorySummary: text('memory_summary').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => ({
    userReportIdx: uniqueIndex('idx_snapshots_user_report').on(t.userId, t.reportId),
  })
);

export const channelEvaluations = pgTable(
  'channel_evaluations',
  {
    id: serial('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.uid, { onDelete: 'cascade' }),
    reportId: text('report_id').notNull(),
    channelId: text('channel_id').notNull(),
    channelTitle: text('channel_title').notNull(),

    horizon: text('horizon').default('24h').notNull(), // '24h' | '3d' | '7d'
    horizonWeight: real('horizon_weight').default(0.5).notNull(), // 0.5 | 0.3 | 0.2
    evaluationStatus: text('evaluation_status').default('PENDING').notNull(), // 'PENDING' | 'MISSING_DATA' | 'COMPLETED' | 'INVALID'
    dataOrigin: text('data_origin').default('AUTOMATIC').notNull(), // 'AUTOMATIC' | 'MANUAL_CALIBRATION'
    algorithmVersion: text('algorithm_version').default('phase1_v1').notNull(),
    retryCount: integer('retry_count').default(0).notNull(),
    lastErrorCategory: text('last_error_category'), // 'DB_ERROR' | 'MARKET_FEED_ERROR' | 'SCORING_ERROR' | null

    messageCount: integer('message_count').notNull(),
    bourseStance: real('bourse_stance'), // -1 to +1 (null if channel did not opine)
    goldFxStance: real('gold_fx_stance'), // -1 to +1
    macroStance: real('macro_stance'), // -1 to +1

    realizedBoursePct: real('realized_bourse_pct'),
    realizedGoldFxPct: real('realized_gold_fx_pct'),

    isContrarianHit: boolean('is_contrarian_hit').default(false).notNull(),
    boursePeriodScore: real('bourse_period_score'), // 0 to 100
    goldFxPeriodScore: real('gold_fx_period_score'), // 0 to 100
    macroPeriodScore: real('macro_period_score'), // 0 to 100
    periodAccuracyScore: real('period_accuracy_score'), // 0 to 100

    reportTimestamp: timestamp('report_timestamp').notNull(),
    evaluationStartedAt: timestamp('evaluation_started_at'),
    baselinePriceAt: timestamp('baseline_price_at'),
    targetPriceAt: timestamp('target_price_at'),
    evaluatedAt: timestamp('evaluated_at').defaultNow().notNull(),
  },
  (t) => ({
    evalUniqueIdx: uniqueIndex('idx_eval_unique').on(
      t.userId,
      t.reportId,
      t.channelId,
      t.horizon
    ),
  })
);

export const channelScores = pgTable(
  'channel_scores',
  {
    id: serial('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.uid, { onDelete: 'cascade' }),
    channelId: text('channel_id').notNull(),
    channelTitle: text('channel_title').notNull(),

    overallScore: real('overall_score').notNull(), // 0 to 100 (Bayesian adjusted)
    previousOverallScore: real('previous_overall_score'),
    bourseScore: real('bourse_score').notNull(),
    goldFxScore: real('gold_fx_score').notNull(),
    macroScore: real('macro_score').notNull(),

    directionalHitRate: real('directional_hit_rate').notNull(),
    evaluatedSignals: real('evaluated_signals').notNull(),
    bourseSignals: real('bourse_signals').notNull(),
    goldFxSignals: real('gold_fx_signals').notNull(),

    confidenceTier: text('confidence_tier').notNull(), // 'provisional' | 'verified'
    bourseConfidenceTier: text('bourse_confidence_tier').notNull(),
    goldFxConfidenceTier: text('gold_fx_confidence_tier').notNull(),

    dominantBias: text('dominant_bias').notNull(), // 'bullish' | 'bearish' | 'neutral'
    promptWeight: real('prompt_weight').notNull(), // 0.2 to 1.5
    boursePromptWeight: real('bourse_prompt_weight').notNull(), // 0.2 to 1.5
    goldFxPromptWeight: real('gold_fx_prompt_weight').notNull(), // 0.2 to 1.5

    lastEvaluatedAt: timestamp('last_evaluated_at').defaultNow().notNull(),
  },
  (t) => ({
    userChannelIdx: uniqueIndex('idx_scores_user_channel').on(t.userId, t.channelId),
  })
);

export const paperPortfolios = pgTable('paper_portfolios', {
  id: serial('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .unique()
    .references(() => users.uid, { onDelete: 'cascade' }),
  initialCash: real('initial_cash').default(1_000_000_000).notNull(),
  cash: real('cash').default(1_000_000_000).notNull(),
  minVolumeRatio: real('min_volume_ratio').default(0.25).notNull(), // 25% of 20-day average volume
  stopLossPct: real('stop_loss_pct').default(0.05).notNull(),
  takeProfitPct: real('take_profit_pct').default(0.15).notNull(),
  trailingPct: real('trailing_pct').default(0.05).notNull(),
  autoSignalOrdersEnabled: boolean('auto_signal_orders_enabled').default(true).notNull(),
  executeAfter1230Only: boolean('execute_after_1230_only').default(true).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const paperPositions = pgTable(
  'paper_positions',
  {
    id: serial('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.uid, { onDelete: 'cascade' }),
    symbol: text('symbol').notNull(),
    assetClass: text('asset_class').default('stock').notNull(), // 'stock' | 'etf' | 'gold_fx'
    quantity: integer('quantity').notNull(),
    avgEntryPrice: real('avg_entry_price').notNull(),
    entryFee: real('entry_fee').default(0).notNull(),
    currentPrice: real('current_price').notNull(),
    stopLossPrice: real('stop_loss_price').notNull(),
    takeProfitPrice: real('take_profit_price').notNull(),
    highestPriceSeen: real('highest_price_seen').notNull(),
    unrealizedPnl: real('unrealized_pnl').default(0).notNull(),
    unrealizedPnlPct: real('unrealized_pnl_pct').default(0).notNull(),
    openedAt: timestamp('opened_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => ({
    userSymbolIdx: uniqueIndex('idx_paper_positions_user_symbol').on(t.userId, t.symbol),
  })
);

export const paperOrders = pgTable('paper_orders', {
  id: serial('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.uid, { onDelete: 'cascade' }),
  symbol: text('symbol').notNull(),
  assetClass: text('asset_class').default('stock').notNull(), // 'stock' | 'etf' | 'gold_fx'
  side: text('side').notNull(), // 'BUY' | 'SELL'
  status: text('status').default('PENDING').notNull(), // 'PENDING' | 'FILLED' | 'REJECTED_ILLIQUID' | 'CANCELED'
  source: text('source').default('manual').notNull(), // 'auto_signal' | 'manual'
  sourceReportId: text('source_report_id'),
  requestedAmount: real('requested_amount').default(0).notNull(),
  executedPrice: real('executed_price'),
  quantity: integer('quantity'),
  commissionPaid: real('commission_paid'),
  observedVolume: real('observed_volume'),
  avgVolume20d: real('avg_volume_20d'),
  volumeRatio: real('volume_ratio'),
  executionNote: text('execution_note'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  executedAt: timestamp('executed_at'),
});

export const paperTradesHistory = pgTable('paper_trades_history', {
  id: serial('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.uid, { onDelete: 'cascade' }),
  symbol: text('symbol').notNull(),
  assetClass: text('asset_class').default('stock').notNull(),
  quantity: integer('quantity').notNull(),
  entryPrice: real('entry_price').notNull(),
  exitPrice: real('exit_price').notNull(),
  totalCommission: real('total_commission').notNull(),
  netPnl: real('net_pnl').notNull(),
  netPnlPct: real('net_pnl_pct').notNull(),
  exitReason: text('exit_reason').notNull(), // 'TAKE_PROFIT' | 'STOP_LOSS' | 'SIGNAL_SELL'
  executionNote: text('execution_note'),
  openedAt: timestamp('opened_at').notNull(),
  closedAt: timestamp('closed_at').defaultNow().notNull(),
});

export const autoScheduleConfigs = pgTable('auto_schedule_configs', {
  id: serial('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .unique()
    .references(() => users.uid, { onDelete: 'cascade' }),
  newsSyncEnabled: boolean('news_sync_enabled').default(true).notNull(),
  newsSyncIntervalHours: integer('news_sync_interval_hours').default(3).notNull(),
  dailyEnabled: boolean('daily_enabled').default(true).notNull(),
  dailyHour: integer('daily_hour').default(22).notNull(),
  dailyMinute: integer('daily_minute').default(0).notNull(),
  weeklyEnabled: boolean('weekly_enabled').default(true).notNull(),
  weeklyWeekday: integer('weekly_weekday').default(5).notNull(), // 5 = Friday
  weeklyHour: integer('weekly_hour').default(22).notNull(),
  weeklyMinute: integer('weekly_minute').default(15).notNull(),
  monthlyEnabled: boolean('monthly_enabled').default(true).notNull(),
  monthlyJalaliDay: integer('monthly_jalali_day').default(1).notNull(),
  monthlyHour: integer('monthly_hour').default(22).notNull(),
  monthlyMinute: integer('monthly_minute').default(30).notNull(),
  syncSources: boolean('sync_sources').default(true).notNull(),
  runPaperTrading: boolean('run_paper_trading').default(true).notNull(),
  lastCheckedAt: timestamp('last_checked_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const autoScheduleRuns = pgTable(
  'auto_schedule_runs',
  {
    id: serial('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.uid, { onDelete: 'cascade' }),
    scheduleType: text('schedule_type').notNull(), // 'daily' | 'weekly' | 'monthly'
    periodKey: text('period_key').notNull(), // e.g. '2026-12-01', '1405-09'
    timeRange: text('time_range').notNull(), // '24H' | '7D' | '30D'
    triggerSource: text('trigger_source').notNull(), // 'server_cron' | 'cloud_scheduler' | 'browser_catchup' | 'manual'
    status: text('status').default('running').notNull(), // 'running' | 'completed' | 'failed'
    reportId: text('report_id'),
    newMessagesCount: integer('new_messages_count').default(0).notNull(),
    newWebArticlesCount: integer('new_web_articles_count').default(0).notNull(),
    paperSummary: text('paper_summary'),
    errorMessage: text('error_message'),
    startedAt: timestamp('started_at').defaultNow().notNull(),
    finishedAt: timestamp('finished_at'),
  },
  (t) => ({
    userSchedulePeriodIdx: uniqueIndex('idx_auto_schedule_unique').on(
      t.userId,
      t.scheduleType,
      t.periodKey
    ),
  })
);

export const chatSessions = pgTable('chat_sessions', {
  id: serial('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.uid, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  rolePreset: text('role_preset').default('bourse_analyst').notNull(),
  modelName: text('model_name').default('gemini-4-hydrogen').notNull(),
  contextScopeJson: text('context_scope_json').default('{}').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const chatMessages = pgTable('chat_messages', {
  id: serial('id').primaryKey(),
  sessionId: integer('session_id')
    .notNull()
    .references(() => chatSessions.id, { onDelete: 'cascade' }),
  userId: text('user_id')
    .notNull()
    .references(() => users.uid, { onDelete: 'cascade' }),
  role: text('role').notNull(), // 'user' | 'model'
  content: text('content').notNull(),
  modelUsed: text('model_used'),
  contextSummary: text('context_summary'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const codalLetterMetrics = pgTable(
  'codal_letter_metrics',
  {
    id: serial('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.uid, { onDelete: 'cascade' }),
    tracingNo: integer('tracing_no').notNull(),
    symbol: text('symbol').notNull(),
    companyName: text('company_name'),
    letterCode: text('letter_code'),
    category: text('category').notNull(), // 'material_disclosure' | 'monthly_activity' | 'financial_statement' | 'assembly_capital'
    disclosureGroup: text('disclosure_group'), // 'A' | 'B' | null
    title: text('title').notNull(),
    fiscalPeriod: text('fiscal_period'),
    publishedAtJalali: text('published_at_jalali'),
    publishedAt: timestamp('published_at'),
    isAudited: boolean('is_audited').default(false).notNull(),
    isEstimate: boolean('is_estimate').default(false).notNull(),
    monthlyRevenue: real('monthly_revenue'),
    cumulativeRevenue: real('cumulative_revenue'),
    revenueMomPct: real('revenue_mom_pct'),
    revenueYoyPct: real('revenue_yoy_pct'),
    epsReported: real('eps_reported'),
    epsChangePct: real('eps_change_pct'),
    dataOrigin: text('data_origin').default('AUTOMATIC').notNull(), // 'AUTOMATIC' | 'MANUAL_CALIBRATION'
    freshness: text('freshness').default('ACTIVE').notNull(), // 'ACTIVE' | 'STALE' | 'UNAVAILABLE'
    parserVersion: text('parser_version').default('codal_v1').notNull(),
    fetchedAt: timestamp('fetched_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => ({
    userTracingIdx: uniqueIndex('idx_codal_metrics_user_tracing').on(t.userId, t.tracingNo),
  })
);

export const brsapiServiceRegistry = pgTable('brsapi_service_registry', {
  serviceId: text('service_id').primaryKey(),
  displayNameFa: text('display_name_fa').notNull(),
  dailyLimit: integer('daily_limit').notNull(),
  reservedManual: integer('reserved_manual').default(0).notNull(),
  enabled: boolean('enabled').default(false).notNull(),
  phase: integer('phase').default(3).notNull(),
  cacheTtlMarketMs: integer('cache_ttl_market_ms').default(900_000).notNull(),
  cacheTtlOffHoursMs: integer('cache_ttl_off_hours_ms').default(21_600_000).notNull(),
  policyNote: text('policy_note').default('').notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const brsapiQuotaLedger = pgTable(
  'brsapi_quota_ledger',
  {
    id: serial('id').primaryKey(),
    serviceId: text('service_id')
      .notNull()
      .references(() => brsapiServiceRegistry.serviceId, { onDelete: 'cascade' }),
    tehranDateKey: text('tehran_date_key').notNull(),
    internalUsed: integer('internal_used').default(0).notNull(),
    internalAutoUsed: integer('internal_auto_used').default(0).notNull(),
    internalManualUsed: integer('internal_manual_used').default(0).notNull(),
    providerReportedUsed: integer('provider_reported_used'),
    providerReportedLimit: integer('provider_reported_limit'),
    driftCount: integer('drift_count').default(0).notNull(),
    effectiveUsed: integer('effective_used').default(0).notNull(),
    accountExp: text('account_exp'),
    lastRequestAt: timestamp('last_request_at'),
    lastSuccessAt: timestamp('last_success_at'),
    lastReconciledAt: timestamp('last_reconciled_at'),
    lastError: text('last_error'),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => ({
    serviceDayIdx: uniqueIndex('idx_brsapi_ledger_service_day').on(
      t.serviceId,
      t.tehranDateKey
    ),
  })
);

export const brsapiAccountRateState = pgTable('brsapi_account_rate_state', {
  id: text('id').primaryKey(),
  usage5min: integer('usage_5min').default(0).notNull(),
  usage5minLimit: integer('usage_5min_limit').default(300).notNull(),
  windowStartedAt: timestamp('window_started_at').defaultNow().notNull(),
  providerUsage5min: integer('provider_usage_5min'),
  providerUsage5minLimit: integer('provider_usage_5min_limit'),
  providerReconciledAt: timestamp('provider_reconciled_at'),
  lastOutboundAt: timestamp('last_outbound_at'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const brsapiRequestLog = pgTable('brsapi_request_log', {
  id: serial('id').primaryKey(),
  serviceId: text('service_id')
    .notNull()
    .references(() => brsapiServiceRegistry.serviceId, { onDelete: 'cascade' }),
  tehranDateKey: text('tehran_date_key').notNull(),
  mode: text('mode').notNull(), // 'auto' | 'manual'
  status: text('status').notNull(), // 'reserved' | 'succeeded' | 'failed' | 'timeout' | 'rate_limited'
  httpStatus: integer('http_status'),
  pageNumber: integer('page_number'),
  durationMs: integer('duration_ms'),
  syncId: text('sync_id'),
  errorSummary: text('error_summary'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  completedAt: timestamp('completed_at'),
});

export const brsapiCodalSyncState = pgTable('brsapi_codal_sync_state', {
  scopeKey: text('scope_key').primaryKey(),
  syncId: text('sync_id').notNull(),
  symbolFilter: text('symbol_filter'),
  lastCompletedPage: integer('last_completed_page').default(0).notNull(),
  totalPagesSeen: integer('total_pages_seen'),
  totalAnnouncementsSeen: integer('total_announcements_seen'),
  budgetEstimated: integer('budget_estimated').default(1).notNull(),
  requestsUsed: integer('requests_used').default(0).notNull(),
  status: text('status').default('idle').notNull(), // 'idle' | 'completed' | 'paused_budget' | 'paused_rate_limit' | 'error'
  stoppedReason: text('stopped_reason'),
  lastFetchedAt: timestamp('last_fetched_at'),
  nextRecommendedAt: timestamp('next_recommended_at'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const brsapiMarketIndicesCache = pgTable('brsapi_market_indices_cache', {
  id: text('id').primaryKey(),
  tedpixValue: real('tedpix_value'),
  tedpixChangePct: real('tedpix_change_pct'),
  equalWeightValue: real('equal_weight_value'),
  equalWeightChangePct: real('equal_weight_change_pct'),
  marketState: text('market_state'),
  sourceDate: text('source_date'),
  sourceTime: text('source_time'),
  marketValue: real('market_value'),
  tradeValue: real('trade_value'),
  tradeVolume: real('trade_volume'),
  tradeCount: integer('trade_count'),
  fetchedAt: timestamp('fetched_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const brsapiAllSymbolsMeta = pgTable('brsapi_all_symbols_meta', {
  id: text('id').primaryKey(),
  symbolCount: integer('symbol_count').default(0).notNull(),
  fetchedAt: timestamp('fetched_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const brsapiAllSymbolsCache = pgTable('brsapi_all_symbols_cache', {
  symbol: text('symbol').primaryKey(),
  rawSymbol: text('raw_symbol').notNull(),
  symbolName: text('symbol_name'),
  insCode: text('ins_code'),
  isin: text('isin'),
  sectorCode: text('sector_code'),
  sectorName: text('sector_name'),
  lastPrice: real('last_price'),
  closingPrice: real('closing_price'),
  yesterdayPrice: real('yesterday_price'),
  lastChangePct: real('last_change_pct'),
  closingChangePct: real('closing_change_pct'),
  dayVolume: real('day_volume'),
  dayValue: real('day_value'),
  tradesCount: integer('trades_count'),
  thresholdMin: real('threshold_min'),
  thresholdMax: real('threshold_max'),
  eps: real('eps'),
  pe: real('pe'),
  marketCap: real('market_cap'),
  sourceTime: text('source_time'),
  fetchedAt: timestamp('fetched_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// Phase 3/4 BrsApi.ir Caches (independent freshness & non-destructive upserts)
export const brsapiSymbolDetailCache = pgTable('brsapi_symbol_detail_cache', {
  symbol: text('symbol').primaryKey(),
  rawSymbol: text('raw_symbol').notNull(),
  insCode: text('ins_code'),
  isin: text('isin'),
  payloadJson: text('payload_json').notNull(),
  sourceDate: text('source_date'),
  sourceTime: text('source_time'),
  lastOrigin: text('last_origin').default('manual').notNull(),
  fetchedAt: timestamp('fetched_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const brsapiSymbolHistoryCache = pgTable('brsapi_symbol_history_cache', {
  symbol: text('symbol').primaryKey(),
  rawSymbol: text('raw_symbol').notNull(),
  insCode: text('ins_code'),
  isin: text('isin'),
  rowCount: integer('row_count').default(0).notNull(),
  lastMarketDate: text('last_market_date'),
  avgVolume20d: real('avg_volume_20d'),
  avgVolumeSampleCount: integer('avg_volume_sample_count').default(0).notNull(),
  avgVolumeStartDate: text('avg_volume_start_date'),
  avgVolumeEndDate: text('avg_volume_end_date'),
  avgVolumeUnit: text('avg_volume_unit').default('shares').notNull(),
  avgVolumeIsValid20d: boolean('avg_volume_is_valid_20d').default(false).notNull(),
  rowsJson: text('rows_json').notNull(),
  lastOrigin: text('last_origin').default('manual').notNull(),
  fetchedAt: timestamp('fetched_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const brsapiCandlestickCache = pgTable(
  'brsapi_candlestick_cache',
  {
    id: serial('id').primaryKey(),
    symbol: text('symbol').notNull(),
    rawSymbol: text('raw_symbol').notNull(),
    insCode: text('ins_code'),
    isin: text('isin'),
    candleType: integer('candle_type').default(3).notNull(),
    candleCount: integer('candle_count').default(0).notNull(),
    lastMarketDate: text('last_market_date'),
    candlesJson: text('candles_json').notNull(),
    lastOrigin: text('last_origin').default('manual').notNull(),
    fetchedAt: timestamp('fetched_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => ({
    symTypeIdx: uniqueIndex('idx_brsapi_candle_symbol_type').on(t.symbol, t.candleType),
  })
);

// Phase 4 Minimal Operational Tables for Recoverable Daily EOD Sync (no Quant/analytical tables)
export const brsapiEodConfig = pgTable('brsapi_eod_config', {
  id: text('id').primaryKey(), // 'default'
  enabled: boolean('enabled').default(true).notNull(),
  runHour: integer('run_hour').default(13).notNull(),
  runMinute: integer('run_minute').default(45).notNull(),
  holidaysJson: text('holidays_json').default('[]').notNull(), // YYYY-MM-DD (Asia/Tehran) array
  sessionOverridesJson: text('session_overrides_json').default('{}').notNull(), // { "YYYY-MM-DD": { closed?: boolean, runHour?: number, runMinute?: number, note?: string } }
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const brsapiEodRuns = pgTable('brsapi_eod_runs', {
  id: serial('id').primaryKey(),
  tehranDateKey: text('tehran_date_key').notNull(),
  runKind: text('run_kind').default('daily_auto').notNull(), // 'daily_auto' | 'manual_force'
  dailyUniqueKey: text('daily_unique_key').unique(), // set to tehranDateKey for daily_auto; NULL for manual_force
  triggerSource: text('trigger_source').default('server_cron').notNull(), // 'server_cron' | 'manual_now' | 'manual_force'
  triggeredByUid: text('triggered_by_uid'),
  status: text('status').default('in_progress').notNull(), // 'in_progress' | 'completed' | 'partial' | 'paused_budget' | 'paused_rate_limit' | 'skipped_not_configured' | 'skipped_holiday' | 'failed'
  errorCode: text('error_code'),
  errorMessage: text('error_message'),
  leaseOwner: text('lease_owner'),
  leaseExpiresAt: timestamp('lease_expires_at'),
  queueJson: text('queue_json').default('[]').notNull(),
  rejectedJson: text('rejected_json').default('[]').notNull(),
  summaryJson: text('summary_json').default('{}').notNull(),
  startedAt: timestamp('started_at').defaultNow().notNull(),
  finishedAt: timestamp('finished_at'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const brsapiEodRunItems = pgTable(
  'brsapi_eod_run_items',
  {
    id: serial('id').primaryKey(),
    runId: integer('run_id')
      .notNull()
      .references(() => brsapiEodRuns.id, { onDelete: 'cascade' }),
    symbol: text('symbol').notNull(),
    rawSymbol: text('raw_symbol').notNull(),
    insCode: text('ins_code'),
    isin: text('isin'),
    serviceId: text('service_id').notNull(), // 'TSETMC_Symbol' | 'TSETMC_History' | 'TSETMC_Candlestick'
    priorityRank: integer('priority_rank').default(0).notNull(),
    status: text('status').default('pending').notNull(), // 'pending' | 'cache_hit' | 'succeeded' | 'failed' | 'skipped_budget' | 'skipped_rate_limit' | 'skipped_timeout'
    httpStatus: integer('http_status'),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    fromCache: boolean('from_cache').default(false).notNull(),
    completedAt: timestamp('completed_at'),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => ({
    runSymSvcIdx: uniqueIndex('idx_brsapi_eod_item_unique').on(t.runId, t.symbol, t.serviceId),
  })
);

// Phase 3 Primary PostgreSQL Repositories (Migrated from Firestore)
export const pgChannels = pgTable(
  'pg_channels',
  {
    pk: serial('pk').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.uid, { onDelete: 'cascade' }),
    id: text('id').notNull(),
    username: text('username').notNull(),
    title: text('title').notNull(),
    category: text('category').default('BOURSE').notNull(),
    description: text('description'),
    enabled: boolean('enabled').default(true).notNull(),
    messagesCount: integer('messages_count').default(0).notNull(),
    status: text('status').default('idle').notNull(),
    errorMessage: text('error_message').default('').notNull(),
    lastFetchedAt: text('last_fetched_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => ({
    userDocIdx: uniqueIndex('idx_pg_channels_user_doc').on(t.userId, t.id),
  })
);

export const pgMessages = pgTable(
  'pg_messages',
  {
    pk: serial('pk').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.uid, { onDelete: 'cascade' }),
    id: text('id').notNull(),
    sourceId: text('source_id').notNull(),
    channelUsername: text('channel_username').notNull(),
    channelTitle: text('channel_title').notNull(),
    externalMessageId: text('external_message_id').notNull(),
    text: text('text').notNull(),
    publishedAt: text('published_at').notNull(),
    fetchedAt: text('fetched_at').notNull(),
    postUrl: text('post_url').notNull(),
    contentHash: text('content_hash').notNull(),
    sourceType: text('source_type').default('public_telegram').notNull(),
    mediaType: text('media_type').default('text'),
    views: text('views'),
    analysisSentiment: text('analysis_sentiment'),
    analysisScore: integer('analysis_score'),
    analysisCategory: text('analysis_category'),
    analysisSummary: text('analysis_summary'),
    analysisSignal: text('analysis_signal'),
    analysisRiskLevel: text('analysis_risk_level'),
    analysisIndustryFocus: text('analysis_industry_focus'),
    analyzedAt: text('analyzed_at'),
    analysisDetailsJson: text('analysis_details_json'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => ({
    userDocIdx: uniqueIndex('idx_pg_messages_user_doc').on(t.userId, t.id),
  })
);

export const pgReports = pgTable(
  'pg_reports',
  {
    pk: serial('pk').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.uid, { onDelete: 'cascade' }),
    id: text('id').notNull(),
    timeRange: text('time_range').default('24H').notNull(),
    generatedAt: text('generated_at').notNull(),
    messageCount: integer('message_count').default(0).notNull(),
    bourseScore: integer('bourse_score').default(0).notNull(),
    bourseSentiment: text('bourse_sentiment').default('NEUTRAL').notNull(),
    goldScore: integer('gold_score').default(0).notNull(),
    goldSentiment: text('gold_sentiment').default('NEUTRAL').notNull(),
    warRiskScore: integer('war_risk_score').default(40).notNull(),
    warRiskLevel: text('war_risk_level').default('MODERATE').notNull(),
    payloadJson: text('payload_json').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => ({
    userDocIdx: uniqueIndex('idx_pg_reports_user_doc').on(t.userId, t.id),
  })
);

export const pgSignals = pgTable(
  'pg_signals',
  {
    pk: serial('pk').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.uid, { onDelete: 'cascade' }),
    id: text('id').notNull(),
    reportId: text('report_id').notNull(),
    insight: text('insight').notNull(),
    category: text('category').default('BOURSE').notNull(),
    signalType: text('signal_type').default('WATCH').notNull(),
    independentSourcesCount: integer('independent_sources_count').default(1).notNull(),
    primaryMessageDocId: text('primary_message_doc_id').notNull(),
    primaryExternalMessageId: text('primary_external_message_id').notNull(),
    primaryChannelUsername: text('primary_channel_username').notNull(),
    primaryChannelTitle: text('primary_channel_title').notNull(),
    primaryPostUrl: text('primary_post_url').notNull(),
    primaryPublishedAt: text('primary_published_at').notNull(),
    primaryExcerpt: text('primary_excerpt').default('').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => ({
    userDocIdx: uniqueIndex('idx_pg_signals_user_doc').on(t.userId, t.id),
  })
);

export const pgYtChannels = pgTable(
  'pg_yt_channels',
  {
    pk: serial('pk').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.uid, { onDelete: 'cascade' }),
    id: text('id').notNull(),
    handle: text('handle').notNull(),
    channelId: text('channel_id'),
    title: text('title').notNull(),
    url: text('url').notNull(),
    enabled: boolean('enabled').default(true).notNull(),
    videosCount: integer('videos_count').default(0).notNull(),
    status: text('status').default('idle').notNull(),
    errorMessage: text('error_message').default('').notNull(),
    lastSync: text('last_sync'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => ({
    userDocIdx: uniqueIndex('idx_pg_yt_channels_user_doc').on(t.userId, t.id),
  })
);

export const pgYtVideos = pgTable(
  'pg_yt_videos',
  {
    pk: serial('pk').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.uid, { onDelete: 'cascade' }),
    id: text('id').notNull(),
    sourceChannelId: text('source_channel_id').notNull(),
    videoId: text('video_id').notNull(),
    channelHandle: text('channel_handle').notNull(),
    channelTitle: text('channel_title').notNull(),
    title: text('title').notNull(),
    url: text('url').notNull(),
    thumbnailUrl: text('thumbnail_url'),
    publishedLabel: text('published_label'),
    publishedAt: text('published_at'),
    daysAgo: integer('days_ago'),
    durationText: text('duration_text'),
    transcript: text('transcript'),
    transcriptSource: text('transcript_source'),
    marketRelevance: text('market_relevance'),
    relevanceReason: text('relevance_reason'),
    analysisSource: text('analysis_source'),
    analysisJson: text('analysis_json'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => ({
    userDocIdx: uniqueIndex('idx_pg_yt_videos_user_doc').on(t.userId, t.id),
  })
);

export const pgWebSources = pgTable(
  'pg_web_sources',
  {
    pk: serial('pk').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.uid, { onDelete: 'cascade' }),
    id: text('id').notNull(),
    url: text('url').notNull(),
    domain: text('domain').notNull(),
    title: text('title').notNull(),
    category: text('category').default('BOURSE').notNull(),
    feedUrl: text('feed_url'),
    wpCategoryId: text('wp_category_id'),
    extractorType: text('extractor_type').default('html_auto').notNull(),
    enabled: boolean('enabled').default(true).notNull(),
    articlesCount: integer('articles_count').default(0).notNull(),
    status: text('status').default('idle').notNull(),
    errorMessage: text('error_message').default('').notNull(),
    lastSync: text('last_sync'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => ({
    userDocIdx: uniqueIndex('idx_pg_web_sources_user_doc').on(t.userId, t.id),
  })
);

export const pgWebArticles = pgTable(
  'pg_web_articles',
  {
    pk: serial('pk').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.uid, { onDelete: 'cascade' }),
    id: text('id').notNull(),
    sourceId: text('source_id').notNull(),
    sourceDomain: text('source_domain').notNull(),
    sourceTitle: text('source_title').notNull(),
    title: text('title').notNull(),
    url: text('url').notNull(),
    publishedAt: text('published_at').notNull(),
    fetchedAt: text('fetched_at').notNull(),
    excerpt: text('excerpt').default('').notNull(),
    fullText: text('full_text').default('').notNull(),
    contentHash: text('content_hash').notNull(),
    extractionMethod: text('extraction_method').default('html').notNull(),
    analysisJson: text('analysis_json'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => ({
    userDocIdx: uniqueIndex('idx_pg_web_articles_user_doc').on(t.userId, t.id),
  })
);

export const pgSchedulerJobs = pgTable(
  'pg_scheduler_jobs',
  {
    pk: serial('pk').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.uid, { onDelete: 'cascade' }),
    id: text('id').notNull(),
    jobType: text('job_type').default('SCHEDULED_12H').notNull(),
    status: text('status').default('idle').notNull(),
    lockOwner: text('lock_owner'),
    lockedUntilMs: real('locked_until_ms').default(0).notNull(),
    lastRunId: text('last_run_id'),
    lastStartedAt: text('last_started_at'),
    lastFinishedAt: text('last_finished_at'),
    newMessagesCount: integer('new_messages_count').default(0).notNull(),
    duplicateMessagesCount: integer('duplicate_messages_count').default(0).notNull(),
    lastReportId: text('last_report_id'),
    lastError: text('last_error').default('').notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => ({
    userDocIdx: uniqueIndex('idx_pg_scheduler_jobs_user_doc').on(t.userId, t.id),
  })
);

export const pgOutboxItems = pgTable(
  'pg_outbox_items',
  {
    pk: serial('pk').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.uid, { onDelete: 'cascade' }),
    id: text('id').notNull(),
    reportId: text('report_id').notNull(),
    timeRange: text('time_range').default('24H').notNull(),
    status: text('status').default('pending').notNull(),
    attempts: integer('attempts').default(0).notNull(),
    maxRetries: integer('max_retries').default(5).notNull(),
    nextRetryAtMs: real('next_retry_at_ms').default(0).notNull(),
    leaseOwner: text('lease_owner'),
    leaseUntilMs: real('lease_until_ms').default(0).notNull(),
    payloadJson: text('payload_json').notNull(),
    lastError: text('last_error'),
    syncedAt: text('synced_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => ({
    userDocIdx: uniqueIndex('idx_pg_outbox_user_doc').on(t.userId, t.id),
  })
);

export const pgCodalWatchlist = pgTable(
  'pg_codal_watchlist',
  {
    pk: serial('pk').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.uid, { onDelete: 'cascade' }),
    id: text('id').notNull(),
    symbol: text('symbol').notNull(),
    companyName: text('company_name'),
    source: text('source').default('manual').notNull(),
    enabled: boolean('enabled').default(true).notNull(),
    lastSyncedAt: text('last_synced_at'),
    lastError: text('last_error'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => ({
    userDocIdx: uniqueIndex('idx_pg_codal_watch_user_doc').on(t.userId, t.id),
  })
);

export const pgCodalLetters = pgTable(
  'pg_codal_letters',
  {
    pk: serial('pk').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.uid, { onDelete: 'cascade' }),
    id: text('id').notNull(),
    tracingNo: integer('tracing_no').notNull(),
    symbol: text('symbol').notNull(),
    companyName: text('company_name'),
    title: text('title').notNull(),
    letterCode: text('letter_code'),
    category: text('category').default('OTHER').notNull(),
    disclosureGroup: text('disclosure_group'),
    publishedAtJalali: text('published_at_jalali'),
    publishedAtIso: text('published_at_iso'),
    isAudited: boolean('is_audited').default(false).notNull(),
    hasPdf: boolean('has_pdf').default(false).notNull(),
    hasExcel: boolean('has_excel').default(false).notNull(),
    codalUrl: text('codal_url').notNull(),
    pdfUrl: text('pdf_url'),
    excelUrl: text('excel_url'),
    dataOrigin: text('data_origin').default('AUTOMATIC').notNull(),
    freshness: text('freshness').default('FRESH').notNull(),
    fetchedAt: text('fetched_at').notNull(),
    aiSummary: text('ai_summary'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => ({
    userDocIdx: uniqueIndex('idx_pg_codal_letters_user_doc').on(t.userId, t.id),
  })
);

export const migrationRuns = pgTable('migration_runs', {
  id: serial('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.uid, { onDelete: 'cascade' }),
  direction: text('direction').default('firestore_to_postgres').notNull(),
  status: text('status').default('running').notNull(),
  totalRead: integer('total_read').default(0).notNull(),
  totalInserted: integer('total_inserted').default(0).notNull(),
  reportsJson: text('reports_json').default('[]').notNull(),
  error: text('error'),
  startedAt: timestamp('started_at').defaultNow().notNull(),
  finishedAt: timestamp('finished_at'),
});

export const usersRelations = relations(users, ({ many }) => ({
  marketSnapshots: many(marketSnapshots),
  channelEvaluations: many(channelEvaluations),
  channelScores: many(channelScores),
  paperPortfolios: many(paperPortfolios),
  paperPositions: many(paperPositions),
  paperOrders: many(paperOrders),
  paperTradesHistory: many(paperTradesHistory),
  autoScheduleConfigs: many(autoScheduleConfigs),
  autoScheduleRuns: many(autoScheduleRuns),
  chatSessions: many(chatSessions),
  codalLetterMetrics: many(codalLetterMetrics),
}));

// Deprecated legacy tables kept unreferenced only to preserve existing rows and allow non-interactive additive Drizzle pushes.
export const localSyncTokensLegacy = pgTable('local_sync_tokens', {
  id: serial('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.uid, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  label: text('label').default('deprecated').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  lastUsedAt: timestamp('last_used_at'),
  revokedAt: timestamp('revoked_at'),
});

export const tsetmcIndicesCacheLegacy = pgTable('tsetmc_indices_cache', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.uid, { onDelete: 'cascade' }),
  tedpixValue: real('tedpix_value'),
  tedpixChangePct: real('tedpix_change_pct'),
  equalWeightValue: real('equal_weight_value'),
  equalWeightChangePct: real('equal_weight_change_pct'),
  source: text('source').default('deprecated').notNull(),
  fetchedAt: timestamp('fetched_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const tsetmcTicksCacheLegacy = pgTable(
  'tsetmc_ticks_cache',
  {
    id: serial('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.uid, { onDelete: 'cascade' }),
    symbol: text('symbol').notNull(),
    symbolName: text('symbol_name'),
    insCode: text('ins_code'),
    lastPrice: real('last_price').notNull(),
    yesterdayPrice: real('yesterday_price'),
    changePct: real('change_pct'),
    dayVolume: real('day_volume').notNull(),
    avgVolume20d: real('avg_volume_20d').notNull(),
    thresholdMin: real('threshold_min').notNull(),
    thresholdMax: real('threshold_max').notNull(),
    source: text('source').default('deprecated').notNull(),
    fetchedAt: timestamp('fetched_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => ({
    userSymbolIdx: uniqueIndex('idx_tsetmc_ticks_user_symbol').on(t.userId, t.symbol),
  })
);


