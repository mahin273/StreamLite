import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BlobStorage } from '@streamlite/blob';
import type { RenditionMetadata } from '@streamlite/events';
import { logger } from '@streamlite/logger';
import type { AbrRendition } from './ladder.js';
import { UploadSemaphore } from './upload-pool.js';

export interface HlsPublishParams {
  videoId: string;
  hlsDir: string;
  renditions: AbrRendition[];
  sourceWidth: number;
  sourceHeight: number;
  signal?: AbortSignal | undefined;
}

export interface HlsPublishResult {
  bucket: string;
  masterPlaylistKey: string;
  posterKey: string;
  spriteKey: string;
  renditions: RenditionMetadata[];
  uploadedKeys: string[];
}

function getContentType(fileName: string): string {
  if (fileName.endsWith('.m4s')) return 'video/iso.segment';
  if (fileName.endsWith('.mp4')) return 'video/mp4';
  if (fileName.endsWith('.m3u8')) return 'application/vnd.apple.mpegurl';
  if (fileName.endsWith('.jpg') || fileName.endsWith('.jpeg')) return 'image/jpeg';
  if (fileName.endsWith('.vtt')) return 'text/vtt';
  return 'application/octet-stream';
}

export class HlsPublisher {
  constructor(
    private readonly blobStorage: BlobStorage,
    private readonly mediaBucket = 'media',
    private readonly maxConcurrency = 16,
  ) {}

  /**
   * Publishes HLS outputs into SeaweedFS `media` bucket under `{videoId}/...`
   * in strict atomic order:
   *   1. .m4s segments and fMP4 init*.mp4 files in parallel (<= 16 concurrent)
   *   2. Rendition playlists (%v/index.m3u8)
   *   3. master.m3u8 (atomic publish marker)
   *   4. poster.jpg, sprite.jpg, sprite.vtt
   */
  async publish(params: HlsPublishParams): Promise<HlsPublishResult> {
    const safeVideoId = params.videoId.replace(/[^a-zA-Z0-9-]/g, '');
    await this.blobStorage.ensureBucketExists(this.mediaBucket);

    const pool = new UploadSemaphore(this.maxConcurrency);
    const uploadedKeys: string[] = [];

    const uploadFile = async (localPath: string, objectKey: string): Promise<void> => {
      await pool.run(params.signal, async () => {
        const buffer = await readFile(localPath);
        await this.blobStorage.putObject(
          this.mediaBucket,
          objectKey,
          buffer,
          getContentType(localPath),
        );
        uploadedKeys.push(objectKey);
      });
    };

    // Collect rendition segment files + variant playlists
    const segmentTasks: Array<{ localPath: string; key: string }> = [];
    const playlistTasks: Array<{ localPath: string; key: string }> = [];

    for (const r of params.renditions) {
      const renditionDir = join(params.hlsDir, r.name);
      if (!existsSync(renditionDir)) continue;

      const entries = await readdir(renditionDir);
      entries.sort();

      for (const file of entries) {
        const localPath = join(renditionDir, file);
        const key = `${safeVideoId}/${r.name}/${file}`;
        if (file.endsWith('.m4s') || /^init(_\d+)?\.mp4$/.test(file)) {
          segmentTasks.push({ localPath, key });
        } else if (file === 'index.m3u8') {
          playlistTasks.push({ localPath, key });
        }
      }
    }

    // Phase 1: Upload all .m4s segments & init headers concurrently
    await Promise.all(segmentTasks.map((t) => uploadFile(t.localPath, t.key)));

    // Phase 2: Upload rendition index.m3u8 playlists
    await Promise.all(playlistTasks.map((t) => uploadFile(t.localPath, t.key)));

    // Phase 3: Upload master.m3u8 LAST as atomic publish marker
    const masterLocal = join(params.hlsDir, 'master.m3u8');
    const masterPlaylistKey = `${safeVideoId}/master.m3u8`;
    if (!existsSync(masterLocal)) {
      throw new Error(`Expected master playlist missing at ${masterLocal}`);
    }
    await uploadFile(masterLocal, masterPlaylistKey);

    // Phase 4: Upload poster frame + seek sprite & WebVTT
    const extras: Array<{ file: string; required: boolean }> = [
      { file: 'poster.jpg', required: true },
      { file: 'sprite.jpg', required: false },
      { file: 'sprite.vtt', required: false },
    ];
    await Promise.all(
      extras.map(async (item) => {
        const localPath = join(params.hlsDir, item.file);
        if (existsSync(localPath)) {
          await uploadFile(localPath, `${safeVideoId}/${item.file}`);
        } else if (item.required) {
          throw new Error(`Expected asset missing at ${localPath}`);
        }
      }),
    );

    const renditionMetadata: RenditionMetadata[] = params.renditions.map((r) => {
      const scaledWidth =
        Math.max(2, Math.round((params.sourceWidth * r.height) / params.sourceHeight / 2) * 2);
      return {
        height: r.height,
        width: scaledWidth,
        bitrate: r.bitrate,
        playlistKey: `${safeVideoId}/${r.name}/index.m3u8`,
      };
    });

    logger.info(
      { videoId: safeVideoId, fileCount: uploadedKeys.length, masterPlaylistKey },
      'Published HLS segments, playlists, and visual assets to S3',
    );

    return {
      bucket: this.mediaBucket,
      masterPlaylistKey,
      posterKey: `${safeVideoId}/poster.jpg`,
      spriteKey: `${safeVideoId}/sprite.vtt`,
      renditions: renditionMetadata,
      uploadedKeys,
    };
  }
}
