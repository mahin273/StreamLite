import { Inject, Injectable, Optional } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import type { AuthenticatedUser } from '@streamlite/authn';
import type { BlobStorage } from '@streamlite/blob';
import type { PaginatedResponse } from '@streamlite/contracts';
import { createEventEnvelope, EventTopics } from '@streamlite/events';
import { BadRequestError, ForbiddenError, NotFoundError } from '@streamlite/http';
import { getTraceId, logger } from '@streamlite/logger';
import type {
  BatchGetTitleCardsResponse,
  CheckVideoOwnershipResponse,
  GetNextEpisodeResponse,
  GetPlayableVideoResponse,
  Rendition,
} from '@streamlite/proto-gen';
import { CATALOG_CONFIG, type CatalogConfig } from '../config.js';
import type {
  CreateEpisodeDto,
  CreateImageUploadDto,
  CreateSeasonDto,
  CreateSubtitleUploadDto,
  CreateTitleDto,
  ListTitlesQueryDto,
  PresignedUploadResponse,
  SearchTitlesQueryDto,
  SeasonWithEpisodesResponse,
  TitleResponse,
  UpdateTitleDto,
  VideoResponse,
} from '../http/dto/catalog.dto.js';
import {
  CatalogRepository,
  type OutboxEventInsert,
  type TitleRow,
  type VideoRow,
} from '../store/catalog.repository.js';
import type { Json } from '../store/types.js';

export const CATALOG_BLOB_STORAGE = 'CATALOG_BLOB_STORAGE';

const EXTENSION_MAP: Record<CreateImageUploadDto['contentType'], string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

function slugify(input: string): string {
  const base = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return base || 'title';
}

function toIsoString(ts: Date | string): string {
  return ts instanceof Date ? ts.toISOString() : String(ts);
}

@Injectable()
export class CatalogService {
  constructor(
    private readonly repository: CatalogRepository,
    @Inject(CATALOG_BLOB_STORAGE) private readonly blobStorage: BlobStorage,
    @Optional() @Inject(CATALOG_CONFIG) private readonly config?: CatalogConfig,
  ) {}

  async listTitles(
    query: ListTitlesQueryDto,
    user: AuthenticatedUser,
  ): Promise<PaginatedResponse<TitleResponse>> {
    const maxAge = user.age ?? 18;

    if (query.ids) {
      const uuidList = query.ids
        .split(',')
        .map((id) => id.trim())
        .filter((id) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id));
      const rows = await this.repository.findTitlesByIds(uuidList, maxAge);
      return {
        items: rows.map((r) => this.mapTitle(r)),
        nextCursor: null,
      };
    }

    const result = await this.repository.listTitles({
      genre: query.genre,
      year: query.year,
      type: query.type,
      sort: query.sort,
      maxAge,
      cursor: query.cursor,
      limit: query.limit,
    });

    return {
      items: result.items.map((r) => this.mapTitle(r)),
      nextCursor: result.nextCursor,
    };
  }

  async searchTitles(
    query: SearchTitlesQueryDto,
    user: AuthenticatedUser,
  ): Promise<TitleResponse[]> {
    const maxAge = user.age ?? 18;
    const rows = await this.repository.searchTitles({
      query: query.q,
      maxAge,
      limit: query.limit,
    });
    return rows.map((r) => this.mapTitle(r));
  }

  async getGenres(user: AuthenticatedUser): Promise<string[]> {
    const maxAge = user.age ?? 18;
    return this.repository.listGenres(maxAge);
  }

  async getTitleById(id: string, user: AuthenticatedUser): Promise<TitleResponse> {
    const title = await this.repository.findTitleById(id);
    if (!title) {
      throw new NotFoundError('Title not found');
    }
    this.assertCanViewTitle(title, user);
    const videos = await this.repository.listVideosByTitleId(title.id);
    return this.mapTitle(title, videos);
  }

  async getTitleBySlug(slug: string, user: AuthenticatedUser): Promise<TitleResponse> {
    const title = await this.repository.findTitleBySlug(slug);
    if (!title) {
      throw new NotFoundError('Title not found');
    }
    this.assertCanViewTitle(title, user);
    const videos = await this.repository.listVideosByTitleId(title.id);
    return this.mapTitle(title, videos);
  }

  async getTitleEpisodes(
    id: string,
    user: AuthenticatedUser,
  ): Promise<SeasonWithEpisodesResponse[]> {
    const title = await this.repository.findTitleById(id);
    if (!title) {
      throw new NotFoundError('Title not found');
    }
    this.assertCanViewTitle(title, user);

    const { seasons, videos } = await this.repository.listSeasonsWithEpisodes(title.id);
    const isOwnerOrAdmin = title.created_by === user.sub || user.role === 'admin';

    return seasons.map((season) => ({
      id: season.id,
      titleId: season.title_id,
      number: season.number,
      episodes: videos
        .filter((v) => v.season_id === season.id && (isOwnerOrAdmin || v.status === 'ready'))
        .map((v) => this.mapVideo(v)),
    }));
  }

  async createTitle(dto: CreateTitleDto, user: AuthenticatedUser): Promise<TitleResponse> {
    let slug = slugify(dto.name);
    const existingWithSlug = await this.repository.findTitleBySlug(slug);
    if (existingWithSlug) {
      slug = `${slug}-${randomBytes(3).toString('hex')}`;
    }

    const { title, video } = await this.repository.createTitleWithOptionalMovieVideo({
      type: dto.type,
      name: dto.name,
      slug,
      synopsis: dto.synopsis ?? '',
      releaseYear: dto.year,
      ageRating: dto.rating ?? 18,
      genres: dto.genres ?? [],
      castNames: dto.cast ?? [],
      createdBy: user.sub,
    });

    logger.info(
      { titleId: title.id, type: title.type, slug: title.slug, createdBy: user.sub },
      'Draft title created',
    );

    return this.mapTitle(title, video ? [video] : undefined);
  }

  async updateTitle(
    titleId: string,
    dto: UpdateTitleDto,
    user: AuthenticatedUser,
  ): Promise<TitleResponse> {
    const existing = await this.repository.findTitleById(titleId);
    if (!existing) {
      throw new NotFoundError('Title not found');
    }
    this.assertOwnerOrAdmin(existing, user);

    const mergedGenres = dto.genres ?? existing.genres;
    const outboxEvent: OutboxEventInsert | undefined =
      existing.status === 'published'
        ? this.buildOutboxEvent(EventTopics.TITLE_UPDATED, existing.id, {
            titleId: existing.id,
            type: existing.type === 'movie' ? 'MOVIE' : 'SERIES',
            genres: mergedGenres,
            ageRating: dto.rating ?? existing.age_rating,
            status: existing.status,
          })
        : undefined;

    const updated = await this.repository.updateTitle({
      id: titleId,
      fields: {
        name: dto.name,
        synopsis: dto.synopsis,
        releaseYear: dto.year,
        ageRating: dto.rating,
        genres: dto.genres,
        castNames: dto.cast,
      },
      outboxEvent,
    });

    if (!updated) {
      throw new NotFoundError('Title not found');
    }

    logger.info({ titleId: updated.id, userId: user.sub }, 'Title metadata updated');
    return this.mapTitle(updated);
  }

  async createSeason(
    titleId: string,
    dto: CreateSeasonDto,
    user: AuthenticatedUser,
  ): Promise<SeasonWithEpisodesResponse> {
    const title = await this.repository.findTitleById(titleId);
    if (!title) {
      throw new NotFoundError('Title not found');
    }
    this.assertOwnerOrAdmin(title, user);

    if (title.type !== 'series') {
      throw new BadRequestError('Seasons can only be added to series titles');
    }

    const season = await this.repository.createSeason(titleId, dto.number);
    return {
      id: season.id,
      titleId: season.title_id,
      number: season.number,
      episodes: [],
    };
  }

  async createEpisode(
    titleId: string,
    dto: CreateEpisodeDto,
    user: AuthenticatedUser,
  ): Promise<VideoResponse> {
    const title = await this.repository.findTitleById(titleId);
    if (!title) {
      throw new NotFoundError('Title not found');
    }
    this.assertOwnerOrAdmin(title, user);

    if (title.type !== 'series') {
      throw new BadRequestError('Episodes can only be added to series titles');
    }

    const season = await this.repository.findSeasonByIdAndTitleId(dto.seasonId, titleId);
    if (!season) {
      throw new NotFoundError('Season not found for this title');
    }

    const video = await this.repository.createEpisode({
      titleId,
      seasonId: dto.seasonId,
      episodeNumber: dto.episodeNumber,
      name: dto.name,
    });

    logger.info(
      { titleId, seasonId: dto.seasonId, videoId: video.id, episodeNumber: dto.episodeNumber },
      'Draft episode created',
    );
    return this.mapVideo(video);
  }

  async requestImageUpload(
    titleId: string,
    dto: CreateImageUploadDto,
    user: AuthenticatedUser,
  ): Promise<PresignedUploadResponse> {
    const title = await this.repository.findTitleById(titleId);
    if (!title) {
      throw new NotFoundError('Title not found');
    }
    this.assertOwnerOrAdmin(title, user);

    const ext = EXTENSION_MAP[dto.contentType];
    const objectKey = `titles/${titleId}/${dto.kind}.${ext}`;
    const bucket = this.config?.mediaBucket ?? 'media';
    const expiresIn = this.config?.presignExpiresInSec ?? 900;

    const uploadUrl = await this.blobStorage.getUploadUrl(bucket, objectKey, {
      contentType: dto.contentType,
      expiresIn,
    });

    await this.repository.updateTitle({
      id: titleId,
      fields: dto.kind === 'poster' ? { posterKey: objectKey } : { backdropKey: objectKey },
    });

    return { uploadUrl, objectKey, expiresIn };
  }

  async requestSubtitleUpload(
    videoId: string,
    dto: CreateSubtitleUploadDto,
    user: AuthenticatedUser,
  ): Promise<PresignedUploadResponse> {
    const found = await this.repository.findVideoWithTitle(videoId);
    if (!found) {
      throw new NotFoundError('Video not found');
    }
    this.assertOwnerOrAdmin(found.title, user);

    const safeLang = dto.lang.toLowerCase().replace(/[^a-z0-9-]/g, '');
    const objectKey = `subtitles/${videoId}/${safeLang}.vtt`;
    const bucket = this.config?.mediaBucket ?? 'media';
    const expiresIn = this.config?.presignExpiresInSec ?? 900;

    const uploadUrl = await this.blobStorage.getUploadUrl(bucket, objectKey, {
      contentType: 'text/vtt',
      expiresIn,
    });

    await this.repository.upsertSubtitleTrack({
      videoId,
      lang: safeLang,
      label: dto.label,
      objectKey,
    });

    return { uploadUrl, objectKey, expiresIn };
  }

  async publishTitle(titleId: string, user: AuthenticatedUser): Promise<TitleResponse> {
    const existing = await this.repository.findTitleById(titleId);
    if (!existing) {
      throw new NotFoundError('Title not found');
    }
    this.assertOwnerOrAdmin(existing, user);

    if (existing.status === 'archived') {
      throw new BadRequestError('Archived titles cannot be published directly');
    }

    const readyCount = await this.repository.countReadyVideos(titleId);
    if (readyCount === 0) {
      throw new BadRequestError('Cannot publish title until at least one video is READY');
    }

    const outboxEvent = this.buildOutboxEvent(EventTopics.TITLE_PUBLISHED, titleId, {
      titleId: existing.id,
      type: existing.type === 'movie' ? 'MOVIE' : 'SERIES',
      genres: existing.genres,
      publishedAt: (existing.published_at ?? new Date()).toISOString(),
    });

    const published = await this.repository.transitionTitleStatus({
      id: titleId,
      status: 'published',
      outboxEvent,
    });

    if (!published) {
      throw new NotFoundError('Title not found');
    }

    logger.info({ titleId: published.id, userId: user.sub }, 'Title published and outbox event queued');
    return this.mapTitle(published);
  }

  async archiveTitle(titleId: string, user: AuthenticatedUser): Promise<TitleResponse> {
    const existing = await this.repository.findTitleById(titleId);
    if (!existing) {
      throw new NotFoundError('Title not found');
    }
    this.assertOwnerOrAdmin(existing, user);

    const outboxEvent = this.buildOutboxEvent(EventTopics.TITLE_ARCHIVED, titleId, {
      titleId: existing.id,
      status: 'archived',
    });

    const archived = await this.repository.transitionTitleStatus({
      id: titleId,
      status: 'archived',
      outboxEvent,
    });

    if (!archived) {
      throw new NotFoundError('Title not found');
    }

    logger.info({ titleId: archived.id, userId: user.sub }, 'Title archived and outbox event queued');
    return this.mapTitle(archived);
  }

  async setFeatured(
    titleId: string,
    featured: boolean,
    adminUser: AuthenticatedUser,
  ): Promise<TitleResponse> {
    const existing = await this.repository.findTitleById(titleId);
    if (!existing) {
      throw new NotFoundError('Title not found');
    }

    const outboxEvent =
      existing.status === 'published'
        ? this.buildOutboxEvent(EventTopics.TITLE_UPDATED, existing.id, {
            titleId: existing.id,
            type: existing.type === 'movie' ? 'MOVIE' : 'SERIES',
            genres: existing.genres,
            featured,
          })
        : undefined;

    const updated = await this.repository.updateTitle({
      id: titleId,
      fields: { featured },
      outboxEvent,
    });

    if (!updated) {
      throw new NotFoundError('Title not found');
    }

    logger.info({ titleId: updated.id, featured, adminId: adminUser.sub }, 'Title featured flag updated');
    return this.mapTitle(updated);
  }

  // ---------------------------------------------------------------------------
  // gRPC Operations
  // ---------------------------------------------------------------------------

  async checkVideoOwnership(
    videoId: string,
    userId: string,
  ): Promise<CheckVideoOwnershipResponse> {
    const found = await this.repository.findVideoWithTitle(videoId);
    if (!found) {
      return {
        isOwner: false,
        status: 'NOT_FOUND',
        titleId: '',
      };
    }

    return {
      isOwner: found.title.created_by === userId,
      status: found.video.status.toUpperCase(),
      titleId: found.title.id,
    };
  }

  async getPlayableVideo(videoId: string): Promise<GetPlayableVideoResponse | null> {
    const found = await this.repository.findVideoWithTitle(videoId);
    if (!found) {
      return null;
    }

    const rawRenditions = Array.isArray(found.video.renditions) ? found.video.renditions : [];
    const renditions: Rendition[] = rawRenditions.map((r) => {
      const obj = r as Record<string, unknown>;
      return {
        height: Number(obj['height'] ?? 0),
        width: Number(obj['width'] ?? 0),
        bitrate: Number(obj['bitrate'] ?? 0),
        playlistKey: String(obj['playlistKey'] ?? obj['playlist_key'] ?? ''),
      };
    });

    return {
      videoId: found.video.id,
      titleId: found.title.id,
      masterPlaylistKey: found.video.master_playlist_key ?? '',
      renditions,
      durationSec: found.video.duration_sec,
      status: found.video.status.toUpperCase(),
      ageRating: found.title.age_rating,
      titlePublished: found.title.status === 'published',
    };
  }

  async getNextEpisode(currentVideoId: string): Promise<GetNextEpisodeResponse> {
    const current = await this.repository.findVideoById(currentVideoId);
    if (!current || !current.season_id || current.episode_number === null) {
      return {
        hasNext: false,
        nextVideoId: '',
        title: '',
        episodeNumber: 0,
        seasonNumber: 0,
      };
    }

    const currentSeason = await this.repository.findSeasonById(current.season_id);
    if (!currentSeason) {
      return {
        hasNext: false,
        nextVideoId: '',
        title: '',
        episodeNumber: 0,
        seasonNumber: 0,
      };
    }

    const next = await this.repository.getNextReadyEpisode(
      current.title_id,
      currentSeason.number,
      current.episode_number,
    );

    if (!next) {
      return {
        hasNext: false,
        nextVideoId: '',
        title: '',
        episodeNumber: 0,
        seasonNumber: 0,
      };
    }

    return {
      hasNext: true,
      nextVideoId: next.videoId,
      title: next.name,
      episodeNumber: next.episodeNumber,
      seasonNumber: next.seasonNumber,
    };
  }

  async batchGetTitleCards(titleIds: string[]): Promise<BatchGetTitleCardsResponse> {
    const rows = await this.repository.batchGetPublishedTitles(titleIds);
    return {
      titles: rows.map((t) => ({
        titleId: t.id,
        name: t.name,
        posterKey: t.poster_key ?? '',
        genres: t.genres,
        releaseYear: t.release_year,
        slug: t.slug,
        ageRating: t.age_rating,
      })),
    };
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  private assertCanViewTitle(title: TitleRow, user: AuthenticatedUser): void {
    const isOwnerOrAdmin = title.created_by === user.sub || user.role === 'admin';
    if (title.status !== 'published' && !isOwnerOrAdmin) {
      throw new NotFoundError('Title not found');
    }

    const maxAge = user.age ?? 18;
    if (title.status === 'published' && title.age_rating > maxAge) {
      throw new ForbiddenError('Title exceeds the active profile age rating');
    }
  }

  private assertOwnerOrAdmin(title: TitleRow, user: AuthenticatedUser): void {
    if (title.created_by !== user.sub && user.role !== 'admin') {
      throw new ForbiddenError('You do not have permission to modify this title');
    }
  }

  private buildOutboxEvent<T>(topic: string, key: string, data: T): OutboxEventInsert {
    const eventId = randomUUID();
    const traceId = getTraceId();
    const envelope = createEventEnvelope({
      id: eventId,
      type: topic,
      producer: 'catalog-svc',
      data,
      traceId,
    });

    return {
      id: eventId,
      topic,
      key,
      payload: envelope as unknown as Json,
      traceId: envelope.traceId,
    };
  }

  private mapTitle(row: TitleRow, videos?: VideoRow[]): TitleResponse {
    return {
      id: row.id,
      type: row.type as 'movie' | 'series',
      name: row.name,
      slug: row.slug,
      synopsis: row.synopsis,
      releaseYear: row.release_year,
      ageRating: row.age_rating,
      genres: row.genres,
      castNames: row.cast_names,
      posterKey: row.poster_key,
      backdropKey: row.backdrop_key,
      status: row.status as 'draft' | 'published' | 'archived',
      featured: row.featured,
      createdBy: row.created_by,
      publishedAt: row.published_at ? toIsoString(row.published_at) : null,
      createdAt: toIsoString(row.created_at),
      updatedAt: toIsoString(row.updated_at),
      ...(videos ? { videos: videos.map((v) => this.mapVideo(v)) } : {}),
    };
  }

  private mapVideo(row: VideoRow): VideoResponse {
    return {
      id: row.id,
      titleId: row.title_id,
      seasonId: row.season_id,
      episodeNumber: row.episode_number,
      name: row.name,
      status: row.status,
      durationSec: row.duration_sec,
      renditions: row.renditions,
      masterPlaylistKey: row.master_playlist_key,
      posterKey: row.poster_key,
      spriteKey: row.sprite_key,
    };
  }
}
