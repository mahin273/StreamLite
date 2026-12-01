export class UploadSemaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly maxConcurrency: number) {
    if (maxConcurrency < 1) {
      throw new Error('UploadSemaphore maxConcurrency must be >= 1');
    }
  }

  async run<T>(signal: AbortSignal | undefined, fn: () => Promise<T>): Promise<T> {
    if (signal?.aborted) {
      throw signal.reason ?? new Error('Upload aborted');
    }

    await this.acquire(signal);
    try {
      if (signal?.aborted) {
        throw signal.reason ?? new Error('Upload aborted');
      }
      return await fn();
    } finally {
      this.release();
    }
  }

  private acquire(signal?: AbortSignal): Promise<void> {
    if (this.active < this.maxConcurrency) {
      this.active++;
      return Promise.resolve();
    }

    return new Promise((resolve, reject) => {
      const onAbort = () => {
        const idx = this.waiters.indexOf(grant);
        if (idx !== -1) {
          this.waiters.splice(idx, 1);
        }
        reject(signal?.reason ?? new Error('Upload aborted'));
      };

      const grant = () => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };

      signal?.addEventListener('abort', onAbort, { once: true });
      this.waiters.push(grant);
    });
  }

  private release(): void {
    const next = this.waiters.shift();
    if (next) {
      // Slot transfers directly to next waiter so active count stays accurate
      next();
    } else {
      this.active--;
    }
  }
}
