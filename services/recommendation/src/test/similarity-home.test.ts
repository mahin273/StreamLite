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
  SimilarityJobService,
  TrendingService,
  applyGenreDiversityCap,
  computeItemSimilarities,
  computeProfileRecs,
  rankByContentGenreOverlap,
  type HomeRecsResponse,
  type RecoDatabase,
  type SimilarTitlesResponse,
} from '../index.js';

describe('Sparse Cosine Similarity, Diversity & Cold-Start Math (Unit)', () => {
  it('computes sparse item-item cosine similarity and normalizes personalized recs', () => {
    const tA = randomUUID();
    const tB = randomUUID();
    const tC = randomUUID();
    const tD = randomUUID();

    const p1 = randomUUID();
    const p2 = randomUUID();
    const p3 = randomUUID();

    // p1 & p2 both watched A & B strongly; p3 liked C & disliked B (-1)
    const interactions = [
      { profileId: p1, titleId: tA, score: 1.0 },
      { profileId: p1, titleId: tB, score: 1.0 },
      { profileId: p2, titleId: tA, score: 1.0 },
      { profileId: p2, titleId: tB, score: 0.8 },
      { profileId: p2, titleId: tC, score: 0.2 },
      { profileId: p3, titleId: tA, score: 1.0 },
      { profileId: p3, titleId: tD, score: 1.0 },
    ];

    const sims = computeItemSimilarities(interactions, 30);
    const simAB = sims.find((s) => s.titleId === tA && s.similarId === tB);
    const simAC = sims.find((s) => s.titleId === tA && s.similarId === tC);
    assert.ok(simAB && simAC);
    assert.ok(simAB.score > simAC.score);

    // Top-K cap = 1 retains only strongest neighbor per title
    const top1 = computeItemSimilarities(interactions, 1);
    const neighborsOfA = top1.filter((s) => s.titleId === tA);
    assert.equal(neighborsOfA.length, 1);
    assert.equal(neighborsOfA[0]?.similarId, tB);

    // Personalized recs for p3 (watched tA & tD, hasn't watched tB/tC) -> ranks tB #1 with reason = tA
    const recs = computeProfileRecs(interactions, sims, new Set([tA, tB, tC, tD]), 10);
    const p3Recs = recs.filter((r) => r.profileId === p3);
    assert.equal(p3Recs[0]?.titleId, tB);
    assert.equal(p3Recs[0]?.score, 1.0); // normalized by max score
    assert.equal(p3Recs[0]?.reasonTitleId, tA);
    assert.ok(!p3Recs.some((r) => r.titleId === tA || r.titleId === tD));
  });

  it('enforces max 3 titles per genre per row and Jaccard content overlap for cold starts', () => {
    const titles = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    const genresMap = new Map<string, string[]>([
      [titles[0]!, ['Action']],
      [titles[1]!, ['Action']],
      [titles[2]!, ['Action']],
      [titles[3]!, ['Action']], // 4th Action item must be capped out
      [titles[4]!, ['Comedy']],
    ]);

    const capped = applyGenreDiversityCap(titles, genresMap, 3, 10);
    assert.deepEqual(capped, [titles[0], titles[1], titles[2], titles[4]]);

    const overlap = rankByContentGenreOverlap(
      ['Sci-Fi', 'Thriller'],
      [
        { titleId: titles[0]!, genres: ['Comedy'] },
        { titleId: titles[1]!, genres: ['Sci-Fi'] },
        { titleId: titles[2]!, genres: ['Sci-Fi', 'Thriller'] },
      ],
      new Set(),
      10,
    );
    assert.deepEqual(overlap, [titles[2], titles[1]]);
  });
});

describe('Worker Threads Similarity Job, /recs/home & /recs/similar (Integration)', () => {
  let app: NestFastifyApplication;
  let db: RecoDatabase;
  let redis: Redis;
  let handler: RecoEventsHandler;
  let similarityJob: SimilarityJobService;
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
    publicJwk.kid = 'reco-worker-test-key';
    publicJwk.use = 'sig';
    publicJwk.alg = 'EdDSA';

    app = await NestFactory.create<NestFastifyApplication>(
      RecommendationModule.register({
        connectionString: dbUrl,
        maxConnections: 5,
        recoConfig: {
          redisUrl,
          similarityTopK: 30,
          maxGenrePerRow: 3,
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
    similarityJob = app.get(SimilarityJobService);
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

  async function issueToken(pid: string, age: number): Promise<string> {
    return new jose.SignJWT({
      role: 'viewer',
      email_verified: true,
      sid: randomUUID(),
      pid,
      age,
    })
      .setProtectedHeader({ alg: 'EdDSA', kid: 'reco-worker-test-key' })
      .setSubject(randomUUID())
      .setIssuer('streamlite-auth')
      .setAudience('streamlite-api')
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(privateKey);
  }

  async function publishTitle(
    titleId: string,
    genres: string[],
    ageRating: number,
  ): Promise<void> {
    await handler.handleTitlePublished(
      createEventEnvelope({
        type: EventTopics.TITLE_PUBLISHED,
        producer: 'catalog-svc',
        data: { titleId, type: 'MOVIE', genres, ageRating },
      }),
    );
  }

  async function recordCompletion(profileId: string, titleId: string): Promise<void> {
    await handler.handleWatchEvent(
      createEventEnvelope({
        type: EventTopics.WATCH_EVENTS,
        producer: 'watch-history-svc',
        data: {
          profileId,
          videoId: randomUUID(),
          titleId,
          eventType: 'COMPLETED',
          positionSeconds: 950,
          durationSeconds: 1000,
          occurredAt: new Date().toISOString(),
        },
      }),
    );
  }

  it('runs similarity calculation inside Node worker_threads and serves personalized maturity-filtered /recs/home + /recs/similar', async () => {
    const fastify = app.getHttpAdapter().getInstance();

    const tSeed1 = randomUUID();
    const tSeed2 = randomUUID();
    const tSeed3 = randomUUID();
    const tNeighborKids = randomUUID(); // PG-7 published neighbor
    const tNeighborAdult = randomUUID(); // 18+ published neighbor (blocked for kids!)
    const tNeighborArchived = randomUUID(); // archived (excluded everywhere!)
    const tColdContent = randomUUID(); // 0 watches, shares genres with tSeed1 -> cold fallback

    await publishTitle(tSeed1, ['Sci-Fi', 'Adventure'], 12);
    await publishTitle(tSeed2, ['Animation'], 7);
    await publishTitle(tSeed3, ['Comedy'], 12);
    await publishTitle(tNeighborKids, ['Sci-Fi', 'Family'], 7);
    await publishTitle(tNeighborAdult, ['Sci-Fi', 'Horror'], 18);
    await publishTitle(tNeighborArchived, ['Sci-Fi'], 7);
    await publishTitle(tColdContent, ['Sci-Fi', 'Adventure'], 12);

    // Peer profiles build co-watch signal connecting tSeed1..3 -> tNeighborKids, tNeighborAdult, tNeighborArchived
    const peer1 = randomUUID();
    const peer2 = randomUUID();
    for (const peer of [peer1, peer2]) {
      await recordCompletion(peer, tSeed1);
      await recordCompletion(peer, tSeed2);
      await recordCompletion(peer, tNeighborKids);
      await recordCompletion(peer, tNeighborAdult);
      await recordCompletion(peer, tNeighborArchived);
    }

    // Target viewer completed 3 titles (warm profile: >= 3 interactions)
    const warmKidsProfile = randomUUID();
    await recordCompletion(warmKidsProfile, tSeed1);
    await recordCompletion(warmKidsProfile, tSeed2);
    await recordCompletion(warmKidsProfile, tSeed3);

    // Archive tNeighborArchived before querying (and also before/after worker)
    await handler.handleTitleArchived(
      createEventEnvelope({
        type: EventTopics.TITLE_ARCHIVED,
        producer: 'catalog-svc',
        data: { titleId: tNeighborArchived, status: 'archived' },
      }),
    );

    // Run real worker_threads job
    const stats = await similarityJob.runOnce();
    assert.equal(stats.ranOffMainThread, true);
    assert.ok(stats.similaritiesWritten > 0);
    assert.ok(stats.profileRecsWritten > 0);

    await trendingService.rebuildTrendingZsets();

    const kidsToken = await issueToken(warmKidsProfile, 12);
    const adultToken = await issueToken(warmKidsProfile, 18);

    // 1. /recs/home for kids profile excludes watched (tSeed1..3), archived, and 18+ titles!
    const kidsHome = await fastify.inject({
      method: 'GET',
      url: '/recs/home',
      headers: { authorization: `Bearer ${kidsToken}` },
    });
    assert.equal(kidsHome.statusCode, 200);
    const kidsBody = kidsHome.json() as HomeRecsResponse;
    assert.equal(kidsBody.coldStart, false);

    const topPicksRow = kidsBody.rows.find((r) => r.key === 'top-picks');
    assert.ok(topPicksRow);
    assert.ok(topPicksRow.items.includes(tNeighborKids));
    assert.ok(!topPicksRow.items.includes(tNeighborAdult));
    assert.ok(!topPicksRow.items.includes(tNeighborArchived));
    assert.ok(!topPicksRow.items.includes(tSeed1));

    const becauseRow = kidsBody.rows.find((r) => r.key.startsWith('because-watched:'));
    assert.ok(becauseRow);
    assert.ok(becauseRow.items.includes(tNeighborKids));
    assert.ok(!becauseRow.items.includes(tNeighborAdult));

    // 2. Same profile with adult token CAN receive tNeighborAdult
    const adultHome = await fastify.inject({
      method: 'GET',
      url: '/recs/home',
      headers: { authorization: `Bearer ${adultToken}` },
    });
    const adultTopPicks = (adultHome.json() as HomeRecsResponse).rows.find(
      (r) => r.key === 'top-picks',
    );
    assert.ok(adultTopPicks?.items.includes(tNeighborAdult));

    // 3. /recs/similar/:titleId returns collaborative edges (filtered by age) and falls back to genre overlap
    const simRes = await fastify.inject({
      method: 'GET',
      url: `/recs/similar/${tSeed1}`,
      headers: { authorization: `Bearer ${kidsToken}` },
    });
    assert.equal(simRes.statusCode, 200);
    const simItems = (simRes.json() as SimilarTitlesResponse).items;
    assert.ok(simItems.includes(tNeighborKids));
    assert.ok(!simItems.includes(tNeighborAdult));

    const coldSimRes = await fastify.inject({
      method: 'GET',
      url: `/recs/similar/${tColdContent}`,
      headers: { authorization: `Bearer ${kidsToken}` },
    });
    assert.equal(coldSimRes.statusCode, 200);
    const coldSimItems = (coldSimRes.json() as SimilarTitlesResponse).items;
    assert.ok(coldSimItems.includes(tSeed1));

    // 4. Brand-new cold-start user (< 3 events) receives onboarding/content-overlap rows + trending
    const coldProfile = randomUUID();
    const coldToken = await issueToken(coldProfile, 12);
    const coldHome = await fastify.inject({
      method: 'GET',
      url: '/recs/home?genres=Adventure,Sci-Fi',
      headers: { authorization: `Bearer ${coldToken}` },
    });
    assert.equal(coldHome.statusCode, 200);
    const coldHomeBody = coldHome.json() as HomeRecsResponse;
    assert.equal(coldHomeBody.coldStart, true);
    assert.ok(coldHomeBody.rows.some((r) => r.key === 'trending'));
    const pickedRow = coldHomeBody.rows.find((r) => r.key === 'top-picks');
    assert.ok(pickedRow);
    assert.ok(pickedRow.items.includes(tColdContent));
    assert.ok(!pickedRow.items.includes(tNeighborAdult));
  });
});
