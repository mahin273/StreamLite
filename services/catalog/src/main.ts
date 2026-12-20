import { type MicroserviceOptions, Transport } from '@nestjs/microservices';
import type pg from 'pg';
import { EventTopics, KafkaEventBus } from '@streamlite/events';
import { ProblemDetailsFilter } from '@streamlite/http';
import { bootstrapService } from '@streamlite/otel';
import { OutboxRelay } from '@streamlite/outbox';
import { ProtoPackages, getProtoPath } from '@streamlite/proto-gen';
import { CatalogModule } from './catalog.module.js';
import { CATALOG_CONFIG, type CatalogConfig, loadCatalogConfig } from './config.js';
import { CatalogEventsHandler } from './events/catalog-events.handler.js';
import { CATALOG_POOL } from './store/database.js';

const cfg = loadCatalogConfig();

await bootstrapService({
  serviceName: 'catalog-svc',
  module: CatalogModule.register({ catalogConfig: cfg }),
  port: cfg.httpPort,
  configureApp: async (app) => {
    app.useGlobalFilters(new ProblemDetailsFilter());
    const resolved = app.get<CatalogConfig>(CATALOG_CONFIG);
    app.connectMicroservice<MicroserviceOptions>({
      transport: Transport.GRPC,
      options: {
        package: ProtoPackages.CATALOG_V1,
        protoPath: getProtoPath('catalog', 'v1'),
        url: resolved.grpcUrl,
      },
    });
    await app.startAllMicroservices();
  },
  startWorkers: async (app) => {
    const pool = app.get<pg.Pool>(CATALOG_POOL);
    const handler = app.get(CatalogEventsHandler);
    const bus = new KafkaEventBus({ clientId: 'catalog-svc' });
    await bus.connectProducer();

    const relay = new OutboxRelay({ pool, bus, pollIntervalMs: 500 });
    relay.start();

    const consumer = bus.createConsumer({ groupId: 'catalog-svc' });
    await consumer.connect();
    await consumer.subscribe([
      EventTopics.VIDEO_UPLOADED,
      EventTopics.VIDEO_TRANSCODED,
      EventTopics.VIDEO_TRANSCODE_FAILED,
      EventTopics.USER_DELETED,
    ]);
    await consumer.run(async (envelope, ctx) => {
      switch (ctx.topic) {
        case EventTopics.VIDEO_UPLOADED:
          await handler.handleVideoUploaded(envelope);
          break;
        case EventTopics.VIDEO_TRANSCODED:
          await handler.handleVideoTranscoded(envelope);
          break;
        case EventTopics.VIDEO_TRANSCODE_FAILED:
          await handler.handleVideoTranscodeFailed(envelope);
          break;
        case EventTopics.USER_DELETED:
          await handler.handleUserDeleted(envelope);
          break;
      }
    });

    return async () => {
      await relay.stop();
      await consumer.disconnect();
      await bus.disconnect();
    };
  },
});
