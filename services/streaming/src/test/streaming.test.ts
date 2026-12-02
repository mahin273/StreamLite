import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { Controller, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { GrpcMethod, RpcException, Transport, type MicroserviceOptions } from '@nestjs/microservices';
import { status as GrpcStatus } from '@grpc/grpc-js';
import * as jose from 'jose';
import { Redis } from 'ioredis';
import { ProblemDetailsFilter } from '@streamlite/http';
import {
  ProtoPackages,
  getProtoPath,
  type GetNextEpisodeRequest,
  type GetNextEpisodeResponse,
  type GetPlayableVideoRequest,
  type GetPlayableVideoResponse,
  type GetPositionRequest,
  type GetPositionResponse,
} from '@streamlite/proto-gen';
import {
  CircuitBreaker,
  STREAM_REDIS_CLIENT,
  StreamingModule,
  WATCH_POSITION_PORT,
  signMediaUrl,
  type HeartbeatResponse,
  type StartPlaybackResponse,
  type WatchPositionPort,
} from '../index.js';

interface TestVideoRecord {
  videoId: string;
  titleId: string;
  status: string;
  titlePublished: boolean;
  ageRating: number;
  durationSec: number;
  nextEpisode?: {
    videoId: string;
    title: string;
    episodeNumber: number;
    seasonNumber: number;
  };
}

const catalogRecords = new Map<string, TestVideoRecord>();
const watchPositions = new Map<string, number>();

@Controller()
class TestCatalogGrpcServer {
  @GrpcMethod('CatalogService', 'GetPlayableVideo')
  getPlayableVideo(data: GetPlayableVideoRequest): GetPlayableVideoResponse {
    const rec = catalogRecords.get(data.videoId);
    if (!rec) {
      throw new RpcException({
        code: GrpcStatus.NOT_FOUND,
        message: `Video ${data.videoId} not found`,
      });
    }
    return {
      videoId: rec.videoId,
      titleId: rec.titleId,
      masterPlaylistKey: `${rec.videoId}/master.m3u8`,
      renditions: [
        {
          height: 1080,
          width: 1920,
          bitrate: 5_000_000,
          playlistKey: `${rec.videoId}/1080p/index.m3u8`,
        },
      ],
      durationSec: rec.durationSec,
      status: rec.status,
      ageRating: rec.ageRating,
      titlePublished: rec.titlePublished,
    };
  }

  @GrpcMethod('CatalogService', 'GetNextEpisode')
  getNextEpisode(data: GetNextEpisodeRequest): GetNextEpisodeResponse {
    const rec = catalogRecords.get(data.currentVideoId);
    if (!rec?.nextEpisode) {
      return {
        hasNext: false,
        nextVideoId: '',
        title: '',
        episodeNumber: 0,
        seasonNumber: 0,
      };
    }
    return {
      hasNext: true,
      nextVideoId: rec.nextEpisode.videoId,
      title: rec.nextEpisode.title,
      episodeNumber: rec.nextEpisode.episodeNumber,
      seasonNumber: rec.nextEpisode.seasonNumber,
    };
  }
}

@Module({
  controllers: [TestCatalogGrpcServer],
})
class TestCatalogGrpcModule {}

@Controller()
class TestWatchGrpcServer {
  @GrpcMethod('WatchService', 'GetPosition')
  getPosition(data: GetPositionRequest): GetPositionResponse {
    const pos = watchPositions.get(`${data.profileId}:${data.videoId}`) ?? 0;
    return {
      positionSec: pos,
      durationSec: 1800,
      completed: false,
    };
  }
}

@Module({
  controllers: [TestWatchGrpcServer],
})
class TestWatchGrpcModule {}

describe('Media Signer & Circuit Breaker (Unit)', () => {
  it('signs manifest URL matching nginx secure_link_md5 format', () => {
    const videoId = '11111111-2222-4333-8444-555555555555';
    const mediaSecret = 'super_secret_media_signing_key_32';
    const baseUrl = 'http://localhost:8090/';
    const fixedNow = 1_760_000_000;
    const ttl = 3600;

    const signed = signMediaUrl(videoId, baseUrl, mediaSecret, ttl, fixedNow);
    const expectedExp = fixedNow + ttl;
    const expectedSig = createHash('md5')
      .update(`${expectedExp} ${videoId} ${mediaSecret}`)
      .digest('base64url');

    assert.equal(signed.exp, expectedExp);
    assert.equal(signed.sig, expectedSig);
    assert.equal(
      signed.url,
      `http://localhost:8090/media/${expectedExp}/${expectedSig}/${videoId}/master.m3u8`,
    );
    assert.equal(signed.expiresAt, new Date(expectedExp * 1000).toISOString());
  });

  it('transitions CircuitBreaker CLOSED -> OPEN -> HALF_OPEN -> CLOSED', async () => {
    let clockMs = 1_000;
    const breaker = new CircuitBreaker({
      name: 'unit-breaker',
      failureThreshold: 2,
      resetTimeoutMs: 5_000,
      now: () => clockMs,
    });

    assert.equal(breaker.getState(), 'CLOSED');

    let downstreamCalls = 0;
    const failFn = async () => {
      downstreamCalls += 1;
      throw new Error('upstream down');
    };

    // 1st failure -> stays CLOSED
    assert.equal(await breaker.execute(failFn, () => 0), 0);
    assert.equal(breaker.getState(), 'CLOSED');

    // 2nd failure -> trips OPEN
    assert.equal(await breaker.execute(failFn, () => 0), 0);
    assert.equal(breaker.getState(), 'OPEN');

    // Call while OPEN short-circuits immediately without invoking downstream fn
    assert.equal(await breaker.execute(failFn, () => -1), -1);
    assert.equal(downstreamCalls, 2);

    // Advance past reset timeout -> transitions to HALF_OPEN
    clockMs += 5_500;
    assert.equal(breaker.getState(), 'HALF_OPEN');

    // Successful probe resets to CLOSED
    const okResult = await breaker.execute(async () => 42, () => 0);
    assert.equal(okResult, 42);
    assert.equal(breaker.getState(), 'CLOSED');
  });
});

describe('Streaming Authorization Service (Integration with Redis + Live Catalog & Watch gRPC)', () => {
  let streamingApp: NestFastifyApplication;
  let catalogGrpcApp: NestFastifyApplication;
  let watchGrpcApp: NestFastifyApplication | undefined;
  let redis: Redis;
  let watchPort: WatchPositionPort;
  let privateKey: Awaited<ReturnType<typeof jose.generateKeyPair>>['privateKey'];

  const catalogGrpcUrl = '127.0.0.1:50068';
  const watchGrpcUrl = '127.0.0.1:50069';
  const mediaBaseUrl = 'http://localhost:8090';
  const mediaSecret = 'test_media_edge_signing_secret_32';
  const trackedUserIds = new Set<string>();

  async function startWatchServer(): Promise<void> {
    watchGrpcApp = await NestFactory.create<NestFastifyApplication>(
      TestWatchGrpcModule,
      new FastifyAdapter(),
      { logger: false },
    );
    watchGrpcApp.connectMicroservice<MicroserviceOptions>({
      transport: Transport.GRPC,
      options: {
        package: ProtoPackages.WATCH_V1,
        protoPath: getProtoPath('watch', 'v1'),
        url: watchGrpcUrl,
      },
    });
    await watchGrpcApp.startAllMicroservices();
    await watchGrpcApp.init();
  }

  before(async () => {
    // 1. Start live Catalog & Watch gRPC servers
    catalogGrpcApp = await NestFactory.create<NestFastifyApplication>(
      TestCatalogGrpcModule,
      new FastifyAdapter(),
      { logger: false },
    );
    catalogGrpcApp.connectMicroservice<MicroserviceOptions>({
      transport: Transport.GRPC,
      options: {
        package: ProtoPackages.CATALOG_V1,
        protoPath: getProtoPath('catalog', 'v1'),
        url: catalogGrpcUrl,
      },
    });
    await catalogGrpcApp.startAllMicroservices();
    await catalogGrpcApp.init();

    await startWatchServer();

    // 2. Setup Ed25519 JWKS
    const keyPair = await jose.generateKeyPair('EdDSA', { crv: 'Ed25519' });
    privateKey = keyPair.privateKey;
    const publicJwk = await jose.exportJWK(keyPair.publicKey);
    publicJwk.kid = 'streaming-test-key';
    publicJwk.use = 'sig';
    publicJwk.alg = 'EdDSA';

    const redisUrl = process.env['REDIS_URL'] || 'redis://localhost:6379';
    redis = new Redis(redisUrl);

    // 3. Boot Streaming Service
    streamingApp = await NestFactory.create<NestFastifyApplication>(
      StreamingModule.register({
        streamingConfig: {
          catalogGrpcUrl,
          watchGrpcUrl,
          redisUrl,
          mediaBaseUrl,
          mediaSecret,
          signedUrlTtlSec: 6 * 3600,
          maxConcurrentStreams: 2,
          streamSlotTtlSec: 45,
          grpcTimeoutMs: 500,
          watchBreakerFailureThreshold: 2,
          watchBreakerResetTimeoutMs: 60_000,
        },
        authnOptions: {
          localJwks: { keys: [publicJwk] },
          issuer: 'streamlite-auth',
          audience: 'streamlite-api',
        },
        redisClient: redis,
      }),
      new FastifyAdapter(),
      { logger: false },
    );

    streamingApp.useGlobalFilters(new ProblemDetailsFilter());
    await streamingApp.init();
    await streamingApp.getHttpAdapter().getInstance().ready();

    watchPort = streamingApp.get<WatchPositionPort>(WATCH_POSITION_PORT);
    // Ensure clean Redis connection check
    assert.equal(await streamingApp.get<Redis>(STREAM_REDIS_CLIENT).ping(), 'PONG');
  });

  after(async () => {
    for (const userId of trackedUserIds) {
      await redis.del(`streams:${userId}`).catch(() => {});
    }
    await streamingApp?.close();
    if (watchGrpcApp) {
      await watchGrpcApp.close().catch(() => {});
    }
    await catalogGrpcApp?.close().catch(() => {});
  });

  beforeEach(async () => {
    catalogRecords.clear();
    watchPositions.clear();
    for (const userId of trackedUserIds) {
      await redis.del(`streams:${userId}`);
    }
    trackedUserIds.clear();
  });

  async function issueToken(opts: {
    sub?: string;
    pid?: string;
    age?: number;
    includeProfile?: boolean;
  }): Promise<string> {
    const sub = opts.sub ?? randomUUID();
    trackedUserIds.add(sub);

    const claims: Record<string, unknown> = {
      role: 'viewer',
      email_verified: true,
      sid: randomUUID(),
    };
    if (opts.includeProfile !== false) {
      claims['pid'] = opts.pid ?? randomUUID();
      if (opts.age !== undefined) {
        claims['age'] = opts.age;
      }
    }

    return new jose.SignJWT(claims)
      .setProtectedHeader({ alg: 'EdDSA', kid: 'streaming-test-key' })
      .setSubject(sub)
      .setIssuer('streamlite-auth')
      .setAudience('streamlite-api')
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(privateKey);
  }

  it('exposes /healthz and /readyz without authentication', async () => {
    const fastify = streamingApp.getHttpAdapter().getInstance();

    const healthRes = await fastify.inject({ method: 'GET', url: '/healthz' });
    assert.equal(healthRes.statusCode, 200);
    assert.deepEqual(healthRes.json(), { status: 'ok' });

    const readyRes = await fastify.inject({ method: 'GET', url: '/readyz' });
    assert.equal(readyRes.statusCode, 200);
    assert.deepEqual(readyRes.json(), { status: 'ready', redis: 'ok' });
  });

  it('rejects unauthenticated requests (401) and account-only JWTs missing pid (403)', async () => {
    const fastify = streamingApp.getHttpAdapter().getInstance();
    const videoId = randomUUID();

    const unauth = await fastify.inject({
      method: 'POST',
      url: '/playback',
      payload: { videoId },
    });
    assert.equal(unauth.statusCode, 401);

    const accountOnlyToken = await issueToken({ includeProfile: false });
    const noProfile = await fastify.inject({
      method: 'POST',
      url: '/playback',
      headers: { authorization: `Bearer ${accountOnlyToken}` },
      payload: { videoId },
    });
    assert.equal(noProfile.statusCode, 403);
  });

  it('rejects non-existent, unpublished, non-ready videos and maturity violations without taking a stream slot', async () => {
    const fastify = streamingApp.getHttpAdapter().getInstance();
    const userId = randomUUID();
    const kidsToken = await issueToken({ sub: userId, age: 12 });

    // 1. Missing video -> 404
    const missing = await fastify.inject({
      method: 'POST',
      url: '/playback',
      headers: { authorization: `Bearer ${kidsToken}` },
      payload: { videoId: randomUUID() },
    });
    assert.equal(missing.statusCode, 404);

    // 2. Unpublished title -> 404
    const unpubId = randomUUID();
    catalogRecords.set(unpubId, {
      videoId: unpubId,
      titleId: randomUUID(),
      status: 'READY',
      titlePublished: false,
      ageRating: 0,
      durationSec: 1200,
    });
    const unpubRes = await fastify.inject({
      method: 'POST',
      url: '/playback',
      headers: { authorization: `Bearer ${kidsToken}` },
      payload: { videoId: unpubId },
    });
    assert.equal(unpubRes.statusCode, 404);

    // 3. Video still PROCESSING -> 409
    const procId = randomUUID();
    catalogRecords.set(procId, {
      videoId: procId,
      titleId: randomUUID(),
      status: 'PROCESSING',
      titlePublished: true,
      ageRating: 0,
      durationSec: 1200,
    });
    const procRes = await fastify.inject({
      method: 'POST',
      url: '/playback',
      headers: { authorization: `Bearer ${kidsToken}` },
      payload: { videoId: procId },
    });
    assert.equal(procRes.statusCode, 409);

    // 4. Kids profile (age 12) blocked from 18+ video -> 403
    const adultVid = randomUUID();
    catalogRecords.set(adultVid, {
      videoId: adultVid,
      titleId: randomUUID(),
      status: 'READY',
      titlePublished: true,
      ageRating: 18,
      durationSec: 1800,
    });
    const maturityRes = await fastify.inject({
      method: 'POST',
      url: '/playback',
      headers: { authorization: `Bearer ${kidsToken}` },
      payload: { videoId: adultVid },
    });
    assert.equal(maturityRes.statusCode, 403);

    // Confirm no Redis slot was leaked by any failed check
    const slotCount = await redis.zcard(`streams:${userId}`);
    assert.equal(slotCount, 0);
  });

  it('authorizes playback, fetches live Watch position + nextEpisode, enforces Redis concurrent limit (429 STREAM_LIMIT), renews via heartbeat, and releases via DELETE', async () => {
    const fastify = streamingApp.getHttpAdapter().getInstance();
    const userId = randomUUID();
    const profileId = randomUUID();
    const adultToken = await issueToken({ sub: userId, pid: profileId, age: 18 });

    const vid1 = randomUUID();
    const nextVid = randomUUID();
    catalogRecords.set(vid1, {
      videoId: vid1,
      titleId: randomUUID(),
      status: 'READY',
      titlePublished: true,
      ageRating: 16,
      durationSec: 2400,
      nextEpisode: {
        videoId: nextVid,
        title: 'Episode 2: Aftermath',
        episodeNumber: 2,
        seasonNumber: 1,
      },
    });
    watchPositions.set(`${profileId}:${vid1}`, 742);

    // Stream 1 -> 201
    const res1 = await fastify.inject({
      method: 'POST',
      url: '/playback',
      headers: { authorization: `Bearer ${adultToken}` },
      payload: { videoId: vid1 },
    });
    assert.equal(res1.statusCode, 201);
    const body1 = res1.json() as StartPlaybackResponse;
    assert.ok(body1.sessionId);
    assert.equal(body1.resumePositionSec, 742);
    assert.deepEqual(body1.subtitles, []);
    assert.deepEqual(body1.nextEpisode, {
      videoId: nextVid,
      title: 'Episode 2: Aftermath',
      episodeNumber: 2,
      seasonNumber: 1,
    });

    // Validate exact nginx secure_link MD5 signature embedded in manifestUrl
    const match = body1.manifestUrl.match(
      /^http:\/\/localhost:8090\/media\/([0-9]+)\/([A-Za-z0-9_-]+)\/([0-9a-f-]{36})\/master\.m3u8$/,
    );
    assert.ok(match, `Unexpected manifestUrl format: ${body1.manifestUrl}`);
    const [, expStr, sig, parsedVid] = match;
    assert.equal(parsedVid, vid1);
    const recomputedSig = createHash('md5')
      .update(`${expStr} ${vid1} ${mediaSecret}`)
      .digest('base64url');
    assert.equal(sig, recomputedSig);

    // Stream 2 -> 201 (hits configured maxConcurrentStreams = 2)
    const vid2 = randomUUID();
    catalogRecords.set(vid2, {
      videoId: vid2,
      titleId: randomUUID(),
      status: 'READY',
      titlePublished: true,
      ageRating: 12,
      durationSec: 1500,
    });
    const res2 = await fastify.inject({
      method: 'POST',
      url: '/playback',
      headers: { authorization: `Bearer ${adultToken}` },
      payload: { videoId: vid2 },
    });
    assert.equal(res2.statusCode, 201);
    const body2 = res2.json() as StartPlaybackResponse;
    assert.equal(body2.resumePositionSec, 0);
    assert.equal(body2.nextEpisode, undefined);

    // Stream 3 -> 429 STREAM_LIMIT
    const res3 = await fastify.inject({
      method: 'POST',
      url: '/playback',
      headers: { authorization: `Bearer ${adultToken}` },
      payload: { videoId: vid1 },
    });
    assert.equal(res3.statusCode, 429);
    const err3 = res3.json() as { status: number; code: string };
    assert.equal(err3.code, 'STREAM_LIMIT');
    assert.ok(res3.headers['retry-after']);

    // Heartbeat updates score in Redis
    const beforeScore = Number(await redis.zscore(`streams:${userId}`, body1.sessionId));
    await new Promise((r) => setTimeout(r, 20));
    const hbRes = await fastify.inject({
      method: 'PUT',
      url: `/playback/${body1.sessionId}/heartbeat`,
      headers: { authorization: `Bearer ${adultToken}` },
    });
    assert.equal(hbRes.statusCode, 200);
    const hbBody = hbRes.json() as HeartbeatResponse;
    assert.equal(hbBody.sessionId, body1.sessionId);
    const afterScore = Number(await redis.zscore(`streams:${userId}`, body1.sessionId));
    assert.ok(afterScore > beforeScore);

    // Heartbeat on non-existent session -> 404
    const missingHb = await fastify.inject({
      method: 'PUT',
      url: `/playback/${randomUUID()}/heartbeat`,
      headers: { authorization: `Bearer ${adultToken}` },
    });
    assert.equal(missingHb.statusCode, 404);

    // DELETE session 1 -> 204, frees slot so a new stream now succeeds
    const delRes = await fastify.inject({
      method: 'DELETE',
      url: `/playback/${body1.sessionId}`,
      headers: { authorization: `Bearer ${adultToken}` },
    });
    assert.equal(delRes.statusCode, 204);

    // Idempotent second DELETE -> 204
    const delRepeat = await fastify.inject({
      method: 'DELETE',
      url: `/playback/${body1.sessionId}`,
      headers: { authorization: `Bearer ${adultToken}` },
    });
    assert.equal(delRepeat.statusCode, 204);

    const res4 = await fastify.inject({
      method: 'POST',
      url: '/playback',
      headers: { authorization: `Bearer ${adultToken}` },
      payload: { videoId: vid1 },
    });
    assert.equal(res4.statusCode, 201);
  });

  it('degrades gracefully to resumePositionSec = 0 and opens CircuitBreaker when watch-svc goes down', async () => {
    const fastify = streamingApp.getHttpAdapter().getInstance();
    const userId = randomUUID();
    const profileId = randomUUID();
    const token = await issueToken({ sub: userId, pid: profileId, age: 18 });

    const videoId = randomUUID();
    catalogRecords.set(videoId, {
      videoId,
      titleId: randomUUID(),
      status: 'READY',
      titlePublished: true,
      ageRating: 12,
      durationSec: 1800,
    });

    // Shut down live Watch gRPC server to simulate watch-svc outage
    if (watchGrpcApp) {
      await watchGrpcApp.close();
      watchGrpcApp = undefined;
    }

    // 1st and 2nd calls fail Watch gRPC -> degrade to 0 and trip breaker (threshold = 2)
    for (let i = 0; i < 2; i += 1) {
      const res = await fastify.inject({
        method: 'POST',
        url: '/playback',
        headers: { authorization: `Bearer ${token}` },
        payload: { videoId },
      });
      assert.equal(res.statusCode, 201);
      const body = res.json() as StartPlaybackResponse;
      assert.equal(body.resumePositionSec, 0);
      await fastify.inject({
        method: 'DELETE',
        url: `/playback/${body.sessionId}`,
        headers: { authorization: `Bearer ${token}` },
      });
    }

    assert.equal(watchPort.getBreakerState(), 'OPEN');

    // 3rd call while breaker is OPEN still succeeds immediately with resumePositionSec = 0
    const openRes = await fastify.inject({
      method: 'POST',
      url: '/playback',
      headers: { authorization: `Bearer ${token}` },
      payload: { videoId },
    });
    assert.equal(openRes.statusCode, 201);
    assert.equal((openRes.json() as StartPlaybackResponse).resumePositionSec, 0);
  });
});
