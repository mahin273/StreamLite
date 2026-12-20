import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AuthClient } from '../lib/auth-client.js';
import { decodeJwtClaims } from '../lib/jwt-claims.js';
import {
  buildBrowseQueryString,
  chunkTitleIds,
  deduplicateTitleIds,
  hydrateHomeRows,
  LibraryClient,
} from '../lib/library-client.js';
import type { CatalogTitleItem } from '../lib/playback-client.js';
import { PlaybackClient } from '../lib/playback-client.js';
import {
  buildProgressPayload,
  buildWatchHref,
  getAvatarTheme,
  selectHeroTitle,
} from '../lib/ui-helpers.js';
import {
  cleanEtagHeader,
  collectPartWindowsToPresign,
  computePartByteRange,
  StudioClient,
  validateVideoFile,
  type BinaryFileLike,
} from '../lib/studio-client.js';

function fakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'EdDSA', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.sig`;
}

function makeTitle(id: string, name: string): CatalogTitleItem {
  return {
    id,
    type: 'movie',
    name,
    slug: name.toLowerCase().replace(/\s+/g, '-'),
    synopsis: '',
    releaseYear: 2025,
    ageRating: 13,
    genres: ['Drama'],
    posterKey: null,
    backdropKey: null,
    status: 'published',
    featured: false,
  };
}

describe('JWT claim decoding & AuthClient extended flows', () => {
  it('decodes account and profile claims safely from base64url JWT', () => {
    const token = fakeJwt({
      sub: 'user-1',
      role: 'creator',
      email_verified: true,
      sid: 'sess-1',
      pid: 'prof-1',
      age: 12,
      exp: 1900000000,
    });
    const decoded = decodeJwtClaims(token);
    assert.deepEqual(decoded, {
      sub: 'user-1',
      role: 'creator',
      emailVerified: true,
      sid: 'sess-1',
      pid: 'prof-1',
      age: 12,
      exp: 1900000000,
    });
    assert.equal(decodeJwtClaims('not-a-jwt'), null);
  });

  it('resolves active profile when backend /auth/profile-token omits profile object', async () => {
    const profileToken = fakeJwt({
      sub: 'u1',
      role: 'viewer',
      email_verified: true,
      sid: 's1',
      pid: 'p2',
      age: 7,
    });

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/auth/profile-token')) {
        return new Response(JSON.stringify({ accessToken: profileToken, expiresIn: 600 }), {
          status: 200,
        });
      }
      if (url.endsWith('/profiles')) {
        return new Response(
          JSON.stringify([
            { id: 'p1', userId: 'u1', name: 'Main', avatar: null, isKids: false, ageLimit: 18, createdAt: '2026-01-01T00:00:00Z' },
            { id: 'p2', userId: 'u1', name: 'Kids', avatar: null, isKids: true, ageLimit: 7, createdAt: '2026-01-01T00:00:00Z' },
          ]),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 200 });
    };

    const client = new AuthClient({ fetchFn: mockFetch });
    client.setSession('account-jwt');
    const result = await client.selectProfile('p2');

    assert.equal(result.resolvedProfile?.id, 'p2');
    assert.equal(result.resolvedProfile?.name, 'Kids');
    assert.equal(client.getActiveProfile()?.ageLimit, 7);
  });

  it('calls POST /auth/logout-all and clears in-memory session', async () => {
    const calls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      calls.push(url);
      return new Response(JSON.stringify({ message: 'All sessions logged out successfully' }), {
        status: 200,
      });
    };

    const client = new AuthClient({ fetchFn: mockFetch });
    client.setSession('acct-jwt');
    const res = await client.logoutAll();

    assert.equal(res.message, 'All sessions logged out successfully');
    assert.ok(calls[0]?.endsWith('/auth/logout-all'));
    assert.equal(client.getAccessToken(), null);
    assert.equal(client.getActiveProfile(), null);
  });
});

describe('LibraryClient hydration, search query building & library mutations', () => {
  it('deduplicates, chunks, and hydrates recommendation rows while omitting filtered IDs', async () => {
    assert.deepEqual(deduplicateTitleIds(['a', 'b', 'a', ' ', 'c']), ['a', 'b', 'c']);
    assert.deepEqual(chunkTitleIds(['1', '2', '3', '4', '5'], 2), [['1', '2'], ['3', '4'], ['5']]);

    const t1 = makeTitle('11111111-1111-4111-8111-111111111111', 'Alpha');
    const t2 = makeTitle('22222222-2222-4222-8222-222222222222', 'Beta');

    const seenQueries: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      seenQueries.push(url);
      return new Response(JSON.stringify({ items: [t2, t1], nextCursor: null }), { status: 200 });
    };

    const auth = new AuthClient({ fetchFn: mockFetch });
    auth.setSession('profile-jwt');
    const lib = new LibraryClient(auth);

    const map = await lib.hydrateTitlesByIds([t1.id, t2.id, t1.id]);
    assert.equal(seenQueries.length, 1);

    const rows = hydrateHomeRows(
      [
        { key: 'trending', title: 'Trending', items: [t1.id, 'missing-by-age', t2.id] },
        { key: 'empty', title: 'Filtered Out', items: ['missing-by-age'] },
      ],
      map,
    );

    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0]?.cards.map((c) => c.id), [t1.id, t2.id]);
  });

  it('builds browse query strings with filters and cursor cleanly', () => {
    const qs = buildBrowseQueryString({
      genre: 'Sci-Fi',
      year: 2025,
      type: 'series',
      sort: 'year',
      cursor: 'cur123',
      limit: 12,
    });
    const parsed = new URLSearchParams(qs);
    assert.equal(parsed.get('genre'), 'Sci-Fi');
    assert.equal(parsed.get('year'), '2025');
    assert.equal(parsed.get('type'), 'series');
    assert.equal(parsed.get('sort'), 'year');
    assert.equal(parsed.get('cursor'), 'cur123');
    assert.equal(parsed.get('limit'), '12');
  });
});

describe('StudioClient direct-to-S3 multipart orchestration', () => {
  it('validates allowed MIME types, computes byte ranges, and rejects missing ETag headers', () => {
    assert.equal(
      validateVideoFile({ name: 'clip.mp4', size: 1024, type: 'video/mp4' }),
      'video/mp4',
    );
    assert.throws(() =>
      validateVideoFile({ name: 'bad.txt', size: 100, type: 'text/plain' }),
    );
    assert.deepEqual(computePartByteRange(12, 5, 3), { start: 10, end: 12 });
    assert.equal(cleanEtagHeader('"abc123"'), 'abc123');
    assert.throws(() => cleanEtagHeader(null));
    assert.deepEqual(
      collectPartWindowsToPresign(5, new Set([1, 2]), new Set([1]), 2),
      [3, 4],
    );
  });

  it('uploads sliced parts to presigned S3 URLs without Bearer auth and completes multipart session', async () => {
    const s3Headers: Array<string | null> = [];
    const uploadedPartsBodySizes: number[] = [];
    let completedPayload: unknown = null;

    const apiFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/uploads')) {
        return new Response(
          JSON.stringify({
            uploadId: 'up-1',
            videoId: 'vid-1',
            objectKey: 'raw/vid-1/movie.mp4',
            partSize: 5,
            totalParts: 3,
            parts: [{ n: 1, url: 'https://s3.example.test/part-1' }],
            expiresAt: '2026-12-20T00:00:00Z',
          }),
          { status: 201 },
        );
      }
      if (url.endsWith('/uploads/up-1/parts')) {
        const body = JSON.parse(String(init?.body)) as { partNumbers: number[] };
        return new Response(
          JSON.stringify({
            uploadId: 'up-1',
            expiresIn: 900,
            parts: body.partNumbers.map((n) => ({
              n,
              url: `https://s3.example.test/part-${n}`,
            })),
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/uploads/up-1/complete')) {
        completedPayload = JSON.parse(String(init?.body));
        return new Response(
          JSON.stringify({
            uploadId: 'up-1',
            videoId: 'vid-1',
            status: 'completed',
            objectKey: 'raw/vid-1/movie.mp4',
            completedAt: '2026-12-20T00:01:00Z',
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    };

    const s3Fetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      s3Headers.push(new Headers(init?.headers).get('authorization'));
      const blob = init?.body as Blob;
      uploadedPartsBodySizes.push(blob.size);
      const partNum = url.split('-').pop();
      return new Response(null, {
        status: 200,
        headers: { ETag: `"etag-${partNum}"` },
      });
    };

    const auth = new AuthClient({ fetchFn: apiFetch });
    auth.setSession('creator-jwt');
    const studio = new StudioClient(auth, '/api/v1', s3Fetch);

    const payloadBytes = new Uint8Array(12);
    const fakeFile: BinaryFileLike = {
      name: 'movie.mp4',
      size: payloadBytes.byteLength,
      type: 'video/mp4',
      slice: (start = 0, end = payloadBytes.byteLength) =>
        new Blob([payloadBytes.slice(start, end)]),
    };

    const progressUpdates: number[] = [];
    const done = await studio.uploadVideoMultipart({
      videoId: 'vid-1',
      file: fakeFile,
      concurrency: 2,
      onProgress: (p) => progressUpdates.push(p.completedParts),
    });

    assert.equal(done.status, 'completed');
    assert.deepEqual(s3Headers, [null, null, null]);
    assert.deepEqual(
      [...uploadedPartsBodySizes].sort((a, b) => a - b),
      [2, 5, 5],
    );
    assert.deepEqual(completedPayload, {
      parts: [
        { n: 1, etag: 'etag-1' },
        { n: 2, etag: 'etag-2' },
        { n: 3, etag: 'etag-3' },
      ],
    });
    assert.equal(progressUpdates[progressUpdates.length - 1], 3);
  });
});

describe('Premium UI helpers & player progress reporting', () => {
  it('picks featured title for hero billboard and builds watch URLs with titleId', () => {
    const a = makeTitle('id-1', 'Alpha');
    const b = { ...makeTitle('id-2', 'Beta'), featured: true };
    assert.equal(selectHeroTitle([a, b])?.id, 'id-2');
    assert.equal(selectHeroTitle([a])?.id, 'id-1');
    assert.equal(selectHeroTitle([]), null);

    assert.equal(buildWatchHref('vid-1', 'title-1'), '/watch/vid-1?titleId=title-1');
    assert.equal(buildWatchHref('vid-1'), '/watch/vid-1');
  });

  it('derives deterministic avatar initials & theme and clamps progress payload cleanly', () => {
    const main = getAvatarTheme('Main Viewer', false);
    const kids = getAvatarTheme('Kids', true);
    assert.equal(main.initials, 'MV');
    assert.equal(kids.initials, 'KI');
    assert.notEqual(main.gradient, kids.gradient);

    assert.deepEqual(buildProgressPayload('t1', 'v1', 42.9, 30, 'playing'), {
      titleId: 't1',
      videoId: 'v1',
      positionSec: 30,
      durationSec: 30,
      state: 'playing',
    });
  });

  it('sends PUT /progress with keepalive flag when flushing playback position', async () => {
    let capturedMethod = '';
    let capturedKeepalive = false;
    let capturedBody = '';
    const mockFetch: typeof fetch = async (_input, init) => {
      capturedMethod = init?.method ?? '';
      capturedKeepalive = Boolean(init?.keepalive);
      capturedBody = String(init?.body ?? '');
      return new Response(JSON.stringify({ persistedMode: 'redis_buffered' }), { status: 200 });
    };

    const auth = new AuthClient({ fetchFn: mockFetch });
    auth.setSession('profile-jwt');
    const playback = new PlaybackClient(auth, '/api/v1', mockFetch);

    await playback.reportProgress(
      {
        titleId: 't1',
        videoId: 'v1',
        positionSec: 12,
        durationSec: 60,
        state: 'paused',
      },
      true,
    );

    assert.equal(capturedMethod, 'PUT');
    assert.equal(capturedKeepalive, true);
    assert.equal(JSON.parse(capturedBody).positionSec, 12);
  });
});
