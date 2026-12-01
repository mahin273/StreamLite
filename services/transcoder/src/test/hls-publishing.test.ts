import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { S3BlobStorage, type BlobStorage } from '@streamlite/blob';
import {
  createEventEnvelope,
  EventTopics,
  VideoTranscodedEventDataSchema,
  type EventEnvelope,
} from '@streamlite/events';
import { runFfmpeg } from '../media/ffmpeg.js';
import { planAbrLadder } from '../media/ladder.js';
import { HlsPublisher } from '../media/hls-publisher.js';
import { UploadSemaphore } from '../media/upload-pool.js';
import { TranscoderModule } from '../transcoder.module.js';
import { TRANSCODER_DB, type TranscoderDatabase } from '../store/database.js';
import { VideoUploadedConsumer } from '../events/video-uploaded.consumer.js';
import { TranscoderWorker } from '../worker/transcoder-worker.js';

const require = createRequire(import.meta.url);
const ffmpegBin = require('ffmpeg-static') as string;
const ffprobeStatic = require('ffprobe-static') as { path: string };
const ffprobeBin = ffprobeStatic.path;

describe('HLS Media Publishing & End-to-End Transcode Event Flow', () => {
  let tempRoot: string;
  let blobStorage: S3BlobStorage;
  const s3CleanupList: Array<{ bucket: string; key: string }> = [];

  before(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'streamlite-hls-pub-'));
    blobStorage = new S3BlobStorage();
  });

  after(async () => {
    for (const item of s3CleanupList) {
      await blobStorage?.deleteObject(item.bucket, item.key).catch(() => {});
    }
    if (tempRoot) {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  describe('Semaphore Upload Pool (UploadSemaphore)', () => {
    it('strictly bounds concurrent executions and supports AbortSignal cancellation', async () => {
      const pool = new UploadSemaphore(3);
      let active = 0;
      let peak = 0;

      await Promise.all(
        Array.from({ length: 12 }, (_, idx) =>
          pool.run(undefined, async () => {
            active++;
            peak = Math.max(peak, active);
            await new Promise((r) => setTimeout(r, 15 + (idx % 3) * 5));
            active--;
          }),
        ),
      );

      assert.strictEqual(peak, 3);
      assert.strictEqual(active, 0);

      // Verify queued task rejects when aborted
      const ac = new AbortController();
      const slowHold = pool.run(undefined, () => new Promise((r) => setTimeout(r, 100)));
      const slowHold2 = pool.run(undefined, () => new Promise((r) => setTimeout(r, 100)));
      const slowHold3 = pool.run(undefined, () => new Promise((r) => setTimeout(r, 100)));
      const abortedTask = pool.run(ac.signal, async () => 'should-not-run');
      ac.abort(new Error('Aborted waiter'));

      await assert.rejects(() => abortedTask, /Aborted waiter/);
      await Promise.all([slowHold, slowHold2, slowHold3]);
    });
  });

  describe('Phased Atomic S3 Publishing Order (HlsPublisher)', () => {
    it('uploads segments/init before variant playlists before master.m3u8 before extras', async () => {
      const videoId = randomUUID();
      const hlsDir = join(tempRoot, 'order-check', videoId);
      await mkdir(join(hlsDir, '720p'), { recursive: true });
      await mkdir(join(hlsDir, '480p'), { recursive: true });

      await writeFile(join(hlsDir, '720p', 'init_0.mp4'), 'init720');
      await writeFile(join(hlsDir, '720p', 'seg_00000.m4s'), 'seg720_0');
      await writeFile(join(hlsDir, '720p', 'index.m3u8'), '#EXTM3U');
      await writeFile(join(hlsDir, '480p', 'init_1.mp4'), 'init480');
      await writeFile(join(hlsDir, '480p', 'seg_00000.m4s'), 'seg480_0');
      await writeFile(join(hlsDir, '480p', 'index.m3u8'), '#EXTM3U');
      await writeFile(join(hlsDir, 'master.m3u8'), '#EXTM3U');
      await writeFile(join(hlsDir, 'poster.jpg'), 'jpg');
      await writeFile(join(hlsDir, 'sprite.jpg'), 'sprite');
      await writeFile(join(hlsDir, 'sprite.vtt'), 'WEBVTT');

      const uploadOrder: string[] = [];
      let activeUploads = 0;
      let peakUploads = 0;

      const spyStorage: BlobStorage = {
        ensureBucketExists: async () => {},
        putObject: async (_bucket: string, key: string) => {
          activeUploads++;
          peakUploads = Math.max(peakUploads, activeUploads);
          await new Promise((r) => setTimeout(r, 10));
          uploadOrder.push(key);
          activeUploads--;
          return {};
        },
      } as unknown as BlobStorage;

      const publisher = new HlsPublisher(spyStorage, 'media', 2);
      const res = await publisher.publish({
        videoId,
        hlsDir,
        renditions: planAbrLadder(720),
        sourceWidth: 1280,
        sourceHeight: 720,
      });

      assert.ok(peakUploads <= 2, `Expected peak concurrency <= 2, got ${peakUploads}`);
      assert.strictEqual(res.uploadedKeys.length, 10);

      const segIndices = uploadOrder
        .map((k, i) => (k.endsWith('.m4s') || k.includes('init_') ? i : -1))
        .filter((i) => i !== -1);
      const variantIndices = uploadOrder
        .map((k, i) => (k.endsWith('/index.m3u8') ? i : -1))
        .filter((i) => i !== -1);
      const masterIdx = uploadOrder.indexOf(`${videoId}/master.m3u8`);
      const posterIdx = uploadOrder.indexOf(`${videoId}/poster.jpg`);

      assert.ok(Math.max(...segIndices) < Math.min(...variantIndices), 'All segments before variant playlists');
      assert.ok(Math.max(...variantIndices) < masterIdx, 'All variant playlists before master.m3u8');
      assert.ok(masterIdx < posterIdx, 'master.m3u8 uploaded before poster/sprite extras');
    });

    it('never publishes master.m3u8 if aborted mid-upload', async () => {
      const videoId = randomUUID();
      const hlsDir = join(tempRoot, 'abort-check', videoId);
      await mkdir(join(hlsDir, '480p'), { recursive: true });
      await writeFile(join(hlsDir, '480p', 'init.mp4'), 'init');
      await writeFile(join(hlsDir, '480p', 'seg_00000.m4s'), 'seg0');
      await writeFile(join(hlsDir, '480p', 'index.m3u8'), '#EXTM3U');
      await writeFile(join(hlsDir, 'master.m3u8'), '#EXTM3U');
      await writeFile(join(hlsDir, 'poster.jpg'), 'jpg');

      const ac = new AbortController();
      const uploaded: string[] = [];
      const spyStorage: BlobStorage = {
        ensureBucketExists: async () => {},
        putObject: async (_b: string, key: string) => {
          uploaded.push(key);
          ac.abort(new Error('Lease expired during upload'));
          return {};
        },
      } as unknown as BlobStorage;

      const publisher = new HlsPublisher(spyStorage, 'media', 1);
      await assert.rejects(
        () =>
          publisher.publish({
            videoId,
            hlsDir,
            renditions: planAbrLadder(480),
            sourceWidth: 854,
            sourceHeight: 480,
            signal: ac.signal,
          }),
        /Lease expired during upload/,
      );

      assert.ok(!uploaded.includes(`${videoId}/master.m3u8`));
    });
  });

  describe('Full End-to-End Integration: SeaweedFS -> FFmpeg -> Media S3 -> Outbox', () => {
    let app: Awaited<ReturnType<typeof NestFactory.createApplicationContext>>;
    let db: TranscoderDatabase;
    let consumer: VideoUploadedConsumer;
    let worker: TranscoderWorker;
    let scratchDir: string;

    before(async () => {
      scratchDir = join(tempRoot, 'e2e-scratch');
      const dbUrl =
        process.env['TRANSCODER_DB_URL'] ||
        'postgres://transcoder:10273@localhost:5439/transcoder_db';

      app = await NestFactory.createApplicationContext(
        TranscoderModule.register({
          connectionString: dbUrl,
          maxConnections: 5,
          blobStorage,
          transcoderConfig: {
            workerId: 'e2e-ffmpeg-worker',
            scratchDir,
            ffmpegBin,
            ffprobeBin,
            ffmpegPreset: 'ultrafast',
            segmentDurationSec: 2,
            progressThrottleMs: 0,
            uploadPoolConcurrency: 16,
          },
        }),
        { logger: false },
      );

      db = app.get<TranscoderDatabase>(TRANSCODER_DB);
      consumer = app.get(VideoUploadedConsumer);
      worker = app.get(TranscoderWorker);
    });

    after(async () => {
      await app?.close();
      await db?.destroy();
    });

    beforeEach(async () => {
      await db.deleteFrom('outbox').execute();
      await db.deleteFrom('processed_events').execute();
      await db.deleteFrom('jobs').execute();
    });

    it('downloads from raw bucket, encodes 720p+480p HLS, publishes to media bucket, cleans scratch, and queues video.transcoded', async () => {
      const videoId = randomUUID();
      const rawKey = `raw/${videoId}/e2e-source.mp4`;
      const localFixture = join(tempRoot, `${videoId}-source.mp4`);

      // Generate real 3s 720p + AAC MP4 clip
      await runFfmpeg(
        [
          '-hide_banner',
          '-y',
          '-f',
          'lavfi',
          '-i',
          'testsrc=size=1280x720:rate=24',
          '-f',
          'lavfi',
          '-i',
          'sine=frequency=440:sample_rate=44100',
          '-t',
          '3',
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-pix_fmt',
          'yuv420p',
          '-c:a',
          'aac',
          localFixture,
        ],
        { ffmpegBin },
      );

      // Upload raw source to SeaweedFS `raw` bucket
      await blobStorage.ensureBucketExists('raw');
      const rawBuf = await readFile(localFixture);
      await blobStorage.putObject('raw', rawKey, rawBuf, 'video/mp4');
      s3CleanupList.push({ bucket: 'raw', key: rawKey });

      // Enqueue via VideoUploadedConsumer
      await consumer.handleMessage(
        createEventEnvelope({
          type: EventTopics.VIDEO_UPLOADED,
          producer: 'upload-svc',
          data: {
            videoId,
            ownerId: randomUUID(),
            rawS3Key: rawKey,
            sizeBytes: rawBuf.length,
            contentType: 'video/mp4',
          },
        }),
      );

      // Execute single worker cycle with default FfmpegJobProcessor
      const didRun = await worker.runOnce();
      assert.strictEqual(didRun, true);

      // Track media keys for cleanup
      s3CleanupList.push(
        { bucket: 'media', key: `${videoId}/master.m3u8` },
        { bucket: 'media', key: `${videoId}/720p/index.m3u8` },
        { bucket: 'media', key: `${videoId}/720p/init_0.mp4` },
        { bucket: 'media', key: `${videoId}/720p/seg_00000.m4s` },
        { bucket: 'media', key: `${videoId}/720p/seg_00001.m4s` },
        { bucket: 'media', key: `${videoId}/480p/index.m3u8` },
        { bucket: 'media', key: `${videoId}/480p/init_1.mp4` },
        { bucket: 'media', key: `${videoId}/480p/seg_00000.m4s` },
        { bucket: 'media', key: `${videoId}/480p/seg_00001.m4s` },
        { bucket: 'media', key: `${videoId}/poster.jpg` },
        { bucket: 'media', key: `${videoId}/sprite.jpg` },
        { bucket: 'media', key: `${videoId}/sprite.vtt` },
      );

      // 1. Scratch deleted, raw source preserved
      assert.strictEqual(existsSync(join(scratchDir, videoId)), false, 'Scratch dir must be cleaned');
      const rawHead = await blobStorage.headObject('raw', rawKey);
      assert.ok(rawHead, 'Raw source must NOT be deleted immediately');

      // 2. Verify master.m3u8 + variant playlists + poster/sprites exist in SeaweedFS `media`
      const masterText = (await blobStorage.getObjectAsBuffer('media', `${videoId}/master.m3u8`)).toString('utf8');
      assert.match(masterText, /720p\/index\.m3u8/);
      assert.match(masterText, /480p\/index\.m3u8/);
      assert.ok(await blobStorage.headObject('media', `${videoId}/poster.jpg`));
      assert.ok(await blobStorage.headObject('media', `${videoId}/sprite.jpg`));
      assert.ok(await blobStorage.headObject('media', `${videoId}/sprite.vtt`));

      // 3. Verify Postgres job succeeded & outbox video.transcoded emitted
      const jobRow = await db
        .selectFrom('jobs')
        .selectAll()
        .where('video_id', '=', videoId)
        .executeTakeFirstOrThrow();
      assert.strictEqual(jobRow.status, 'succeeded');
      assert.strictEqual(jobRow.progress_pct, 100);
      assert.ok(jobRow.finished_at);

      const outboxRow = await db
        .selectFrom('outbox')
        .selectAll()
        .where('key', '=', videoId)
        .executeTakeFirstOrThrow();
      assert.strictEqual(outboxRow.topic, EventTopics.VIDEO_TRANSCODED);

      const envelope = outboxRow.payload as EventEnvelope<unknown>;
      const parsedData = VideoTranscodedEventDataSchema.parse(envelope.data);
      assert.strictEqual(parsedData.videoId, videoId);
      assert.strictEqual(parsedData.masterPlaylistKey, `${videoId}/master.m3u8`);
      assert.strictEqual(parsedData.posterKey, `${videoId}/poster.jpg`);
      assert.strictEqual(parsedData.spriteKey, `${videoId}/sprite.vtt`);
      assert.strictEqual(parsedData.renditions.length, 2);
      assert.strictEqual(parsedData.renditions[0]!.height, 720);
      assert.strictEqual(parsedData.renditions[1]!.height, 480);
    });
  });
});
