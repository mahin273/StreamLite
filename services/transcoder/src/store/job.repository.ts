import { Inject, Injectable } from '@nestjs/common';
import { type Selectable, sql } from 'kysely';
import { TRANSCODER_DB, type TranscoderDatabase } from './database.js';
import type { Jobs, Json } from './types.js';

export type JobRow = Selectable<Jobs>;

export interface OutboxEventInsert {
  id: string;
  topic: string;
  key: string;
  payload: Json;
  traceId?: string | undefined;
}

@Injectable()
export class JobRepository {
  constructor(@Inject(TRANSCODER_DB) private readonly db: TranscoderDatabase) {}

  async findById(jobId: string): Promise<JobRow | undefined> {
    return this.db.selectFrom('jobs').selectAll().where('id', '=', jobId).executeTakeFirst();
  }

  async findByVideoId(videoId: string): Promise<JobRow | undefined> {
    return this.db
      .selectFrom('jobs')
      .selectAll()
      .where('video_id', '=', videoId)
      .executeTakeFirst();
  }

  async enqueueJob(params: {
    videoId: string;
    sourceKey: string;
    maxAttempts?: number | undefined;
  }): Promise<JobRow | undefined> {
    return this.db
      .insertInto('jobs')
      .values({
        video_id: params.videoId,
        source_key: params.sourceKey,
        max_attempts: params.maxAttempts ?? 3,
      })
      .onConflict((oc) => oc.column('video_id').doNothing())
      .returningAll()
      .executeTakeFirst();
  }

  /**
   * Atomically claims either the oldest ready queued job OR an orphaned running job
   * whose lease has expired using PostgreSQL FOR UPDATE SKIP LOCKED.
   */
  async claimNextJob(workerId: string, leaseDurationSec: number): Promise<JobRow | undefined> {
    const result = await sql<JobRow>`
      UPDATE jobs
      SET status = 'running',
          locked_by = ${workerId},
          lease_expires_at = NOW() + make_interval(secs => ${leaseDurationSec}),
          attempts = attempts + 1,
          started_at = COALESCE(started_at, NOW())
      WHERE id = (
        SELECT id
        FROM jobs
        WHERE (status = 'queued' AND next_run_at <= NOW())
           OR (status = 'running' AND lease_expires_at < NOW())
        ORDER BY created_at ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      RETURNING *
    `.execute(this.db);

    return result.rows[0];
  }

  /**
   * Renews lease TTL only if this worker still holds the active running lock.
   * Returns false when lease was lost/fenced, signaling the caller to abort immediately.
   */
  async renewLease(jobId: string, workerId: string, leaseDurationSec: number): Promise<boolean> {
    const result = await sql`
      UPDATE jobs
      SET lease_expires_at = NOW() + make_interval(secs => ${leaseDurationSec})
      WHERE id = ${jobId}
        AND locked_by = ${workerId}
        AND status = 'running'
    `.execute(this.db);

    return (result.numAffectedRows ?? 0n) > 0n;
  }

  async updateProgress(jobId: string, workerId: string, progressPct: number): Promise<boolean> {
    const clamped = Math.max(0, Math.min(100, Math.round(progressPct)));
    const result = await this.db
      .updateTable('jobs')
      .set({ progress_pct: clamped })
      .where('id', '=', jobId)
      .where('locked_by', '=', workerId)
      .where('status', '=', 'running')
      .executeTakeFirst();

    return Number(result.numUpdatedRows) > 0;
  }

  async markSucceeded(params: {
    jobId: string;
    workerId: string;
    ladder?: Json | undefined;
    outboxEvent?: OutboxEventInsert | undefined;
  }): Promise<JobRow | undefined> {
    return this.db.transaction().execute(async (trx) => {
      const updated = await trx
        .updateTable('jobs')
        .set({
          status: 'succeeded',
          progress_pct: 100,
          locked_by: null,
          lease_expires_at: null,
          error: null,
          ...(params.ladder !== undefined
            ? { ladder: sql`${JSON.stringify(params.ladder)}::jsonb` }
            : {}),
          finished_at: new Date(),
        })
        .where('id', '=', params.jobId)
        .where('locked_by', '=', params.workerId)
        .where('status', '=', 'running')
        .returningAll()
        .executeTakeFirst();

      if (updated && params.outboxEvent) {
        await trx
          .insertInto('outbox')
          .values({
            id: params.outboxEvent.id,
            topic: params.outboxEvent.topic,
            key: params.outboxEvent.key,
            payload: params.outboxEvent.payload,
            trace_id: params.outboxEvent.traceId ?? null,
          })
          .execute();
      }

      return updated;
    });
  }

  async markForRetry(params: {
    jobId: string;
    workerId: string;
    errorMsg: string;
    backoffSec: number;
  }): Promise<JobRow | undefined> {
    const result = await sql<JobRow>`
      UPDATE jobs
      SET status = 'queued',
          locked_by = NULL,
          lease_expires_at = NULL,
          error = ${params.errorMsg.slice(0, 4000)},
          next_run_at = NOW() + make_interval(secs => ${params.backoffSec})
      WHERE id = ${params.jobId}
        AND locked_by = ${params.workerId}
        AND status = 'running'
      RETURNING *
    `.execute(this.db);

    return result.rows[0];
  }

  async markDeadWithOutbox(params: {
    jobId: string;
    workerId: string;
    errorMsg: string;
    outboxEvent: OutboxEventInsert;
  }): Promise<JobRow | undefined> {
    return this.db.transaction().execute(async (trx) => {
      const updated = await trx
        .updateTable('jobs')
        .set({
          status: 'dead',
          locked_by: null,
          lease_expires_at: null,
          error: params.errorMsg.slice(0, 4000),
          finished_at: new Date(),
        })
        .where('id', '=', params.jobId)
        .where('locked_by', '=', params.workerId)
        .where('status', '=', 'running')
        .returningAll()
        .executeTakeFirst();

      if (updated) {
        await trx
          .insertInto('outbox')
          .values({
            id: params.outboxEvent.id,
            topic: params.outboxEvent.topic,
            key: params.outboxEvent.key,
            payload: params.outboxEvent.payload,
            trace_id: params.outboxEvent.traceId ?? null,
          })
          .execute();
      }

      return updated;
    });
  }

  /**
   * Releases an in-flight lease immediately during graceful SIGTERM shutdown so another
   * worker can pick up the job without waiting for the 60s lease TTL to expire.
   */
  async releaseLeaseOnShutdown(jobId: string, workerId: string): Promise<boolean> {
    const result = await sql`
      UPDATE jobs
      SET status = 'queued',
          locked_by = NULL,
          lease_expires_at = NULL,
          attempts = GREATEST(attempts - 1, 0),
          next_run_at = NOW()
      WHERE id = ${jobId}
        AND locked_by = ${workerId}
        AND status = 'running'
    `.execute(this.db);

    return (result.numAffectedRows ?? 0n) > 0n;
  }
}
