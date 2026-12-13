import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { type AddressInfo } from 'node:net';
import {
  Controller,
  Get,
  InternalServerErrorException,
  Module,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { AuthnModule, Public } from '@streamlite/authn';
import { getContext, runWithContext } from '@streamlite/logger';
import {
  MetricsRegistry,
  OtelMetricsModule,
  extractTraceContext,
  getActiveTraceId,
  initTelemetry,
  injectTraceHeaders,
  withSpan,
} from '../index.js';

@Controller('titles')
@Public()
class TestTitlesController {
  @Get(':id')
  getTitle(): { ok: boolean } {
    return { ok: true };
  }

  @Get('fail/boom')
  explode(): never {
    throw new InternalServerErrorException('boom');
  }
}

@Module({
  imports: [
    AuthnModule.register({
      jwksUrl: 'http://127.0.0.1:65530/.well-known/jwks.json',
      issuer: 'test-issuer',
      audience: 'test-audience',
    }),
    OtelMetricsModule.register({ serviceName: 'catalog-test' }),
  ],
  controllers: [TestTitlesController],
})
class TestAppModule {}

describe('@streamlite/otel Package', () => {
  it('isolates prom-client registries per service instance and tracks RED + default + domain metrics', async () => {
    const regA = new MetricsRegistry({ serviceName: 'svc-a' });
    const regB = new MetricsRegistry({ serviceName: 'svc-b' });

    try {
      regA.transcodeQueueDepth.set(7);
      regA.playbackAuthorizationsTotal.inc({ result: 'allowed' });
      regB.loginFailuresTotal.inc({ reason: 'locked' });

      const textA = await regA.getMetricsText();
      const textB = await regB.getMetricsText();

      assert.match(textA, /transcode_queue_depth\{service="svc-a"\} 7/);
      assert.match(textA, /playback_authorizations_total\{result="allowed",service="svc-a"\} 1/);
      assert.match(textA, /nodejs_eventloop_lag_p99_seconds/);

      assert.match(textB, /login_failures_total\{reason="locked",service="svc-b"\} 1/);
      assert.doesNotMatch(textB, /transcode_queue_depth\{service="svc-a"\} 7/);
    } finally {
      regA.clear();
      regB.clear();
    }
  });

  it('records normalized route template RED metrics and exposes @Public() /metrics endpoint', async () => {
    const app = await NestFactory.create<NestFastifyApplication>(
      TestAppModule,
      new FastifyAdapter(),
      { logger: false },
    );

    try {
      await app.init();
      await app.getHttpAdapter().getInstance().ready();

      const okRes = await app.inject({ method: 'GET', url: '/titles/11111111-2222-3333-4444-555555555555' });
      assert.equal(okRes.statusCode, 200);

      const errRes = await app.inject({ method: 'GET', url: '/titles/fail/boom' });
      assert.equal(errRes.statusCode, 500);

      const metricsRes = await app.inject({ method: 'GET', url: '/metrics' });
      assert.equal(metricsRes.statusCode, 200);
      assert.match(String(metricsRes.headers['content-type']), /text\/plain/);

      const body = metricsRes.body;
      assert.match(
        body,
        /streamlite_http_requests_total\{method="GET",route="\/titles\/:id",status_code="200",service="catalog-test"\} 1/,
      );
      assert.match(
        body,
        /streamlite_http_errors_total\{method="GET",route="\/titles\/fail\/boom",status_code="500",service="catalog-test"\} 1/,
      );
      assert.doesNotMatch(body, /11111111-2222-3333-4444-555555555555/);
      assert.match(body, /nodejs_eventloop_lag_p99_seconds/);
    } finally {
      await app.close();
    }
  });

  it('propagates W3C traceparent headers, exports spans over OTLP HTTP, and bridges active traceId to logger AsyncLocalStorage', async () => {
    const disabledHandle = initTelemetry({ enabled: false, serviceName: 'disabled-test' });
    await disabledHandle.shutdown();

    let receivedOtlpExports = 0;
    const mockCollector = createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        if (req.url === '/v1/traces') {
          receivedOtlpExports += 1;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{}');
      });
    });

    await new Promise<void>((resolve) => mockCollector.listen(0, '127.0.0.1', resolve));
    const port = (mockCollector.address() as AddressInfo).port;

    const handle = initTelemetry({
      serviceName: 'otel-trace-test',
      otlpEndpoint: `http://127.0.0.1:${port}`,
      enabled: true,
    });

    try {
      const incomingTraceId = '4bf92f3577b34da6a3ce929d0e0e4736';
      const parentCtx = extractTraceContext({
        traceparent: `00-${incomingTraceId}-00f067aa0ba902b7-01`,
      });

      await runWithContext({ requestId: 'req-123' }, async () => {
        await withSpan(
          'test-tracer',
          'child-operation',
          async () => {
            assert.equal(getActiveTraceId(), incomingTraceId);
            assert.equal(getContext()?.traceId, incomingTraceId);

            const outgoing = injectTraceHeaders();
            assert.match(
              outgoing['traceparent'] ?? '',
              new RegExp(`^00-${incomingTraceId}-[a-f0-9]{16}-01$`),
            );
          },
          parentCtx,
        );
      });
    } finally {
      await handle.shutdown();
      mockCollector.closeAllConnections?.();
      await new Promise<void>((resolve) => mockCollector.close(() => resolve()));
    }

    assert.ok(receivedOtlpExports >= 1, 'Expected at least one OTLP HTTP trace export on shutdown');
  });
});
