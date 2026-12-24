import { Router, type Request, type Response } from 'express';
import { desc, eq, sql } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import * as schema from '../src/db/schema.ts';
import type {
  MigrationCollectionReport,
  MigrationStatusResponse,
} from '../src/types/index.ts';
import * as fsStore from './firestoreStore.ts';
import * as pgStore from './pgStore.ts';
import { asyncHandler } from './utils.ts';

interface AuthenticatedRequest extends Request {
  authCtx?: fsStore.FirestoreAuthContext;
}

export default function createMigrationRouter(requireFirebaseAuth: any) {
  const router = Router();

  router.get(
    '/status',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const authCtx = req.authCtx!;
      await pgStore.ensureUserProfileDoc(authCtx);

      const [
        lastRunRows,
        ch,
        msg,
        rep,
        sig,
        ytCh,
        ytVid,
        webSrc,
        webArt,
        codalWatch,
        codalLet,
      ] = await Promise.all([
        db
          .select()
          .from(schema.migrationRuns)
          .where(eq(schema.migrationRuns.userId, authCtx.uid))
          .orderBy(desc(schema.migrationRuns.startedAt))
          .limit(1),
        db.select({ cnt: sql<number>`count(*)::int` }).from(schema.pgChannels).where(eq(schema.pgChannels.userId, authCtx.uid)),
        db.select({ cnt: sql<number>`count(*)::int` }).from(schema.pgMessages).where(eq(schema.pgMessages.userId, authCtx.uid)),
        db.select({ cnt: sql<number>`count(*)::int` }).from(schema.pgReports).where(eq(schema.pgReports.userId, authCtx.uid)),
        db.select({ cnt: sql<number>`count(*)::int` }).from(schema.pgSignals).where(eq(schema.pgSignals.userId, authCtx.uid)),
        db.select({ cnt: sql<number>`count(*)::int` }).from(schema.pgYtChannels).where(eq(schema.pgYtChannels.userId, authCtx.uid)),
        db.select({ cnt: sql<number>`count(*)::int` }).from(schema.pgYtVideos).where(eq(schema.pgYtVideos.userId, authCtx.uid)),
        db.select({ cnt: sql<number>`count(*)::int` }).from(schema.pgWebSources).where(eq(schema.pgWebSources.userId, authCtx.uid)),
        db.select({ cnt: sql<number>`count(*)::int` }).from(schema.pgWebArticles).where(eq(schema.pgWebArticles.userId, authCtx.uid)),
        db.select({ cnt: sql<number>`count(*)::int` }).from(schema.pgCodalWatchlist).where(eq(schema.pgCodalWatchlist.userId, authCtx.uid)),
        db.select({ cnt: sql<number>`count(*)::int` }).from(schema.pgCodalLetters).where(eq(schema.pgCodalLetters.userId, authCtx.uid)),
      ]);

      const last = lastRunRows[0];
      let parsedReports: MigrationCollectionReport[] = [];
      if (last?.reportsJson) {
        try {
          parsedReports = JSON.parse(last.reportsJson);
        } catch {}
      }

      const payload: MigrationStatusResponse = {
        success: true,
        storageEngine: 'postgresql',
        authEngine: 'firebase_auth',
        hasRun: Boolean(last),
        lastRun: last
          ? {
              id: last.id,
              status: last.status,
              startedAt: last.startedAt.toISOString(),
              finishedAt: last.finishedAt ? last.finishedAt.toISOString() : null,
              totalRead: last.totalRead,
              totalInserted: last.totalInserted,
              reports: parsedReports,
              error: last.error ?? null,
            }
          : null,
        pgCounts: {
          channels: Number(ch[0]?.cnt ?? 0),
          messages: Number(msg[0]?.cnt ?? 0),
          reports: Number(rep[0]?.cnt ?? 0),
          signals: Number(sig[0]?.cnt ?? 0),
          ytChannels: Number(ytCh[0]?.cnt ?? 0),
          ytVideos: Number(ytVid[0]?.cnt ?? 0),
          webSources: Number(webSrc[0]?.cnt ?? 0),
          webArticles: Number(webArt[0]?.cnt ?? 0),
          codalWatchlist: Number(codalWatch[0]?.cnt ?? 0),
          codalLetters: Number(codalLet[0]?.cnt ?? 0),
        },
      };

      return res.status(200).json(payload);
    })
  );

  // One-time owner-triggered idempotent read-only import from Firestore into PostgreSQL.
  // Never deletes or mutates anything inside Firestore.
  router.post(
    '/firestore-to-postgres',
    requireFirebaseAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const authCtx = req.authCtx!;
      await pgStore.ensureUserProfileDoc(authCtx);

      const [runRow] = await db
        .insert(schema.migrationRuns)
        .values({
          userId: authCtx.uid,
          direction: 'firestore_to_postgres',
          status: 'running',
        })
        .returning();

      const reports: MigrationCollectionReport[] = [];
      let totalRead = 0;
      let totalInserted = 0;
      let globalError: string | null = null;

      try {
        // 1. User preference flag
        try {
          const dismissed = await fsStore.getUserDefaultWebSourceDismissed(authCtx);
          if (dismissed) {
            await pgStore.setUserDefaultWebSourceDismissed(true, authCtx);
          }
          reports.push({ collection: 'user_settings', readCount: 1, insertedCount: dismissed ? 1 : 0, updatedOrExistingCount: dismissed ? 0 : 1 });
          totalRead += 1;
        } catch (err: any) {
          reports.push({ collection: 'user_settings', readCount: 0, insertedCount: 0, updatedOrExistingCount: 0, error: String(err?.message || err).slice(0, 200) });
        }

        // 2. Channels
        try {
          const [channels, existingChRows] = await Promise.all([
            fsStore.listChannelsFromFirestore(authCtx),
            db.select({ id: schema.pgChannels.id }).from(schema.pgChannels).where(eq(schema.pgChannels.userId, authCtx.uid)),
          ]);
          const existingChIds = new Set(existingChRows.map((e) => e.id));
          let ins = 0;
          for (const ch of channels) {
            const cleanId = fsStore.sanitizeFirestoreId(ch.id);
            await pgStore.upsertChannelInFirestore(ch, authCtx);
            if (!existingChIds.has(cleanId)) {
              existingChIds.add(cleanId);
              ins++;
            }
          }
          reports.push({ collection: 'channels', readCount: channels.length, insertedCount: ins, updatedOrExistingCount: channels.length - ins });
          totalRead += channels.length;
          totalInserted += ins;
        } catch (err: any) {
          reports.push({ collection: 'channels', readCount: 0, insertedCount: 0, updatedOrExistingCount: 0, error: String(err?.message || err).slice(0, 200) });
        }

        // 3. Messages
        try {
          const messages = await fsStore.listMessagesFromFirestore(authCtx);
          const batchRes = await pgStore.createMessagesBatchInFirestore(messages, authCtx);
          reports.push({ collection: 'messages', readCount: messages.length, insertedCount: batchRes.newCount, updatedOrExistingCount: batchRes.duplicateCount });
          totalRead += messages.length;
          totalInserted += batchRes.newCount;
        } catch (err: any) {
          reports.push({ collection: 'messages', readCount: 0, insertedCount: 0, updatedOrExistingCount: 0, error: String(err?.message || err).slice(0, 200) });
        }

        // 4. Reports & Signals
        try {
          const [reps, existingRepRows] = await Promise.all([
            fsStore.listReportsFromFirestore(authCtx),
            db.select({ id: schema.pgReports.id }).from(schema.pgReports).where(eq(schema.pgReports.userId, authCtx.uid)),
          ]);
          const existingRepIds = new Set(existingRepRows.map((e) => e.id));
          let ins = 0;
          for (const rep of reps) {
            const cleanId = fsStore.sanitizeFirestoreId(rep.id);
            await pgStore.saveReportWithOutboxAndSignalsToFirestore(rep, '{}', 5, authCtx);
            if (!existingRepIds.has(cleanId)) {
              existingRepIds.add(cleanId);
              ins++;
            }
          }
          reports.push({ collection: 'reports', readCount: reps.length, insertedCount: ins, updatedOrExistingCount: reps.length - ins });
          totalRead += reps.length;
          totalInserted += ins;
        } catch (err: any) {
          reports.push({ collection: 'reports', readCount: 0, insertedCount: 0, updatedOrExistingCount: 0, error: String(err?.message || err).slice(0, 200) });
        }

        // 5. YouTube Channels & Videos
        try {
          const [ytChannels, existingYtChRows] = await Promise.all([
            fsStore.listYTChannelsFromFirestore(authCtx),
            db.select({ id: schema.pgYtChannels.id }).from(schema.pgYtChannels).where(eq(schema.pgYtChannels.userId, authCtx.uid)),
          ]);
          const existingYtChIds = new Set(existingYtChRows.map((e) => e.id));
          let insCh = 0;
          for (const ch of ytChannels) {
            const cleanId = fsStore.sanitizeFirestoreId(ch.id);
            await pgStore.upsertYTChannelInFirestore(ch, authCtx);
            if (!existingYtChIds.has(cleanId)) {
              existingYtChIds.add(cleanId);
              insCh++;
            }
          }
          reports.push({ collection: 'yt_channels', readCount: ytChannels.length, insertedCount: insCh, updatedOrExistingCount: ytChannels.length - insCh });
          totalRead += ytChannels.length;
          totalInserted += insCh;

          const ytVideos = await fsStore.listYTVideosFromFirestore(authCtx);
          let insVid = 0;
          for (const v of ytVideos) {
            const created = await pgStore.createYTVideoInFirestore(v, v.channelHandle, authCtx);
            if (created) insVid++;
          }
          reports.push({ collection: 'yt_videos', readCount: ytVideos.length, insertedCount: insVid, updatedOrExistingCount: ytVideos.length - insVid });
          totalRead += ytVideos.length;
          totalInserted += insVid;
        } catch (err: any) {
          reports.push({ collection: 'youtube', readCount: 0, insertedCount: 0, updatedOrExistingCount: 0, error: String(err?.message || err).slice(0, 200) });
        }

        // 6. Web Sources & Articles
        try {
          const [webSources, existingWebSrcRows] = await Promise.all([
            fsStore.listWebSourcesFromFirestore(authCtx),
            db.select({ id: schema.pgWebSources.id }).from(schema.pgWebSources).where(eq(schema.pgWebSources.userId, authCtx.uid)),
          ]);
          const existingWebSrcIds = new Set(existingWebSrcRows.map((e) => e.id));
          let insSrc = 0;
          for (const s of webSources) {
            const cleanId = fsStore.sanitizeFirestoreId(s.id);
            await pgStore.upsertWebSourceInFirestore(s, authCtx);
            if (!existingWebSrcIds.has(cleanId)) {
              existingWebSrcIds.add(cleanId);
              insSrc++;
            }
          }
          reports.push({ collection: 'web_sources', readCount: webSources.length, insertedCount: insSrc, updatedOrExistingCount: webSources.length - insSrc });
          totalRead += webSources.length;
          totalInserted += insSrc;

          const webArticles = await fsStore.listWebArticlesFromFirestore(authCtx);
          let insArt = 0;
          for (const a of webArticles) {
            const created = await pgStore.createWebArticleInFirestore(a, authCtx);
            if (created) insArt++;
          }
          reports.push({ collection: 'web_articles', readCount: webArticles.length, insertedCount: insArt, updatedOrExistingCount: webArticles.length - insArt });
          totalRead += webArticles.length;
          totalInserted += insArt;
        } catch (err: any) {
          reports.push({ collection: 'web', readCount: 0, insertedCount: 0, updatedOrExistingCount: 0, error: String(err?.message || err).slice(0, 200) });
        }

        // 7. Codal Watchlist & Letters
        try {
          const [watch, existingWatchRows] = await Promise.all([
            fsStore.listCodalWatchlistFromFirestore(authCtx),
            db.select({ id: schema.pgCodalWatchlist.id }).from(schema.pgCodalWatchlist).where(eq(schema.pgCodalWatchlist.userId, authCtx.uid)),
          ]);
          const existingWatchIds = new Set(existingWatchRows.map((e) => e.id));
          let insW = 0;
          for (const w of watch) {
            const cleanId = fsStore.sanitizeFirestoreId(w.id);
            await pgStore.upsertCodalWatchSymbolInFirestore(w, authCtx);
            if (!existingWatchIds.has(cleanId)) {
              existingWatchIds.add(cleanId);
              insW++;
            }
          }
          reports.push({ collection: 'codal_watchlist', readCount: watch.length, insertedCount: insW, updatedOrExistingCount: watch.length - insW });
          totalRead += watch.length;
          totalInserted += insW;

          const letters = await fsStore.listCodalLettersFromFirestore(authCtx, 350);
          let insL = 0;
          for (const l of letters) {
            const outcome = await pgStore.upsertCodalLetterInFirestore(l, authCtx);
            if (outcome === 'created') insL++;
          }
          reports.push({ collection: 'codal_letters', readCount: letters.length, insertedCount: insL, updatedOrExistingCount: letters.length - insL });
          totalRead += letters.length;
          totalInserted += insL;
        } catch (err: any) {
          reports.push({ collection: 'codal', readCount: 0, insertedCount: 0, updatedOrExistingCount: 0, error: String(err?.message || err).slice(0, 200) });
        }

        const hasPartialError = reports.some((r) => Boolean(r.error));
        const finalStatus = hasPartialError ? 'partial' : 'completed';

        await db
          .update(schema.migrationRuns)
          .set({
            status: finalStatus,
            totalRead,
            totalInserted,
            reportsJson: JSON.stringify(reports),
            error: hasPartialError
              ? reports.filter((r) => r.error).map((r) => `${r.collection}: ${r.error}`).join(' | ').slice(0, 1000)
              : null,
            finishedAt: new Date(),
          })
          .where(eq(schema.migrationRuns.id, runRow.id));

        return res.status(200).json({
          success: true,
          status: finalStatus,
          totalRead,
          totalInserted,
          reports,
          message: hasPartialError
            ? `انتقال با خطای جزئی انجام شد (${totalInserted} رکورد جدید از ${totalRead} رکورد خوانده‌شده).`
            : `انتقال کامل انجام شد: ${totalInserted} رکورد جدید از ${totalRead} رکورد به PostgreSQL منتقل شد (نسخه پشتیبان Firestore دست‌نخورده باقی ماند).`,
        });
      } catch (err: any) {
        globalError = String(err?.message || err).slice(0, 500);
        await db
          .update(schema.migrationRuns)
          .set({
            status: 'failed',
            totalRead,
            totalInserted,
            reportsJson: JSON.stringify(reports),
            error: globalError,
            finishedAt: new Date(),
          })
          .where(eq(schema.migrationRuns.id, runRow.id));
        return res.status(500).json({ success: false, error: globalError, reports });
      }
    })
  );

  return router;
}
