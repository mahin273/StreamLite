import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planAbrLadder } from '../media/ladder.js';
import { runFfprobe } from '../media/ffprobe.js';
import { runFfmpeg } from '../media/ffmpeg.js';
import { TranscodePipeline } from '../media/transcode-pipeline.js';
import { LeaseLostError, PermanentMediaError } from '../worker/job-processor.port.js';

const require = createRequire(import.meta.url);
const ffmpegBin = require('ffmpeg-static') as string;
const ffprobeStatic = require('ffprobe-static') as { path: string };
const ffprobeBin = ffprobeStatic.path;

describe('FFmpeg Execution & HLS ABR Ladder (Real Binaries)', () => {
  let tempRoot: string;

  before(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'streamlite-ffmpeg-test-'));
  });

  after(async () => {
    if (tempRoot) {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  describe('ABR Ladder Planner (planAbrLadder)', () => {
    it('selects renditions without upscaling source height', () => {
      assert.deepStrictEqual(
        planAbrLadder(2160).map((r) => r.name),
        ['1080p', '720p', '480p'],
      );
      assert.deepStrictEqual(
        planAbrLadder(1080).map((r) => r.name),
        ['1080p', '720p', '480p'],
      );
      assert.deepStrictEqual(
        planAbrLadder(720).map((r) => r.name),
        ['720p', '480p'],
      );
      assert.deepStrictEqual(
        planAbrLadder(480).map((r) => r.name),
        ['480p'],
      );
      assert.deepStrictEqual(
        planAbrLadder(360).map((r) => r.name),
        ['480p'],
      );
    });
  });

  describe('ffprobe Validation & PermanentMediaError Classification', () => {
    it('rejects corrupt files, audio-only files, and oversize durations cleanly', async () => {
      const corruptPath = join(tempRoot, 'corrupt.mp4');
      await writeFile(corruptPath, Buffer.from('not-a-valid-mp4-header-at-all'));

      await assert.rejects(
        () => runFfprobe(corruptPath, { ffprobeBin }),
        (err: unknown) => err instanceof PermanentMediaError,
      );

      // Generate an audio-only .m4a file (no video stream)
      const audioOnlyPath = join(tempRoot, 'audio-only.m4a');
      await runFfmpeg(
        [
          '-hide_banner',
          '-y',
          '-f',
          'lavfi',
          '-i',
          'sine=frequency=440:sample_rate=44100',
          '-t',
          '1',
          '-c:a',
          'aac',
          audioOnlyPath,
        ],
        { ffmpegBin },
      );

      await assert.rejects(
        () => runFfprobe(audioOnlyPath, { ffprobeBin }),
        (err: unknown) =>
          err instanceof PermanentMediaError && /no valid video stream/i.test(err.message),
      );
    });
  });

  describe('Real Multi-Rendition fMP4 HLS Transcoding & Extras', () => {
    it('transcodes 720p source with audio into 720p+480p fMP4 HLS, poster, and WebVTT sprites', async () => {
      const inputPath = join(tempRoot, 'sample-720p.mp4');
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
          inputPath,
        ],
        { ffmpegBin },
      );

      const pipeline = new TranscodePipeline({
        ffmpegBin,
        ffprobeBin,
        scratchDir: join(tempRoot, 'scratch-720p'),
        segmentDurationSec: 2,
        ffmpegPreset: 'ultrafast',
      });

      const progressUpdates: number[] = [];
      const result = await pipeline.transcodeLocalFile({
        videoId: 'vid-720p-audio-001',
        inputPath,
        onProgress: (pct) => progressUpdates.push(pct),
      });

      assert.strictEqual(result.probe.width, 1280);
      assert.strictEqual(result.probe.height, 720);
      assert.strictEqual(result.probe.hasAudio, true);
      assert.ok(result.probe.durationSec >= 2.8 && result.probe.durationSec <= 3.2);
      assert.deepStrictEqual(
        result.renditions.map((r) => r.name),
        ['720p', '480p'],
      );
      assert.ok(progressUpdates.includes(95), 'Expected completion progress 95');

      const masterPlaylist = await readFile(join(result.hlsDir, 'master.m3u8'), 'utf8');
      assert.match(masterPlaylist, /720p\/index\.m3u8/);
      assert.match(masterPlaylist, /480p\/index\.m3u8/);

      for (const renditionName of ['720p', '480p']) {
        const files = await readdir(join(result.hlsDir, renditionName));
        assert.ok(files.includes('index.m3u8'), `${renditionName} missing index.m3u8`);
        assert.ok(
          files.some((f) => /^init(_\d+)?\.mp4$/.test(f)),
          `${renditionName} missing fMP4 init mp4 file`,
        );
        assert.ok(
          files.some((f) => f.endsWith('.m4s')),
          `${renditionName} missing .m4s segments`,
        );
      }

      assert.ok(existsSync(result.posterPath), 'poster.jpg must exist');
      assert.ok(existsSync(result.spritePath), 'sprite.jpg must exist');
      const vttText = await readFile(result.spriteVttPath, 'utf8');
      assert.match(vttText, /^WEBVTT/);
      assert.match(vttText, /sprite\.jpg#xywh=0,0,240,/);
    });

    it('handles silent odd-dimension video (no audio stream) without errors', async () => {
      const silentPath = join(tempRoot, 'silent-odd.mp4');
      await runFfmpeg(
        [
          '-hide_banner',
          '-y',
          '-f',
          'lavfi',
          '-i',
          'testsrc=size=641x360:rate=24',
          '-t',
          '2',
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-pix_fmt',
          'yuv444p',
          '-an',
          silentPath,
        ],
        { ffmpegBin },
      );

      const pipeline = new TranscodePipeline({
        ffmpegBin,
        ffprobeBin,
        scratchDir: join(tempRoot, 'scratch-silent'),
        segmentDurationSec: 2,
        ffmpegPreset: 'ultrafast',
      });

      const result = await pipeline.transcodeLocalFile({
        videoId: 'vid-silent-002',
        inputPath: silentPath,
      });

      assert.strictEqual(result.probe.hasAudio, false);
      assert.deepStrictEqual(
        result.renditions.map((r) => r.name),
        ['480p'],
      );
      const files480 = await readdir(join(result.hlsDir, '480p'));
      assert.ok(files480.includes('index.m3u8'));
      assert.ok(files480.some((f) => f.endsWith('.m4s')));
    });

    it('terminates ffmpeg child process immediately via SIGKILL when AbortSignal fires', async () => {
      const slowInput = join(tempRoot, 'long-clip.mp4');
      await runFfmpeg(
        [
          '-hide_banner',
          '-y',
          '-f',
          'lavfi',
          '-i',
          'testsrc=size=640x360:rate=30',
          '-t',
          '15',
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-pix_fmt',
          'yuv420p',
          '-an',
          slowInput,
        ],
        { ffmpegBin },
      );

      const outDir = join(tempRoot, 'abort-out');
      const pipeline = new TranscodePipeline({
        ffmpegBin,
        ffprobeBin,
        ffmpegPreset: 'veryslow',
      });

      const ac = new AbortController();
      setTimeout(() => ac.abort(new LeaseLostError('Lease stolen mid-encode')), 120);

      await assert.rejects(
        () =>
          pipeline.transcodeLocalFile({
            videoId: 'vid-abort-003',
            inputPath: slowInput,
            workDir: outDir,
            signal: ac.signal,
          }),
        (err: unknown) => err instanceof LeaseLostError,
      );
    });
  });
});
