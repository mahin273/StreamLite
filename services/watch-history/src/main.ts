import { type MicroserviceOptions, Transport } from '@nestjs/microservices';
import type pg from 'pg';
import { EventTopics, KafkaEventBus } from '@streamlite/events';
import { ProblemDetailsFilter } from '@streamlite/http';
import { bootstrapService } from '@streamlite/otel';
import { OutboxRelay } from '@streamlite/outbox';
import { ProtoPackages, getProtoPath } from '@streamlite/proto-gen';
import { WATCH_CONFIG, type WatchConfig, loadWatchConfig } from './config.js';
import { WatchEventsHandler } from './events/watch-events.handler.js';
import { WATCH_POOL } from './store/database.js';
import { WatchHistoryModule } from './watch-history.module.js';

const cfg = loadWatchConfig();

await bootstrapService({
  serviceName: 'watch-history-svc',
  module: WatchHistoryModule.register({ watchConfig: cfg }),
  port: cfg.httpPort,
  configureApp: async (app) => {
    app.useGlobalFilters(new ProblemDetailsFilter());
    const resolved = app.get<WatchConfig>(WATCH_CONFIG);
    app.connectMicroservice<MicroserviceOptions>({
      transport: Transport.GRPC,
      options: {
        package: ProtoPackages.WATCH_V1,
        protoPath: getProtoPath('watch', 'v1'),
        url: resolved.grpcUrl,
      },
    });
    await app.startAllMicroservices();
  },
  startWorkers: async (app) => {
    const pool = app.get<pg.Pool>(WATCH_POOL);
    const handler = app.get(WatchEventsHandler);
    const bus = new KafkaEventBus({ clientId: 'watch-history-svc' });
    await bus.connectProducer();

    const relay = new OutboxRelay({ pool, bus, pollIntervalMs: 500 });
    relay.start();

    const consumer = bus.createConsumer({ groupId: 'watch-history-svc' });
    await consumer.connect();
    await consumer.subscribe([EventTopics.USER_DELETED]);
    await consumer.run(async (envelope, ctx) => {
      if (ctx.topic === EventTopics.USER_DELETED) {
        await handler.handleUserDeleted(envelope);
      }
    });

    return async () => {
      await relay.stop();
      await consumer.disconnect();
      await bus.disconnect();
    };
  },
});
