import { Inject, Injectable } from '@nestjs/common';
import { type Selectable, sql } from 'kysely';
import { UPLOAD_DB, type UploadDatabase } from './database.js';
import type { UploadSessions, Json } from './types.js';

export type UploadSessionRow = Selectable<UploadSessions>;

export interface OutboxEventInsert {
  id: string;
  topic: string;
  key: string;
  payload: Json;
  traceId?: string | undefined;
}

@Injectable()
export class UploadRepository {
  constructor(@Inject(UPLOAD_DB) private readonly db: UploadDatabase) {}

  async findSessionById(id: string): Promise<UploadSessionRow | undefined> {
    return this.db
      .selectFrom('upload_sessions')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
  }

  async countActiveSessionsByUser(userId: string): Promise<number> {
    const row = await this.db
      .selectFrom('upload_sessions')
      .select((eb) => eb.fn.count<number>('id').as('count'))
      .where('user_id', '=', userId)
      .where('status', 'in', ['initiated', 'uploading'])
      .where('expires_at', '>', sql<Date>`NOW()`)
      .executeTakeFirst();

    return Number(row?.count ?? 0);
  }

  async sumBytesLast24hByUser(userId: string): Promise<number> {
    const row = await sql<{ total_bytes: number }>`
      SELECT COALESCE(SUM(size_bytes), 0)::bigint AS total_bytes
      FROM upload_sessions
      WHERE user_id = ${userId}
        AND status <> 'aborted'
        AND created_at >= NOW() - INTERVAL '24 hours'
    `.execute(this.db);

    return Number(row.rows[0]?.total_bytes ?? 0);
  }

  async createSession(params: {
    id: string;
    videoId: string;
    userId: string;
    bucket: string;
    objectKey: string;
    s3UploadId: string;
    fileName: string;
    sizeBytes: number;
    contentType: string;
    partSize: number;
    expiresAt: Date;
  }): Promise<UploadSessionRow> {
    return this.db
      .insertInto('upload_sessions')
      .values({
        id: params.id,
        video_id: params.videoId,
        user_id: params.userId,
        bucket: params.bucket,
        object_key: params.objectKey,
        s3_upload_id: params.s3UploadId,
        file_name: params.fileName,
        size_bytes: params.sizeBytes,
        content_type: params.contentType,
        part_size: params.partSize,
        status: 'initiated',
        expires_at: params.expiresAt,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  async markUploadingIfInitiated(id: string): Promise<void> {
    await this.db
      .updateTable('upload_sessions')
      .set({ status: 'uploading' })
      .where('id', '=', id)
      .where('status', '=', 'initiated')
      .execute();
  }

  /**
   * Atomically marks session completed and enqueues outbox event if and only if
   * the session is transitioning from initiated/uploading -> completed.
   */
  async completeSessionWithOutbox(params: {
    id: string;
    outboxEvent: OutboxEventInsert;
  }): Promise<{ session: UploadSessionRow | undefined; emitted: boolean }> {
    return this.db.transaction().execute(async (trx) => {
      const updated = await trx
        .updateTable('upload_sessions')
        .set({
          status: 'completed',
          completed_at: new Date(),
        })
        .where('id', '=', params.id)
        .where('status', 'in', ['initiated', 'uploading'])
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
        return { session: updated, emitted: true };
      }

      const existing = await trx
        .selectFrom('upload_sessions')
        .selectAll()
        .where('id', '=', params.id)
        .executeTakeFirst();

      return { session: existing, emitted: false };
    });
  }

  async markAborted(id: string): Promise<UploadSessionRow | undefined> {
    return this.db
      .updateTable('upload_sessions')
      .set({ status: 'aborted' })
      .where('id', '=', id)
      .where('status', 'in', ['initiated', 'uploading'])
      .returningAll()
      .executeTakeFirst();
  }

  async listExpiredActiveSessions(limit = 50): Promise<UploadSessionRow[]> {
    return this.db
      .selectFrom('upload_sessions')
      .selectAll()
      .where('status', 'in', ['initiated', 'uploading'])
      .where('expires_at', '<=', sql<Date>`NOW()`)
      .orderBy('expires_at', 'asc')
      .limit(limit)
      .execute();
  }

  async markExpired(id: string): Promise<void> {
    await this.db
      .updateTable('upload_sessions')
      .set({ status: 'expired' })
      .where('id', '=', id)
      .where('status', 'in', ['initiated', 'uploading'])
      .execute();
  }
}
