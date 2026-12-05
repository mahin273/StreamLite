import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Controller, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { GrpcMethod, Transport, type MicroserviceOptions } from '@nestjs/microservices';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import * as jose from 'jose';
import { Redis } from 'ioredis';
import { EventTopics, createEventEnvelope } from '@streamlite/events';
import { ProblemDetailsFilter } from '@streamlite/http';
import {
  ProtoPackages,
  getProtoPath,
  type GetNextEpisodeRequest,
  type GetNextEpisodeResponse,
  type GetPositionRequest,
  type GetPositionResponse,
} from '@streamlite/proto-gen';
import {
  CATALOG_NEXT_EPISODE_PORT,
  ProgressFlushWorker,
  WATCH_DB,
  WATCH_REDIS_CLIENT,
  WatchEventsHandler,
  WatchHistoryModule,
  computeResumePosition,
  type CatalogNextEpisodePort,
  type ContinueWatchingItem,
  type MyListItem,
  type ProgressResponse,
  type RatingResponse,
  type WatchDatabase,
  type WatchHistoryItem,
} from '../index.js';

const nextEpisodeMap = new Map<string, GetNextEpisodeResponse>();

@Controller()
class TestCatalogNextEpisodeGrpcServer {
  @GrpcMethod('CatalogService', 'GetNextEpisode')
  getNextEpisode(data: GetNextEpisodeRequest): GetNextEpisodeResponse {
    return (
      nextEpisodeMap.get(data.currentVideoId) ?? {
        hasNext: false,
        nextVideoId: '',
        title: '',
        episodeNumber: 0,
        seasonNumber: 0,
      }
    );
  }
}

@Module({
  controllers: [TestCatalogNextEpisodeGrpcServer],
})
class TestCatalogNextModule {}

describe('Resume Offset Helper (Unit)', () => {
  it('applies -5s offset, restarts < 15s at 0, and restarts completed videos at 0', () => {
    assert.equal(computeResumePosition(0, false), 0);
    assert.equal(computeResumePosition(14, false), 0);
    assert.equal(computeResumePosition(15, false), 10);
    assert.equal(computeResumePosition(125, false), 120);
    assert.equal(computeResumePosition(950, true), 0);
  });
});

describe('Watch History Resume, Continue Watching, Library & Purge (Integration)', () => {
  let watchApp: NestFastifyApplication;
  let catalogGrpcApp: NestFastifyApplication | undefined;
  let db: WatchDatabase;
  let redis: Redis;
  let flushWorker: ProgressFlushWorker;
  let eventsHandler: WatchEventsHandler;
  let catalogPort: CatalogNextEpisodePort;
  let watchGrpcClient: {
    getPosition: (
      req: GetPositionRequest,
      opts: grpc.CallOptions,
      cb: (err: grpc.ServiceError | null, res: GetPositionResponse) => void,
    ) => void;
    close: () => void;
  };
  let privateKey: Awaited<ReturnType<typeof jose.generateKeyPair>>['privateKey'];

  const dbUrl = process.env['WATCH_DB_URL'] || 'postgres://watch:10273@localhost:5436/watch_db';
  const redisUrl = process.env['REDIS_URL'] || 'redis://localhost:6379';
  const watchGrpcUrl = '127.0.0.1:50066';
  const catalogGrpcUrl = '127.0.0.1:50067';

  before(async () => {
    catalogGrpcApp = await NestFactory.create<NestFastifyApplication>(
      TestCatalogNextModule,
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

    const keyPair = await jose.generateKeyPair('EdDSA', { crv: 'Ed25519' });
    privateKey = keyPair.privateKey;
    const publicJwk = await jose.exportJWK(keyPair.publicKey);
    publicJwk.kid = 'watch-lib-test-key';
    publicJwk.use = 'sig';
    publicJwk.alg = 'EdDSA';

    watchApp = await NestFactory.create<NestFastifyApplication>(
      WatchHistoryModule.register({
        connectionString: dbUrl,
        maxConnections: 5,
        watchConfig: {
          redisUrl,
          catalogGrpcUrl,
          autoStartFlusher: false,
          grpcTimeoutMs: 500,
          catalogBreakerFailureThreshold: 1,
          catalogBreakerResetTimeoutMs: 60_000,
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
    watchApp.connectMicroservice<MicroserviceOptions>({
      transport: Transport.GRPC,
      options: {
        package: ProtoPackages.WATCH_V1,
        protoPath: getProtoPath('watch', 'v1'),
        url: watchGrpcUrl,
      },
    });
    watchApp.useGlobalFilters(new ProblemDetailsFilter());
    await watchApp.startAllMicroservices();
    await watchApp.init();
    await watchApp.getHttpAdapter().getInstance().ready();

    db = watchApp.get<WatchDatabase>(WATCH_DB);
    redis = watchApp.get<Redis>(WATCH_REDIS_CLIENT);
    flushWorker = watchApp.get(ProgressFlushWorker);
    eventsHandler = watchApp.get(WatchEventsHandler);
    catalogPort = watchApp.get<CatalogNextEpisodePort>(CATALOG_NEXT_EPISODE_PORT);

    const packageDef = protoLoader.loadSync(getProtoPath('watch', 'v1'), {
      keepCase: false,
      longs: String,
      enums: String,
      defaults: true,
      oneofs: true,
    });
    const descriptor = grpc.loadPackageDefinition(packageDef) as unknown as {
      watch: {
        v1: {
          WatchService: new (
            address: string,
            creds: grpc.ChannelCredentials,
          ) => typeof watchGrpcClient;
        };
      };
    };
    watchGrpcClient = new descriptor.watch.v1.WatchService(
      watchGrpcUrl,
      grpc.credentials.createInsecure(),
    );
  });

  after(async () => {
    watchGrpcClient?.close();
    await redis.del('progress:dirty').catch(() => {});
    await watchApp?.close();
    if (catalogGrpcApp) {
      await catalogGrpcApp.close().catch(() => {});
    }
  });

  beforeEach(async () => {
    nextEpisodeMap.clear();
    await redis.del('progress:dirty');
    await db.deleteFrom('outbox').execute();
    await db.deleteFrom('processed_events').execute();
    await db.deleteFrom('watch_progress').execute();
    await db.deleteFrom('my_list').execute();
    await db.deleteFrom('ratings').execute();
    await db.deleteFrom('profile_owners').execute();
  });

  async function issueToken(opts: { sub?: string; pid?: string }): Promise<string> {
    return new jose.SignJWT({
      role: 'viewer',
      email_verified: true,
      sid: randomUUID(),
      pid: opts.pid ?? randomUUID(),
      age: 18,
    })
      .setProtectedHeader({ alg: 'EdDSA', kid: 'watch-lib-test-key' })
      .setSubject(opts.sub ?? randomUUID())
      .setIssuer('streamlite-auth')
      .setAudience('streamlite-api')
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(privateKey);
  }

  function callGrpcGetPosition(profileId: string, videoId: string): Promise<GetPositionResponse> {
    return new Promise((resolve, reject) => {
      watchGrpcClient.getPosition(
        { profileId, videoId },
        { deadline: new Date(Date.now() + 1000) },
        (err, res) => {
          if (err) return reject(err);
          resolve(res);
        },
      );
    });
  }

  it('serves live WatchService.GetPosition over gRPC applying -5s, <15s, and completed resume rules', async () => {
    const fastify = watchApp.getHttpAdapter().getInstance();
    const profileId = randomUUID();
    const token = await issueToken({ pid: profileId });
    const titleId = randomUUID();

    const vidShort = randomUUID();
    const vidMid = randomUUID();
    const vidDone = randomUUID();

    await fastify.inject({
      method: 'PUT',
      url: '/progress',
      headers: { authorization: `Bearer ${token}` },
      payload: { titleId, videoId: vidShort, positionSec: 10, durationSec: 600, state: 'paused' },
    });
    await fastify.inject({
      method: 'PUT',
      url: '/progress',
      headers: { authorization: `Bearer ${token}` },
      payload: { titleId, videoId: vidMid, positionSec: 120, durationSec: 600, state: 'paused' },
    });
    await fastify.inject({
      method: 'PUT',
      url: '/progress',
      headers: { authorization: `Bearer ${token}` },
      payload: { titleId, videoId: vidDone, positionSec: 580, durationSec: 600, state: 'ended' },
    });

    const resShort = await callGrpcGetPosition(profileId, vidShort);
    assert.equal(resShort.positionSec, 0);
    assert.equal(resShort.completed, false);

    const resMid = await callGrpcGetPosition(profileId, vidMid);
    assert.equal(resMid.positionSec, 115);
    assert.equal(resMid.durationSec, 600);
    assert.equal(resMid.completed, false);

    const resDone = await callGrpcGetPosition(profileId, vidDone);
    assert.equal(resDone.positionSec, 0);
    assert.equal(resDone.completed, true);
  });

  it('returns /me/continue-watching with nextEpisode transitions and circuit breaker fallback', async () => {
    const fastify = watchApp.getHttpAdapter().getInstance();
    const profileId = randomUUID();
    const token = await issueToken({ pid: profileId });

    const movieTitleId = randomUUID();
    const movieVidId = randomUUID();
    const seriesTitleId = randomUUID();
    const ep1VidId = randomUUID();
    const ep2VidId = randomUUID();

    nextEpisodeMap.set(ep1VidId, {
      hasNext: true,
      nextVideoId: ep2VidId,
      title: 'Episode 2: Afterglow',
      episodeNumber: 2,
      seasonNumber: 1,
    });

    await fastify.inject({
      method: 'PUT',
      url: '/progress',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        titleId: movieTitleId,
        videoId: movieVidId,
        positionSec: 200,
        durationSec: 1800,
        state: 'paused',
      },
    });
    await new Promise((r) => setTimeout(r, 15));
    await fastify.inject({
      method: 'PUT',
      url: '/progress',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        titleId: seriesTitleId,
        videoId: ep1VidId,
        positionSec: 950,
        durationSec: 1000,
        state: 'ended',
      },
    });
    await flushWorker.flushAll();

    const cwRes = await fastify.inject({
      method: 'GET',
      url: '/me/continue-watching?limit=10',
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(cwRes.statusCode, 200);
    const items = cwRes.json() as ContinueWatchingItem[];
    assert.equal(items.length, 2);

    // Most recent is completed episode 1 -> transitioned to episode 2!
    assert.equal(items[0]?.titleId, seriesTitleId);
    assert.equal(items[0]?.videoId, ep2VidId);
    assert.equal(items[0]?.positionSec, 0);
    assert.equal(items[0]?.nextEpisode?.episodeNumber, 2);

    // In-progress movie -> -5s resume offset
    assert.equal(items[1]?.titleId, movieTitleId);
    assert.equal(items[1]?.videoId, movieVidId);
    assert.equal(items[1]?.positionSec, 195);

    // Simulate catalog-svc outage -> circuit breaker trips OPEN, still returns in-progress movie cleanly
    if (catalogGrpcApp) {
      await catalogGrpcApp.close();
      catalogGrpcApp = undefined;
    }

    const degradedRes = await fastify.inject({
      method: 'GET',
      url: '/me/continue-watching?limit=10',
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(degradedRes.statusCode, 200);
    const degradedItems = degradedRes.json() as ContinueWatchingItem[];
    assert.equal(degradedItems.length, 1);
    assert.equal(degradedItems[0]?.videoId, movieVidId);
    assert.equal(catalogPort.getBreakerState(), 'OPEN');
  });

  it('paginates /me/history and synchronizes deletes across Postgres and Redis', async () => {
    const fastify = watchApp.getHttpAdapter().getInstance();
    const profileId = randomUUID();
    const token = await issueToken({ pid: profileId });

    const vids = [randomUUID(), randomUUID(), randomUUID()];
    for (const vid of vids) {
      await fastify.inject({
        method: 'PUT',
        url: '/progress',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          titleId: randomUUID(),
          videoId: vid,
          positionSec: 80,
          durationSec: 600,
          state: 'playing',
        },
      });
      await new Promise((r) => setTimeout(r, 10));
    }
    await flushWorker.flushAll();

    // Update vids[0] in Redis (buffered!) and then delete it -> Redis & PG must BOTH disappear
    await fastify.inject({
      method: 'PUT',
      url: '/progress',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        titleId: randomUUID(),
        videoId: vids[0],
        positionSec: 250,
        durationSec: 600,
        state: 'playing',
      },
    });

    const delOne = await fastify.inject({
      method: 'DELETE',
      url: `/me/history/${vids[0]}`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(delOne.statusCode, 204);

    // Flush must not resurrect deleted item
    await flushWorker.flushAll();
    const afterDelGet = await fastify.inject({
      method: 'GET',
      url: `/progress/${vids[0]}`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal((afterDelGet.json() as ProgressResponse).source, 'default');

    // Cursor pagination over remaining 2 items (limit=1)
    const page1 = await fastify.inject({
      method: 'GET',
      url: '/me/history?limit=1',
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(page1.statusCode, 200);
    const p1 = page1.json() as { items: WatchHistoryItem[]; nextCursor: string | null };
    assert.equal(p1.items.length, 1);
    assert.ok(p1.nextCursor);

    const page2 = await fastify.inject({
      method: 'GET',
      url: `/me/history?limit=1&cursor=${encodeURIComponent(p1.nextCursor)}`,
      headers: { authorization: `Bearer ${token}` },
    });
    const p2 = page2.json() as { items: WatchHistoryItem[]; nextCursor: string | null };
    assert.equal(p2.items.length, 1);
    assert.equal(p2.nextCursor, null);
    assert.notEqual(p1.items[0]?.videoId, p2.items[0]?.videoId);

    // Full clear
    const clearRes = await fastify.inject({
      method: 'DELETE',
      url: '/me/history',
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(clearRes.statusCode, 204);

    const emptyPage = await fastify.inject({
      method: 'GET',
      url: '/me/history',
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal((emptyPage.json() as { items: WatchHistoryItem[] }).items.length, 0);
  });

  it('manages My List and Ratings idempotently with outbox events', async () => {
    const fastify = watchApp.getHttpAdapter().getInstance();
    const profileId = randomUUID();
    const token = await issueToken({ pid: profileId });
    const title1 = randomUUID();
    const title2 = randomUUID();

    // Add title1 twice -> only 1 mylist.changed ADDED event emitted
    const add1 = await fastify.inject({
      method: 'PUT',
      url: `/me/list/${title1}`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(add1.statusCode, 200);
    const add1Repeat = await fastify.inject({
      method: 'PUT',
      url: `/me/list/${title1}`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(add1Repeat.statusCode, 200);

    await fastify.inject({
      method: 'PUT',
      url: `/me/list/${title2}`,
      headers: { authorization: `Bearer ${token}` },
    });

    const listRes = await fastify.inject({
      method: 'GET',
      url: '/me/list?limit=10',
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(listRes.statusCode, 200);
    assert.equal((listRes.json() as { items: MyListItem[] }).items.length, 2);

    const rmList = await fastify.inject({
      method: 'DELETE',
      url: `/me/list/${title1}`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(rmList.statusCode, 204);

    // Ratings (valid 1/-1 vs invalid 5)
    const badRate = await fastify.inject({
      method: 'PUT',
      url: `/me/ratings/${title1}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 5 },
    });
    assert.equal(badRate.statusCode, 400);

    const upRate = await fastify.inject({
      method: 'PUT',
      url: `/me/ratings/${title1}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 1 },
    });
    assert.equal(upRate.statusCode, 200);
    assert.equal((upRate.json() as RatingResponse).value, 1);

    const delRate = await fastify.inject({
      method: 'DELETE',
      url: `/me/ratings/${title1}`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(delRate.statusCode, 204);

    const outboxRows = await db.selectFrom('outbox').selectAll().orderBy('created_at', 'asc').execute();
    // Expect: mylist ADDED (title1), mylist ADDED (title2), mylist REMOVED (title1),
    // rating +1 (title1), rating 0 (title1) -> total 5
    assert.equal(outboxRows.length, 5);
    assert.equal(
      outboxRows.filter((r) => r.topic === EventTopics.MYLIST_CHANGED).length,
      3,
    );
    assert.equal(
      outboxRows.filter((r) => r.topic === EventTopics.RATING_CHANGED).length,
      2,
    );
  });

  it('idempotently purges all Postgres and Redis data for user profiles on user.deleted', async () => {
    const fastify = watchApp.getHttpAdapter().getInstance();
    const userA = randomUUID();
    const userB = randomUUID();
    const profA1 = randomUUID();
    const profA2 = randomUUID();
    const profB = randomUUID();

    const tokA1 = await issueToken({ sub: userA, pid: profA1 });
    const tokA2 = await issueToken({ sub: userA, pid: profA2 });
    const tokB = await issueToken({ sub: userB, pid: profB });

    const vidA1 = randomUUID();
    const vidA2 = randomUUID();
    const vidB = randomUUID();
    const titleA = randomUUID();
    const titleB = randomUUID();

    await fastify.inject({
      method: 'PUT',
      url: '/progress',
      headers: { authorization: `Bearer ${tokA1}` },
      payload: { titleId: titleA, videoId: vidA1, positionSec: 90, durationSec: 500, state: 'paused' },
    });
    await fastify.inject({
      method: 'PUT',
      url: '/progress',
      headers: { authorization: `Bearer ${tokB}` },
      payload: { titleId: titleB, videoId: vidB, positionSec: 75, durationSec: 500, state: 'paused' },
    });
    await flushWorker.flushAll();

    // Leave vidA2 buffered hot in Redis + add list & rating for userA and userB
    await fastify.inject({
      method: 'PUT',
      url: '/progress',
      headers: { authorization: `Bearer ${tokA2}` },
      payload: { titleId: titleA, videoId: vidA2, positionSec: 45, durationSec: 500, state: 'playing' },
    });
    await fastify.inject({
      method: 'PUT',
      url: `/me/list/${titleA}`,
      headers: { authorization: `Bearer ${tokA1}` },
    });
    await fastify.inject({
      method: 'PUT',
      url: `/me/ratings/${titleA}`,
      headers: { authorization: `Bearer ${tokA2}` },
      payload: { value: -1 },
    });
    await fastify.inject({
      method: 'PUT',
      url: `/me/list/${titleB}`,
      headers: { authorization: `Bearer ${tokB}` },
    });

    const deletedEnvelope = createEventEnvelope({
      type: EventTopics.USER_DELETED,
      producer: 'auth-svc',
      data: {
        userId: userA,
        deletedAt: new Date().toISOString(),
        profileIds: [profA2], // profA1 omitted intentionally to test profile_owners lookup too
      },
    });

    const firstPurge = await eventsHandler.handleUserDeleted(deletedEnvelope);
    assert.equal(firstPurge.processed, true);
    assert.equal(firstPurge.purgedProfiles.length, 2);

    // Duplicate delivery skipped idempotently
    const secondPurge = await eventsHandler.handleUserDeleted(deletedEnvelope);
    assert.equal(secondPurge.processed, false);

    // User A erased in Postgres & Redis; User B intact
    assert.equal(
      (await db.selectFrom('watch_progress').selectAll().where('profile_id', '=', profA1).execute()).length,
      0,
    );
    assert.equal(
      (await db.selectFrom('my_list').selectAll().where('profile_id', '=', profA1).execute()).length,
      0,
    );
    assert.equal(
      (await db.selectFrom('ratings').selectAll().where('profile_id', '=', profA2).execute()).length,
      0,
    );
    assert.equal(await redis.exists(`progress:${profA2}:${vidA2}`), 0);

    assert.equal(
      (await db.selectFrom('watch_progress').selectAll().where('profile_id', '=', profB).execute()).length,
      1,
    );
    assert.equal(
      (await db.selectFrom('my_list').selectAll().where('profile_id', '=', profB).execute()).length,
      1,
    );
  });
});
