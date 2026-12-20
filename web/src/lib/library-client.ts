import { parseApiError } from './api-error.js';
import type { AuthClient } from './auth-client.js';
import type { CatalogTitleItem, PaginatedTitles } from './playback-client.js';

export interface ContinueWatchingItem {
  titleId: string;
  videoId: string;
  positionSec: number;
  durationSec: number;
  lastWatchedAt: string;
  nextEpisode?: {
    videoId: string;
    title: string;
    episodeNumber: number;
    seasonNumber: number;
  } | undefined;
}

export interface WatchHistoryItem {
  videoId: string;
  titleId: string;
  positionSec: number;
  durationSec: number;
  completed: boolean;
  lastWatchedAt: string;
}

export interface MyListItem {
  titleId: string;
  addedAt: string;
}

export interface RatingResponse {
  titleId: string;
  value: -1 | 1;
  updatedAt: string;
}

export interface HomeRecommendationRow {
  key: string;
  title: string;
  reasonTitleId?: string | undefined;
  items: string[];
}

export interface HomeRecsResponse {
  coldStart: boolean;
  rows: HomeRecommendationRow[];
}

export interface HydratedHomeRow {
  key: string;
  title: string;
  reasonTitleId?: string | undefined;
  cards: CatalogTitleItem[];
}

export interface PaginatedResult<T> {
  items: T[];
  nextCursor: string | null;
}

export interface BrowseTitlesFilters {
  genre?: string | undefined;
  year?: number | undefined;
  type?: 'movie' | 'series' | undefined;
  sort?: 'newest' | 'year' | 'name' | undefined;
  cursor?: string | undefined;
  limit?: number | undefined;
}

export function deduplicateTitleIds(ids: Iterable<string>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    const id = raw.trim();
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

export function chunkTitleIds(ids: string[], batchSize = 50): string[][] {
  if (ids.length === 0) {
    return [];
  }
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += batchSize) {
    chunks.push(ids.slice(i, i + batchSize));
  }
  return chunks;
}

export function hydrateHomeRows(
  rows: HomeRecommendationRow[],
  titleMap: ReadonlyMap<string, CatalogTitleItem>,
): HydratedHomeRow[] {
  return rows
    .map((row) => ({
      key: row.key,
      title: row.title,
      ...(row.reasonTitleId !== undefined ? { reasonTitleId: row.reasonTitleId } : {}),
      cards: row.items
        .map((id) => titleMap.get(id))
        .filter((card): card is CatalogTitleItem => card !== undefined),
    }))
    .filter((row) => row.cards.length > 0);
}

export function buildBrowseQueryString(filters: BrowseTitlesFilters): string {
  const params = new URLSearchParams();
  if (filters.genre) {
    params.set('genre', filters.genre);
  }
  if (filters.year !== undefined) {
    params.set('year', String(filters.year));
  }
  if (filters.type) {
    params.set('type', filters.type);
  }
  if (filters.sort) {
    params.set('sort', filters.sort);
  }
  if (filters.cursor) {
    params.set('cursor', filters.cursor);
  }
  params.set('limit', String(filters.limit ?? 24));
  return params.toString();
}

export class LibraryClient {
  private readonly baseUrl: string;

  constructor(
    private readonly auth: AuthClient,
    baseUrl = '/api/v1',
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  private async requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await this.auth.authenticatedFetch(`${this.baseUrl}${path}`, init);
    if (!res.ok) {
      throw await parseApiError(res);
    }
    return (await res.json()) as T;
  }

  private async requestVoid(path: string, init: RequestInit = {}): Promise<void> {
    const res = await this.auth.authenticatedFetch(`${this.baseUrl}${path}`, init);
    if (!res.ok) {
      throw await parseApiError(res);
    }
  }

  async getContinueWatching(limit = 15, signal?: AbortSignal): Promise<ContinueWatchingItem[]> {
    return this.requestJson<ContinueWatchingItem[]>(
      `/me/continue-watching?limit=${encodeURIComponent(String(limit))}`,
      { method: 'GET', ...(signal ? { signal } : {}) },
    );
  }

  async getHistory(
    limit = 20,
    cursor?: string,
    signal?: AbortSignal,
  ): Promise<PaginatedResult<WatchHistoryItem>> {
    const params = new URLSearchParams({ limit: String(limit) });
    if (cursor) {
      params.set('cursor', cursor);
    }
    return this.requestJson<PaginatedResult<WatchHistoryItem>>(`/me/history?${params.toString()}`, {
      method: 'GET',
      ...(signal ? { signal } : {}),
    });
  }

  async deleteHistoryItem(videoId: string): Promise<void> {
    await this.requestVoid(`/me/history/${encodeURIComponent(videoId)}`, { method: 'DELETE' });
  }

  async clearHistory(): Promise<void> {
    await this.requestVoid('/me/history', { method: 'DELETE' });
  }

  async getMyList(
    limit = 24,
    cursor?: string,
    signal?: AbortSignal,
  ): Promise<PaginatedResult<MyListItem>> {
    const params = new URLSearchParams({ limit: String(limit) });
    if (cursor) {
      params.set('cursor', cursor);
    }
    return this.requestJson<PaginatedResult<MyListItem>>(`/me/list?${params.toString()}`, {
      method: 'GET',
      ...(signal ? { signal } : {}),
    });
  }

  async addToMyList(titleId: string): Promise<MyListItem> {
    return this.requestJson<MyListItem>(`/me/list/${encodeURIComponent(titleId)}`, {
      method: 'PUT',
    });
  }

  async removeFromMyList(titleId: string): Promise<void> {
    await this.requestVoid(`/me/list/${encodeURIComponent(titleId)}`, {
      method: 'DELETE',
    });
  }

  async setRating(titleId: string, value: 1 | -1): Promise<RatingResponse> {
    return this.requestJson<RatingResponse>(`/me/ratings/${encodeURIComponent(titleId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ value }),
    });
  }

  async removeRating(titleId: string): Promise<void> {
    await this.requestVoid(`/me/ratings/${encodeURIComponent(titleId)}`, {
      method: 'DELETE',
    });
  }

  async getHomeRecs(limit = 15, signal?: AbortSignal): Promise<HomeRecsResponse> {
    return this.requestJson<HomeRecsResponse>(
      `/recs/home?limit=${encodeURIComponent(String(limit))}`,
      { method: 'GET', ...(signal ? { signal } : {}) },
    );
  }

  async getSimilarTitles(
    titleId: string,
    limit = 12,
    signal?: AbortSignal,
  ): Promise<{ titleId: string; items: string[] }> {
    return this.requestJson<{ titleId: string; items: string[] }>(
      `/recs/similar/${encodeURIComponent(titleId)}?limit=${encodeURIComponent(String(limit))}`,
      { method: 'GET', ...(signal ? { signal } : {}) },
    );
  }

  async getGenres(signal?: AbortSignal): Promise<string[]> {
    const res = await this.requestJson<{ genres: string[] }>('/genres', {
      method: 'GET',
      ...(signal ? { signal } : {}),
    });
    return res.genres;
  }

  async searchTitles(q: string, limit = 24, signal?: AbortSignal): Promise<CatalogTitleItem[]> {
    const params = new URLSearchParams({ q: q.trim(), limit: String(limit) });
    return this.requestJson<CatalogTitleItem[]>(`/titles/search?${params.toString()}`, {
      method: 'GET',
      ...(signal ? { signal } : {}),
    });
  }

  async browseTitles(
    filters: BrowseTitlesFilters,
    signal?: AbortSignal,
  ): Promise<PaginatedTitles> {
    const query = buildBrowseQueryString(filters);
    return this.requestJson<PaginatedTitles>(`/titles?${query}`, {
      method: 'GET',
      ...(signal ? { signal } : {}),
    });
  }

  /**
   * Batch hydrates an arbitrary iterable of title IDs via GET /titles?ids=...
   * into a lookup map for O(1) card assembly across recommendation rows, My List, and History.
   */
  async hydrateTitlesByIds(
    ids: Iterable<string>,
    signal?: AbortSignal,
  ): Promise<Map<string, CatalogTitleItem>> {
    const unique = deduplicateTitleIds(ids);
    const map = new Map<string, CatalogTitleItem>();
    if (unique.length === 0) {
      return map;
    }

    const batches = chunkTitleIds(unique, 50);
    const responses = await Promise.all(
      batches.map((batch) =>
        this.requestJson<PaginatedTitles>(
          `/titles?ids=${encodeURIComponent(batch.join(','))}`,
          { method: 'GET', ...(signal ? { signal } : {}) },
        ),
      ),
    );

    for (const res of responses) {
      for (const title of res.items) {
        map.set(title.id, title);
      }
    }
    return map;
  }
}
