import { Inject, Injectable } from '@nestjs/common';
import type { AuthenticatedUser } from '@streamlite/authn';
import type { PaginatedResponse } from '@streamlite/contracts';
import { BadRequestError, ForbiddenError } from '@streamlite/http';
import {
  CATALOG_NEXT_EPISODE_PORT,
  type CatalogNextEpisodePort,
} from '../grpc/catalog-next-episode.client.js';
import type {
  ContinueWatchingItem,
  MyListItem,
  RatingResponse,
  WatchHistoryItem,
} from '../http/dto/library.dto.js';
import { ProgressBufferStore } from '../store/progress-buffer.store.js';
import { type KeysetCursor, WatchRepository } from '../store/watch.repository.js';
import { computeResumePosition } from './resume.js';

@Injectable()
export class LibraryService {
  constructor(
    private readonly repository: WatchRepository,
    private readonly bufferStore: ProgressBufferStore,
    @Inject(CATALOG_NEXT_EPISODE_PORT)
    private readonly catalogNextEpisode: CatalogNextEpisodePort,
  ) {}

  private requireProfileId(user: AuthenticatedUser): string {
    if (!user.pid) {
      throw new ForbiddenError('Profile-scoped token is required');
    }
    return user.pid;
  }

  private encodeCursor(ts: Date, id: string): string {
    return Buffer.from(JSON.stringify({ ts: ts.toISOString(), id }), 'utf8').toString('base64url');
  }

  private decodeCursor(cursor?: string): KeysetCursor | undefined {
    if (!cursor) {
      return undefined;
    }
    try {
      const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
        ts?: unknown;
        id?: unknown;
      };
      if (typeof parsed.ts !== 'string' || typeof parsed.id !== 'string') {
        throw new Error('Malformed cursor payload');
      }
      const date = new Date(parsed.ts);
      if (Number.isNaN(date.getTime())) {
        throw new Error('Invalid cursor timestamp');
      }
      return { ts: date, id: parsed.id };
    } catch {
      throw new BadRequestError('Invalid pagination cursor');
    }
  }

  /**
   * Returns per-title Continue Watching rows ordered by recency:
   * - Uncompleted videos return resume offset (`pos - 5s`, `< 15s -> 0`)
   * - Completed series episodes call Catalog `GetNextEpisode` (circuit-breaker protected)
   *   and transition to the next unwatched episode when available
   */
  async getContinueWatching(
    user: AuthenticatedUser,
    limit: number,
  ): Promise<ContinueWatchingItem[]> {
    const profileId = this.requireProfileId(user);
    const recentRows = await this.repository.listRecentProgress(profileId, limit * 3);

    const seenTitles = new Set<string>();
    const results: ContinueWatchingItem[] = [];

    for (const row of recentRows) {
      if (seenTitles.has(row.title_id)) {
        continue;
      }
      seenTitles.add(row.title_id);

      const lastWatchedAt =
        row.last_watched_at instanceof Date
          ? row.last_watched_at.toISOString()
          : String(row.last_watched_at);

      if (!row.completed) {
        if (row.position_sec <= 0) {
          continue;
        }
        results.push({
          titleId: row.title_id,
          videoId: row.video_id,
          positionSec: computeResumePosition(row.position_sec, false),
          durationSec: row.duration_sec,
          lastWatchedAt,
        });
      } else {
        const next = await this.catalogNextEpisode.getNextEpisode(row.video_id);
        if (next.hasNext && next.nextVideoId) {
          results.push({
            titleId: row.title_id,
            videoId: next.nextVideoId,
            positionSec: 0,
            durationSec: 0,
            lastWatchedAt,
            nextEpisode: {
              videoId: next.nextVideoId,
              title: next.title,
              episodeNumber: next.episodeNumber,
              seasonNumber: next.seasonNumber,
            },
          });
        }
      }

      if (results.length >= limit) {
        break;
      }
    }

    return results;
  }

  async listHistory(
    user: AuthenticatedUser,
    limit: number,
    cursor?: string,
  ): Promise<PaginatedResponse<WatchHistoryItem>> {
    const profileId = this.requireProfileId(user);
    const decodedCursor = this.decodeCursor(cursor);
    const rows = await this.repository.listHistory(profileId, limit, decodedCursor);

    const hasMore = rows.length > limit;
    const slice = hasMore ? rows.slice(0, limit) : rows;
    const last = slice.at(-1);

    return {
      items: slice.map((r) => ({
        videoId: r.video_id,
        titleId: r.title_id,
        positionSec: r.position_sec,
        durationSec: r.duration_sec,
        completed: r.completed,
        lastWatchedAt:
          r.last_watched_at instanceof Date
            ? r.last_watched_at.toISOString()
            : String(r.last_watched_at),
      })),
      nextCursor: hasMore && last ? this.encodeCursor(last.last_watched_at, last.video_id) : null,
    };
  }

  async deleteHistoryItem(user: AuthenticatedUser, videoId: string): Promise<void> {
    const profileId = this.requireProfileId(user);
    await this.repository.deleteHistoryItem(profileId, videoId);
    await this.bufferStore.deleteProgress(profileId, videoId).catch(() => {});
  }

  async clearHistory(user: AuthenticatedUser): Promise<void> {
    const profileId = this.requireProfileId(user);
    await this.repository.clearHistory(profileId);
    await this.bufferStore.clearProfileProgress(profileId).catch(() => {});
  }

  async getMyList(
    user: AuthenticatedUser,
    limit: number,
    cursor?: string,
  ): Promise<PaginatedResponse<MyListItem>> {
    const profileId = this.requireProfileId(user);
    const decodedCursor = this.decodeCursor(cursor);
    const rows = await this.repository.listMyList(profileId, limit, decodedCursor);

    const hasMore = rows.length > limit;
    const slice = hasMore ? rows.slice(0, limit) : rows;
    const last = slice.at(-1);

    return {
      items: slice.map((r) => ({
        titleId: r.title_id,
        addedAt: r.added_at instanceof Date ? r.added_at.toISOString() : String(r.added_at),
      })),
      nextCursor: hasMore && last ? this.encodeCursor(last.added_at, last.title_id) : null,
    };
  }

  async addToMyList(user: AuthenticatedUser, titleId: string): Promise<MyListItem> {
    const profileId = this.requireProfileId(user);
    const result = await this.repository.addToMyList(profileId, user.sub, titleId);
    return {
      titleId,
      addedAt:
        result.addedAt instanceof Date ? result.addedAt.toISOString() : String(result.addedAt),
    };
  }

  async removeFromMyList(user: AuthenticatedUser, titleId: string): Promise<void> {
    const profileId = this.requireProfileId(user);
    await this.repository.removeFromMyList(profileId, titleId);
  }

  async setRating(
    user: AuthenticatedUser,
    titleId: string,
    value: -1 | 1,
  ): Promise<RatingResponse> {
    const profileId = this.requireProfileId(user);
    const res = await this.repository.upsertRating(profileId, user.sub, titleId, value);
    return {
      titleId,
      value: res.value,
      updatedAt:
        res.updatedAt instanceof Date ? res.updatedAt.toISOString() : String(res.updatedAt),
    };
  }

  async removeRating(user: AuthenticatedUser, titleId: string): Promise<void> {
    const profileId = this.requireProfileId(user);
    await this.repository.removeRating(profileId, titleId);
  }
}
