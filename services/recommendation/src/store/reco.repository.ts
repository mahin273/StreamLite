import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import type { InteractionEntry, ProfileRecEntry, SimilarityEdge } from '../domain/similarity-math.js';
import { RECO_DB, type RecoDatabase } from './database.js';

export interface PublishedDailyStatRow {
  title_id: string;
  day: Date;
  plays: number;
  completions: number;
  genres: string[];
}

export interface StoredTitleMeta {
  title_id: string;
  genres: string[];
  age_rating: number;
  status: string;
  published_at: Date | null;
}

@Injectable()
export class RecoRepository {
  constructor(@Inject(RECO_DB) private readonly db: RecoDatabase) {}

  async findTitleMeta(titleId: string): Promise<StoredTitleMeta | null> {
    const row = await this.db
      .selectFrom('title_meta')
      .select(['title_id', 'genres', 'age_rating', 'status', 'published_at'])
      .where('title_id', '=', titleId)
      .executeTakeFirst();
    return row ?? null;
  }

  /**
   * Reads recent `title_daily_stats` rows joined against published `title_meta`
   * within `windowDays` of `nowDate` for exponential decay trending rebuilds.
   */
  async listPublishedDailyStatsSince(sinceDay: string): Promise<PublishedDailyStatRow[]> {
    return this.db
      .selectFrom('title_daily_stats as s')
      .innerJoin('title_meta as m', 'm.title_id', 's.title_id')
      .select(['s.title_id', 's.day', 's.plays', 's.completions', 'm.genres'])
      .where('m.status', '=', 'published')
      .where(sql<boolean>`s.day >= ${sinceDay}::date`)
      .execute();
  }

  /**
   * Filters candidate `titleIds` strictly against published `title_meta` rows matching
   * `age_rating <= profileAge`, preventing kids profiles from receiving adult titles.
   */
  async filterAllowedPublishedTitleIds(
    candidateIds: readonly string[],
    profileAge: number,
  ): Promise<Set<string>> {
    if (candidateIds.length === 0) {
      return new Set<string>();
    }

    const rows = await this.db
      .selectFrom('title_meta')
      .select(['title_id'])
      .where('title_id', 'in', [...candidateIds])
      .where('status', '=', 'published')
      .where('age_rating', '<=', profileAge)
      .execute();

    return new Set(rows.map((r) => r.title_id));
  }

  async healthCheck(): Promise<boolean> {
    const res = await sql<{ ok: number }>`SELECT 1 as ok`.execute(this.db);
    return res.rows.length > 0;
  }

  async listAllInteractions(): Promise<InteractionEntry[]> {
    const rows = await this.db
      .selectFrom('interactions')
      .select(['profile_id', 'title_id', 'score'])
      .execute();

    return rows.map((r) => ({
      profileId: r.profile_id,
      titleId: r.title_id,
      score: Number(r.score),
    }));
  }

  async listAllowedPublishedTitleMeta(profileAge: number): Promise<StoredTitleMeta[]> {
    return this.db
      .selectFrom('title_meta')
      .select(['title_id', 'genres', 'age_rating', 'status', 'published_at'])
      .where('status', '=', 'published')
      .where('age_rating', '<=', profileAge)
      .execute();
  }

  async listPublishedTitleIds(): Promise<string[]> {
    const rows = await this.db
      .selectFrom('title_meta')
      .select(['title_id'])
      .where('status', '=', 'published')
      .execute();
    return rows.map((r) => r.title_id);
  }

  async replaceSimilarityAndProfileRecs(
    similarities: readonly SimilarityEdge[],
    profileRecs: readonly ProfileRecEntry[],
  ): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await trx.deleteFrom('similar_titles').execute();
      if (similarities.length > 0) {
        const chunkSize = 500;
        for (let i = 0; i < similarities.length; i += chunkSize) {
          const chunk = similarities.slice(i, i + chunkSize);
          await trx
            .insertInto('similar_titles')
            .values(
              chunk.map((edge) => ({
                title_id: edge.titleId,
                similar_id: edge.similarId,
                score: edge.score,
              })),
            )
            .execute();
        }
      }

      await trx.deleteFrom('profile_recs').execute();
      if (profileRecs.length > 0) {
        const chunkSize = 500;
        for (let i = 0; i < profileRecs.length; i += chunkSize) {
          const chunk = profileRecs.slice(i, i + chunkSize);
          await trx
            .insertInto('profile_recs')
            .values(
              chunk.map((rec) => ({
                profile_id: rec.profileId,
                title_id: rec.titleId,
                score: rec.score,
                reason_title_id: rec.reasonTitleId,
              })),
            )
            .execute();
        }
      }
    });
  }

  async listProfileInteractions(
    profileId: string,
  ): Promise<Array<{ titleId: string; score: number; updatedAt: Date }>> {
    const rows = await this.db
      .selectFrom('interactions')
      .select(['title_id', 'score', 'updated_at'])
      .where('profile_id', '=', profileId)
      .orderBy('score', 'desc')
      .orderBy('updated_at', 'desc')
      .execute();

    return rows.map((r) => ({
      titleId: r.title_id,
      score: Number(r.score),
      updatedAt: r.updated_at,
    }));
  }

  async listProfileRecsAllowed(
    profileId: string,
    profileAge: number,
    limit: number,
  ): Promise<Array<{ titleId: string; score: number; reasonTitleId: string | null }>> {
    const rows = await this.db
      .selectFrom('profile_recs as r')
      .innerJoin('title_meta as m', 'm.title_id', 'r.title_id')
      .select(['r.title_id', 'r.score', 'r.reason_title_id'])
      .where('r.profile_id', '=', profileId)
      .where('m.status', '=', 'published')
      .where('m.age_rating', '<=', profileAge)
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom('interactions as i')
              .select(sql`1`.as('one'))
              .whereRef('i.title_id', '=', 'r.title_id')
              .where('i.profile_id', '=', profileId),
          ),
        ),
      )
      .orderBy('r.score', 'desc')
      .limit(limit)
      .execute();

    return rows.map((r) => ({
      titleId: r.title_id,
      score: Number(r.score),
      reasonTitleId: r.reason_title_id,
    }));
  }

  async listSimilarTitleIdsAllowed(
    titleId: string,
    profileAge: number,
    limit: number,
  ): Promise<string[]> {
    const rows = await this.db
      .selectFrom('similar_titles as s')
      .innerJoin('title_meta as m', 'm.title_id', 's.similar_id')
      .select(['s.similar_id'])
      .where('s.title_id', '=', titleId)
      .where('m.status', '=', 'published')
      .where('m.age_rating', '<=', profileAge)
      .orderBy('s.score', 'desc')
      .limit(limit)
      .execute();

    return rows.map((r) => r.similar_id);
  }
}
