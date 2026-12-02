import { logger } from '@streamlite/logger';

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface CircuitBreakerOptions {
  name: string;
  failureThreshold: number;
  resetTimeoutMs: number;
  now?: () => number;
}

/**
 * Hand-written 3-state Circuit Breaker (`CLOSED` -> `OPEN` -> `HALF_OPEN`) protecting
 * soft downstream dependencies such as `watch-svc`.
 */
export class CircuitBreaker {
  private readonly name: string;
  private readonly failureThreshold: number;
  private readonly resetTimeoutMs: number;
  private readonly now: () => number;

  private state: CircuitState = 'CLOSED';
  private consecutiveFailures = 0;
  private openedAtMs = 0;
  private halfOpenProbeInFlight = false;

  constructor(options: CircuitBreakerOptions) {
    this.name = options.name;
    this.failureThreshold = options.failureThreshold;
    this.resetTimeoutMs = options.resetTimeoutMs;
    this.now = options.now ?? (() => Date.now());
  }

  getState(): CircuitState {
    if (this.state === 'OPEN' && this.now() - this.openedAtMs >= this.resetTimeoutMs) {
      return 'HALF_OPEN';
    }
    return this.state;
  }

  /**
   * Executes `fn` while monitoring consecutive failures. If the circuit is OPEN
   * (or if `fn` throws), returns `fallback(err)` instead of failing callers.
   */
  async execute<T>(fn: () => Promise<T>, fallback: (err?: unknown) => T | Promise<T>): Promise<T> {
    const currentState = this.getState();

    if (currentState === 'OPEN') {
      return fallback(new Error(`Circuit breaker "${this.name}" is OPEN`));
    }

    if (currentState === 'HALF_OPEN') {
      if (this.halfOpenProbeInFlight) {
        return fallback(new Error(`Circuit breaker "${this.name}" probe already in flight`));
      }
      this.state = 'HALF_OPEN';
      this.halfOpenProbeInFlight = true;
    }

    try {
      const result = await fn();
      this.onSuccess();
      return result;
    } catch (err) {
      this.onFailure(err);
      return fallback(err);
    } finally {
      if (this.halfOpenProbeInFlight) {
        this.halfOpenProbeInFlight = false;
      }
    }
  }

  private onSuccess(): void {
    if (this.state !== 'CLOSED') {
      logger.info({ breaker: this.name, previousState: this.state }, 'Circuit breaker closed');
    }
    this.state = 'CLOSED';
    this.consecutiveFailures = 0;
  }

  private onFailure(err: unknown): void {
    this.consecutiveFailures += 1;

    if (this.state === 'HALF_OPEN' || this.consecutiveFailures >= this.failureThreshold) {
      this.state = 'OPEN';
      this.openedAtMs = this.now();
      logger.warn(
        {
          breaker: this.name,
          consecutiveFailures: this.consecutiveFailures,
          resetTimeoutMs: this.resetTimeoutMs,
          err,
        },
        'Circuit breaker opened after failure threshold reached',
      );
    }
  }
}
