import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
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
}
