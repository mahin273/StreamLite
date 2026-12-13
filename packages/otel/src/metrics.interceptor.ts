import {
  HttpException,
  HttpStatus,
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Observable, catchError, finalize, throwError } from 'rxjs';
import { MetricsRegistry } from './metrics.registry.js';
import { syncTraceIdToLoggerContext } from './tracing.js';

/**
 * Resolves a bounded, low-cardinality route label from Fastify's matched template
 * instead of raw req.url so arbitrary path parameters or 404 probes never explode cardinality.
 */
export function resolveRouteLabel(request: FastifyRequest): string {
  const template = request.routeOptions?.url;
  if (template && template.length > 0) {
    return template;
  }
  return 'unmatched';
}

@Injectable()
export class HttpMetricsInterceptor implements NestInterceptor {
  constructor(private readonly metrics: MetricsRegistry) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }

    const http = context.switchToHttp();
    const request = http.getRequest<FastifyRequest>();
    const reply = http.getResponse<FastifyReply>();
    const startNs = process.hrtime.bigint();
    const route = resolveRouteLabel(request);
    let capturedErrorStatus: number | undefined;

    syncTraceIdToLoggerContext();

    // Avoid polluting RED latency distributions with scraper calls to /metrics.
    if (route === '/metrics' || route === '/healthz' || route === '/readyz') {
      return next.handle();
    }

    return next.handle().pipe(
      catchError((err: unknown) => {
        if (err instanceof HttpException) {
          capturedErrorStatus = err.getStatus();
        } else {
          capturedErrorStatus = HttpStatus.INTERNAL_SERVER_ERROR;
        }
        return throwError(() => err);
      }),
      finalize(() => {
        const durationSeconds = Number(process.hrtime.bigint() - startNs) / 1e9;
        const statusCode = capturedErrorStatus ?? reply.statusCode ?? HttpStatus.OK;

        this.metrics.observeHttpRequest({
          method: request.method,
          route,
          statusCode,
          durationSeconds,
        });
      }),
    );
  }
}
