import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import * as jose from 'jose';
import { Redis } from 'ioredis';
import { ProblemDetailsFilter } from '@streamlite/http';
import {
  ProgressBufferStore,
  ProgressFlushWorker,
  WATCH_CONFIG,
  WATCH_DB,
  WATCH_REDIS_CLIENT,
  WatchHistoryModule,
  WatchRepository,
  type ProgressResponse,
  type PutProgressResponse,
  type WatchDatabase,
} from '../index.js';

describe('Watch History DB & Redis Write-Behind (Integration)', () => {
  let app: NestFastifyApplication;
  let db: WatchDatabase;
  let redis: Redis;
  let flushWorker: ProgressFlushWorker;
  let bufferStore: ProgressBufferStore;
  let privateKey: Awaited<ReturnType<typeof jose.generateKeyPair>>['privateKey'];

  const dbUrl = process.env['WATCH_DB_URL'] || 'postgres://watch:10273@localhost:5436/watch_db';
  const redisUrl = process.env['REDIS_URL'] || 'redis://localhost:6379';
  const trackedKeys: string[] = [];

  async function clearRedisProgress(): Promise<void> {
    await redis.del('progress:dirty');
    for (const key of trackedKeys.splice(0, trackedKeys.length)) {
      await redis.del(key);
    }
  }

  before(async () => {
    const keyPair = await jose.generateKeyPair('EdDSA', { crv: 'Ed25519' });
    privateKey = keyPair.privateKey;
    const publicJwk = await jose.exportJWK(keyPair.publicKey);
    publicJwk.kid = 'watch-test-key';
    publicJwk.use = 'sig';
    publicJwk.alg = 'EdDSA';

    app = await NestFactory.create<NestFastifyApplication>(
      WatchHistoryModule.register({
        connectionString: dbUrl,
        maxConnections: 5,
        watchConfig: {
          redisUrl,
          autoStartFlusher: false,
          flushIntervalMs: 10_000,
          flushBatchSize: 50,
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

    app.useGlobalFilters(new ProblemDetailsFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    db = app.get<WatchDatabase>(WATCH_DB);
    redis = app.get<Redis>(WATCH_REDIS_CLIENT);
    flushWorker = app.get(ProgressFlushWorker);
    bufferStore = app.get(ProgressBufferStore);
  });

  after(async () => {
    await clearRedisProgress().catch(() => {});
    await app?.close();
  });

  beforeEach(async () => {
    await clearRedisProgress();
    await db.deleteFrom('outbox').execute();
    await db.deleteFrom('processed_events').execute();
    await db.deleteFrom('watch_progress').execute();
  });

  async function issueToken(opts: { pid?: string; includeProfile?: boolean }): Promise<string> {
    const claims: Record<string, unknown> = {
      role: 'viewer',
      email_verified: true,
      sid: randomUUID(),
    };
    if (opts.includeProfile !== false) {
      claims['pid'] = opts.pid ?? randomUUID();
      claims['age'] = 18;
    }

    return new jose.SignJWT(claims)
      .setProtectedHeader({ alg: 'EdDSA', kid: 'watch-test-key' })
      .setSubject(randomUUID())
      .setIssuer('streamlite-auth')
      .setAudience('streamlite-api')
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(privateKey);
  }

  it('exposes /healthz and /readyz checking Postgres & Redis', async () => {
    const fastify = app.getHttpAdapter().getInstance();

    const health = await fastify.inject({ method: 'GET', url: '/healthz' });
    assert.equal(health.statusCode, 200);
    assert.deepEqual(health.json(), { status: 'ok' });

    const ready = await fastify.inject({ method: 'GET', url: '/readyz' });
    assert.equal(ready.statusCode, 200);
    assert.deepEqual(ready.json(), { status: 'ready', postgres: 'ok', redis: 'ok' });
  });

  it('enforces auth, profile claim (@RequireProfile), and strict DTO validation', async () => {
    const fastify = app.getHttpAdapter().getInstance();
    const body = {
      titleId: randomUUID(),
      videoId: randomUUID(),
      positionSec: 45,
      durationSec: 1200,
      state: 'playing',
    };

    const unauth = await fastify.inject({ method: 'PUT', url: '/progress', payload: body });
    assert.equal(unauth.statusCode, 401);

    const noPidToken = await issueToken({ includeProfile: false });
    const noPidRes = await fastify.inject({
      method: 'PUT',
      url: '/progress',
      headers: { authorization: `Bearer ${noPidToken}` },
      payload: body,
    });
    assert.equal(noPidRes.statusCode, 403);

    const pidToken = await issueToken({});
    const invalidRes = await fastify.inject({
      method: 'PUT',
      url: '/progress',
      headers: { authorization: `Bearer ${pidToken}` },
      payload: { ...body, positionSec: -5, extraField: true },
    });
    assert.equal(invalidRes.statusCode, 400);
  });

  it('buffers hot progress in Redis, serves Redis-first reads, and batches writes to Postgres with selective outbox events', async () => {
    const fastify = app.getHttpAdapter().getInstance();
    const profileId = randomUUID();
    const token = await issueToken({ pid: profileId });

    const titleId = randomUUID();
    const vidPlaying = randomUUID();
    const vidCompleted = randomUUID();
    const vidStopped = randomUUID();
    trackedKeys.push(
      `progress:${profileId}:${vidPlaying}`,
      `progress:${profileId}:${vidCompleted}`,
      `progress:${profileId}:${vidStopped}`,
    );

    // 1. Mid-stream playing tick -> buffered in Redis ONLY (no DB write yet)
    const put1 = await fastify.inject({
      method: 'PUT',
      url: '/progress',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        titleId,
        videoId: vidPlaying,
        positionSec: 120,
        durationSec: 1000,
        state: 'playing',
      },
    });
    assert.equal(put1.statusCode, 200);
    assert.equal((put1.json() as PutProgressResponse).persistedMode, 'redis_buffered');

    const dbBeforeFlush = await db.selectFrom('watch_progress').selectAll().execute();
    assert.equal(dbBeforeFlush.length, 0);

    // Overwrite same video at newer timestamp (coalesced in Redis)
    await fastify.inject({
      method: 'PUT',
      url: '/progress',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        titleId,
        videoId: vidPlaying,
        positionSec: 400,
        durationSec: 1000,
        state: 'playing',
      },
    });

    // Hot read serves 400 directly from Redis
    const getHot = await fastify.inject({
      method: 'GET',
      url: `/progress/${vidPlaying}`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(getHot.statusCode, 200);
    const hotBody = getHot.json() as ProgressResponse;
    assert.equal(hotBody.source, 'redis');
    assert.equal(hotBody.positionSec, 400);
    assert.equal(hotBody.completed, false);

    // 2. Video crossing >= 92% -> marked completed = true & triggers COMPLETED event
    await fastify.inject({
      method: 'PUT',
      url: '/progress',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        titleId,
        videoId: vidCompleted,
        positionSec: 930,
        durationSec: 1000,
        state: 'playing',
      },
    });

    // 3. Video explicitly ended early -> emits STOPPED event
    await fastify.inject({
      method: 'PUT',
      url: '/progress',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        titleId,
        videoId: vidStopped,
        positionSec: 210,
        durationSec: 1000,
        state: 'ended',
      },
    });

    // 4. Flush all dirty batches into watch_progress + outbox
    const flushedCount = await flushWorker.flushAll();
    assert.equal(flushedCount, 3);
    assert.equal(await redis.scard('progress:dirty'), 0);

    const dbRows = await db.selectFrom('watch_progress').selectAll().execute();
    assert.equal(dbRows.length, 3);

    const completedRow = dbRows.find((r) => r.video_id === vidCompleted);
    assert.equal(completedRow?.completed, true);

    const playingRow = dbRows.find((r) => r.video_id === vidPlaying);
    assert.equal(playingRow?.position_sec, 400);
    assert.equal(playingRow?.completed, false);

    // Outbox contains exactly 2 events (COMPLETED + STOPPED; zero for mid-play ticks)
    const outboxRows = await db.selectFrom('outbox').selectAll().execute();
    assert.equal(outboxRows.length, 2);
    const eventTypes = outboxRows
      .map((r) => (r.payload as { data: { eventType: string } }).data.eventType)
      .sort();
    assert.deepEqual(eventTypes, ['COMPLETED', 'STOPPED']);

    // Re-flushing an already-completed video tick must NOT duplicate COMPLETED event
    await fastify.inject({
      method: 'PUT',
      url: '/progress',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        titleId,
        videoId: vidCompleted,
        positionSec: 950,
        durationSec: 1000,
        state: 'playing',
      },
    });
    await flushWorker.flushAll();
    const outboxAfterSecondFlush = await db.selectFrom('outbox').selectAll().execute();
    assert.equal(outboxAfterSecondFlush.length, 2);

    // Deleting Redis hash falls back cleanly to Postgres on GET /progress/:videoId
    await redis.del(`progress:${profileId}:${vidPlaying}`);
    const getCold = await fastify.inject({
      method: 'GET',
      url: `/progress/${vidPlaying}`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(getCold.statusCode, 200);
    const coldBody = getCold.json() as ProgressResponse;
    assert.equal(coldBody.source, 'postgres');
    assert.equal(coldBody.positionSec, 400);
  });

  it('restores popped dirty members back into Redis if PostgreSQL batch upsert fails', async () => {
    const profileId = randomUUID();
    const videoId = randomUUID();
    const titleId = randomUUID();
    trackedKeys.push(`progress:${profileId}:${videoId}`);

    await bufferStore.setProgress(
      {
        profileId,
        videoId,
        titleId,
        positionSec: 88,
        durationSec: 1000,
        completed: false,
        state: 'playing',
        updatedAtMs: Date.now(),
      },
      3600,
    );

    const failingRepo = {
      upsertProgressBatch: async () => {
        throw new Error('simulated db connection drop');
      },
    } as unknown as WatchRepository;

    const isolatedWorker = new ProgressFlushWorker(
      app.get(WATCH_CONFIG),
      bufferStore,
      failingRepo,
    );

    await assert.rejects(() => isolatedWorker.flushBatch(), /simulated db connection drop/);
    const membersAfterFail = await redis.smembers('progress:dirty');
    assert.ok(membersAfterFail.includes(`${profileId}:${videoId}`));
  });

  it('degrades to direct Postgres write when Redis is unreachable and flushes dirty buffer on app shutdown', async () => {
    const keyPair = await jose.generateKeyPair('EdDSA', { crv: 'Ed25519' });
    const priv = keyPair.privateKey;
    const pub = await jose.exportJWK(keyPair.publicKey);
    pub.kid = 'fallback-key';
    pub.use = 'sig';
    pub.alg = 'EdDSA';

    const profileId = randomUUID();
    const token = await new jose.SignJWT({
      role: 'viewer',
      email_verified: true,
      sid: randomUUID(),
      pid: profileId,
      age: 18,
    })
      .setProtectedHeader({ alg: 'EdDSA', kid: 'fallback-key' })
      .setSubject(randomUUID())
      .setIssuer('streamlite-auth')
      .setAudience('streamlite-api')
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(priv);

    // 1. Test Redis outage fallback
    const deadRedis = new Redis('redis://127.0.0.1:63999', {
      maxRetriesPerRequest: 0,
      enableOfflineQueue: false,
      retryStrategy: null,
      lazyConnect: true,
    });
    // Suppress unhandled error event on dead client
    deadRedis.on('error', () => {});

    const fallbackApp = await NestFactory.create<NestFastifyApplication>(
      WatchHistoryModule.register({
        connectionString: dbUrl,
        maxConnections: 3,
        redisClient: deadRedis,
        watchConfig: {
          autoStartFlusher: false,
        },
        authnOptions: {
          localJwks: { keys: [pub] },
          issuer: 'streamlite-auth',
          audience: 'streamlite-api',
        },
      }),
      new FastifyAdapter(),
      { logger: false },
    );
    fallbackApp.useGlobalFilters(new ProblemDetailsFilter());
    await fallbackApp.init();
    await fallbackApp.getHttpAdapter().getInstance().ready();

    const fallbackVideoId = randomUUID();
    const res = await fallbackApp.getHttpAdapter().getInstance().inject({
      method: 'PUT',
      url: '/progress',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        titleId: randomUUID(),
        videoId: fallbackVideoId,
        positionSec: 333,
        durationSec: 1200,
        state: 'paused',
      },
    });
    assert.equal(res.statusCode, 200);
    assert.equal((res.json() as PutProgressResponse).persistedMode, 'postgres_fallback');

    const stored = await db
      .selectFrom('watch_progress')
      .selectAll()
      .where('profile_id', '=', profileId)
      .where('video_id', '=', fallbackVideoId)
      .executeTakeFirst();
    assert.equal(stored?.position_sec, 333);

    await fallbackApp.close();
    deadRedis.disconnect();

    // 2. Test graceful shutdown flush with live Redis
    const shutdownApp = await NestFactory.create<NestFastifyApplication>(
      WatchHistoryModule.register({
        connectionString: dbUrl,
        maxConnections: 3,
        watchConfig: {
          redisUrl,
          autoStartFlusher: false,
        },
        authnOptions: {
          localJwks: { keys: [pub] },
          issuer: 'streamlite-auth',
          audience: 'streamlite-api',
        },
      }),
      new FastifyAdapter(),
      { logger: false },
    );
    shutdownApp.useGlobalFilters(new ProblemDetailsFilter());
    await shutdownApp.init();
    await shutdownApp.getHttpAdapter().getInstance().ready();

    const shutdownVideoId = randomUUID();
    trackedKeys.push(`progress:${profileId}:${shutdownVideoId}`);

    const bufferedRes = await shutdownApp.getHttpAdapter().getInstance().inject({
      method: 'PUT',
      url: '/progress',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        titleId: randomUUID(),
        videoId: shutdownVideoId,
        positionSec: 555,
        durationSec: 1200,
        state: 'playing',
      },
    });
    assert.equal(bufferedRes.statusCode, 200);
    assert.equal((bufferedRes.json() as PutProgressResponse).persistedMode, 'redis_buffered');

    // Closing triggers ProgressFlushWorker.onModuleDestroy -> flushes 555 to DB before pool closes!
    await shutdownApp.close();

    const flushedOnClose = await db
      .selectFrom('watch_progress')
      .selectAll()
      .where('profile_id', '=', profileId)
      .where('video_id', '=', shutdownVideoId)
      .executeTakeFirst();
    assert.equal(flushedOnClose?.position_sec, 555);
  });
});
