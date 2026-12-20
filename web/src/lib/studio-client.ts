import { parseApiError } from './api-error.js';
import type { AuthClient, FetchLike } from './auth-client.js';
import type {
  CatalogSeasonGroup,
  CatalogTitleItem,
  CatalogVideoItem,
} from './playback-client.js';

export const ALLOWED_VIDEO_MIME_TYPES = [
  'video/mp4',
  'video/quicktime',
  'video/x-matroska',
  'video/webm',
] as const;

export type AllowedVideoMimeType = (typeof ALLOWED_VIDEO_MIME_TYPES)[number];

export const MAX_PRESIGN_BATCH = 100;

export interface CreateTitleInput {
  type: 'movie' | 'series';
  name: string;
  synopsis?: string | undefined;
  year: number;
  rating?: number | undefined;
  genres?: string[] | undefined;
  cast?: string[] | undefined;
}

export interface UpdateTitleInput {
  name?: string | undefined;
  synopsis?: string | undefined;
  year?: number | undefined;
  rating?: number | undefined;
  genres?: string[] | undefined;
  cast?: string[] | undefined;
}

export interface PresignedUploadResponse {
  uploadUrl: string;
  objectKey: string;
  expiresIn: number;
}

export interface PresignedPartUrl {
  n: number;
  url: string;
}

export interface CreateUploadResponse {
  uploadId: string;
  videoId: string;
  objectKey: string;
  partSize: number;
  totalParts: number;
  parts: PresignedPartUrl[];
  expiresAt: string;
}

export interface UploadStatusResponse {
  uploadId: string;
  videoId: string;
  status: string;
  partSize: number;
  sizeBytes: number;
  expiresAt: string;
  uploadedParts: Array<{ partNumber: number; etag: string; sizeBytes: number }>;
}

export interface CompleteUploadResponse {
  uploadId: string;
  videoId: string;
  status: 'completed';
  objectKey: string;
  completedAt: string;
}

export interface MultipartUploadProgress {
  uploadId: string;
  completedParts: number;
  totalParts: number;
  uploadedBytes: number;
  totalBytes: number;
}

export interface BinaryFileLike {
  name: string;
  size: number;
  type: string;
  slice: (start?: number, end?: number) => Blob;
}

export function isAllowedVideoMimeType(mime: string): mime is AllowedVideoMimeType {
  return (ALLOWED_VIDEO_MIME_TYPES as readonly string[]).includes(mime);
}

export function validateVideoFile(file: Pick<BinaryFileLike, 'name' | 'size' | 'type'>): AllowedVideoMimeType {
  if (!file.name.trim()) {
    throw new Error('Selected video file has an empty filename');
  }
  if (!Number.isFinite(file.size) || file.size <= 0) {
    throw new Error('Selected video file must be larger than 0 bytes');
  }
  if (!isAllowedVideoMimeType(file.type)) {
    throw new Error(
      `Unsupported video type "${file.type || 'unknown'}". Allowed: ${ALLOWED_VIDEO_MIME_TYPES.join(', ')}`,
    );
  }
  return file.type;
}

export function computePartByteRange(
  totalSize: number,
  partSize: number,
  partNumber: number,
): { start: number; end: number } {
  if (partNumber < 1) {
    throw new Error(`Invalid part number ${partNumber}`);
  }
  const start = (partNumber - 1) * partSize;
  const end = Math.min(start + partSize, totalSize);
  return { start, end };
}

export function cleanEtagHeader(rawEtag: string | null): string {
  if (!rawEtag || !rawEtag.trim()) {
    throw new Error(
      'Object storage response missing ETag header (ensure S3 CORS exposes ETag)',
    );
  }
  return rawEtag.trim().replace(/^"+|"+$/g, '');
}

export function collectPartWindowsToPresign(
  totalParts: number,
  alreadyPresigned: ReadonlySet<number>,
  completedParts: ReadonlySet<number>,
  batchSize = MAX_PRESIGN_BATCH,
): number[] {
  const needed: number[] = [];
  for (let n = 1; n <= totalParts; n += 1) {
    if (!alreadyPresigned.has(n) && !completedParts.has(n)) {
      needed.push(n);
      if (needed.length >= batchSize) {
        break;
      }
    }
  }
  return needed;
}

export class StudioClient {
  private readonly baseUrl: string;
  private readonly s3Fetch: FetchLike;

  constructor(
    private readonly auth: AuthClient,
    baseUrl = '/api/v1',
    s3Fetch?: FetchLike | undefined,
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.s3Fetch = s3Fetch ?? ((...args) => fetch(...args));
  }

  private async apiJson<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await this.auth.authenticatedFetch(`${this.baseUrl}${path}`, init);
    if (!res.ok) {
      throw await parseApiError(res);
    }
    return (await res.json()) as T;
  }

  async getTitleById(titleId: string): Promise<CatalogTitleItem> {
    return this.apiJson<CatalogTitleItem>(`/titles/${encodeURIComponent(titleId)}`, {
      method: 'GET',
    });
  }

  async createTitle(input: CreateTitleInput): Promise<CatalogTitleItem> {
    return this.apiJson<CatalogTitleItem>('/titles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
  }

  async updateTitle(titleId: string, input: UpdateTitleInput): Promise<CatalogTitleItem> {
    return this.apiJson<CatalogTitleItem>(`/titles/${encodeURIComponent(titleId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
  }

  async createSeason(titleId: string, number: number): Promise<CatalogSeasonGroup> {
    return this.apiJson<CatalogSeasonGroup>(`/titles/${encodeURIComponent(titleId)}/seasons`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ number }),
    });
  }

  async createEpisode(
    titleId: string,
    input: { seasonId: string; episodeNumber: number; name: string },
  ): Promise<CatalogVideoItem> {
    return this.apiJson<CatalogVideoItem>(`/titles/${encodeURIComponent(titleId)}/episodes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
  }

  async publishTitle(titleId: string): Promise<CatalogTitleItem> {
    return this.apiJson<CatalogTitleItem>(`/titles/${encodeURIComponent(titleId)}/publish`, {
      method: 'POST',
    });
  }

  async archiveTitle(titleId: string): Promise<CatalogTitleItem> {
    return this.apiJson<CatalogTitleItem>(`/titles/${encodeURIComponent(titleId)}/archive`, {
      method: 'POST',
    });
  }

  async requestImageUpload(
    titleId: string,
    kind: 'poster' | 'backdrop',
    contentType: 'image/jpeg' | 'image/png' | 'image/webp',
  ): Promise<PresignedUploadResponse> {
    return this.apiJson<PresignedUploadResponse>(`/titles/${encodeURIComponent(titleId)}/images`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, contentType }),
    });
  }

  async requestSubtitleUpload(
    videoId: string,
    lang: string,
    label: string,
  ): Promise<PresignedUploadResponse> {
    return this.apiJson<PresignedUploadResponse>(`/videos/${encodeURIComponent(videoId)}/subtitles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lang, label }),
    });
  }

  /**
   * Uploads binary data straight to a presigned S3 URL without API Bearer headers.
   */
  async putPresignedObject(
    presignedUrl: string,
    body: Blob,
    contentType?: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const res = await this.s3Fetch(presignedUrl, {
      method: 'PUT',
      ...(contentType ? { headers: { 'Content-Type': contentType } } : {}),
      body,
      ...(signal ? { signal } : {}),
    });
    if (!res.ok) {
      throw new Error(`Direct S3 upload failed with HTTP ${res.status}`);
    }
    return cleanEtagHeader(res.headers.get('etag'));
  }

  async getUploadStatus(uploadId: string): Promise<UploadStatusResponse> {
    return this.apiJson<UploadStatusResponse>(`/uploads/${encodeURIComponent(uploadId)}`, {
      method: 'GET',
    });
  }

  async abortUpload(uploadId: string): Promise<{ uploadId: string; status: string }> {
    return this.apiJson<{ uploadId: string; status: string }>(
      `/uploads/${encodeURIComponent(uploadId)}`,
      { method: 'DELETE' },
    );
  }

  /**
   * Direct-to-S3 multipart upload with windowed part presigning (<=100 parts/request),
   * bounded concurrency, progress reporting, and explicit abort cleanup.
   */
  async uploadVideoMultipart(options: {
    videoId: string;
    file: BinaryFileLike;
    concurrency?: number | undefined;
    onProgress?: ((progress: MultipartUploadProgress) => void) | undefined;
    signal?: AbortSignal | undefined;
  }): Promise<CompleteUploadResponse> {
    const { videoId, file, signal, onProgress } = options;
    const concurrency = Math.max(1, Math.min(options.concurrency ?? 3, 6));
    const contentType = validateVideoFile(file);

    const session = await this.apiJson<CreateUploadResponse>('/uploads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        videoId,
        fileName: file.name,
        sizeBytes: file.size,
        contentType,
      }),
      ...(signal ? { signal } : {}),
    });

    const presignedUrls = new Map<number, string>();
    for (const part of session.parts) {
      presignedUrls.set(part.n, part.url);
    }

    const completedParts = new Map<number, string>();
    const totalParts = session.totalParts;
    let uploadedBytes = 0;

    onProgress?.({
      uploadId: session.uploadId,
      completedParts: 0,
      totalParts,
      uploadedBytes: 0,
      totalBytes: file.size,
    });

    try {
      let nextPartToSchedule = 1;
      let inFlightPresign: Promise<void> | null = null;

      const ensureUrlForPart = async (partNumber: number): Promise<string> => {
        while (!presignedUrls.has(partNumber)) {
          if (!inFlightPresign) {
            inFlightPresign = (async () => {
              try {
                const alreadyPresigned = new Set(presignedUrls.keys());
                const doneSet = new Set(completedParts.keys());
                const batch = collectPartWindowsToPresign(totalParts, alreadyPresigned, doneSet);
                if (!batch.includes(partNumber)) {
                  batch.unshift(partNumber);
                }
                const presigned = await this.apiJson<{ parts: PresignedPartUrl[] }>(
                  `/uploads/${encodeURIComponent(session.uploadId)}/parts`,
                  {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ partNumbers: batch.slice(0, MAX_PRESIGN_BATCH) }),
                    ...(signal ? { signal } : {}),
                  },
                );
                for (const p of presigned.parts) {
                  presignedUrls.set(p.n, p.url);
                }
              } finally {
                inFlightPresign = null;
              }
            })();
          }
          await inFlightPresign;
          if (!presignedUrls.has(partNumber)) {
            throw new Error(`Missing presigned URL for part ${partNumber}`);
          }
        }
        return presignedUrls.get(partNumber)!;
      };

      const worker = async (): Promise<void> => {
        while (true) {
          if (signal?.aborted) {
            throw new Error('Upload aborted by user');
          }
          const partNumber = nextPartToSchedule;
          if (partNumber > totalParts) {
            return;
          }
          nextPartToSchedule += 1;

          const url = await ensureUrlForPart(partNumber);
          const { start, end } = computePartByteRange(file.size, session.partSize, partNumber);
          const chunk = file.slice(start, end);
          const etag = await this.putPresignedObject(url, chunk, undefined, signal);

          completedParts.set(partNumber, etag);
          uploadedBytes += end - start;
          onProgress?.({
            uploadId: session.uploadId,
            completedParts: completedParts.size,
            totalParts,
            uploadedBytes,
            totalBytes: file.size,
          });
        }
      };

      await Promise.all(
        Array.from({ length: Math.min(concurrency, totalParts) }, () => worker()),
      );

      const parts = Array.from(completedParts.entries())
        .sort(([a], [b]) => a - b)
        .map(([n, etag]) => ({ n, etag }));

      return await this.apiJson<CompleteUploadResponse>(
        `/uploads/${encodeURIComponent(session.uploadId)}/complete`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ parts }),
          ...(signal ? { signal } : {}),
        },
      );
    } catch (err) {
      if (signal?.aborted) {
        await this.abortUpload(session.uploadId).catch(() => {});
      }
      throw err;
    }
  }
}
