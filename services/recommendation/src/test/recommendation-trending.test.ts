import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import * as jose from 'jose';
import { Redis } from 'ioredis';
import { EventTopics, createEventEnvelope } from '@streamlite/events';
import { ProblemDetailsFilter } from '@streamlite/http';
import {
  RECO_DB,
  RECO_REDIS_CLIENT,
  RecoEventsHandler,
  RecommendationModule,
  TrendingService,
  computeDecayedWeight,
  computeListImplicitScore,
  computeRatingImplicitScore,
  computeWatchImplicitScore,
  type RecoDatabase,
  type TrendingResponse,
} from '../index.js';

describe('Recommendation Scoring & Exponential Decay Math (Unit)', () => {
  it('computes exact implicit component weights', () => {
    assert.equal(computeWatchImplicitScore('COMPLETED', 100, 1000), 1.0);
    assert.equal(computeWatchImplicitScore('STOPPED', 500, 1000), 0.6);
    assert.equal(computeWatchImplicitScore('PLAY_STARTED', 0, 1000), 0.2);
    assert.equal(computeRatingImplicitScore(1), 0.5);
    assert.equal(computeRatingImplicitScore(-1), -1.0);
    assert.equal(computeRatingImplicitScore(0), 0);
    assert.equal(computeListImplicitScore('ADDED'), 0.3);
    assert.equal(computeListImplicitScore('REMOVED'), 0);
  });

  it('applies 3-day half-life exponential decay accurately', () => {
    const dayMs = 86_400_000;
    assert.equal(computeDecayedWeight(4, 0, 3), 4);
    assert.ok(Math.abs(computeDecayedWeight(4, 3 * dayMs, 3) - 2) < 1e-9);
    assert.ok(Math.abs(computeDecayedWeight(4, 6 * dayMs, 3) - 1) < 1e-9);
  });
});

describe('Recommendation Event Aggregation & Trending ZSETs (Integration)', () => {
  let app: NestFastifyApplication;
  let db: RecoDatabase;
  let redis: Redis;
  let handler: RecoEventsHandler;
  let trendingService: TrendingService;
  let privateKey: Awaited<ReturnType<typeof jose.generateKeyPair>>['privateKey'];

  const dbUrl = process.env['RECO_DB_URL'] || 'postgres://reco:10273@localhost:5437/reco_db';
  const redisUrl = process.env['REDIS_URL'] || 'redis://localhost:6379';

  async function clearTrendingRedis(): Promise<void> {
    await redis.del('trending:global');
    let cursor = '0';
    do {
      const [next, keys] = await redis.scan(cursor, 'MATCH', 'trending:genre:*', 'COUNT', 100);
      cursor = next;
      if (keys.length > 0) {
        await redis.del(...keys);
      }
    } while (cursor !== '0');
  }

  before(async () => {
    const keyPair = await jose.generateKeyPair('EdDSA', { crv: 'Ed25519' });
    privateKey = keyPair.privateKey;
    const publicJwk = await jose.exportJWK(keyPair.publicKey);
    publicJwk.kid = 'reco-test-key';
    publicJwk.use = 'sig';
    publicJwk.alg = 'EdDSA';

    app = await NestFactory.create<NestFastifyApplication>(
      RecommendationModule.register({
        connectionString: dbUrl,
        maxConnections: 5,
        recoConfig: {
          redisUrl,
          trendingHalfLifeDays: 3,
          trendingWindowDays: 30,
          autoStartSimilarityJob: false,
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

    db = app.get<RecoDatabase>(RECO_DB);
    redis = app.get<Redis>(RECO_REDIS_CLIENT);
    handler = app.get(RecoEventsHandler);
    trendingService = app.get(TrendingService);
  });

  after(async () => {
    await clearTrendingRedis().catch(() => {});
    await app?.close();
  });

  beforeEach(async () => {
    await clearTrendingRedis();
    await db.deleteFrom('processed_events').execute();
    await db.deleteFrom('profile_recs').execute();
    await db.deleteFrom('similar_titles').execute();
    await db.deleteFrom('title_daily_stats').execute();
    await db.deleteFrom('interactions').execute();
    await db.deleteFrom('title_meta').execute();
    await db.deleteFrom('profile_owners').execute();
  });

  async function issueToken(opts: { pid?: string; age?: number; includeProfile?: boolean }): Promise<string> {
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
      .setProtectedHeader({ alg: 'EdDSA', kid: 'reco-test-key' })
      .setSubject(randomUUID())
      .setIssuer('streamlite-auth')
      .setAudience('streamlite-api')
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(privateKey);
  }

  it('exposes /healthz + /readyz and guards /recs/trending with profile tokens', async () => {
    const fastify = app.getHttpAdapter().getInstance();

    assert.equal((await fastify.inject({ method: 'GET', url: '/healthz' })).statusCode, 200);
    assert.equal((await fastify.inject({ method: 'GET', url: '/readyz' })).statusCode, 200);
    assert.equal((await fastify.inject({ method: 'GET', url: '/recs/trending' })).statusCode, 401);

    const noPid = await issueToken({ includeProfile: false });
    assert.equal(
      (
        await fastify.inject({
          method: 'GET',
          url: '/recs/trending',
          headers: { authorization: `Bearer ${noPid}` },
        })
      ).statusCode,
      403,
    );
  });

  it('aggregates implicit component scores idempotently across watch, mylist, rating, and user.deleted events', async () => {
    const userId = randomUUID();
    const profileId = randomUUID();
    const otherProfileId = randomUUID();
    const titleId = randomUUID();
    const videoId = randomUUID();

    await db
      .insertInto('profile_owners')
      .values({ profile_id: profileId, user_id: userId })
      .execute();

    // 1. title.published + idempotent replay
    const pubEv = createEventEnvelope({
      type: EventTopics.TITLE_PUBLISHED,
      producer: 'catalog-svc',
      data: {
        titleId,
        type: 'MOVIE',
        genres: ['Sci-Fi', 'Thriller'],
        ageRating: 16,
      },
    });
    assert.equal((await handler.handleTitlePublished(pubEv)).processed, true);
    assert.equal((await handler.handleTitlePublished(pubEv)).processed, false);

    // 2. watch progression: PLAY_STARTED (0.2) -> STOPPED 60% (0.6) -> COMPLETED (1.0) -> rewatch PLAY_STARTED (stays 1.0)
    await handler.handleWatchEvent(
      createEventEnvelope({
        type: EventTopics.WATCH_EVENTS,
        producer: 'watch-history-svc',
        data: {
          profileId,
          videoId,
          titleId,
          eventType: 'PLAY_STARTED',
          positionSeconds: 10,
          durationSeconds: 1000,
          occurredAt: new Date().toISOString(),
        },
      }),
    );
    let interaction = await db
      .selectFrom('interactions')
      .selectAll()
      .where('profile_id', '=', profileId)
      .executeTakeFirstOrThrow();
    assert.ok(Math.abs(interaction.score - 0.2) < 1e-6);

    await handler.handleWatchEvent(
      createEventEnvelope({
        type: EventTopics.WATCH_EVENTS,
        producer: 'watch-history-svc',
        data: {
          profileId,
          videoId,
          titleId,
          eventType: 'STOPPED',
          positionSeconds: 600,
          durationSeconds: 1000,
          occurredAt: new Date().toISOString(),
        },
      }),
    );
    interaction = await db
      .selectFrom('interactions')
      .selectAll()
      .where('profile_id', '=', profileId)
      .executeTakeFirstOrThrow();
    assert.ok(Math.abs(interaction.score - 0.6) < 1e-6);

    const compEv = createEventEnvelope({
      type: EventTopics.WATCH_EVENTS,
      producer: 'watch-history-svc',
      data: {
        profileId,
        videoId,
        titleId,
        eventType: 'COMPLETED',
        positionSeconds: 950,
        durationSeconds: 1000,
        occurredAt: new Date().toISOString(),
      },
    });
    await handler.handleWatchEvent(compEv);
    await handler.handleWatchEvent(compEv); // Duplicate delivery deduped
    await handler.handleWatchEvent(
      createEventEnvelope({
        type: EventTopics.WATCH_EVENTS,
        producer: 'watch-history-svc',
        data: {
          profileId,
          videoId,
          titleId,
          eventType: 'PLAY_STARTED',
          positionSeconds: 0,
          durationSeconds: 1000,
          occurredAt: new Date().toISOString(),
        },
      }),
    );

    interaction = await db
      .selectFrom('interactions')
      .selectAll()
      .where('profile_id', '=', profileId)
      .executeTakeFirstOrThrow();
    assert.ok(Math.abs(interaction.watch_score - 1.0) < 1e-6);

    // 3. My List (+0.3 -> 1.3) and Rating (+0.5 -> 1.8, then -1.0 -> 0.3, then REMOVED -> 0.0)
    await handler.handleMyListChanged(
      createEventEnvelope({
        type: EventTopics.MYLIST_CHANGED,
        producer: 'watch-history-svc',
        data: { profileId, titleId, action: 'ADDED' },
      }),
    );
    await handler.handleRatingChanged(
      createEventEnvelope({
        type: EventTopics.RATING_CHANGED,
        producer: 'watch-history-svc',
        data: { profileId, titleId, value: 1 },
      }),
    );
    interaction = await db
      .selectFrom('interactions')
      .selectAll()
      .where('profile_id', '=', profileId)
      .executeTakeFirstOrThrow();
    assert.ok(Math.abs(interaction.score - 1.8) < 1e-6);

    await handler.handleMyListChanged(
      createEventEnvelope({
        type: EventTopics.MYLIST_CHANGED,
        producer: 'watch-history-svc',
        data: { profileId, titleId, action: 'REMOVED' },
      }),
    );
    await handler.handleRatingChanged(
      createEventEnvelope({
        type: EventTopics.RATING_CHANGED,
        producer: 'watch-history-svc',
        data: { profileId, titleId, value: -1 },
      }),
    );
    interaction = await db
      .selectFrom('interactions')
      .selectAll()
      .where('profile_id', '=', profileId)
      .executeTakeFirstOrThrow();
    assert.ok(Math.abs(interaction.score - 0.0) < 1e-6);

    // Keep an interaction for another profile untouched on user.deleted
    await db
      .insertInto('interactions')
      .values({ profile_id: otherProfileId, title_id: titleId, score: 1.0, watch_score: 1.0 })
      .execute();

    await handler.handleUserDeleted(
      createEventEnvelope({
        type: EventTopics.USER_DELETED,
        producer: 'auth-svc',
        data: { userId, deletedAt: new Date().toISOString() },
      }),
    );

    assert.equal(
      (await db.selectFrom('interactions').selectAll().where('profile_id', '=', profileId).execute()).length,
      0,
    );
    assert.equal(
      (await db.selectFrom('interactions').selectAll().where('profile_id', '=', otherProfileId).execute()).length,
      1,
    );
  });

  it('ranks trending rows using 3-day half-life decay, filters by genre & maturity age, and evicts archived titles', async () => {
    const fastify = app.getHttpAdapter().getInstance();
    const nowMs = Date.now();
    const sixDaysAgoIso = new Date(nowMs - 6 * 86_400_000).toISOString();
    const todayIso = new Date(nowMs).toISOString();

    const oldPopularTitle = randomUUID(); // 6 plays 6 days ago -> 6 * 0.25 = 1.5
    const freshSciFiTitle = randomUUID(); // 2 plays today -> 2.0 (beats oldPopularTitle!)
    const adultHorrorTitle = randomUUID(); // 10 plays today, ageRating 18 (filtered for kids)

    await handler.handleTitlePublished(
      createEventEnvelope({
        type: EventTopics.TITLE_PUBLISHED,
        producer: 'catalog-svc',
        data: {
          titleId: oldPopularTitle,
          type: 'MOVIE',
          genres: ['Action', 'Sci-Fi'],
          ageRating: 12,
        },
      }),
    );
    await handler.handleTitlePublished(
      createEventEnvelope({
        type: EventTopics.TITLE_PUBLISHED,
        producer: 'catalog-svc',
        data: {
          titleId: freshSciFiTitle,
          type: 'MOVIE',
          genres: ['Sci-Fi'],
          ageRating: 7,
        },
      }),
    );
    await handler.handleTitlePublished(
      createEventEnvelope({
        type: EventTopics.TITLE_PUBLISHED,
        producer: 'catalog-svc',
        data: {
          titleId: adultHorrorTitle,
          type: 'MOVIE',
          genres: ['Horror'],
          ageRating: 18,
        },
      }),
    );

    for (let i = 0; i < 6; i += 1) {
      await handler.handleWatchEvent(
        createEventEnvelope({
          type: EventTopics.WATCH_EVENTS,
          producer: 'watch-history-svc',
          data: {
            profileId: randomUUID(),
            videoId: randomUUID(),
            titleId: oldPopularTitle,
            eventType: 'PLAY_STARTED',
            positionSeconds: 10,
            durationSeconds: 1000,
            occurredAt: sixDaysAgoIso,
          },
        }),
        nowMs,
      );
    }

    for (let i = 0; i < 2; i += 1) {
      await handler.handleWatchEvent(
        createEventEnvelope({
          type: EventTopics.WATCH_EVENTS,
          producer: 'watch-history-svc',
          data: {
            profileId: randomUUID(),
            videoId: randomUUID(),
            titleId: freshSciFiTitle,
            eventType: 'PLAY_STARTED',
            positionSeconds: 10,
            durationSeconds: 1000,
            occurredAt: todayIso,
          },
        }),
        nowMs,
      );
    }

    for (let i = 0; i < 10; i += 1) {
      await handler.handleWatchEvent(
        createEventEnvelope({
          type: EventTopics.WATCH_EVENTS,
          producer: 'watch-history-svc',
          data: {
            profileId: randomUUID(),
            videoId: randomUUID(),
            titleId: adultHorrorTitle,
            eventType: 'PLAY_STARTED',
            positionSeconds: 10,
            durationSeconds: 1000,
            occurredAt: todayIso,
          },
        }),
        nowMs,
      );
    }

    // Explicit rebuild verifies deterministic time-decay aggregation directly from title_daily_stats
    const rebuilt = await trendingService.rebuildTrendingZsets(nowMs);
    assert.equal(rebuilt.titlesRanked, 3);

    const adultToken = await issueToken({ age: 18 });
    const kidsToken = await issueToken({ age: 12 });

    // Adult global trending: adultHorror (10.0) -> freshSciFi (2.0) -> oldPopular (1.5)
    const adultRes = await fastify.inject({
      method: 'GET',
      url: '/recs/trending',
      headers: { authorization: `Bearer ${adultToken}` },
    });
    assert.equal(adultRes.statusCode, 200);
    assert.deepEqual((adultRes.json() as TrendingResponse).items, [
      adultHorrorTitle,
      freshSciFiTitle,
      oldPopularTitle,
    ]);

    // Kids global trending excludes adultHorror (18+), keeping [freshSciFiTitle, oldPopularTitle]
    const kidsRes = await fastify.inject({
      method: 'GET',
      url: '/recs/trending',
      headers: { authorization: `Bearer ${kidsToken}` },
    });
    assert.equal(kidsRes.statusCode, 200);
    assert.deepEqual((kidsRes.json() as TrendingResponse).items, [
      freshSciFiTitle,
      oldPopularTitle,
    ]);

    // Genre trending filter
    const sciFiRes = await fastify.inject({
      method: 'GET',
      url: '/recs/trending?genre=Sci-Fi',
      headers: { authorization: `Bearer ${kidsToken}` },
    });
    assert.equal(sciFiRes.statusCode, 200);
    assert.deepEqual((sciFiRes.json() as TrendingResponse).items, [
      freshSciFiTitle,
      oldPopularTitle,
    ]);

    // Archive freshSciFiTitle -> immediately removed from Redis global & sci-fi ZSETs
    await handler.handleTitleArchived(
      createEventEnvelope({
        type: EventTopics.TITLE_ARCHIVED,
        producer: 'catalog-svc',
        data: { titleId: freshSciFiTitle, status: 'archived' },
      }),
    );

    const afterArchive = await fastify.inject({
      method: 'GET',
      url: '/recs/trending?genre=sci-fi',
      headers: { authorization: `Bearer ${adultToken}` },
    });
    assert.deepEqual((afterArchive.json() as TrendingResponse).items, [oldPopularTitle]);
  });
});
