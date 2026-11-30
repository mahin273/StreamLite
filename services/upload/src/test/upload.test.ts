import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Controller, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { GrpcMethod, type MicroserviceOptions, Transport } from '@nestjs/microservices';
import * as jose from 'jose';
import { S3BlobStorage } from '@streamlite/blob';
import { EventTopics } from '@streamlite/events';
import { ProblemDetailsFilter } from '@streamlite/http';
import {
  ProtoPackages,
  getProtoPath,
  type CheckVideoOwnershipRequest,
  type CheckVideoOwnershipResponse,
} from '@streamlite/proto-gen';
import { UploadModule } from '../upload.module.js';
import { UPLOAD_DB, type UploadDatabase } from '../store/database.js';
import { UploadService } from '../domain/upload.service.js';

interface MockVideoOwnershipRecord {
  ownerId: string;
  status: string;
  titleId: string;
}

const mockCatalogVideos = new Map<string, MockVideoOwnershipRecord>();

@Controller()
class MockCatalogGrpcServer {
  @GrpcMethod('CatalogService', 'CheckVideoOwnership')
  checkVideoOwnership(data: CheckVideoOwnershipRequest): CheckVideoOwnershipResponse {
    const rec = mockCatalogVideos.get(data.videoId);
    if (!rec) {
      return { isOwner: false, status: 'NOT_FOUND', titleId: '' };
    }
    return {
      isOwner: rec.ownerId === data.userId,
      status: rec.status,
      titleId: rec.titleId,
    };
  }
}

@Module({
  controllers: [MockCatalogGrpcServer],
})
class MockCatalogModule {}

describe('Multipart Upload Service (Integration with Live Catalog gRPC & SeaweedFS S3)', () => {
  let uploadApp: NestFastifyApplication;
  let catalogGrpcApp: NestFastifyApplication;
  let db: UploadDatabase;
  let uploadService: UploadService;
  let blobStorage: S3BlobStorage;
  let privateKey: Awaited<ReturnType<typeof jose.generateKeyPair>>['privateKey'];
  const grpcUrl = '127.0.0.1:50063';
  const FIVE_MIB = 5 * 1024 * 1024;
  const createdS3Keys: string[] = [];

  before(async () => {
    // 1. Start mock Catalog gRPC server for real binary gRPC ownership calls
    catalogGrpcApp = await NestFactory.create<NestFastifyApplication>(
      MockCatalogModule,
      new FastifyAdapter(),
      { logger: false },
    );
    catalogGrpcApp.connectMicroservice<MicroserviceOptions>({
      transport: Transport.GRPC,
      options: {
        package: ProtoPackages.CATALOG_V1,
        protoPath: getProtoPath('catalog', 'v1'),
        url: grpcUrl,
      },
    });
    await catalogGrpcApp.startAllMicroservices();
    await catalogGrpcApp.init();

    // 2. Setup Ed25519 JWKS keys
    const keyPair = await jose.generateKeyPair('EdDSA', { crv: 'Ed25519' });
    privateKey = keyPair.privateKey;
    const publicJwk = await jose.exportJWK(keyPair.publicKey);
    publicJwk.kid = 'upload-test-key';
    publicJwk.use = 'sig';
    publicJwk.alg = 'EdDSA';

    blobStorage = new S3BlobStorage();
    const dbUrl = process.env['UPLOAD_DB_URL'] || 'postgres://upload:10273@localhost:5434/upload_db';

    // 3. Boot Upload Service
    uploadApp = await NestFactory.create<NestFastifyApplication>(
      UploadModule.register({
        connectionString: dbUrl,
        maxConnections: 5,
        blobStorage,
        uploadConfig: {
          catalogGrpcUrl: grpcUrl,
          rawBucket: 'raw',
          partSizeBytes: FIVE_MIB,
          maxSizeBytes: 50 * 1024 * 1024,
          maxActiveUploadsPerUser: 3,
          dailyByteQuotaPerUser: 20 * 1024 * 1024,
        },
        authnOptions: {
          localJwks: { keys: [publicJwk] },
          issuer: 'streamlite-auth',
          audience: 'streamlite-api',
        },
      }),
      new FastifyAdapter(),
      { logger: false },
    );

    uploadApp.useGlobalFilters(new ProblemDetailsFilter());
    await uploadApp.init();
    await uploadApp.getHttpAdapter().getInstance().ready();

    db = uploadApp.get<UploadDatabase>(UPLOAD_DB);
    uploadService = uploadApp.get(UploadService);
  });

  after(async () => {
    for (const key of createdS3Keys) {
      await blobStorage?.deleteObject('raw', key).catch(() => {});
    }
    await uploadApp?.close();
    await db?.destroy();
    await catalogGrpcApp?.close();
  });

  beforeEach(async () => {
    mockCatalogVideos.clear();
    await db.deleteFrom('outbox').execute();
    await db.deleteFrom('processed_events').execute();
    await db.deleteFrom('upload_sessions').execute();
  });

  async function issueToken(opts: {
    sub?: string;
    role?: 'viewer' | 'creator' | 'admin';
    emailVerified?: boolean;
  }): Promise<string> {
    return new jose.SignJWT({
      role: opts.role ?? 'creator',
      email_verified: opts.emailVerified ?? true,
      sid: randomUUID(),
    })
      .setProtectedHeader({ alg: 'EdDSA', kid: 'upload-test-key' })
      .setSubject(opts.sub ?? randomUUID())
      .setIssuer('streamlite-auth')
      .setAudience('streamlite-api')
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(privateKey);
  }

  describe('RBAC, gRPC Ownership & Validation', () => {
    it('blocks unauthorized users, non-owners, missing videos, and invalid payloads', async () => {
      const creatorId = randomUUID();
      const otherCreatorId = randomUUID();
      const videoId = randomUUID();
      mockCatalogVideos.set(videoId, {
        ownerId: creatorId,
        status: 'DRAFT',
        titleId: randomUUID(),
      });

      const viewerToken = await issueToken({ role: 'viewer' });
      const viewerRes = await uploadApp.inject({
        method: 'POST',
        url: '/uploads',
        headers: { authorization: `Bearer ${viewerToken}` },
        payload: {
          videoId,
          fileName: 'movie.mp4',
          sizeBytes: 1024,
          contentType: 'video/mp4',
        },
      });
      assert.strictEqual(viewerRes.statusCode, 403);

      const otherToken = await issueToken({ sub: otherCreatorId, role: 'creator', emailVerified: true });
      const nonOwnerRes = await uploadApp.inject({
        method: 'POST',
        url: '/uploads',
        headers: { authorization: `Bearer ${otherToken}` },
        payload: {
          videoId,
          fileName: 'movie.mp4',
          sizeBytes: 1024,
          contentType: 'video/mp4',
        },
      });
      assert.strictEqual(nonOwnerRes.statusCode, 403);

      const ownerToken = await issueToken({ sub: creatorId, role: 'creator', emailVerified: true });
      const missingRes = await uploadApp.inject({
        method: 'POST',
        url: '/uploads',
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: {
          videoId: randomUUID(),
          fileName: 'movie.mp4',
          sizeBytes: 1024,
          contentType: 'video/mp4',
        },
      });
      assert.strictEqual(missingRes.statusCode, 404);

      const badMimeRes = await uploadApp.inject({
        method: 'POST',
        url: '/uploads',
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: {
          videoId,
          fileName: 'movie.avi',
          sizeBytes: 1024,
          contentType: 'video/x-msvideo',
        },
      });
      assert.strictEqual(badMimeRes.statusCode, 400);
      assert.strictEqual(badMimeRes.json().code, 'VALIDATION_ERROR');
    });
  });

  describe('Direct-to-S3 Resumable Multipart Lifecycle & Idempotency', () => {
    it('completes 2-part upload via SeaweedFS presigned URLs, verifies S3 ListParts, and emits single video.uploaded outbox event', async () => {
      const creatorId = randomUUID();
      const videoId = randomUUID();
      mockCatalogVideos.set(videoId, {
        ownerId: creatorId,
        status: 'DRAFT',
        titleId: randomUUID(),
      });
      const token = await issueToken({ sub: creatorId });

      const part1Data = Buffer.alloc(FIVE_MIB, 'x');
      const part2Data = Buffer.from('streamlite-final-chunk', 'utf8');
      const totalSize = part1Data.length + part2Data.length;

      // 1. Initialize multipart session
      const initRes = await uploadApp.inject({
        method: 'POST',
        url: '/uploads',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          videoId,
          fileName: '../../raw-dir/demo clip.mp4',
          sizeBytes: totalSize,
          contentType: 'video/mp4',
        },
      });
      assert.strictEqual(initRes.statusCode, 201);
      const initBody = initRes.json();
      createdS3Keys.push(initBody.objectKey as string);
      assert.strictEqual(initBody.totalParts, 2);
      assert.strictEqual(initBody.parts.length, 2);
      assert.ok((initBody.objectKey as string).endsWith('/demo_clip.mp4'), 'Filename must be sanitized');

      // 2. Upload part 1 directly to SeaweedFS via presigned URL
      const put1 = await fetch(initBody.parts[0].url as string, {
        method: 'PUT',
        body: part1Data,
      });
      assert.strictEqual(put1.status, 200);
      const etag1 = put1.headers.get('etag');
      assert.ok(etag1);

      // 3. Query GET /uploads/:id -> S3 ListParts returns exact uploaded part 1
      const statusRes = await uploadApp.inject({
        method: 'GET',
        url: `/uploads/${initBody.uploadId}`,
        headers: { authorization: `Bearer ${token}` },
      });
      assert.strictEqual(statusRes.statusCode, 200);
      const statusBody = statusRes.json();
      assert.strictEqual(statusBody.uploadedParts.length, 1);
      assert.strictEqual(statusBody.uploadedParts[0].partNumber, 1);
      assert.strictEqual(statusBody.uploadedParts[0].size, part1Data.length);

      // 4. Refresh presigned URL for part 2 via POST /uploads/:id/parts
      const refreshRes = await uploadApp.inject({
        method: 'POST',
        url: `/uploads/${initBody.uploadId}/parts`,
        headers: { authorization: `Bearer ${token}` },
        payload: { partNumbers: [2] },
      });
      assert.strictEqual(refreshRes.statusCode, 200);
      const freshUrl2 = refreshRes.json().parts[0].url as string;

      const put2 = await fetch(freshUrl2, {
        method: 'PUT',
        body: part2Data,
      });
      assert.strictEqual(put2.status, 200);
      const etag2 = put2.headers.get('etag');
      assert.ok(etag2);

      // 5. Complete upload
      const completeRes1 = await uploadApp.inject({
        method: 'POST',
        url: `/uploads/${initBody.uploadId}/complete`,
        headers: { authorization: `Bearer ${token}` },
        payload: {
          parts: [
            { n: 1, etag: etag1 },
            { n: 2, etag: etag2 },
          ],
        },
      });
      assert.strictEqual(completeRes1.statusCode, 200);
      assert.strictEqual(completeRes1.json().status, 'completed');

      // Verify SeaweedFS assembled exact bytes
      const head = await blobStorage.headObject('raw', initBody.objectKey as string);
      assert.ok(head);
      assert.strictEqual(head.contentLength, totalSize);

      // 6. Repeat complete -> idempotent success with STILL only 1 outbox event
      const completeRes2 = await uploadApp.inject({
        method: 'POST',
        url: `/uploads/${initBody.uploadId}/complete`,
        headers: { authorization: `Bearer ${token}` },
        payload: {
          parts: [
            { n: 1, etag: etag1 },
            { n: 2, etag: etag2 },
          ],
        },
      });
      assert.strictEqual(completeRes2.statusCode, 200);

      const outboxRows = await db
        .selectFrom('outbox')
        .selectAll()
        .where('key', '=', videoId)
        .execute();
      assert.strictEqual(outboxRows.length, 1);
      assert.strictEqual(outboxRows[0]!.topic, EventTopics.VIDEO_UPLOADED);

      // Cannot abort already completed session
      const abortCompleted = await uploadApp.inject({
        method: 'DELETE',
        url: `/uploads/${initBody.uploadId}`,
        headers: { authorization: `Bearer ${token}` },
      });
      assert.strictEqual(abortCompleted.statusCode, 400);
    });
  });

  describe('Quotas, Abort & Expired Session Cleanup', () => {
    it('enforces active upload limit, daily byte quota, abort, and expired session cleanup', async () => {
      const creatorId = randomUUID();
      const videoId = randomUUID();
      mockCatalogVideos.set(videoId, {
        ownerId: creatorId,
        status: 'DRAFT',
        titleId: randomUUID(),
      });
      const token = await issueToken({ sub: creatorId });

      // Exceed daily byte quota (configured 20 MiB in test)
      const hugeRes = await uploadApp.inject({
        method: 'POST',
        url: '/uploads',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          videoId,
          fileName: 'huge.mp4',
          sizeBytes: 25 * 1024 * 1024,
          contentType: 'video/mp4',
        },
      });
      assert.strictEqual(hugeRes.statusCode, 429);

      // Create 3 active sessions (limit = 3)
      const sessionIds: string[] = [];
      for (let i = 0; i < 3; i++) {
        const res = await uploadApp.inject({
          method: 'POST',
          url: '/uploads',
          headers: { authorization: `Bearer ${token}` },
          payload: {
            videoId,
            fileName: `part_${i}.mp4`,
            sizeBytes: 1024 * 1024,
            contentType: 'video/mp4',
          },
        });
        assert.strictEqual(res.statusCode, 201);
        sessionIds.push(res.json().uploadId as string);
      }

      // 4th active session rejected with 429 Too Many Requests
      const activeLimitRes = await uploadApp.inject({
        method: 'POST',
        url: '/uploads',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          videoId,
          fileName: 'overflow.mp4',
          sizeBytes: 1024 * 1024,
          contentType: 'video/mp4',
        },
      });
      assert.strictEqual(activeLimitRes.statusCode, 429);

      // Abort 1st session -> frees slot
      const abortRes = await uploadApp.inject({
        method: 'DELETE',
        url: `/uploads/${sessionIds[0]}`,
        headers: { authorization: `Bearer ${token}` },
      });
      assert.strictEqual(abortRes.statusCode, 200);
      assert.strictEqual(abortRes.json().status, 'aborted');

      // Expire remaining 2 sessions manually in DB and trigger abortExpiredSessions()
      await db
        .updateTable('upload_sessions')
        .set({ expires_at: new Date(Date.now() - 60_000) })
        .where('id', 'in', [sessionIds[1]!, sessionIds[2]!])
        .execute();

      const cleaned = await uploadService.abortExpiredSessions();
      assert.strictEqual(cleaned, 2);

      const expiredRow = await db
        .selectFrom('upload_sessions')
        .select('status')
        .where('id', '=', sessionIds[1]!)
        .executeTakeFirstOrThrow();
      assert.strictEqual(expiredRow.status, 'expired');
    });
  });
});
