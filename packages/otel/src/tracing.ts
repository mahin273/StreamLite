import {
  context,
  propagation,
  trace,
  type Context,
  type Span,
  type TextMapGetter,
  type TextMapSetter,
} from '@opentelemetry/api';
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { getContext, logger } from '@streamlite/logger';

export interface TelemetryOptions {
  serviceName?: string | undefined;
  otlpEndpoint?: string | undefined;
  enabled?: boolean | undefined;
  exporterTimeoutMillis?: number | undefined;
}

export interface TelemetryHandle {
  shutdown(): Promise<void>;
}

const recordSetter: TextMapSetter<Record<string, string>> = {
  set(carrier, key, value) {
    carrier[key] = value;
  },
};

const recordGetter: TextMapGetter<Record<string, string | string[] | undefined>> = {
  keys(carrier) {
    return Object.keys(carrier);
  },
  get(carrier, key) {
    const val = carrier[key] ?? carrier[key.toLowerCase()];
    return Array.isArray(val) ? val[0] : val;
  },
};

let activeSdk: NodeSDK | null = null;

/**
 * Initializes OpenTelemetry NodeSDK tracing with W3C traceparent propagation
 * and OTLP HTTP export. Safe no-op when disabled or running in unit tests
 * without an explicit endpoint.
 */
export function initTelemetry(options: TelemetryOptions = {}): TelemetryHandle {
  if (activeSdk) {
    return { shutdown: shutdownTelemetry };
  }

  const endpoint =
    options.otlpEndpoint ?? process.env['OTEL_EXPORTER_OTLP_ENDPOINT'] ?? undefined;
  const envEnabled = process.env['OTEL_ENABLED'];
  const enabled =
    options.enabled ??
    (envEnabled !== undefined
      ? envEnabled === 'true'
      : Boolean(endpoint && process.env['NODE_ENV'] !== 'test'));

  if (!enabled) {
    return {
      async shutdown(): Promise<void> {
        // No-op when telemetry is disabled.
      },
    };
  }

  const serviceName =
    options.serviceName ??
    process.env['OTEL_SERVICE_NAME'] ??
    process.env['SERVICE_NAME'] ??
    'streamlite-service';

  const tracesUrl = endpoint
    ? endpoint.endsWith('/v1/traces')
      ? endpoint
      : `${endpoint.replace(/\/+$/, '')}/v1/traces`
    : 'http://localhost:4318/v1/traces';

  const sdk = new NodeSDK({
    serviceName,
    traceExporter: new OTLPTraceExporter({
      url: tracesUrl,
      timeoutMillis: options.exporterTimeoutMillis ?? 2000,
    }),
    instrumentations: [
      getNodeAutoInstrumentations({
        '@opentelemetry/instrumentation-fs': { enabled: false },
      }),
    ],
  });

  sdk.start();
  activeSdk = sdk;

  return { shutdown: shutdownTelemetry };
}

export async function shutdownTelemetry(): Promise<void> {
  if (!activeSdk) return;
  const sdk = activeSdk;
  activeSdk = null;
  try {
    await sdk.shutdown();
  } catch (err) {
    // Telemetry export is best-effort; an offline collector must never crash graceful app shutdown.
    logger.warn({ err }, 'OpenTelemetry SDK shutdown completed with flush error');
  }
}

/**
 * Returns the active OpenTelemetry 32-hex traceId (or logger AsyncLocalStorage traceId fallback).
 */
export function getActiveTraceId(): string | undefined {
  const spanContext = trace.getActiveSpan()?.spanContext();
  if (spanContext?.traceId && !/^0+$/.test(spanContext.traceId)) {
    return spanContext.traceId;
  }
  return getContext()?.traceId;
}

/**
 * Bridges an active OTel traceId into the current @streamlite/logger AsyncLocalStorage context.
 */
export function syncTraceIdToLoggerContext(): string | undefined {
  const traceId = getActiveTraceId();
  const reqCtx = getContext();
  if (traceId && reqCtx && !reqCtx.traceId) {
    reqCtx.traceId = traceId;
  }
  return traceId;
}

/**
 * Injects W3C traceparent/tracestate headers from the active or given context into a header map.
 */
export function injectTraceHeaders(
  headers: Record<string, string> = {},
  ctx: Context = context.active(),
): Record<string, string> {
  propagation.inject(ctx, headers, recordSetter);
  return headers;
}

/**
 * Extracts W3C traceparent/tracestate headers from an incoming header map into an OTel Context.
 */
export function extractTraceContext(
  headers: Record<string, string | string[] | undefined>,
  parentCtx: Context = context.active(),
): Context {
  return propagation.extract(parentCtx, headers, recordGetter);
}

/**
 * Runs an async function inside a child OpenTelemetry span and syncs traceId to logger context.
 */
export async function withSpan<T>(
  tracerName: string,
  spanName: string,
  fn: (span: Span) => Promise<T>,
  parentCtx: Context = context.active(),
): Promise<T> {
  const tracer = trace.getTracer(tracerName);
  return tracer.startActiveSpan(spanName, {}, parentCtx, async (span) => {
    try {
      syncTraceIdToLoggerContext();
      return await fn(span);
    } finally {
      span.end();
    }
  });
}
