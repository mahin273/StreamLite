import { parseApiError } from './api-error.js';
import type { AuthClient, FetchLike } from './auth-client.js';

export interface SubtitleTrack {
  id: string;
  lang: string;
  label: string;
  url: string;
}

export interface NextEpisodeInfo {
  videoId: string;
  title: string;
  episodeNumber: number;
  seasonNumber: number;
}

export interface PlaybackSession {
  sessionId: string;
  manifestUrl: string;
  expiresAt: string;
  resumePositionSec: number;
  subtitles: SubtitleTrack[];
  nextEpisode?: NextEpisodeInfo | undefined;
}

export interface HeartbeatResult {
  sessionId: string;
  expiresAt: string;
}

export interface CatalogVideoItem {
  id: string;
  titleId: string;
  seasonId: string | null;
  episodeNumber: number | null;
  name: string;
  status: string;
  durationSec: number;
  posterKey: string | null;
}

export interface CatalogTitleItem {
  id: string;
  type: 'movie' | 'series';
  name: string;
  slug: string;
  synopsis: string;
  releaseYear: number;
  ageRating: number;
  genres: string[];
  posterKey: string | null;
  backdropKey: string | null;
  status: 'draft' | 'published' | 'archived';
  featured: boolean;
  videos?: CatalogVideoItem[] | undefined;
}

export interface CatalogSeasonGroup {
  id: string;
  titleId: string;
  number: number;
  episodes: CatalogVideoItem[];
}

export interface PaginatedTitles {
  items: CatalogTitleItem[];
  nextCursor: string | null;
}

export const MEDIA_EDGE_BASE =
  (typeof import.meta !== 'undefined' &&
    (import.meta as { env?: Record<string, string | undefined> }).env?.['VITE_MEDIA_EDGE_URL']) ||
  'http://localhost:8090';

export function buildPosterUrl(posterKey: string | null | undefined): string | null {
  if (!posterKey) {
    return null;
  }
  const cleanKey = posterKey.replace(/^\/+/, '');
  return `${MEDIA_EDGE_BASE.replace(/\/+$/, '')}/img/${cleanKey}`;
}

export class PlaybackClient {
  private readonly baseUrl: string;
  private readonly fetchFn: FetchLike;

  constructor(
    private readonly auth: AuthClient,
    baseUrl = '/api/v1',
    fetchFn?: FetchLike | undefined,
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.fetchFn = fetchFn ?? ((...args) => fetch(...args));
  }

  async listTitles(): Promise<PaginatedTitles> {
    const res = await this.auth.authenticatedFetch(`${this.baseUrl}/titles?limit=24`, {
      method: 'GET',
    });
    if (!res.ok) {
      throw await parseApiError(res);
    }
    return (await res.json()) as PaginatedTitles;
  }

  async getTitleBySlug(slug: string): Promise<CatalogTitleItem> {
    const res = await this.auth.authenticatedFetch(
      `${this.baseUrl}/titles/by-slug/${encodeURIComponent(slug)}`,
      { method: 'GET' },
    );
    if (!res.ok) {
      throw await parseApiError(res);
    }
    return (await res.json()) as CatalogTitleItem;
  }

  async getTitleEpisodes(titleId: string): Promise<CatalogSeasonGroup[]> {
    const res = await this.auth.authenticatedFetch(
      `${this.baseUrl}/titles/${encodeURIComponent(titleId)}/episodes`,
      { method: 'GET' },
    );
    if (!res.ok) {
      throw await parseApiError(res);
    }
    return (await res.json()) as CatalogSeasonGroup[];
  }

  async startPlayback(videoId: string, signal?: AbortSignal): Promise<PlaybackSession> {
    const res = await this.auth.authenticatedFetch(`${this.baseUrl}/playback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ videoId }),
      ...(signal ? { signal } : {}),
    });

    if (!res.ok) {
      throw await parseApiError(res);
    }

    return (await res.json()) as PlaybackSession;
  }

  async sendHeartbeat(sessionId: string): Promise<HeartbeatResult> {
    const res = await this.auth.authenticatedFetch(
      `${this.baseUrl}/playback/${encodeURIComponent(sessionId)}/heartbeat`,
      { method: 'PUT' },
    );

    if (!res.ok) {
      throw await parseApiError(res);
    }

    return (await res.json()) as HeartbeatResult;
  }

  async stopPlayback(sessionId: string): Promise<void> {
    const res = await this.auth.authenticatedFetch(
      `${this.baseUrl}/playback/${encodeURIComponent(sessionId)}`,
      { method: 'DELETE' },
    );
    if (!res.ok && res.status !== 404) {
      throw await parseApiError(res);
    }
  }

  /**
   * Unload-safe slot release using `fetch(..., { method: 'DELETE', keepalive: true })`.
   * Unlike `navigator.sendBeacon`, Fetch `keepalive` supports Bearer auth headers and DELETE semantics.
   */
  releaseOnUnload(sessionId: string): void {
    const token = this.auth.getAccessToken();
    const headers: Record<string, string> = {};
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    void this.fetchFn(`${this.baseUrl}/playback/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
      headers,
      credentials: 'include',
      keepalive: true,
    }).catch(() => {});
  }

  async reportProgress(
    payload: {
      titleId: string;
      videoId: string;
      positionSec: number;
      durationSec: number;
      state: 'playing' | 'paused' | 'ended';
    },
    keepalive = false,
  ): Promise<void> {
    const res = await this.auth.authenticatedFetch(`${this.baseUrl}/progress`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      ...(keepalive ? { keepalive: true } : {}),
    });
    if (!res.ok) {
      throw await parseApiError(res);
    }
  }
}
