import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import {
  computeItemSimilarities,
  computeProfileRecs,
  type InteractionEntry,
  type ProfileRecEntry,
  type SimilarityEdge,
} from '../domain/similarity-math.js';

export interface SimilarityWorkerInput {
  interactions: InteractionEntry[];
  publishedTitleIds: string[];
  similarityTopK: number;
  maxRecsPerProfile: number;
}

export interface SimilarityWorkerOutput {
  similarities: SimilarityEdge[];
  profileRecs: ProfileRecEntry[];
  ranOffMainThread: boolean;
}

if (!isMainThread && parentPort) {
  const input = workerData as SimilarityWorkerInput;
  const publishedSet = new Set(input.publishedTitleIds);
  const similarities = computeItemSimilarities(input.interactions, input.similarityTopK);
  const profileRecs = computeProfileRecs(
    input.interactions,
    similarities,
    publishedSet,
    input.maxRecsPerProfile,
  );

  const result: SimilarityWorkerOutput = {
    similarities,
    profileRecs,
    ranOffMainThread: !isMainThread,
  };
  parentPort.postMessage(result);
}
