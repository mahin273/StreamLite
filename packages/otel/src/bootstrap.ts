import { NestFactory } from '@nestjs/core';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { logger } from '@streamlite/logger';
import { initTelemetry } from './tracing.js';

export interface ServiceBootstrapOptions {
  serviceName: string;
  module: unknown;
  port: number;
  host?: string | undefined;
  configureApp?: ((app: NestFastifyApplication) => Promise<void> | void) | undefined;
  startWorkers?:
    | ((app: NestFastifyApplication) => Promise<(() => Promise<void>) | void> | (() => Promise<void>) | void)
    | undefined;
}

/**
 * Unified production entrypoint helper for StreamLite NestJS + Fastify microservices.
 * Initializes OpenTelemetry first, enables shutdown hooks, binds 0.0.0.0, and handles
 * SIGINT/SIGTERM/unhandledRejection cleanly.
 */
export async function bootstrapService(
  options: ServiceBootstrapOptions,
): Promise<NestFastifyApplication> {
  const telemetry = initTelemetry({ serviceName: options.serviceName });

  process.on('unhandledRejection', (reason) => {
    logger.fatal({ reason, service: options.serviceName }, 'Unhandled promise rejection; exiting');
    process.exit(1);
  });

  process.on('uncaughtException', (err) => {
    logger.fatal({ err, service: options.serviceName }, 'Uncaught exception; exiting');
    process.exit(1);
  });

  const app = await NestFactory.create<NestFastifyApplication>(
    options.module,
    new FastifyAdapter(),
    { logger: false },
  );

  if (options.configureApp) {
    await options.configureApp(app);
  }

  app.enableShutdownHooks();

  const stopWorkers = options.startWorkers ? await options.startWorkers(app) : undefined;
  const host = options.host ?? '0.0.0.0';

  let shuttingDown = false;
  const handleSignal = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal, service: options.serviceName }, 'Received shutdown signal');

    try {
      if (stopWorkers) {
        await stopWorkers();
      }
      await app.close();
      await telemetry.shutdown();
      process.exit(0);
    } catch (err) {
      logger.error({ err, signal, service: options.serviceName }, 'Error during graceful shutdown');
      process.exit(1);
    }
  };

  process.once('SIGTERM', () => void handleSignal('SIGTERM'));
  process.once('SIGINT', () => void handleSignal('SIGINT'));

  await app.listen(options.port, host);
  logger.info(
    { service: options.serviceName, host, port: options.port },
    'Microservice HTTP server listening',
  );

  return app;
}
