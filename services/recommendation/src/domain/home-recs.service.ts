import { Inject, Injectable } from '@nestjs/common';
import { RECO_CONFIG, type RecoConfig } from '../config.js';
import type { HomeRecommendationRow } from '../http/dto/recs.dto.js';
import { RecoRepository, type StoredTitleMeta } from '../store/reco.repository.js';
import {
  applyGenreDiversityCap,
  rankByContentGenreOverlap,
  type ContentCandidateTitle,
} from './similarity-math.js';
import { TrendingService } from './trending.service.js';

@Injectable()
export class HomeRecsService {
  constructor(
    @Inject(RECO_CONFIG) private readonly config: RecoConfig,
    private readonly repository: RecoRepository,
    private readonly trendingService: TrendingService,
  ) {}

  /**
   * Builds personalized or cold-start recommendation rows (`trending`, `because-watched:{titleId}`,
   * `top-picks`, `genre:{g}`) filtered strictly by `status = 'published'` and `age_rating <= profileAge`.
   */
  async getHomeRows(params: {
    profileId: string;
    profileAge: number;
    preferredGenres?: readonly string[] | undefined;
    limit: number;
  }): Promise<{ coldStart: boolean; rows: HomeRecommendationRow[] }> {
    const [allowedTitles, engaged] = await Promise.all([
      this.repository.listAllowedPublishedTitleMeta(params.profileAge),
      this.repository.listProfileInteractions(params.profileId),
    ]);

    const metaById = new Map<string, StoredTitleMeta>();
    const genresByTitle = new Map<string, string[]>();
    const contentCandidates: ContentCandidateTitle[] = [];

    for (const meta of allowedTitles) {
      metaById.set(meta.title_id, meta);
      genresByTitle.set(meta.title_id, meta.genres);
      contentCandidates.push({
        titleId: meta.title_id,
        genres: meta.genres,
        publishedAtMs: meta.published_at ? new Date(meta.published_at).getTime() : 0,
      });
    }

    const watchedSet = new Set(engaged.map((e) => e.titleId));
    const coldStart = engaged.length < 3;
    const rows: HomeRecommendationRow[] = [];

    // 1. Trending row (diversity-capped to max 3 per genre)
    const trendingCandidates = await this.trendingService.getTrendingIds({
      profileAge: params.profileAge,
      limit: params.limit * 3,
    });
    const diverseTrending = applyGenreDiversityCap(
      trendingCandidates,
      genresByTitle,
      this.config.maxGenrePerRow,
      params.limit,
    );
    if (diverseTrending.length > 0) {
      rows.push({
        key: 'trending',
        title: 'Trending Now',
        items: diverseTrending,
      });
    }

    if (!coldStart) {
      // 2a. Warm profile: Normalized collaborative "Top Picks for You"
      const precomputedRecs = await this.repository.listProfileRecsAllowed(
        params.profileId,
        params.profileAge,
        params.limit * 3,
      );

      // 2b. Warm profile: "Because you watched ..." using strongest engaged source with neighbors
      const candidateSourceIds: string[] = [];
      const primaryReason = precomputedRecs[0]?.reasonTitleId;
      if (primaryReason) {
        candidateSourceIds.push(primaryReason);
      }
      for (const e of engaged) {
        if (e.score > 0 && !candidateSourceIds.includes(e.titleId)) {
          candidateSourceIds.push(e.titleId);
        }
      }

      for (const sourceId of candidateSourceIds) {
        const rawSimilar = await this.repository.listSimilarTitleIdsAllowed(
          sourceId,
          params.profileAge,
          params.limit * 3,
        );
        const unwatchedSimilar = rawSimilar.filter((id) => !watchedSet.has(id));
        const diverseBecause = applyGenreDiversityCap(
          unwatchedSimilar,
          genresByTitle,
          this.config.maxGenrePerRow,
          params.limit,
        );
        if (diverseBecause.length > 0) {
          rows.push({
            key: `because-watched:${sourceId}`,
            title: 'Because you watched',
            reasonTitleId: sourceId,
            items: diverseBecause,
          });
          break;
        }
      }

      const topPickIds = applyGenreDiversityCap(
        precomputedRecs.map((r) => r.titleId),
        genresByTitle,
        this.config.maxGenrePerRow,
        params.limit,
      );
      if (topPickIds.length > 0) {
        rows.push({
          key: 'top-picks',
          title: 'Top Picks for You',
          items: topPickIds,
        });
      }
    } else {
      // 2c. Cold start (< 3 interactions): onboarding genres + existing engaged genres overlap
      const seedGenres = new Set<string>(
        (params.preferredGenres ?? []).map((g) => g.trim()).filter(Boolean),
      );
      for (const e of engaged) {
        if (e.score <= 0) {
          continue;
        }
        for (const g of metaById.get(e.titleId)?.genres ?? []) {
          seedGenres.add(g);
        }
      }

      const overlapCandidates = rankByContentGenreOverlap(
        Array.from(seedGenres),
        contentCandidates,
        watchedSet,
        params.limit * 3,
      );
      const diverseOverlap = applyGenreDiversityCap(
        overlapCandidates,
        genresByTitle,
        this.config.maxGenrePerRow,
        params.limit,
      );

      if (diverseOverlap.length > 0) {
        rows.push({
          key: 'top-picks',
          title: 'Picked for You',
          items: diverseOverlap,
        });
      }
    }

    // 3. Genre shelves (top user/onboarding genres or top genres from published catalog)
    const preferredOrder = new Map<string, number>();
    for (const g of params.preferredGenres ?? []) {
      const clean = g.trim();
      if (clean) {
        preferredOrder.set(clean, (preferredOrder.get(clean) ?? 0) + 10);
      }
    }
    for (const e of engaged) {
      if (e.score <= 0) {
        continue;
      }
      for (const g of metaById.get(e.titleId)?.genres ?? []) {
        preferredOrder.set(g, (preferredOrder.get(g) ?? 0) + e.score);
      }
    }
    if (preferredOrder.size === 0) {
      for (const meta of allowedTitles) {
        for (const g of meta.genres) {
          preferredOrder.set(g, (preferredOrder.get(g) ?? 0) + 1);
        }
      }
    }

    const topGenres = Array.from(preferredOrder.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 2)
      .map(([genre]) => genre);

    for (const genre of topGenres) {
      const trendingInGenre = await this.trendingService.getTrendingIds({
        profileAge: params.profileAge,
        genre,
        limit: params.limit,
      });

      const items =
        trendingInGenre.length > 0
          ? trendingInGenre
          : allowedTitles
              .filter((m) =>
                m.genres.some((mg) => mg.trim().toLowerCase() === genre.trim().toLowerCase()),
              )
              .slice(0, params.limit)
              .map((m) => m.title_id);

      if (items.length > 0) {
        rows.push({
          key: `genre:${genre.toLowerCase()}`,
          title: genre,
          items,
        });
      }
    }

    return { coldStart, rows };
  }

  /**
   * Returns top similar published titles allowed for `profileAge`, diversity-capped to `maxGenrePerRow`.
   * Falls back to content-based Jaccard genre overlap if the title has no collaborative neighbors yet.
   */
  async getSimilarTitleIds(params: {
    titleId: string;
    profileAge: number;
    limit: number;
  }): Promise<string[]> {
    const allowedTitles = await this.repository.listAllowedPublishedTitleMeta(params.profileAge);
    const genresByTitle = new Map<string, string[]>();
    for (const meta of allowedTitles) {
      genresByTitle.set(meta.title_id, meta.genres);
    }

    const collaborative = await this.repository.listSimilarTitleIdsAllowed(
      params.titleId,
      params.profileAge,
      params.limit * 3,
    );

    if (collaborative.length > 0) {
      return applyGenreDiversityCap(
        collaborative,
        genresByTitle,
        this.config.maxGenrePerRow,
        params.limit,
      );
    }

    // Content-based fallback when co-watch edges don't exist yet for a new title
    const targetMeta = await this.repository.findTitleMeta(params.titleId);
    if (!targetMeta || targetMeta.genres.length === 0) {
      return [];
    }

    const candidates: ContentCandidateTitle[] = allowedTitles.map((meta) => ({
      titleId: meta.title_id,
      genres: meta.genres,
      publishedAtMs: meta.published_at ? new Date(meta.published_at).getTime() : 0,
    }));

    const overlap = rankByContentGenreOverlap(
      targetMeta.genres,
      candidates,
      new Set([params.titleId]),
      params.limit * 3,
    );

    return applyGenreDiversityCap(
      overlap,
      genresByTitle,
      this.config.maxGenrePerRow,
      params.limit,
    );
  }
}
