import type pg from 'pg';
import { EventTopics, KafkaEventBus } from '@streamlite/events';
import { ProblemDetailsFilter } from '@streamlite/http';
import { bootstrapService } from '@streamlite/otel';
import { OutboxRelay } from '@streamlite/outbox';
import { loadTranscoderConfig } from './config.js';
import { VideoUploadedConsumer } from './events/video-uploaded.consumer.js';
import { TRANSCODER_POOL } from './store/database.js';
import { TranscoderModule } from './transcoder.module.js';
import { TranscoderWorker } from './worker/transcoder-worker.js';

const cfg = loadTranscoderConfig();
const httpPort = Number(process.env['TRANSCODER_HTTP_PORT'] || 3007);

await bootstrapService({
  serviceName: 'transcoder-svc',
  module: TranscoderModule.register({ transcoderConfig: cfg }),
  port: httpPort,
  configureApp: (app) => {
    app.useGlobalFilters(new ProblemDetailsFilter());
  },
  startWorkers: async (app) => {
    const pool = app.get<pg.Pool>(TRANSCODER_POOL);
    const consumerHandler = app.get(VideoUploadedConsumer);
    const worker = app.get(TranscoderWorker);

    const bus = new KafkaEventBus({ clientId: 'transcoder-svc' });
    await bus.connectProducer();

    const relay = new OutboxRelay({ pool, bus, pollIntervalMs: 500 });
    relay.start();

    const consumer = bus.createConsumer({ groupId: 'transcoder-svc' });
    await consumer.connect();
    await consumer.subscribe([EventTopics.VIDEO_UPLOADED]);
    await consumer.run(async (envelope) => {
      await consumerHandler.handleMessage(envelope);
    });

    worker.start();

    return async () => {
      await worker.stop();
      await relay.stop();
      await consumer.disconnect();
      await bus.disconnect();
    };
  },
});
