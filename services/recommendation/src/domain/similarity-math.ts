export interface InteractionEntry {
  profileId: string;
  titleId: string;
  score: number;
}

export interface SimilarityEdge {
  titleId: string;
  similarId: string;
  score: number;
}

export interface ProfileRecEntry {
  profileId: string;
  titleId: string;
  score: number;
  reasonTitleId: string | null;
}

export interface ContentCandidateTitle {
  titleId: string;
  genres: readonly string[];
  publishedAtMs?: number | undefined;
}

/**
 * Computes top-K sparse item-item cosine similarities across the profile x title interaction matrix.
 * Uses `Map<titleId, Map<profileId, score>>` and profile-level co-occurrence to avoid dense O(N^2 * U) scans.
 */
export function computeItemSimilarities(
  interactions: readonly InteractionEntry[],
  topK = 30,
): SimilarityEdge[] {
  const itemVectors = new Map<string, Map<string, number>>();
  const byProfile = new Map<string, Array<{ titleId: string; score: number }>>();

  for (const row of interactions) {
    if (!Number.isFinite(row.score) || row.score === 0) {
      continue;
    }

    let vec = itemVectors.get(row.titleId);
    if (!vec) {
      vec = new Map<string, number>();
      itemVectors.set(row.titleId, vec);
    }
    vec.set(row.profileId, row.score);

    let profList = byProfile.get(row.profileId);
    if (!profList) {
      profList = [];
      byProfile.set(row.profileId, profList);
    }
    profList.push({ titleId: row.titleId, score: row.score });
  }

  const norms = new Map<string, number>();
  for (const [titleId, vec] of itemVectors.entries()) {
    let sumSq = 0;
    for (const val of vec.values()) {
      sumSq += val * val;
    }
    const norm = Math.sqrt(sumSq);
    if (norm > 0) {
      norms.set(titleId, norm);
    }
  }

  const dotProducts = new Map<string, Map<string, number>>();
  for (const items of byProfile.values()) {
    for (let i = 0; i < items.length; i += 1) {
      const a = items[i]!;
      for (let j = i + 1; j < items.length; j += 1) {
        const b = items[j]!;
        if (a.titleId === b.titleId) {
          continue;
        }
        const prod = a.score * b.score;

        let mapA = dotProducts.get(a.titleId);
        if (!mapA) {
          mapA = new Map<string, number>();
          dotProducts.set(a.titleId, mapA);
        }
        mapA.set(b.titleId, (mapA.get(b.titleId) ?? 0) + prod);

        let mapB = dotProducts.get(b.titleId);
        if (!mapB) {
          mapB = new Map<string, number>();
          dotProducts.set(b.titleId, mapB);
        }
        mapB.set(a.titleId, (mapB.get(a.titleId) ?? 0) + prod);
      }
    }
  }

  const edges: SimilarityEdge[] = [];
  for (const [titleId, neighbors] of dotProducts.entries()) {
    const normA = norms.get(titleId);
    if (!normA) {
      continue;
    }

    const scored: SimilarityEdge[] = [];
    for (const [similarId, dot] of neighbors.entries()) {
      const normB = norms.get(similarId);
      if (!normB) {
        continue;
      }
      const cosine = dot / (normA * normB);
      if (cosine > 0 && Number.isFinite(cosine)) {
        scored.push({ titleId, similarId, score: cosine });
      }
    }

    scored.sort((a, b) => b.score - a.score || a.similarId.localeCompare(b.similarId));
    for (const edge of scored.slice(0, topK)) {
      edges.push(edge);
    }
  }

  return edges;
}

/**
 * Aggregates personalized candidate scores for every profile:
 * `score(p, x) += sim(t, x) * score(p, t)`, excluding watched titles and non-published items,
 * normalized cleanly to `(0, 1]` with `reasonTitleId` = strongest positively contributing engaged title.
 */
export function computeProfileRecs(
  interactions: readonly InteractionEntry[],
  similarities: readonly SimilarityEdge[],
  publishedTitleIds: ReadonlySet<string>,
  maxRecsPerProfile = 50,
): ProfileRecEntry[] {
  const neighborsByTitle = new Map<string, SimilarityEdge[]>();
  for (const edge of similarities) {
    let list = neighborsByTitle.get(edge.titleId);
    if (!list) {
      list = [];
      neighborsByTitle.set(edge.titleId, list);
    }
    list.push(edge);
  }

  const watchedByProfile = new Map<string, Set<string>>();
  const engagedByProfile = new Map<string, Array<{ titleId: string; score: number }>>();

  for (const row of interactions) {
    let watched = watchedByProfile.get(row.profileId);
    if (!watched) {
      watched = new Set<string>();
      watchedByProfile.set(row.profileId, watched);
    }
    watched.add(row.titleId);

    if (row.score > 0) {
      let engaged = engagedByProfile.get(row.profileId);
      if (!engaged) {
        engaged = [];
        engagedByProfile.set(row.profileId, engaged);
      }
      engaged.push({ titleId: row.titleId, score: row.score });
    }
  }

  const output: ProfileRecEntry[] = [];

  for (const [profileId, engaged] of engagedByProfile.entries()) {
    const watched = watchedByProfile.get(profileId) ?? new Set<string>();
    const candidateTotals = new Map<string, number>();
    const bestReason = new Map<string, { titleId: string; contribution: number }>();

    for (const source of engaged) {
      const neighbors = neighborsByTitle.get(source.titleId);
      if (!neighbors) {
        continue;
      }

      for (const edge of neighbors) {
        if (watched.has(edge.similarId) || !publishedTitleIds.has(edge.similarId)) {
          continue;
        }
        const contribution = edge.score * source.score;
        if (contribution <= 0) {
          continue;
        }

        candidateTotals.set(
          edge.similarId,
          (candidateTotals.get(edge.similarId) ?? 0) + contribution,
        );

        const prevBest = bestReason.get(edge.similarId);
        if (!prevBest || contribution > prevBest.contribution) {
          bestReason.set(edge.similarId, { titleId: source.titleId, contribution });
        }
      }
    }

    if (candidateTotals.size === 0) {
      continue;
    }

    let maxScore = 0;
    for (const score of candidateTotals.values()) {
      if (score > maxScore) {
        maxScore = score;
      }
    }
    if (maxScore <= 0) {
      continue;
    }

    const ranked = Array.from(candidateTotals.entries())
      .map(([titleId, rawScore]) => ({
        profileId,
        titleId,
        score: rawScore / maxScore,
        reasonTitleId: bestReason.get(titleId)?.titleId ?? null,
      }))
      .sort((a, b) => b.score - a.score || a.titleId.localeCompare(b.titleId))
      .slice(0, maxRecsPerProfile);

    for (const rec of ranked) {
      output.push(rec);
    }
  }

  return output;
}

/**
 * Enforces the `maxPerGenre` (default 3) diversity cap across multi-genre recommendation rows.
 */
export function applyGenreDiversityCap(
  orderedTitleIds: readonly string[],
  genresByTitle: ReadonlyMap<string, readonly string[]>,
  maxPerGenre = 3,
  limit = 20,
): string[] {
  const genreCounts = new Map<string, number>();
  const selected: string[] = [];
  const seen = new Set<string>();

  for (const titleId of orderedTitleIds) {
    if (seen.has(titleId)) {
      continue;
    }
    const genres = genresByTitle.get(titleId) ?? [];
    const normalizedGenres = genres.map((g) => g.trim().toLowerCase()).filter(Boolean);

    const wouldExceed = normalizedGenres.some((g) => (genreCounts.get(g) ?? 0) >= maxPerGenre);
    if (wouldExceed) {
      continue;
    }

    seen.add(titleId);
    selected.push(titleId);
    for (const g of normalizedGenres) {
      genreCounts.set(g, (genreCounts.get(g) ?? 0) + 1);
    }

    if (selected.length >= limit) {
      break;
    }
  }

  return selected;
}

/**
 * Ranks content-based genre-overlap candidates (Jaccard similarity against `seedGenres`)
 * for cold-start profiles (`< 3` interactions) and new titles without co-watch edges.
 */
export function rankByContentGenreOverlap(
  seedGenres: readonly string[],
  candidates: readonly ContentCandidateTitle[],
  excludedIds: ReadonlySet<string>,
  limit = 20,
): string[] {
  const seedSet = new Set(seedGenres.map((g) => g.trim().toLowerCase()).filter(Boolean));
  if (seedSet.size === 0) {
    return [];
  }

  const scored: Array<{ titleId: string; score: number; publishedAtMs: number }> = [];
  for (const cand of candidates) {
    if (excludedIds.has(cand.titleId)) {
      continue;
    }
    const candGenres = new Set(cand.genres.map((g) => g.trim().toLowerCase()).filter(Boolean));
    if (candGenres.size === 0) {
      continue;
    }

    let intersection = 0;
    for (const g of candGenres) {
      if (seedSet.has(g)) {
        intersection += 1;
      }
    }
    if (intersection === 0) {
      continue;
    }

    const union = seedSet.size + candGenres.size - intersection;
    scored.push({
      titleId: cand.titleId,
      score: intersection / union,
      publishedAtMs: cand.publishedAtMs ?? 0,
    });
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      b.publishedAtMs - a.publishedAtMs ||
      a.titleId.localeCompare(b.titleId),
  );

  return scored.slice(0, limit).map((s) => s.titleId);
}
