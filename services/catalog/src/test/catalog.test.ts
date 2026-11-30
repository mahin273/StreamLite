import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { type MicroserviceOptions, Transport } from '@nestjs/microservices';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import * as jose from 'jose';
import { createEventEnvelope, EventTopics } from '@streamlite/events';
import { ProblemDetailsFilter } from '@streamlite/http';
import {
  ProtoPackages,
  getProtoPath,
  type CheckVideoOwnershipRequest,
  type CheckVideoOwnershipResponse,
  type GetPlayableVideoRequest,
  type GetPlayableVideoResponse,
  type GetNextEpisodeRequest,
  type GetNextEpisodeResponse,
  type BatchGetTitleCardsRequest,
  type BatchGetTitleCardsResponse,
} from '@streamlite/proto-gen';
import { CatalogModule } from '../catalog.module.js';
import { CATALOG_DB, type CatalogDatabase } from '../store/database.js';
import { CatalogEventsHandler } from '../events/catalog-events.handler.js';

interface CatalogGrpcClient {
  checkVideoOwnership: (
    req: CheckVideoOwnershipRequest,
    cb: (err: grpc.ServiceError | null, res: CheckVideoOwnershipResponse) => void,
  ) => void;
  getPlayableVideo: (
    req: GetPlayableVideoRequest,
    cb: (err: grpc.ServiceError | null, res: GetPlayableVideoResponse) => void,
  ) => void;
  getNextEpisode: (
    req: GetNextEpisodeRequest,
    cb: (err: grpc.ServiceError | null, res: GetNextEpisodeResponse) => void,
  ) => void;
  batchGetTitleCards: (
    req: BatchGetTitleCardsRequest,
    cb: (err: grpc.ServiceError | null, res: BatchGetTitleCardsResponse) => void,
  ) => void;
  close: () => void;
}

describe('Catalog Service Core & Title Management (Integration)', () => {
  let app: NestFastifyApplication;
  let db: CatalogDatabase;
  let eventsHandler: CatalogEventsHandler;
  let grpcClient: CatalogGrpcClient;
  let privateKey: Awaited<ReturnType<typeof jose.generateKeyPair>>['privateKey'];
  const grpcHost = '127.0.0.1:50062';

  before(async () => {
    const keyPair = await jose.generateKeyPair('EdDSA', { crv: 'Ed25519' });
    privateKey = keyPair.privateKey;
    const publicJwk = await jose.exportJWK(keyPair.publicKey);
    publicJwk.kid = 'catalog-test-key';
    publicJwk.use = 'sig';
    publicJwk.alg = 'EdDSA';

    const dbUrl =
      process.env['CATALOG_DB_URL'] || 'postgres://catalog:10273@localhost:5433/catalog_db';

    app = await NestFactory.create<NestFastifyApplication>(
      CatalogModule.register({
        connectionString: dbUrl,
        maxConnections: 5,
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
    app.connectMicroservice<MicroserviceOptions>({
      transport: Transport.GRPC,
      options: {
        package: ProtoPackages.CATALOG_V1,
        protoPath: getProtoPath('catalog', 'v1'),
        url: grpcHost,
      },
    });

    await app.startAllMicroservices();
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    db = app.get<CatalogDatabase>(CATALOG_DB);
    eventsHandler = app.get(CatalogEventsHandler);

    const protoPath = getProtoPath('catalog', 'v1');
    const packageDefinition = protoLoader.loadSync(protoPath, {
      keepCase: false,
      longs: String,
      enums: String,
      defaults: true,
      oneofs: true,
    });
    const protoDescriptor = grpc.loadPackageDefinition(packageDefinition) as unknown as {
      catalog: {
        v1: {
          CatalogService: new (
            address: string,
            creds: grpc.ChannelCredentials,
          ) => CatalogGrpcClient;
        };
      };
    };
    grpcClient = new protoDescriptor.catalog.v1.CatalogService(
      grpcHost,
      grpc.credentials.createInsecure(),
    );
  });

  after(async () => {
    grpcClient?.close();
    await app?.close();
    await db?.destroy();
  });

  beforeEach(async () => {
    await db.deleteFrom('outbox').execute();
    await db.deleteFrom('processed_events').execute();
    await db.deleteFrom('subtitle_tracks').execute();
    await db.deleteFrom('videos').execute();
    await db.deleteFrom('seasons').execute();
    await db.deleteFrom('titles').execute();
  });

  async function issueToken(opts: {
    sub?: string;
    role?: 'viewer' | 'creator' | 'admin';
    emailVerified?: boolean;
    age?: number;
    pid?: string;
  }): Promise<string> {
    const claims: Record<string, unknown> = {
      role: opts.role ?? 'viewer',
      email_verified: opts.emailVerified ?? true,
      sid: randomUUID(),
      ...(opts.pid ? { pid: opts.pid } : {}),
      ...(opts.age !== undefined ? { age: opts.age } : {}),
    };

    return new jose.SignJWT(claims)
      .setProtectedHeader({ alg: 'EdDSA', kid: 'catalog-test-key' })
      .setSubject(opts.sub ?? randomUUID())
      .setIssuer('streamlite-auth')
      .setAudience('streamlite-api')
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(privateKey);
  }

  function callGrpc<Req, Res>(
    fn: (req: Req, cb: (err: grpc.ServiceError | null, res: Res) => void) => void,
    req: Req,
  ): Promise<Res> {
    return new Promise((resolve, reject) => {
      fn(req, (err, res) => {
        if (err) return reject(err);
        resolve(res);
      });
    });
  }

  describe('RBAC & Authentication Guarding', () => {
    it('rejects unauthenticated access, viewer writes, and unverified creators', async () => {
      const noAuth = await app.inject({ method: 'GET', url: '/titles' });
      assert.strictEqual(noAuth.statusCode, 401);

      const viewerToken = await issueToken({ role: 'viewer' });
      const viewerCreate = await app.inject({
        method: 'POST',
        url: '/titles',
        headers: { authorization: `Bearer ${viewerToken}` },
        payload: { type: 'movie', name: 'Blocked Movie', year: 2025 },
      });
      assert.strictEqual(viewerCreate.statusCode, 403);

      const unverifiedCreator = await issueToken({ role: 'creator', emailVerified: false });
      const unverifiedCreate = await app.inject({
        method: 'POST',
        url: '/titles',
        headers: { authorization: `Bearer ${unverifiedCreator}` },
        payload: { type: 'movie', name: 'Unverified Movie', year: 2025 },
      });
      assert.strictEqual(unverifiedCreate.statusCode, 403);
    });
  });

  describe('Movie State Machine, Presigned URLs & Idempotent Event Flow', () => {
    it('creates draft movie + linked video, blocks early publish, processes transcoded event, and publishes with outbox', async () => {
      const creatorId = randomUUID();
      const creatorToken = await issueToken({ sub: creatorId, role: 'creator', emailVerified: true });
      const otherCreatorToken = await issueToken({
        sub: randomUUID(),
        role: 'creator',
        emailVerified: true,
      });

      // 1. Create draft movie
      const createRes = await app.inject({
        method: 'POST',
        url: '/titles',
        headers: { authorization: `Bearer ${creatorToken}` },
        payload: {
          type: 'movie',
          name: 'Big Buck Bunny',
          synopsis: 'A giant rabbit deals with three bullying rodents in the forest.',
          year: 2008,
          rating: 7,
          genres: ['Animation', 'Comedy'],
          cast: ['Frank', 'Bunny'],
        },
      });
      assert.strictEqual(createRes.statusCode, 201);
      const created = createRes.json();
      assert.strictEqual(created.status, 'draft');
      assert.strictEqual(created.slug, 'big-buck-bunny');
      assert.strictEqual(created.videos.length, 1);
      const videoId = created.videos[0].id as string;
      assert.strictEqual(created.videos[0].status, 'draft');

      // 2. Ownership check: another creator cannot modify
      const forbiddenPatch = await app.inject({
        method: 'PATCH',
        url: `/titles/${created.id}`,
        headers: { authorization: `Bearer ${otherCreatorToken}` },
        payload: { name: 'Hijacked' },
      });
      assert.strictEqual(forbiddenPatch.statusCode, 403);

      // 3. Publish blocked while video is still draft
      const blockedPublish = await app.inject({
        method: 'POST',
        url: `/titles/${created.id}/publish`,
        headers: { authorization: `Bearer ${creatorToken}` },
      });
      assert.strictEqual(blockedPublish.statusCode, 400);
      assert.match(blockedPublish.json().detail, /READY/);

      // 4. Request presigned poster & subtitle PUT URLs
      const imgRes = await app.inject({
        method: 'POST',
        url: `/titles/${created.id}/images`,
        headers: { authorization: `Bearer ${creatorToken}` },
        payload: { kind: 'poster', contentType: 'image/webp' },
      });
      assert.strictEqual(imgRes.statusCode, 200);
      const imgBody = imgRes.json();
      assert.strictEqual(imgBody.objectKey, `titles/${created.id}/poster.webp`);
      assert.ok(imgBody.uploadUrl.includes('X-Amz-Signature'));

      const subRes = await app.inject({
        method: 'POST',
        url: `/videos/${videoId}/subtitles`,
        headers: { authorization: `Bearer ${creatorToken}` },
        payload: { lang: 'en', label: 'English' },
      });
      assert.strictEqual(subRes.statusCode, 200);
      assert.strictEqual(subRes.json().objectKey, `subtitles/${videoId}/en.vtt`);

      // 5. Process video.uploaded -> video.transcoded (plus duplicate delivery check)
      const uploadedEvt = createEventEnvelope({
        type: EventTopics.VIDEO_UPLOADED,
        producer: 'upload-svc',
        data: {
          videoId,
          ownerId: creatorId,
          rawS3Key: `raw/${videoId}/source.mp4`,
          sizeBytes: 1024000,
          contentType: 'video/mp4',
        },
      });
      const up1 = await eventsHandler.handleVideoUploaded(uploadedEvt);
      assert.strictEqual(up1.processed, true);

      const transcodedEvt = createEventEnvelope({
        type: EventTopics.VIDEO_TRANSCODED,
        producer: 'transcoder-svc',
        data: {
          videoId,
          durationSeconds: 596,
          renditions: [
            { height: 720, width: 1280, bitrate: 2800000, playlistKey: `hls/${videoId}/720p/index.m3u8` },
            { height: 1080, width: 1920, bitrate: 5000000, playlistKey: `hls/${videoId}/1080p/index.m3u8` },
          ],
          posterKey: `hls/${videoId}/poster.jpg`,
          spriteKey: `hls/${videoId}/sprites.vtt`,
          masterPlaylistKey: `hls/${videoId}/master.m3u8`,
        },
      });
      const tx1 = await eventsHandler.handleVideoTranscoded(transcodedEvt);
      const txDup = await eventsHandler.handleVideoTranscoded(transcodedEvt);
      assert.strictEqual(tx1.processed, true);
      assert.strictEqual(txDup.processed, false, 'Duplicate event must be deduplicated');

      // 6. Publish now succeeds & writes transactional outbox event
      const pubRes = await app.inject({
        method: 'POST',
        url: `/titles/${created.id}/publish`,
        headers: { authorization: `Bearer ${creatorToken}` },
      });
      assert.strictEqual(pubRes.statusCode, 200);
      const published = pubRes.json();
      assert.strictEqual(published.status, 'published');
      assert.ok(published.publishedAt);

      const outboxRows = await db
        .selectFrom('outbox')
        .selectAll()
        .where('key', '=', created.id)
        .execute();
      assert.strictEqual(outboxRows.length, 1);
      assert.strictEqual(outboxRows[0]!.topic, EventTopics.TITLE_PUBLISHED);

      // 7. Admin featured flag updates & emits title.updated
      const adminToken = await issueToken({ role: 'admin' });
      const featRes = await app.inject({
        method: 'PATCH',
        url: `/admin/titles/${created.id}/featured`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { featured: true },
      });
      assert.strictEqual(featRes.statusCode, 200);
      assert.strictEqual(featRes.json().featured, true);

      // 8. Archive transitions title and emits title.archived
      const archRes = await app.inject({
        method: 'POST',
        url: `/titles/${created.id}/archive`,
        headers: { authorization: `Bearer ${creatorToken}` },
      });
      assert.strictEqual(archRes.statusCode, 200);
      assert.strictEqual(archRes.json().status, 'archived');
    });
  });

  describe('Discovery, Search, Cursor Pagination, Age Filtering & ETag Caching', () => {
    it('filters by profile age, performs cursor pagination, hybrid FTS+trigram search, and returns 304 on ETag match', async () => {
      const creatorId = randomUUID();
      const creatorToken = await issueToken({ sub: creatorId, role: 'creator', emailVerified: true });

      async function createAndPublishMovie(params: {
        name: string;
        synopsis: string;
        year: number;
        rating: number;
        genres: string[];
      }) {
        const res = await app.inject({
          method: 'POST',
          url: '/titles',
          headers: { authorization: `Bearer ${creatorToken}` },
          payload: { type: 'movie', ...params },
        });
        const t = res.json();
        const vidId = t.videos[0].id as string;

        await eventsHandler.handleVideoTranscoded(
          createEventEnvelope({
            type: EventTopics.VIDEO_TRANSCODED,
            producer: 'transcoder-svc',
            data: {
              videoId: vidId,
              durationSeconds: 300,
              renditions: [{ height: 720, width: 1280, bitrate: 2500000, playlistKey: `hls/${vidId}/720p.m3u8` }],
              posterKey: `hls/${vidId}/poster.jpg`,
              masterPlaylistKey: `hls/${vidId}/master.m3u8`,
            },
          }),
        );

        await app.inject({
          method: 'POST',
          url: `/titles/${t.id}/publish`,
          headers: { authorization: `Bearer ${creatorToken}` },
        });

        return t.id as string;
      }

      const idKids = await createAndPublishMovie({
        name: 'Sintel Adventure',
        synopsis: 'A young girl searches for a baby dragon across snowy peaks.',
        year: 2010,
        rating: 10,
        genres: ['Animation', 'Fantasy'],
      });
      const idTeen = await createAndPublishMovie({
        name: 'Cosmos Horizon',
        synopsis: 'Exploring interstellar nebulae and cosmic physics.',
        year: 2022,
        rating: 12,
        genres: ['Sci-Fi'],
      });
      const idAdult = await createAndPublishMovie({
        name: 'Tears of Steel',
        synopsis: 'Cybernetic warfare in dystopian Amsterdam.',
        year: 2012,
        rating: 18,
        genres: ['Sci-Fi', 'Action'],
      });

      // Kids profile (age 12) excludes rating 18
      const kidsToken = await issueToken({ role: 'viewer', pid: randomUUID(), age: 12 });
      const kidsList = await app.inject({
        method: 'GET',
        url: '/titles',
        headers: { authorization: `Bearer ${kidsToken}` },
      });
      assert.strictEqual(kidsList.statusCode, 200);
      const kidsItems = kidsList.json().items as Array<{ id: string }>;
      assert.strictEqual(kidsItems.length, 2);
      assert.ok(!kidsItems.some((i) => i.id === idAdult));

      // Direct GET on age-18 title using age-12 token returns 403 Forbidden
      const kidsDirectAdult = await app.inject({
        method: 'GET',
        url: `/titles/${idAdult}`,
        headers: { authorization: `Bearer ${kidsToken}` },
      });
      assert.strictEqual(kidsDirectAdult.statusCode, 403);

      // ETag + Cache-Control private + 304 Not Modified
      const etag = kidsList.headers['etag'] as string;
      assert.ok(etag);
      assert.strictEqual(kidsList.headers['cache-control'], 'private, max-age=30');
      const notModified = await app.inject({
        method: 'GET',
        url: '/titles',
        headers: {
          authorization: `Bearer ${kidsToken}`,
          'if-none-match': etag,
        },
      });
      assert.strictEqual(notModified.statusCode, 304);

      // Adult cursor pagination across 3 items (limit=2 -> page 1 has 2 + cursor, page 2 has 1)
      const adultToken = await issueToken({ role: 'viewer', pid: randomUUID(), age: 18 });
      const page1 = await app.inject({
        method: 'GET',
        url: '/titles?limit=2&sort=year',
        headers: { authorization: `Bearer ${adultToken}` },
      });
      assert.strictEqual(page1.statusCode, 200);
      const p1Body = page1.json();
      assert.strictEqual(p1Body.items.length, 2);
      assert.strictEqual(p1Body.items[0].id, idTeen); // 2022
      assert.strictEqual(p1Body.items[1].id, idAdult); // 2012
      assert.ok(p1Body.nextCursor);

      const page2 = await app.inject({
        method: 'GET',
        url: `/titles?limit=2&sort=year&cursor=${encodeURIComponent(p1Body.nextCursor)}`,
        headers: { authorization: `Bearer ${adultToken}` },
      });
      assert.strictEqual(page2.statusCode, 200);
      const p2Body = page2.json();
      assert.strictEqual(p2Body.items.length, 1);
      assert.strictEqual(p2Body.items[0].id, idKids); // 2010
      assert.strictEqual(p2Body.nextCursor, null);

      // Hybrid search: full-text synopsis stem match ("dragon") + trigram typo match ("Syntel")
      const ftsRes = await app.inject({
        method: 'GET',
        url: '/titles/search?q=dragon',
        headers: { authorization: `Bearer ${adultToken}` },
      });
      assert.strictEqual(ftsRes.statusCode, 200);
      assert.strictEqual(ftsRes.json()[0].id, idKids);

      const trgmRes = await app.inject({
        method: 'GET',
        url: '/titles/search?q=Syntel',
        headers: { authorization: `Bearer ${adultToken}` },
      });
      assert.strictEqual(trgmRes.statusCode, 200);
      assert.strictEqual(trgmRes.json()[0].id, idKids);

      // Batch hydrate & genres
      const batchRes = await app.inject({
        method: 'GET',
        url: `/titles?ids=${idKids},${idAdult}`,
        headers: { authorization: `Bearer ${adultToken}` },
      });
      assert.strictEqual(batchRes.json().items.length, 2);

      const genresRes = await app.inject({
        method: 'GET',
        url: '/genres',
        headers: { authorization: `Bearer ${kidsToken}` },
      });
      assert.deepStrictEqual(genresRes.json().genres, ['Animation', 'Fantasy', 'Sci-Fi']);
    });
  });

  describe('Series Seasons/Episodes, gRPC Endpoints & User Deletion', () => {
    it('serves CheckVideoOwnership, GetPlayableVideo, GetNextEpisode, BatchGetTitleCards over gRPC and anonymizes deleted creators', async () => {
      const creatorId = randomUUID();
      const creatorToken = await issueToken({ sub: creatorId, role: 'creator', emailVerified: true });

      // Create Series
      const seriesRes = await app.inject({
        method: 'POST',
        url: '/titles',
        headers: { authorization: `Bearer ${creatorToken}` },
        payload: {
          type: 'series',
          name: 'Deep Space Nine',
          year: 1993,
          rating: 12,
          genres: ['Sci-Fi'],
        },
      });
      const seriesId = seriesRes.json().id as string;

      // Create Seasons 1 & 2
      const s1Res = await app.inject({
        method: 'POST',
        url: `/titles/${seriesId}/seasons`,
        headers: { authorization: `Bearer ${creatorToken}` },
        payload: { number: 1 },
      });
      const s2Res = await app.inject({
        method: 'POST',
        url: `/titles/${seriesId}/seasons`,
        headers: { authorization: `Bearer ${creatorToken}` },
        payload: { number: 2 },
      });
      assert.strictEqual(s1Res.statusCode, 201);
      assert.strictEqual(s2Res.statusCode, 201);

      // Duplicate season -> 409 Conflict
      const dupSeason = await app.inject({
        method: 'POST',
        url: `/titles/${seriesId}/seasons`,
        headers: { authorization: `Bearer ${creatorToken}` },
        payload: { number: 1 },
      });
      assert.strictEqual(dupSeason.statusCode, 409);

      const s1Id = s1Res.json().id as string;
      const s2Id = s2Res.json().id as string;

      // Add S1E1, S1E2, S2E1
      const e1Res = await app.inject({
        method: 'POST',
        url: `/titles/${seriesId}/episodes`,
        headers: { authorization: `Bearer ${creatorToken}` },
        payload: { seasonId: s1Id, episodeNumber: 1, name: 'Emissary' },
      });
      const e2Res = await app.inject({
        method: 'POST',
        url: `/titles/${seriesId}/episodes`,
        headers: { authorization: `Bearer ${creatorToken}` },
        payload: { seasonId: s1Id, episodeNumber: 2, name: 'Past Prologue' },
      });
      const e3Res = await app.inject({
        method: 'POST',
        url: `/titles/${seriesId}/episodes`,
        headers: { authorization: `Bearer ${creatorToken}` },
        payload: { seasonId: s2Id, episodeNumber: 1, name: 'The Homecoming' },
      });

      const v1 = e1Res.json().id as string;
      const v2 = e2Res.json().id as string;
      const v3 = e3Res.json().id as string;

      // Transcode all 3 episodes
      for (const vid of [v1, v2, v3]) {
        await eventsHandler.handleVideoTranscoded(
          createEventEnvelope({
            type: EventTopics.VIDEO_TRANSCODED,
            producer: 'transcoder-svc',
            data: {
              videoId: vid,
              durationSeconds: 2600,
              renditions: [{ height: 1080, width: 1920, bitrate: 5000000, playlistKey: `hls/${vid}/1080p.m3u8` }],
              posterKey: `hls/${vid}/poster.jpg`,
              masterPlaylistKey: `hls/${vid}/master.m3u8`,
            },
          }),
        );
      }

      // Publish series
      await app.inject({
        method: 'POST',
        url: `/titles/${seriesId}/publish`,
        headers: { authorization: `Bearer ${creatorToken}` },
      });

      // gRPC 1: CheckVideoOwnership
      const ownTrue = await callGrpc(
        grpcClient.checkVideoOwnership.bind(grpcClient),
        { videoId: v1, userId: creatorId },
      );
      assert.strictEqual(ownTrue.isOwner, true);
      assert.strictEqual(ownTrue.status, 'READY');
      assert.strictEqual(ownTrue.titleId, seriesId);

      const ownFalse = await callGrpc(
        grpcClient.checkVideoOwnership.bind(grpcClient),
        { videoId: v1, userId: randomUUID() },
      );
      assert.strictEqual(ownFalse.isOwner, false);

      // gRPC 2: GetPlayableVideo
      const playable = await callGrpc(
        grpcClient.getPlayableVideo.bind(grpcClient),
        { videoId: v1, userId: creatorId },
      );
      assert.strictEqual(playable.videoId, v1);
      assert.strictEqual(playable.titleId, seriesId);
      assert.strictEqual(playable.status, 'READY');
      assert.strictEqual(playable.ageRating, 12);
      assert.strictEqual(playable.titlePublished, true);
      assert.strictEqual(playable.masterPlaylistKey, `hls/${v1}/master.m3u8`);

      // Missing video throws gRPC NOT_FOUND
      await assert.rejects(
        () => callGrpc(grpcClient.getPlayableVideo.bind(grpcClient), { videoId: randomUUID(), userId: creatorId }),
        (err: grpc.ServiceError) => err.code === grpc.status.NOT_FOUND,
      );

      // gRPC 3: GetNextEpisode (S1E1 -> S1E2 -> S2E1 -> none)
      const next1 = await callGrpc(grpcClient.getNextEpisode.bind(grpcClient), { currentVideoId: v1 });
      assert.strictEqual(next1.hasNext, true);
      assert.strictEqual(next1.nextVideoId, v2);
      assert.strictEqual(next1.seasonNumber, 1);
      assert.strictEqual(next1.episodeNumber, 2);

      const next2 = await callGrpc(grpcClient.getNextEpisode.bind(grpcClient), { currentVideoId: v2 });
      assert.strictEqual(next2.hasNext, true);
      assert.strictEqual(next2.nextVideoId, v3);
      assert.strictEqual(next2.seasonNumber, 2);
      assert.strictEqual(next2.episodeNumber, 1);

      const nextEnd = await callGrpc(grpcClient.getNextEpisode.bind(grpcClient), { currentVideoId: v3 });
      assert.strictEqual(nextEnd.hasNext, false);

      // gRPC 4: BatchGetTitleCards
      const cards = await callGrpc(
        grpcClient.batchGetTitleCards.bind(grpcClient),
        { titleIds: [seriesId] },
      );
      assert.strictEqual(cards.titles.length, 1);
      assert.strictEqual(cards.titles[0]!.name, 'Deep Space Nine');
      assert.strictEqual(cards.titles[0]!.slug, 'deep-space-nine');
      assert.strictEqual(cards.titles[0]!.ageRating, 12);

      // Event: user.deleted anonymizes created_by
      await eventsHandler.handleUserDeleted(
        createEventEnvelope({
          type: EventTopics.USER_DELETED,
          producer: 'auth-svc',
          data: { userId: creatorId, deletedAt: new Date().toISOString() },
        }),
      );
      const anonymized = await db
        .selectFrom('titles')
        .select('created_by')
        .where('id', '=', seriesId)
        .executeTakeFirstOrThrow();
      assert.strictEqual(anonymized.created_by, '00000000-0000-0000-0000-000000000000');
    });
  });
});
