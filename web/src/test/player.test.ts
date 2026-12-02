import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AuthClient } from '../lib/auth-client.js';
import { PlaybackClient } from '../lib/playback-client.js';
import {
  computeInitialSeek,
  formatDuration,
  formatPlaybackError,
  mapHlsLevelsToQualityOptions,
  parseSignedManifestExpiry,
} from '../lib/player-state.js';
import { ApiRequestError } from '../lib/api-error.js';

describe('AuthClient (Memory-only + Single-flight Refresh)', () => {
  it('coalesces concurrent 401/startup refreshes onto one POST /auth/refresh request', async () => {
    let refreshCalls = 0;
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/auth/refresh')) {
        refreshCalls += 1;
        await new Promise((r) => setTimeout(r, 15));
        return new Response(JSON.stringify({ accessToken: 'fresh-jwt', expiresIn: 600 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const client = new AuthClient({ fetchFn: mockFetch });
    assert.equal(client.getAccessToken(), null);

    // Trigger 5 concurrent refreshes -> only 1 network call should execute
    const tokens = await Promise.all([
      client.refreshAccessToken(),
      client.refreshAccessToken(),
      client.refreshAccessToken(),
      client.refreshAccessToken(),
      client.refreshAccessToken(),
    ]);

    assert.equal(refreshCalls, 1);
    assert.deepEqual(tokens, ['fresh-jwt', 'fresh-jwt', 'fresh-jwt', 'fresh-jwt', 'fresh-jwt']);
    assert.equal(client.getAccessToken(), 'fresh-jwt');
  });

  it('retries once after 401 using refreshed in-memory token', async () => {
    let apiAttempts = 0;
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/auth/refresh')) {
        return new Response(JSON.stringify({ accessToken: 'new-token', expiresIn: 600 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      apiAttempts += 1;
      const auth = new Headers(init?.headers).get('authorization');
      if (auth === 'Bearer stale-token') {
        return new Response(JSON.stringify({ status: 401, code: 'UNAUTHORIZED' }), { status: 401 });
      }
      return new Response(JSON.stringify([{ id: 'p1' }]), { status: 200 });
    };

    const client = new AuthClient({ fetchFn: mockFetch });
    client.setSession('stale-token');

    const profiles = await client.listProfiles();
    assert.equal(apiAttempts, 2);
    assert.equal(profiles.length, 1);
    assert.equal(client.getAccessToken(), 'new-token');
  });
});

describe('PlaybackClient (Authorization, Error Mapping & Keepalive Unload)', () => {
  it('throws typed ApiRequestError with STREAM_LIMIT code on HTTP 429', async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          status: 429,
          code: 'STREAM_LIMIT',
          title: 'Stream Limit Exceeded',
          detail: 'Concurrent stream limit reached',
        }),
        { status: 429, headers: { 'Content-Type': 'application/problem+json' } },
      );

    const auth = new AuthClient({ fetchFn: mockFetch });
    auth.setSession('profile-jwt');
    const playback = new PlaybackClient(auth, '/api/v1', mockFetch);

    await assert.rejects(
      () => playback.startPlayback('11111111-2222-4333-8444-555555555555'),
      (err: unknown) => {
        assert.ok(err instanceof ApiRequestError);
        assert.equal(err.status, 429);
        assert.equal(err.code, 'STREAM_LIMIT');
        return true;
      },
    );
  });

  it('uses fetch keepalive DELETE with Authorization Bearer on unload release', async () => {
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;
    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      capturedInit = init;
      return new Response(null, { status: 204 });
    };

    const auth = new AuthClient({ fetchFn: mockFetch });
    auth.setSession('profile-jwt-abc');
    const playback = new PlaybackClient(auth, '/api/v1', mockFetch);

    playback.releaseOnUnload('sess-123');
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(capturedUrl, '/api/v1/playback/sess-123');
    assert.equal(capturedInit?.method, 'DELETE');
    assert.equal(capturedInit?.keepalive, true);
    const headers = capturedInit?.headers as Record<string, string>;
    assert.equal(headers['Authorization'], 'Bearer profile-jwt-abc');
  });
});

describe('Player State Helpers', () => {
  it('maps and sorts HLS rendition levels descending with Auto (-1) first', () => {
    const options = mapHlsLevelsToQualityOptions([
      { height: 480, bitrate: 1_400_000 },
      { height: 1080, bitrate: 5_000_000 },
      { height: 720, bitrate: 2_800_000 },
    ]);

    assert.equal(options.length, 4);
    assert.equal(options[0]?.index, -1);
    assert.equal(options[0]?.label, 'Auto (ABR)');
    assert.equal(options[1]?.index, 1);
    assert.equal(options[1]?.label, '1080p (5.0 Mbps)');
    assert.equal(options[2]?.index, 2);
    assert.equal(options[3]?.index, 0);
  });

  it('clamps initial resume position and parses expiration timestamp from signed URL', () => {
    assert.equal(computeInitialSeek(0, 600), 0);
    assert.equal(computeInitialSeek(125, 600), 125);
    assert.equal(computeInitialSeek(599, 600), 595);

    const exp = parseSignedManifestExpiry(
      'http://localhost:8090/media/1760021600/aB_12-cd/11111111-2222-4333-8444-555555555555/master.m3u8',
    );
    assert.equal(exp, 1760021600);
    assert.equal(formatDuration(3665), '1:01:05');
  });

  it('presents STREAM_LIMIT and maturity errors clearly', () => {
    const limitView = formatPlaybackError(
      new ApiRequestError(429, 'STREAM_LIMIT', 'Too Many Requests', 'Limit hit'),
    );
    assert.equal(limitView.heading, 'Concurrent Stream Limit Reached');
    assert.equal(limitView.canRetry, true);

    const maturityView = formatPlaybackError(
      new ApiRequestError(403, 'FORBIDDEN', 'Forbidden', 'Maturity exceeded'),
    );
    assert.equal(maturityView.suggestProfileSwitch, true);
    assert.equal(maturityView.canRetry, false);
  });
});
