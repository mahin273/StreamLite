import type pg from 'pg';
import { KafkaEventBus } from '@streamlite/events';
import { ProblemDetailsFilter } from '@streamlite/http';
import { bootstrapService } from '@streamlite/otel';
import { OutboxRelay } from '@streamlite/outbox';
import { loadUploadConfig } from './config.js';
import { UPLOAD_POOL } from './store/database.js';
import { UploadModule } from './upload.module.js';

const cfg = loadUploadConfig();

await bootstrapService({
  serviceName: 'upload-svc',
  module: UploadModule.register({ uploadConfig: cfg }),
  port: cfg.httpPort,
  configureApp: (app) => {
    app.useGlobalFilters(new ProblemDetailsFilter());
  },
  startWorkers: async (app) => {
    const pool = app.get<pg.Pool>(UPLOAD_POOL);
    const bus = new KafkaEventBus({ clientId: 'upload-svc' });
    await bus.connectProducer();

    const relay = new OutboxRelay({ pool, bus, pollIntervalMs: 500 });
    relay.start();

    return async () => {
      await relay.stop();
      await bus.disconnect();
    };
  },
});
