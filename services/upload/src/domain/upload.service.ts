import { Inject, Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { AuthenticatedUser } from '@streamlite/authn';
import type { BlobStorage, CompletedPart, UploadedPartInfo } from '@streamlite/blob';
import { createEventEnvelope, EventTopics, type VideoUploadedEventData } from '@streamlite/events';
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  TooManyRequestsError,
} from '@streamlite/http';
import { getTraceId, logger } from '@streamlite/logger';
import { UPLOAD_CONFIG, type UploadConfig, loadUploadConfig } from '../config.js';
import {
  CATALOG_OWNERSHIP_PORT,
  type CatalogOwnershipPort,
} from '../grpc/catalog-ownership.client.js';
import type {
  CompleteUploadDto,
  CompleteUploadResponse,
  CreateUploadDto,
  CreateUploadResponse,
  PresignedPartUrl,
  PresignPartsDto,
  PresignPartsResponse,
  UploadStatusResponse,
} from '../http/dto/upload.dto.js';
import { UploadRepository, type UploadSessionRow } from '../store/upload.repository.js';
import type { Json } from '../store/types.js';

export const UPLOAD_BLOB_STORAGE = 'UPLOAD_BLOB_STORAGE';

const MIN_S3_PART_SIZE = 5 * 1024 * 1024;
const MAX_S3_PARTS = 10_000;

function sanitizeFileName(fileName: string): string {
  const base = fileName.replace(/.*[/\\]/, '').replace(/[^a-zA-Z0-9._-]/g, '_');
  return base.slice(0, 120) || 'video.mp4';
}

function toIsoString(ts: Date | string): string {
  return ts instanceof Date ? ts.toISOString() : String(ts);
}

@Injectable()
export class UploadService {
  private readonly cfg: UploadConfig;

  constructor(
    private readonly repository: UploadRepository,
    @Inject(UPLOAD_BLOB_STORAGE) private readonly blobStorage: BlobStorage,
    @Inject(CATALOG_OWNERSHIP_PORT) private readonly catalogOwnership: CatalogOwnershipPort,
    @Optional() @Inject(UPLOAD_CONFIG) config?: UploadConfig,
  ) {
    this.cfg = config ?? loadUploadConfig();
  }

  async createUpload(
    user: AuthenticatedUser,
    dto: CreateUploadDto,
  ): Promise<CreateUploadResponse> {
    if (dto.sizeBytes > this.cfg.maxSizeBytes) {
      throw new BadRequestError(
        `File size ${dto.sizeBytes} bytes exceeds maximum limit of ${this.cfg.maxSizeBytes} bytes`,
      );
    }

    const partSize = Math.max(this.cfg.partSizeBytes, MIN_S3_PART_SIZE);
    const totalParts = Math.ceil(dto.sizeBytes / partSize);
    if (totalParts > MAX_S3_PARTS) {
      throw new BadRequestError(
        `File requires ${totalParts} parts, exceeding S3 maximum of ${MAX_S3_PARTS} parts`,
      );
    }

    // 1. Verify video ownership and uploadable status via Catalog gRPC
    const ownership = await this.catalogOwnership.checkVideoOwnership(dto.videoId, user.sub);
    if (ownership.status === 'NOT_FOUND') {
      throw new NotFoundError('Target video not found in catalog');
    }
    if (!ownership.isOwner && user.role !== 'admin') {
      throw new ForbiddenError('You do not own the target video');
    }
    if (ownership.status !== 'DRAFT' && ownership.status !== 'FAILED') {
      throw new BadRequestError(
        `Video status '${ownership.status}' cannot accept a new upload`,
      );
    }

    // 2. Enforce per-creator active session limit and 24h byte quota
    const [activeCount, dailyBytes] = await Promise.all([
      this.repository.countActiveSessionsByUser(user.sub),
      this.repository.sumBytesLast24hByUser(user.sub),
    ]);

    if (activeCount >= this.cfg.maxActiveUploadsPerUser) {
      throw new TooManyRequestsError(
        `Active concurrent upload limit (${this.cfg.maxActiveUploadsPerUser}) reached`,
        60,
      );
    }

    if (dailyBytes + dto.sizeBytes > this.cfg.dailyByteQuotaPerUser) {
      throw new TooManyRequestsError(
        `Daily upload byte quota (${this.cfg.dailyByteQuotaPerUser} bytes) exceeded`,
        3600,
      );
    }

    // 3. Create multipart upload session in SeaweedFS S3
    const sessionId = randomUUID();
    const safeName = sanitizeFileName(dto.fileName);
    const objectKey = `raw/${dto.videoId}/${sessionId}/${safeName}`;
    const bucket = this.cfg.rawBucket;

    await this.blobStorage.ensureBucketExists(bucket);
    const { uploadId: s3UploadId } = await this.blobStorage.createMultipartUpload(
      bucket,
      objectKey,
      dto.contentType,
    );

    const expiresAt = new Date(Date.now() + this.cfg.sessionTtlHours * 60 * 60 * 1000);
    const session = await this.repository.createSession({
      id: sessionId,
      videoId: dto.videoId,
      userId: user.sub,
      bucket,
      objectKey,
      s3UploadId,
      fileName: safeName,
      sizeBytes: dto.sizeBytes,
      contentType: dto.contentType,
      partSize,
      expiresAt,
    });

    // 4. Sign initial batch of part upload URLs
    const initialCount = Math.min(totalParts, this.cfg.initialPresignPartsLimit);
    const parts: PresignedPartUrl[] = [];
    for (let partNumber = 1; partNumber <= initialCount; partNumber++) {
      const url = await this.blobStorage.getUploadPartUrl(
        bucket,
        objectKey,
        s3UploadId,
        partNumber,
        { expiresIn: this.cfg.presignExpiresInSec },
      );
      parts.push({ n: partNumber, url });
    }

    logger.info(
      {
        uploadId: session.id,
        videoId: dto.videoId,
        userId: user.sub,
        totalParts,
        sizeBytes: dto.sizeBytes,
      },
      'Multipart upload session initialized',
    );

    return {
      uploadId: session.id,
      videoId: session.video_id,
      objectKey: session.object_key,
      partSize,
      totalParts,
      parts,
      expiresAt: toIsoString(session.expires_at),
    };
  }

  async getUploadStatus(
    uploadId: string,
    user: AuthenticatedUser,
  ): Promise<UploadStatusResponse> {
    const session = await this.loadOwnedSession(uploadId, user);

    let uploadedParts: UploadedPartInfo[] = [];
    if (session.status === 'initiated' || session.status === 'uploading') {
      uploadedParts = await this.blobStorage.listMultipartParts(
        session.bucket,
        session.object_key,
        session.s3_upload_id,
      );
    }

    return {
      uploadId: session.id,
      videoId: session.video_id,
      status: session.status,
      partSize: session.part_size,
      sizeBytes: Number(session.size_bytes),
      expiresAt: toIsoString(session.expires_at),
      uploadedParts,
    };
  }

  async presignParts(
    uploadId: string,
    user: AuthenticatedUser,
    dto: PresignPartsDto,
  ): Promise<PresignPartsResponse> {
    const session = await this.loadOwnedSession(uploadId, user);
    this.assertSessionActive(session);

    const totalParts = Math.ceil(Number(session.size_bytes) / session.part_size);
    const uniqueParts = [...new Set(dto.partNumbers)].sort((a, b) => a - b);

    for (const partNum of uniqueParts) {
      if (partNum < 1 || partNum > totalParts) {
        throw new BadRequestError(
          `Requested partNumber ${partNum} is outside valid range 1..${totalParts}`,
        );
      }
    }

    await this.repository.markUploadingIfInitiated(session.id);

    const parts: PresignedPartUrl[] = await Promise.all(
      uniqueParts.map(async (partNumber) => ({
        n: partNumber,
        url: await this.blobStorage.getUploadPartUrl(
          session.bucket,
          session.object_key,
          session.s3_upload_id,
          partNumber,
          { expiresIn: this.cfg.presignExpiresInSec },
        ),
      })),
    );

    return {
      uploadId: session.id,
      expiresIn: this.cfg.presignExpiresInSec,
      parts,
    };
  }

  async completeUpload(
    uploadId: string,
    user: AuthenticatedUser,
    dto: CompleteUploadDto,
  ): Promise<CompleteUploadResponse> {
    const session = await this.loadOwnedSession(uploadId, user);

    if (session.status === 'completed') {
      return {
        uploadId: session.id,
        videoId: session.video_id,
        status: 'completed',
        objectKey: session.object_key,
        completedAt: toIsoString(session.completed_at ?? new Date()),
      };
    }

    this.assertSessionActive(session);

    const completedParts: CompletedPart[] = dto.parts.map((p) => ({
      partNumber: p.n,
      etag: p.etag,
    }));

    await this.blobStorage.completeMultipartUpload(
      session.bucket,
      session.object_key,
      session.s3_upload_id,
      completedParts,
    );

    const eventId = randomUUID();
    const traceId = getTraceId();
    const payloadData: VideoUploadedEventData = {
      videoId: session.video_id,
      ownerId: session.user_id,
      rawS3Key: session.object_key,
      sizeBytes: Number(session.size_bytes),
      contentType: session.content_type,
    };
    const envelope = createEventEnvelope({
      id: eventId,
      type: EventTopics.VIDEO_UPLOADED,
      producer: 'upload-svc',
      data: payloadData,
      traceId,
    });

    const { session: updated, emitted } = await this.repository.completeSessionWithOutbox({
      id: session.id,
      outboxEvent: {
        id: eventId,
        topic: EventTopics.VIDEO_UPLOADED,
        key: session.video_id,
        payload: envelope as unknown as Json,
        traceId: envelope.traceId,
      },
    });

    if (emitted) {
      logger.info(
        { uploadId: session.id, videoId: session.video_id, objectKey: session.object_key },
        'Multipart upload completed and video.uploaded outbox event queued',
      );
    }

    const finalSession = updated ?? session;
    return {
      uploadId: finalSession.id,
      videoId: finalSession.video_id,
      status: 'completed',
      objectKey: finalSession.object_key,
      completedAt: toIsoString(finalSession.completed_at ?? new Date()),
    };
  }

  async abortUpload(
    uploadId: string,
    user: AuthenticatedUser,
  ): Promise<{ uploadId: string; status: string }> {
    const session = await this.loadOwnedSession(uploadId, user);

    if (session.status === 'completed') {
      throw new BadRequestError('Cannot abort a completed upload session');
    }

    if (session.status === 'aborted' || session.status === 'expired') {
      return { uploadId: session.id, status: session.status };
    }

    await this.blobStorage.abortMultipartUpload(
      session.bucket,
      session.object_key,
      session.s3_upload_id,
    );
    await this.repository.markAborted(session.id);

    logger.info({ uploadId: session.id, videoId: session.video_id }, 'Upload session aborted');
    return { uploadId: session.id, status: 'aborted' };
  }

  /**
   * Garbage-collects idle upload sessions whose 24h expiry window has elapsed.
   */
  async abortExpiredSessions(): Promise<number> {
    const expired = await this.repository.listExpiredActiveSessions();
    let cleaned = 0;

    for (const session of expired) {
      try {
        await this.blobStorage.abortMultipartUpload(
          session.bucket,
          session.object_key,
          session.s3_upload_id,
        );
      } catch (err) {
        logger.warn(
          { err, uploadId: session.id },
          'Failed to abort expired S3 multipart upload; marking DB session expired',
        );
      }
      await this.repository.markExpired(session.id);
      cleaned++;
    }

    if (cleaned > 0) {
      logger.info({ cleaned }, 'Expired orphan multipart upload sessions cleaned up');
    }
    return cleaned;
  }

  private async loadOwnedSession(
    uploadId: string,
    user: AuthenticatedUser,
  ): Promise<UploadSessionRow> {
    const session = await this.repository.findSessionById(uploadId);
    if (!session) {
      throw new NotFoundError('Upload session not found');
    }
    if (session.user_id !== user.sub && user.role !== 'admin') {
      throw new NotFoundError('Upload session not found');
    }
    return session;
  }

  private assertSessionActive(session: UploadSessionRow): void {
    if (session.status === 'aborted' || session.status === 'expired') {
      throw new BadRequestError(`Upload session is '${session.status}' and no longer active`);
    }
    if (session.status === 'completed') {
      throw new BadRequestError('Upload session is already completed');
    }
    const expiresMs =
      session.expires_at instanceof Date
        ? session.expires_at.getTime()
        : new Date(session.expires_at).getTime();
    if (expiresMs <= Date.now()) {
      throw new BadRequestError('Upload session has expired');
    }
  }
}
