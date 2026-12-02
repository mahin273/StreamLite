import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { S3BlobStorage } from '@streamlite/blob';
import { signMediaUrl } from '../domain/media-signer.js';

function resolveMediaSecret(): string {
  if (process.env['MEDIA_SECRET'] && process.env['MEDIA_SECRET'].length >= 16) {
    return process.env['MEDIA_SECRET'];
  }

  for (const candidate of [
    resolve(process.cwd(), '.env'),
    resolve(process.cwd(), '../../.env'),
    resolve(process.cwd(), '.env.example'),
    resolve(process.cwd(), '../../.env.example'),
  ]) {
    if (existsSync(candidate)) {
      const content = readFileSync(candidate, 'utf8');
      const match = content.match(/^MEDIA_SECRET=(.+)$/m);
      if (match?.[1]?.trim()) {
        return match[1].trim();
      }
    }
  }

  return 'dev_media_edge_signing_secret_key_32';
}

describe('Media Edge Nginx Proxy & Segment Cache (Live Integration with SeaweedFS)', () => {
  const mediaEdgeUrl = process.env['MEDIA_BASE_URL'] || 'http://localhost:8090';
  const mediaSecret = resolveMediaSecret();
  const blobStorage = new S3BlobStorage();
  const videoId = randomUUID();
  const mediaBucket = process.env['S3_MEDIA_BUCKET'] || 'media';
  const imagesBucket = process.env['S3_IMAGES_BUCKET'] || 'images';

  const uploadedMediaKeys = [
    `${videoId}/master.m3u8`,
    `${videoId}/720p/index.m3u8`,
    `${videoId}/720p/seg_00001.m4s`,
  ];
  const posterKey = `posters/${videoId}.jpg`;
  const segmentPayload = Buffer.from(`fake-fmp4-segment-${videoId}`);
  const posterPayload = Buffer.from(`fake-jpeg-poster-${videoId}`);

  before(async () => {
    await blobStorage.ensureBucketExists(mediaBucket);
    await blobStorage.ensureBucketExists(imagesBucket);

    const masterPlaylist = [
      '#EXTM3U',
      '#EXT-X-VERSION:6',
      '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720',
      '720p/index.m3u8',
      '',
    ].join('\n');

    const variantPlaylist = [
      '#EXTM3U',
      '#EXT-X-VERSION:6',
      '#EXT-X-TARGETDURATION:4',
      '#EXTINF:4.000,',
      'seg_00001.m4s',
      '#EXT-X-ENDLIST',
      '',
    ].join('\n');

    await blobStorage.putObject(
      mediaBucket,
      `${videoId}/master.m3u8`,
      Buffer.from(masterPlaylist),
      'application/vnd.apple.mpegurl',
    );
    await blobStorage.putObject(
      mediaBucket,
      `${videoId}/720p/index.m3u8`,
      Buffer.from(variantPlaylist),
      'application/vnd.apple.mpegurl',
    );
    await blobStorage.putObject(
      mediaBucket,
      `${videoId}/720p/seg_00001.m4s`,
      segmentPayload,
      'video/iso.segment',
    );
    await blobStorage.putObject(imagesBucket, posterKey, posterPayload, 'image/jpeg');
  });

  after(async () => {
    for (const key of uploadedMediaKeys) {
      await blobStorage.deleteObject(mediaBucket, key).catch(() => {});
    }
    await blobStorage.deleteObject(imagesBucket, posterKey).catch(() => {});
  });

  it('serves /healthz with HTTP 200', async () => {
    const res = await fetch(`${mediaEdgeUrl}/healthz`);
    assert.equal(res.status, 200);
    assert.equal((await res.text()).trim(), 'ok');
  });

  it('validates secure_link manifests and shares disk cache across distinct tokens for relative segments', async () => {
    const signedViewerA = signMediaUrl(videoId, mediaEdgeUrl, mediaSecret, 3600);

    // 1. Fetch master.m3u8 with Viewer A token
    const masterRes = await fetch(signedViewerA.url, {
      headers: { Origin: 'http://localhost:5173' },
    });
    assert.equal(masterRes.status, 200);
    assert.equal(masterRes.headers.get('access-control-allow-origin'), 'http://localhost:5173');
    assert.equal(masterRes.headers.get('x-cache'), 'MISS');
    const masterText = await masterRes.text();
    assert.ok(masterText.includes('720p/index.m3u8'));

    // 2. Same manifest URL again -> cached HIT
    const masterHitRes = await fetch(signedViewerA.url);
    assert.equal(masterHitRes.status, 200);
    assert.equal(masterHitRes.headers.get('x-cache'), 'HIT');

    // 3. Viewer A resolves relative segment under signed prefix -> MISS then caches by "$vid/$rest"
    const prefixA = `${mediaEdgeUrl}/media/${signedViewerA.exp}/${signedViewerA.sig}/${videoId}`;
    const segMissRes = await fetch(`${prefixA}/720p/seg_00001.m4s`);
    assert.equal(segMissRes.status, 200);
    assert.equal(segMissRes.headers.get('x-cache'), 'MISS');
    assert.deepEqual(Buffer.from(await segMissRes.arrayBuffer()), segmentPayload);

    // 4. Viewer B gets a DIFFERENT exp & sig (+10s expiry) and still gets X-Cache: HIT!
    const nowUnixSec = Math.floor(Date.now() / 1000);
    const signedViewerB = signMediaUrl(videoId, mediaEdgeUrl, mediaSecret, 3610, nowUnixSec + 5);
    assert.notEqual(signedViewerB.sig, signedViewerA.sig);

    const prefixB = `${mediaEdgeUrl}/media/${signedViewerB.exp}/${signedViewerB.sig}/${videoId}`;
    const segHitRes = await fetch(`${prefixB}/720p/seg_00001.m4s`);
    assert.equal(segHitRes.status, 200);
    assert.equal(segHitRes.headers.get('x-cache'), 'HIT');
    assert.deepEqual(Buffer.from(await segHitRes.arrayBuffer()), segmentPayload);
  });

  it('rejects tampered signatures (403), cross-video token swaps (403), and expired tokens (410)', async () => {
    const signed = signMediaUrl(videoId, mediaEdgeUrl, mediaSecret, 3600);

    // Tampered signature
    const badSig = signed.sig.slice(0, -2) + (signed.sig.endsWith('AA') ? 'BB' : 'AA');
    const tamperedRes = await fetch(
      `${mediaEdgeUrl}/media/${signed.exp}/${badSig}/${videoId}/master.m3u8`,
      { headers: { Origin: 'http://localhost:8080' } },
    );
    assert.equal(tamperedRes.status, 403);
    assert.equal(tamperedRes.headers.get('access-control-allow-origin'), 'http://localhost:8080');

    // Swap videoId while keeping Viewer A's signature
    const otherVideoId = randomUUID();
    const swappedRes = await fetch(
      `${mediaEdgeUrl}/media/${signed.exp}/${signed.sig}/${otherVideoId}/master.m3u8`,
    );
    assert.equal(swappedRes.status, 403);

    // Expired timestamp signed with real MEDIA_SECRET -> 410 Gone
    const expiredSigned = signMediaUrl(videoId, mediaEdgeUrl, mediaSecret, -60);
    const expiredRes = await fetch(expiredSigned.url, {
      headers: { Origin: 'http://localhost:8080' },
    });
    assert.equal(expiredRes.status, 410);
    assert.equal(expiredRes.headers.get('access-control-allow-origin'), 'http://localhost:8080');
  });

  it('handles CORS preflight OPTIONS (204) and caches public /img/ posters', async () => {
    const preflightRes = await fetch(
      `${mediaEdgeUrl}/media/1760000000/abc123/${videoId}/master.m3u8`,
      {
        method: 'OPTIONS',
        headers: { Origin: 'http://localhost:5173' },
      },
    );
    assert.equal(preflightRes.status, 204);
    assert.equal(preflightRes.headers.get('access-control-allow-origin'), 'http://localhost:5173');

    const imgMiss = await fetch(`${mediaEdgeUrl}/img/${posterKey}`);
    assert.equal(imgMiss.status, 200);
    assert.equal(imgMiss.headers.get('x-cache'), 'MISS');
    assert.deepEqual(Buffer.from(await imgMiss.arrayBuffer()), posterPayload);

    const imgHit = await fetch(`${mediaEdgeUrl}/img/${posterKey}`);
    assert.equal(imgHit.status, 200);
    assert.equal(imgHit.headers.get('x-cache'), 'HIT');
    assert.deepEqual(Buffer.from(await imgHit.arrayBuffer()), posterPayload);
  });
});
