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
    evaluationStatus: text('evaluation_status').default('pending_horizon').notNull(), // 'evaluated' | 'pending_horizon' | 'skipped_holiday'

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
}));

