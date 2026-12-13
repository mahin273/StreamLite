import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rmSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import fastifyCookie from '@fastify/cookie';
import ffmpegStatic from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';
import { NestFactory } from '@nestjs/core';
import { type MicroserviceOptions, Transport } from '@nestjs/microservices';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Redis } from 'ioredis';
import pg from 'pg';
import {
  AuthModule,
  EmailService,
  AUTH_DATABASE,
  loadAuthConfig,
  type AuthDatabase,
} from '@streamlite/auth-service';
import { S3BlobStorage } from '@streamlite/blob';
import {
  CATALOG_POOL,
  CatalogEventsHandler,
  CatalogModule,
} from '@streamlite/catalog-service';
import { EventTopics, KafkaEventBus, type EventConsumer } from '@streamlite/events';
import { ProblemDetailsFilter } from '@streamlite/http';
import { OutboxRelay } from '@streamlite/outbox';
import { ProtoPackages, getProtoPath } from '@streamlite/proto-gen';
import { StreamingModule } from '@streamlite/streaming-service';
import {
  JobRepository,
  JOB_PROCESSOR,
  TRANSCODER_POOL,
  TranscoderModule,
  TranscoderWorker,
  VideoUploadedConsumer,
  type JobProcessor,
} from '@streamlite/transcoder-service';
import { UPLOAD_POOL, UploadModule } from '@streamlite/upload-service';
import { ProgressFlushWorker, WatchHistoryModule } from '@streamlite/watch-history-service';
import {
  extractSetCookieValue,
  generateSampleMp4,
  pollUntil,
  requestJson,
  resolveEnvValue,
} from './helpers.js';

interface AuthLoginResult {
  accessToken: string;
}

interface TitleResult {
  id: string;
  status: string;
  videos?: Array<{ id: string; status: string }>;
}

interface UploadInitResult {
  uploadId: string;
  parts: Array<{ n: number; url: string }>;
}

interface PlaybackResult {
  sessionId: string;
  manifestUrl: string;
  resumePositionSec: number;
}

interface ContinueWatchingItemResult {
  titleId: string;
  videoId: string;
  positionSec: number;
}

interface MailpitListResponse {
  messages: Array<{ ID: string; To: Array<{ Address: string }> }>;
}

interface MailpitMessageResponse {
  Text: string;
}

describe('StreamLite E2E Journey & Chaos Recovery (Live Gateway + Services)', () => {
  const gatewayUrl = 'http://localhost:8080';
  const mailpitUrl = 'http://localhost:8025';
  const mediaSecret = resolveEnvValue('MEDIA_SECRET', 'dev_media_edge_signing_secret_key_32');
  const runId = randomUUID().slice(0, 8);
  const sampleMp4Path = resolve('/tmp', `streamlite-e2e-${runId}.mp4`);

  let authApp!: NestFastifyApplication;
  let catalogApp!: NestFastifyApplication;
  let uploadApp!: NestFastifyApplication;
  let streamingApp!: NestFastifyApplication;
  let chaosStreamingApp!: NestFastifyApplication;
  let watchApp!: NestFastifyApplication;
  let transcoderApp!: NestFastifyApplication;

  let kafkaBus!: KafkaEventBus;
  let uploadRelay!: OutboxRelay;
  let transcoderRelay!: OutboxRelay;
  let eventConsumer!: EventConsumer;
  let transcoderWorker!: TranscoderWorker;
  let authPool!: pg.Pool;
  let uploadPool!: pg.Pool;
  let catalogPool!: pg.Pool;
  let transcoderPool!: pg.Pool;
  let authDb!: AuthDatabase;
  let emailService!: EmailService;
  let redis!: Redis;
  let blobStorage!: S3BlobStorage;

  const createdS3RawKeys: string[] = [];
  const createdMediaPrefixes: string[] = [];
  const createdJobVideoIds: string[] = [];

  before(async () => {
    const rawBucket = resolveEnvValue('S3_RAW_BUCKET', 'raw');
    const mediaBucket = resolveEnvValue('S3_MEDIA_BUCKET', 'media');
    const imagesBucket = resolveEnvValue('S3_IMAGES_BUCKET', 'images');
    blobStorage = new S3BlobStorage();
    await blobStorage.ensureBucketExists(rawBucket);
    await blobStorage.ensureBucketExists(mediaBucket);
    await blobStorage.ensureBucketExists(imagesBucket);

    await generateSampleMp4(sampleMp4Path);

    // 1. Auth HTTP (:3001)
    const authDbUrl = resolveEnvValue(
      'AUTH_DB_URL',
      'postgres://auth:10273@localhost:5438/auth_db',
    );
    authApp = await NestFactory.create<NestFastifyApplication>(
      AuthModule.register({
        connectionString: authDbUrl,
        authConfig: {
          ...loadAuthConfig(),
          rateLimitRegisterPoints: 50,
        },
      }),
      new FastifyAdapter(),
      { logger: false },
    );
    await authApp.register(fastifyCookie as never);
    authApp.useGlobalFilters(new ProblemDetailsFilter());
    await authApp.listen(3001, '0.0.0.0');
    authPool = authApp.get<pg.Pool>('AUTH_POOL');
    authDb = authApp.get<AuthDatabase>(AUTH_DATABASE);
    emailService = authApp.get(EmailService);

    // 2. Catalog HTTP (:3002) + gRPC (:50052)
    catalogApp = await NestFactory.create<NestFastifyApplication>(
      CatalogModule.register(),
      new FastifyAdapter(),
      { logger: false },
    );
    catalogApp.useGlobalFilters(new ProblemDetailsFilter());
    catalogApp.connectMicroservice<MicroserviceOptions>({
      transport: Transport.GRPC,
      options: {
        package: ProtoPackages.CATALOG_V1,
        protoPath: getProtoPath('catalog', 'v1'),
        url: '0.0.0.0:50052',
      },
    });
    await catalogApp.startAllMicroservices();
    await catalogApp.listen(3002, '0.0.0.0');
    catalogPool = catalogApp.get<pg.Pool>(CATALOG_POOL);

    // 3. Watch History HTTP (:3005) + gRPC (:50055)
    watchApp = await NestFactory.create<NestFastifyApplication>(
      WatchHistoryModule.register({
        watchConfig: { autoStartFlusher: false },
      }),
      new FastifyAdapter(),
      { logger: false },
    );
    watchApp.useGlobalFilters(new ProblemDetailsFilter());
    watchApp.connectMicroservice<MicroserviceOptions>({
      transport: Transport.GRPC,
      options: {
        package: ProtoPackages.WATCH_V1,
        protoPath: getProtoPath('watch', 'v1'),
        url: '0.0.0.0:50055',
      },
    });
    await watchApp.startAllMicroservices();
    await watchApp.listen(3005, '0.0.0.0');

    // 4. Upload HTTP (:3003)
    uploadApp = await NestFactory.create<NestFastifyApplication>(
      UploadModule.register({
        uploadConfig: { catalogGrpcUrl: '127.0.0.1:50052' },
      }),
      new FastifyAdapter(),
      { logger: false },
    );
    uploadApp.useGlobalFilters(new ProblemDetailsFilter());
    await uploadApp.listen(3003, '0.0.0.0');
    uploadPool = uploadApp.get<pg.Pool>(UPLOAD_POOL);

    // 5. Streaming HTTP (:3004) + Chaos Streaming HTTP with dead Watch gRPC (:3014)
    streamingApp = await NestFactory.create<NestFastifyApplication>(
      StreamingModule.register({
        streamingConfig: {
          catalogGrpcUrl: '127.0.0.1:50052',
          watchGrpcUrl: '127.0.0.1:50055',
          mediaBaseUrl: 'http://localhost:8090',
          mediaSecret,
        },
      }),
      new FastifyAdapter(),
      { logger: false },
    );
    streamingApp.useGlobalFilters(new ProblemDetailsFilter());
    await streamingApp.listen(3004, '0.0.0.0');

    chaosStreamingApp = await NestFactory.create<NestFastifyApplication>(
      StreamingModule.register({
        streamingConfig: {
          catalogGrpcUrl: '127.0.0.1:50052',
          watchGrpcUrl: '127.0.0.1:59999', // Closed port -> triggers Watch circuit breaker fallback
          grpcTimeoutMs: 250,
          watchBreakerFailureThreshold: 1,
          mediaBaseUrl: 'http://localhost:8090',
          mediaSecret,
        },
      }),
      new FastifyAdapter(),
      { logger: false },
    );
    chaosStreamingApp.useGlobalFilters(new ProblemDetailsFilter());
    await chaosStreamingApp.listen(3014, '127.0.0.1');

    // 6. Transcoder Context + Event Relays
    const ffmpegBin =
      typeof ffmpegStatic === 'string' ? ffmpegStatic : (ffmpegStatic as unknown as string);
    const ffprobeBin = ffprobeStatic.path;

    transcoderApp = await NestFactory.create<NestFastifyApplication>(
      TranscoderModule.register({
        transcoderConfig: {
          workerId: `e2e-worker-${runId}`,
          pollIntervalMs: 200,
          leaseDurationSec: 30,
          heartbeatIntervalMs: 5000,
          ffmpegBin,
          ffprobeBin,
        },
      }),
      new FastifyAdapter(),
      { logger: false },
    );
    await transcoderApp.init();
    transcoderPool = transcoderApp.get<pg.Pool>(TRANSCODER_POOL);
    transcoderWorker = transcoderApp.get(TranscoderWorker);
    const videoUploadedConsumer = transcoderApp.get(VideoUploadedConsumer);
    const catalogEventsHandler = catalogApp.get(CatalogEventsHandler);

    kafkaBus = new KafkaEventBus({ clientId: `streamlite-e2e-${runId}` });
    await kafkaBus.connectProducer();

    eventConsumer = kafkaBus.createConsumer({
      groupId: `streamlite-e2e-consumer-${runId}`,
      fromBeginning: false,
    });
    await eventConsumer.connect();
    await eventConsumer.subscribe([EventTopics.VIDEO_UPLOADED, EventTopics.VIDEO_TRANSCODED]);
    await eventConsumer.run(async (envelope, ctx) => {
      if (ctx.topic === EventTopics.VIDEO_UPLOADED) {
        await videoUploadedConsumer.handleMessage(envelope);
        await catalogEventsHandler.handleVideoUploaded(envelope);
      } else if (ctx.topic === EventTopics.VIDEO_TRANSCODED) {
        await catalogEventsHandler.handleVideoTranscoded(envelope);
      }
    });

    uploadRelay = new OutboxRelay({ pool: uploadPool, bus: kafkaBus, pollIntervalMs: 150 });
    transcoderRelay = new OutboxRelay({ pool: transcoderPool, bus: kafkaBus, pollIntervalMs: 150 });
    uploadRelay.start();
    transcoderRelay.start();
    transcoderWorker.start();

    redis = new Redis(resolveEnvValue('REDIS_URL', 'redis://localhost:6379'));
  });

  after(async () => {
    await transcoderWorker?.stop().catch(() => {});
    await uploadRelay?.stop().catch(() => {});
    await transcoderRelay?.stop().catch(() => {});
    await eventConsumer?.disconnect().catch(() => {});
    await kafkaBus?.disconnect().catch(() => {});

    await Promise.all([
      authApp?.close().catch(() => {}),
      catalogApp?.close().catch(() => {}),
      uploadApp?.close().catch(() => {}),
      streamingApp?.close().catch(() => {}),
      chaosStreamingApp?.close().catch(() => {}),
      watchApp?.close().catch(() => {}),
      transcoderApp?.close().catch(() => {}),
    ]);
    await redis?.quit().catch(() => {});

    const rawBucket = resolveEnvValue('S3_RAW_BUCKET', 'raw');
    const mediaBucket = resolveEnvValue('S3_MEDIA_BUCKET', 'media');
    for (const key of createdS3RawKeys) {
      await blobStorage.deleteObject(rawBucket, key).catch(() => {});
    }
    for (const prefix of createdMediaPrefixes) {
      await blobStorage.deleteObject(mediaBucket, `${prefix}master.m3u8`).catch(() => {});
    }
    for (const jobVideoId of createdJobVideoIds) {
      await transcoderPool?.query(`DELETE FROM jobs WHERE video_id = $1`, [jobVideoId]).catch(() => {});
    }
    rmSync(sampleMp4Path, { force: true });
  });

  it('completes full end-to-end journey through Traefik (:8080), S3 (:8333), FFmpeg, and media-edge (:8090) + verifies Chaos scenarios', async () => {
    const email = `e2e-${runId}@streamlite.dev`;
    const password = `E2E_StrongPass!_${runId}`;

    // 1. Register via Traefik :8080 -> dispatch SMTP -> read verification token from Mailpit
    const reg = await requestJson<{ message: string }>(`${gatewayUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password, displayName: 'E2E Creator' }),
    });
    assert.equal(reg.status, 202);
    await emailService.processOutboxBatch(authDb, 20);

    const verifyToken = await pollUntil(async () => {
      const listRes = await requestJson<MailpitListResponse>(`${mailpitUrl}/api/v1/messages`);
      const match = listRes.data.messages.find((m) =>
        m.To.some((r) => r.Address.toLowerCase() === email.toLowerCase()),
      );
      if (!match) return null;
      const msgRes = await requestJson<MailpitMessageResponse>(
        `${mailpitUrl}/api/v1/message/${match.ID}`,
      );
      return msgRes.data.Text.match(/token=([0-9a-f]{64})/)?.[1] ?? null;
    }, 10_000, 200, 'Mailpit verification email');

    const verifyRes = await requestJson(`${gatewayUrl}/api/v1/auth/verify-email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: verifyToken }),
    });
    assert.equal(verifyRes.status, 200);

    // Promote E2E account to creator so it can publish titles via catalog-svc
    await authPool.query(`UPDATE users SET role = 'creator' WHERE email = $1`, [email]);

    // 2. Login via Traefik :8080 and exchange default profile JWT
    const loginRes = await requestJson<AuthLoginResult>(`${gatewayUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    assert.equal(loginRes.status, 200);
    const refreshCookie1 = extractSetCookieValue(loginRes.headers, 'refreshToken');
    assert.ok(refreshCookie1, 'Expected refreshToken HttpOnly cookie on login');

    const profilesRes = await requestJson<Array<{ id: string }>>(
      `${gatewayUrl}/api/v1/profiles`,
      {
        headers: { Authorization: `Bearer ${loginRes.data.accessToken}` },
      },
    );
    assert.equal(profilesRes.status, 200);
    const profileId = profilesRes.data[0]!.id;

    const profTokenRes = await requestJson<{ accessToken: string }>(
      `${gatewayUrl}/api/v1/auth/profile-token`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          Authorization: `Bearer ${loginRes.data.accessToken}`,
        },
        body: JSON.stringify({ profileId }),
      },
    );
    assert.equal(profTokenRes.status, 200);
    const jwt = profTokenRes.data.accessToken;

    // 3. Create Movie Title + Direct-to-S3 Multipart Upload
    const titleRes = await requestJson<TitleResult>(`${gatewayUrl}/api/v1/titles`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        Authorization: `Bearer ${jwt}`,
      },
      body: JSON.stringify({
        type: 'movie',
        name: `E2E Blender Short ${runId}`,
        synopsis: 'Synthetic MP4 end-to-end streaming test clip.',
        year: 2026,
        rating: 12,
        genres: ['Sci-Fi', 'Animation'],
      }),
    });
    assert.equal(titleRes.status, 201);
    const titleId = titleRes.data.id;
    const videoId = titleRes.data.videos![0]!.id;
    createdMediaPrefixes.push(`${videoId}/`);

    const fileSize = statSync(sampleMp4Path).size;
    const uploadInit = await requestJson<UploadInitResult>(`${gatewayUrl}/api/v1/uploads`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        Authorization: `Bearer ${jwt}`,
      },
      body: JSON.stringify({
        videoId,
        fileName: 'source.mp4',
        sizeBytes: fileSize,
        contentType: 'video/mp4',
      }),
    });
    assert.equal(uploadInit.status, 201);

    const { readFileSync } = await import('node:fs');
    const mp4Bytes = readFileSync(sampleMp4Path);
    const s3PutRes = await fetch(uploadInit.data.parts[0]!.url, {
      method: 'PUT',
      headers: { 'content-type': 'video/mp4' },
      body: mp4Bytes,
    });
    assert.equal(s3PutRes.status, 200);
    const etag = s3PutRes.headers.get('etag');
    assert.ok(etag, 'SeaweedFS S3 must return exposed ETag header');

    // Chaos Check A: Duplicate POST /uploads/:id/complete must stay idempotent (single outbox event)
    const completeBody = JSON.stringify({ parts: [{ n: 1, etag }] });
    const comp1 = await requestJson(`${gatewayUrl}/api/v1/uploads/${uploadInit.data.uploadId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${jwt}` },
      body: completeBody,
    });
    const comp2 = await requestJson(`${gatewayUrl}/api/v1/uploads/${uploadInit.data.uploadId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${jwt}` },
      body: completeBody,
    });
    assert.equal(comp1.status, 200);
    assert.equal(comp2.status, 200);
    const outboxCountRes = await uploadPool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM outbox WHERE key = $1 AND topic = $2`,
      [videoId, EventTopics.VIDEO_UPLOADED],
    );
    assert.equal(Number(outboxCountRes.rows[0]?.cnt), 1, 'Duplicate complete emitted >1 event');

    // 4. Wait for Transcoder FFmpeg + HLS Upload -> Catalog READY
    await pollUntil(async () => {
      const r = await catalogPool.query<{ status: string }>(
        `SELECT status FROM videos WHERE id = $1`,
        [videoId],
      );
      return r.rows[0]?.status === 'ready' ? true : null;
    }, 30_000, 300, 'video status=ready');

    // 5. Publish Title & Authorize Playback via Traefik :8080
    const publishRes = await requestJson<TitleResult>(
      `${gatewayUrl}/api/v1/titles/${titleId}/publish`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${jwt}` },
      },
    );
    assert.equal(publishRes.status, 200);
    assert.equal(publishRes.data.status, 'published');

    const playRes = await requestJson<PlaybackResult>(`${gatewayUrl}/api/v1/playback`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        Authorization: `Bearer ${jwt}`,
      },
      body: JSON.stringify({ videoId }),
    });
    assert.equal(playRes.status, 201);
    assert.match(playRes.data.manifestUrl, /^http:\/\/localhost:8090\/media\//);

    // 6. Fetch Signed master.m3u8, variant playlist, and first .m4s segment from media-edge :8090
    const masterRes = await fetch(playRes.data.manifestUrl);
    assert.equal(masterRes.status, 200);
    const masterText = await masterRes.text();
    const variantRel = masterText
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith('#'));
    assert.ok(variantRel, 'Expected variant playlist entry in master.m3u8');

    const baseManifestDir = playRes.data.manifestUrl.replace(/\/[^/]+$/, '/');
    const variantRes = await fetch(`${baseManifestDir}${variantRel}`);
    assert.equal(variantRes.status, 200);
    const variantText = await variantRes.text();
    const segmentRel = variantText
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.endsWith('.m4s'));
    assert.ok(segmentRel, 'Expected .m4s segment entry in variant playlist');

    const segUrl = `${baseManifestDir}${variantRel.replace(/\/[^/]+$/, '/')}${segmentRel}`;
    const segRes = await fetch(segUrl);
    assert.equal(segRes.status, 200);
    assert.ok((await segRes.arrayBuffer()).byteLength > 0);

    // 7. Record Progress -> Verify Continue Watching -> Release Stream Slot
    const progRes = await requestJson(`${gatewayUrl}/api/v1/progress`, {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        Authorization: `Bearer ${jwt}`,
      },
      body: JSON.stringify({
        titleId,
        videoId,
        positionSec: 42,
        durationSec: 120,
        state: 'paused',
      }),
    });
    assert.equal(progRes.status, 200);

    // Flush Redis write-behind buffer to Postgres and verify Continue Watching row via gateway
    await watchApp.get(ProgressFlushWorker).flushBatch();

    const cwRes = await requestJson<ContinueWatchingItemResult[]>(
      `${gatewayUrl}/api/v1/me/continue-watching`,
      { headers: { Authorization: `Bearer ${jwt}` } },
    );
    assert.equal(cwRes.status, 200);
    const cwItem = cwRes.data.find((i) => i.titleId === titleId);
    assert.ok(cwItem, 'Expected title in Continue Watching row');
    assert.equal(cwItem.positionSec, 37, 'Continue Watching applies 5s resume rewind (42 -> 37)');

    const stopRes = await fetch(`${gatewayUrl}/api/v1/playback/${playRes.data.sessionId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${jwt}` },
    });
    assert.ok(stopRes.status === 200 || stopRes.status === 204);

    // 8. Chaos Check B: Watch-svc unavailable -> playback degrades resumePositionSec=0 without 5xx
    const chaosPlayRes = await requestJson<PlaybackResult>('http://127.0.0.1:3014/playback', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        Authorization: `Bearer ${jwt}`,
      },
      body: JSON.stringify({ videoId }),
    });
    assert.equal(chaosPlayRes.status, 201);
    assert.equal(chaosPlayRes.data.resumePositionSec, 0);

    // 9. Chaos Check C: Mid-job worker crash (lease expiry) -> rescuing worker completes & old worker is fenced
    await transcoderWorker.stop();
    const existingJobRow = await transcoderPool.query<{ source_key: string }>(
      `SELECT source_key FROM jobs WHERE video_id = $1`,
      [videoId],
    );
    const actualSourceKey = existingJobRow.rows[0]?.source_key;
    assert.ok(actualSourceKey, 'Expected completed upload job source_key in transcoder DB');
    createdS3RawKeys.push(actualSourceKey);

    const chaosVideoId = randomUUID();
    createdJobVideoIds.push(videoId, chaosVideoId);
    const jobRepo = transcoderApp.get(JobRepository);
    const processor = transcoderApp.get<JobProcessor>(JOB_PROCESSOR);
    await transcoderPool.query(
      `INSERT INTO jobs (video_id, source_key, max_attempts) VALUES ($1, $2, 3)`,
      [chaosVideoId, actualSourceKey],
    );
    const staleClaim = await jobRepo.claimNextJob('dead-worker-1', 1);
    assert.ok(staleClaim);
    assert.equal(staleClaim.video_id, chaosVideoId);

    // Wait >1s for 1s lease to expire, simulating dead-worker-1 crash before heartbeat renewal
    await new Promise((r) => setTimeout(r, 1250));
    const rescuedClaim = await jobRepo.claimNextJob('rescue-worker-2', 30);
    assert.ok(rescuedClaim, 'Expected rescue-worker-2 to reclaim expired lease');
    assert.equal(rescuedClaim.id, staleClaim.id);

    // Old worker attempts late completion commit -> must be fenced (returns false)
    const fencedCommit = await jobRepo.markSucceeded({
      jobId: staleClaim.id,
      workerId: 'dead-worker-1',
      ladder: [{ resolution: '480p', width: 640, height: 360, bitrateKbps: 800, playlistKey: `${chaosVideoId}/480p/index.m3u8` }],
      outboxEvent: {
        id: randomUUID(),
        key: chaosVideoId,
        topic: EventTopics.VIDEO_TRANSCODED,
        payload: {
          id: randomUUID(),
          type: EventTopics.VIDEO_TRANSCODED,
          version: 1,
          timestamp: new Date().toISOString(),
          producer: 'transcoder-svc',
          traceId: runId,
          data: {
            videoId: chaosVideoId,
            durationSec: 2,
            renditions: ['480p'],
            hlsMasterKey: `${chaosVideoId}/master.m3u8`,
            posterKey: `${chaosVideoId}/poster.jpg`,
            spritesKey: null,
          },
        },
      },
    });
    assert.equal(fencedCommit, undefined, 'Stalled worker must be fenced from committing expired lease');

    // Run rescue worker real FFmpeg processor & commit
    createdMediaPrefixes.push(`${chaosVideoId}/`);
    const processed = await processor.process(rescuedClaim, {
      signal: new AbortController().signal,
      reportProgress: () => {},
    });
    const rescueCommit = await jobRepo.markSucceeded({
      jobId: rescuedClaim.id,
      workerId: 'rescue-worker-2',
      ladder: processed.ladder,
      outboxEvent: processed.outboxEvent,
    });
    assert.equal(rescueCommit?.status, 'succeeded');

    // 10. Chaos Check D: Replaying stale refresh token revokes entire session family
    const rot1 = await requestJson<AuthLoginResult>(`${gatewayUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: `refreshToken=${refreshCookie1}` },
    });
    assert.equal(rot1.status, 200);
    const refreshCookie2 = extractSetCookieValue(rot1.headers, 'refreshToken');
    assert.ok(refreshCookie2);

    // Attacker replays R1 -> rejected with 401 and family revoked
    const replayR1 = await requestJson(`${gatewayUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: `refreshToken=${refreshCookie1}` },
    });
    assert.equal(replayR1.status, 401);

    // Legitimate user tries R2 -> also rejected with 401 because entire family was revoked
    const tryR2AfterReuse = await requestJson(`${gatewayUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: `refreshToken=${refreshCookie2}` },
    });
    assert.equal(tryR2AfterReuse.status, 401);
  });
});
