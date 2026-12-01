import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { createEventEnvelope, EventTopics } from '@streamlite/events';
import { loadTranscoderConfig } from '../config.js';
import {
  createTranscoderDatabase,
  type TranscoderDatabase,
} from '../store/database.js';
import { JobRepository } from '../store/job.repository.js';
import { VideoUploadedConsumer } from '../events/video-uploaded.consumer.js';
import {
  LeaseLostError,
  PermanentMediaError,
  type JobProcessor,
} from '../worker/job-processor.port.js';
import { TranscoderWorker } from '../worker/transcoder-worker.js';

describe('Transcoder Job Queue & Lease Management (Integration)', () => {
  let db: TranscoderDatabase;
  let pool: ReturnType<typeof createTranscoderDatabase>['pool'];
  let repo: JobRepository;
  let consumer: VideoUploadedConsumer;

  before(async () => {
    const dbUrl =
      process.env['TRANSCODER_DB_URL'] ||
      'postgres://transcoder:10273@localhost:5439/transcoder_db';
    const conn = createTranscoderDatabase({ connectionString: dbUrl, maxConnections: 10 });
    db = conn.db;
    pool = conn.pool;
    repo = new JobRepository(db);
    consumer = new VideoUploadedConsumer(pool, loadTranscoderConfig({ dbUrl, maxAttempts: 3 }));
  });

  after(async () => {
    await db?.destroy();
  });

  beforeEach(async () => {
    await db.deleteFrom('outbox').execute();
    await db.deleteFrom('processed_events').execute();
    await db.deleteFrom('jobs').execute();
  });

  describe('Kafka Consumer Decoupling & Idempotency', () => {
    it('queues job from video.uploaded and deduplicates repeated or colliding deliveries', async () => {
      const videoId = randomUUID();
      const evt = createEventEnvelope({
        type: EventTopics.VIDEO_UPLOADED,
        producer: 'upload-svc',
        data: {
          videoId,
          ownerId: randomUUID(),
          rawS3Key: `raw/${videoId}/movie.mp4`,
          sizeBytes: 10_000_000,
          contentType: 'video/mp4',
        },
      });

      const first = await consumer.handleMessage(evt);
      assert.strictEqual(first.processed, true);

      // Duplicate exact event ID -> skipped by IdempotentConsumer
      const dupSameId = await consumer.handleMessage(evt);
      assert.strictEqual(dupSameId.processed, false);

      // Distinct event ID for same videoId -> safely ignored via ON CONFLICT (video_id) DO NOTHING
      const dupDifferentId = await consumer.handleMessage({ ...evt, id: randomUUID() });
      assert.strictEqual(dupDifferentId.processed, true);

      const allJobs = await db.selectFrom('jobs').selectAll().where('video_id', '=', videoId).execute();
      assert.strictEqual(allJobs.length, 1);
      assert.strictEqual(allJobs[0]!.status, 'queued');
      assert.strictEqual(allJobs[0]!.attempts, 0);
    });
  });

  describe('FOR UPDATE SKIP LOCKED Concurrency', () => {
    it('distributes jobs cleanly across concurrent workers with zero double-processing', async () => {
      const videoIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
      for (const vid of videoIds) {
        await repo.enqueueJob({ videoId: vid, sourceKey: `raw/${vid}/clip.mp4` });
      }

      const processedByA: string[] = [];
      const processedByB: string[] = [];

      const makeSlowProcessor = (bag: string[]): JobProcessor => ({
        async process(job, ctx) {
          bag.push(job.video_id);
          ctx.reportProgress(50);
          await new Promise((r) => setTimeout(r, 40));
          ctx.reportProgress(100);
          return {};
        },
      });

      const workerA = new TranscoderWorker(
        repo,
        makeSlowProcessor(processedByA),
        loadTranscoderConfig({ workerId: 'worker-A', progressThrottleMs: 0 }),
      );
      const workerB = new TranscoderWorker(
        repo,
        makeSlowProcessor(processedByB),
        loadTranscoderConfig({ workerId: 'worker-B', progressThrottleMs: 0 }),
      );

      // Run 2 cycles in parallel across both workers
      await Promise.all([workerA.runOnce(), workerB.runOnce()]);
      await Promise.all([workerA.runOnce(), workerB.runOnce()]);

      assert.strictEqual(processedByA.length + processedByB.length, 4);
      const overlap = processedByA.filter((id) => processedByB.includes(id));
      assert.strictEqual(overlap.length, 0, 'SKIP LOCKED must prevent overlapping claims');

      const rows = await db.selectFrom('jobs').select(['status', 'progress_pct']).execute();
      assert.ok(rows.every((r) => r.status === 'succeeded' && r.progress_pct === 100));
    });
  });

  describe('Lease Heartbeats, Fencing & Crash Recovery', () => {
    it('aborts active processing and fences completion when lease is stolen', async () => {
      const videoId = randomUUID();
      const job = await repo.enqueueJob({ videoId, sourceKey: `raw/${videoId}/clip.mp4` });
      assert.ok(job);

      let observedAbortReason: unknown;
      const processor: JobProcessor = {
        async process(claimed, ctx) {
          // Simulate external worker stealing lease in Postgres mid-encode
          await db
            .updateTable('jobs')
            .set({ locked_by: 'worker-INTRUDER' })
            .where('id', '=', claimed.id)
            .execute();

          await new Promise<void>((resolve) => {
            if (ctx.signal.aborted) return resolve();
            ctx.signal.addEventListener('abort', () => {
              observedAbortReason = ctx.signal.reason;
              resolve();
            });
          });
          throw (ctx.signal.reason as Error) ?? new Error('Aborted');
        },
      };

      const worker = new TranscoderWorker(
        repo,
        processor,
        loadTranscoderConfig({
          workerId: 'worker-STALE',
          leaseDurationSec: 5,
          heartbeatIntervalMs: 30,
        }),
      );

      const didRun = await worker.runOnce();
      assert.strictEqual(didRun, true);
      assert.ok(observedAbortReason instanceof LeaseLostError);

      // DB row must still be owned by worker-INTRUDER and NOT overwritten by worker-STALE
      const afterRow = await repo.findById(job.id);
      assert.strictEqual(afterRow?.status, 'running');
      assert.strictEqual(afterRow?.locked_by, 'worker-INTRUDER');
    });

    it('reclaims crashed worker jobs automatically after lease timeout expires', async () => {
      const videoId = randomUUID();
      await repo.enqueueJob({ videoId, sourceKey: `raw/${videoId}/clip.mp4` });

      // Simulate worker-CRASHED claiming the job, then dying leaving an expired lease
      const crashedClaim = await repo.claimNextJob('worker-CRASHED', 60);
      assert.ok(crashedClaim);
      assert.strictEqual(crashedClaim.attempts, 1);

      await sql`
        UPDATE jobs
        SET lease_expires_at = NOW() - INTERVAL '5 seconds'
        WHERE id = ${crashedClaim.id}
      `.execute(db);

      const rescued: string[] = [];
      const rescueWorker = new TranscoderWorker(
        repo,
        {
          async process(j) {
            rescued.push(j.id);
            return {};
          },
        },
        loadTranscoderConfig({ workerId: 'worker-RESCUE' }),
      );

      const didRescue = await rescueWorker.runOnce();
      assert.strictEqual(didRescue, true);
      assert.deepStrictEqual(rescued, [crashedClaim.id]);

      const finalRow = await repo.findById(crashedClaim.id);
      assert.strictEqual(finalRow?.status, 'succeeded');
      assert.strictEqual(finalRow?.attempts, 2);
      assert.strictEqual(finalRow?.locked_by, null);
    });
  });

  describe('Retries, Exponential Backoff, Permanent Failures & Graceful Shutdown', () => {
    it('retries transient failures with backoff, emits video.transcode_failed on max attempts or permanent error', async () => {
      const vidTransient = randomUUID();
      await repo.enqueueJob({ videoId: vidTransient, sourceKey: `raw/${vidTransient}/a.mp4`, maxAttempts: 2 });

      const transientWorker = new TranscoderWorker(
        repo,
        {
          async process() {
            throw new Error('Temporary S3 timeout');
          },
        },
        loadTranscoderConfig({
          workerId: 'worker-ERR',
          baseBackoffSec: 120,
          maxBackoffSec: 1800,
        }),
      );

      // Attempt 1 fails transiently -> status='queued', next_run_at in future
      await transientWorker.runOnce();
      const afterAttempt1 = await repo.findByVideoId(vidTransient);
      assert.strictEqual(afterAttempt1?.status, 'queued');
      assert.strictEqual(afterAttempt1?.attempts, 1);
      assert.match(afterAttempt1?.error ?? '', /Temporary S3 timeout/);

      // Cannot be claimed immediately while in backoff window
      const immediateClaim = await repo.claimNextJob('worker-OTHER', 60);
      assert.strictEqual(immediateClaim, undefined);

      // Advance next_run_at to NOW() for attempt 2 -> reaches max_attempts (2) -> dead + outbox
      await sql`UPDATE jobs SET next_run_at = NOW() WHERE id = ${afterAttempt1!.id}`.execute(db);
      await transientWorker.runOnce();

      const afterAttempt2 = await repo.findByVideoId(vidTransient);
      assert.strictEqual(afterAttempt2?.status, 'dead');
      assert.strictEqual(afterAttempt2?.attempts, 2);
      assert.ok(afterAttempt2?.finished_at);

      // PermanentMediaError marks dead immediately on attempt 1 + outbox event
      const vidPerm = randomUUID();
      await repo.enqueueJob({ videoId: vidPerm, sourceKey: `raw/${vidPerm}/corrupt.mp4`, maxAttempts: 3 });

      const permWorker = new TranscoderWorker(
        repo,
        {
          async process() {
            throw new PermanentMediaError('No valid video stream found');
          },
        },
        loadTranscoderConfig({ workerId: 'worker-PERM' }),
      );
      await permWorker.runOnce();

      const permRow = await repo.findByVideoId(vidPerm);
      assert.strictEqual(permRow?.status, 'dead');
      assert.strictEqual(permRow?.attempts, 1);

      const outboxEvents = await db.selectFrom('outbox').selectAll().execute();
      assert.strictEqual(outboxEvents.length, 2);
      assert.ok(outboxEvents.every((e) => e.topic === EventTopics.VIDEO_TRANSCODE_FAILED));
    });

    it('releases lease cleanly during graceful shutdown', async () => {
      const videoId = randomUUID();
      await repo.enqueueJob({ videoId, sourceKey: `raw/${videoId}/shutdown.mp4` });

      let startedResolve!: () => void;
      const jobStarted = new Promise<void>((resolve) => {
        startedResolve = resolve;
      });

      const worker = new TranscoderWorker(
        repo,
        {
          async process(_job, ctx) {
            startedResolve();
            await new Promise<void>((_, reject) => {
              ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason));
            });
            return {};
          },
        },
        loadTranscoderConfig({
          workerId: 'worker-SHUTDOWN',
          pollIntervalMs: 50,
          heartbeatIntervalMs: 1000,
        }),
      );

      worker.start();
      await jobStarted;
      await worker.stop();

      const jobAfterStop = await repo.findByVideoId(videoId);
      assert.strictEqual(jobAfterStop?.status, 'queued');
      assert.strictEqual(jobAfterStop?.attempts, 0, 'Clean shutdown release should restore attempt count');
      assert.strictEqual(jobAfterStop?.locked_by, null);
    });
  });
});
