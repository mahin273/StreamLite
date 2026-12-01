import type { JobRow, OutboxEventInsert } from '../store/job.repository.js';
import type { Json } from '../store/types.js';

export const JOB_PROCESSOR = 'TRANSCODER_JOB_PROCESSOR';

export class PermanentMediaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentMediaError';
  }
}

export class LeaseLostError extends Error {
  constructor(message = 'Worker lost lease ownership for active job') {
    super(message);
    this.name = 'LeaseLostError';
  }
}

export class ShutdownAbortError extends Error {
  constructor(message = 'Worker shutting down cleanly') {
    super(message);
    this.name = 'ShutdownAbortError';
  }
}

export interface JobProcessContext {
  signal: AbortSignal;
  reportProgress: (pct: number) => void;
}

export interface JobProcessResult {
  ladder?: Json | undefined;
  outboxEvent?: OutboxEventInsert | undefined;
}

export interface JobProcessor {
  process(job: JobRow, ctx: JobProcessContext): Promise<JobProcessResult>;
}
