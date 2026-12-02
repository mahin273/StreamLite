import { AppError } from '@streamlite/http';

/**
 * Raised when an account reaches its concurrent playback stream limit (HTTP 429).
 * Uses the domain-specific `STREAM_LIMIT` error code required by web player handlers.
 */
export class StreamLimitExceededError extends AppError {
  public readonly retryAfterSeconds?: number | undefined;

  constructor(
    maxConcurrentStreams: number,
    retryAfterSeconds?: number | undefined,
  ) {
    super({
      statusCode: 429,
      title: 'Stream Limit Exceeded',
      detail: `Concurrent stream limit of ${maxConcurrentStreams} active streams has been reached for this account`,
      code: 'STREAM_LIMIT',
      type: 'https://streamlite.dev/errors/stream-limit',
    });
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/**
 * Raised when a mandatory upstream dependency (such as catalog-svc) is unreachable or times out.
 */
export class UpstreamUnavailableError extends AppError {
  constructor(detail = 'Required upstream service is temporarily unavailable') {
    super({
      statusCode: 503,
      title: 'Service Unavailable',
      detail,
      code: 'SERVICE_UNAVAILABLE',
      type: 'https://streamlite.dev/errors/service-unavailable',
    });
  }
}
