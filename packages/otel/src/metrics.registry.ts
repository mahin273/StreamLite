import { Injectable } from '@nestjs/common';
import {
  Counter,
  Gauge,
  Histogram,
  Registry,
  collectDefaultMetrics,
} from 'prom-client';

export interface MetricsRegistryOptions {
  serviceName: string;
  collectDefaults?: boolean | undefined;
}

export interface HttpObservation {
  method: string;
  route: string;
  statusCode: number;
  durationSeconds: number;
}

export const OTEL_METRICS_OPTIONS = Symbol('OTEL_METRICS_OPTIONS');

@Injectable()
export class MetricsRegistry {
  public readonly serviceName: string;
  public readonly registry: Registry;

  // RED HTTP metrics
  public readonly httpRequestsTotal: Counter<'method' | 'route' | 'status_code'>;
  public readonly httpRequestDurationSeconds: Histogram<'method' | 'route' | 'status_code'>;
  public readonly httpErrorsTotal: Counter<'method' | 'route' | 'status_code'>;

  // StreamLite domain metrics (Design_Doc Section 13)
  public readonly transcodeDurationSeconds: Histogram<'rendition'>;
  public readonly transcodeQueueDepth: Gauge;
  public readonly transcodeJobsTotal: Counter<'status'>;
  public readonly outboxPending: Gauge;
  public readonly consumerLag: Gauge<'group' | 'topic'>;
  public readonly activeStreams: Gauge;
  public readonly playbackAuthorizationsTotal: Counter<'result'>;
  public readonly mediaCacheHitRatio: Gauge;
  public readonly loginFailuresTotal: Counter<'reason'>;
  public readonly argon2WaitSeconds: Histogram;

  constructor(options: MetricsRegistryOptions) {
    this.serviceName = options.serviceName;
    this.registry = new Registry();
    this.registry.setDefaultLabels({ service: this.serviceName });

    if (options.collectDefaults !== false) {
      collectDefaultMetrics({
        register: this.registry,
        eventLoopMonitoringPrecision: 10,
      });
    }

    this.httpRequestsTotal = new Counter({
      name: 'streamlite_http_requests_total',
      help: 'Total HTTP requests processed by route template and status code',
      labelNames: ['method', 'route', 'status_code'] as const,
      registers: [this.registry],
    });

    this.httpRequestDurationSeconds = new Histogram({
      name: 'streamlite_http_request_duration_seconds',
      help: 'HTTP request latency distribution in seconds by route template',
      labelNames: ['method', 'route', 'status_code'] as const,
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
      registers: [this.registry],
    });

    this.httpErrorsTotal = new Counter({
      name: 'streamlite_http_errors_total',
      help: 'Total HTTP 5xx server errors by route template',
      labelNames: ['method', 'route', 'status_code'] as const,
      registers: [this.registry],
    });

    this.transcodeDurationSeconds = new Histogram({
      name: 'transcode_duration_seconds',
      help: 'FFmpeg transcode job duration in seconds by rendition',
      labelNames: ['rendition'] as const,
      buckets: [1, 5, 15, 30, 60, 120, 300, 600],
      registers: [this.registry],
    });

    this.transcodeQueueDepth = new Gauge({
      name: 'transcode_queue_depth',
      help: 'Current number of queued or running transcode jobs',
      registers: [this.registry],
    });

    this.transcodeJobsTotal = new Counter({
      name: 'transcode_jobs_total',
      help: 'Total transcode jobs finished by terminal status (done, dead, failed)',
      labelNames: ['status'] as const,
      registers: [this.registry],
    });

    this.outboxPending = new Gauge({
      name: 'outbox_pending',
      help: 'Number of unsent transactional outbox rows waiting for relay',
      registers: [this.registry],
    });

    this.consumerLag = new Gauge({
      name: 'consumer_lag',
      help: 'Estimated Kafka/Redpanda consumer group lag in messages',
      labelNames: ['group', 'topic'] as const,
      registers: [this.registry],
    });

    this.activeStreams = new Gauge({
      name: 'active_streams',
      help: 'Current active playback stream sessions tracked in Redis',
      registers: [this.registry],
    });

    this.playbackAuthorizationsTotal = new Counter({
      name: 'playback_authorizations_total',
      help: 'Total playback authorization outcomes (allowed, stream_limit, maturity_denied, not_ready)',
      labelNames: ['result'] as const,
      registers: [this.registry],
    });

    this.mediaCacheHitRatio = new Gauge({
      name: 'media_cache_hit_ratio',
      help: 'Observed CDN edge cache hit ratio (0.0 to 1.0)',
      registers: [this.registry],
    });

    this.loginFailuresTotal = new Counter({
      name: 'login_failures_total',
      help: 'Total failed authentication attempts by reason (invalid_credentials, locked, rate_limited)',
      labelNames: ['reason'] as const,
      registers: [this.registry],
    });

    this.argon2WaitSeconds = new Histogram({
      name: 'argon2_wait_seconds',
      help: 'Time spent waiting on Argon2id semaphore and hashing in seconds',
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
      registers: [this.registry],
    });
  }

  observeHttpRequest(observation: HttpObservation): void {
    const labels = {
      method: observation.method.toUpperCase(),
      route: observation.route,
      status_code: String(observation.statusCode),
    };
    this.httpRequestsTotal.inc(labels);
    this.httpRequestDurationSeconds.observe(labels, observation.durationSeconds);

    if (observation.statusCode >= 500) {
      this.httpErrorsTotal.inc(labels);
    }
  }

  async getMetricsText(): Promise<string> {
    return this.registry.metrics();
  }

  getContentType(): string {
    return this.registry.contentType;
  }

  clear(): void {
    this.registry.clear();
  }
}
