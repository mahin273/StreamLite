import { EventTopics, KafkaEventBus } from '@streamlite/events';
import { ProblemDetailsFilter } from '@streamlite/http';
import { bootstrapService } from '@streamlite/otel';
import { loadRecoConfig } from './config.js';
import { RecoEventsHandler } from './events/reco-events.handler.js';
import { RecommendationModule } from './recommendation.module.js';

const cfg = loadRecoConfig();

await bootstrapService({
  serviceName: 'recommendation-svc',
  module: RecommendationModule.register({ recoConfig: cfg }),
  port: cfg.httpPort,
  configureApp: (app) => {
    app.useGlobalFilters(new ProblemDetailsFilter());
  },
  startWorkers: async (app) => {
    const handler = app.get(RecoEventsHandler);
    const bus = new KafkaEventBus({ clientId: 'recommendation-svc' });
    await bus.connectProducer();

    const consumer = bus.createConsumer({ groupId: 'recommendation-svc' });
    await consumer.connect();
    await consumer.subscribe([
      EventTopics.TITLE_PUBLISHED,
      EventTopics.TITLE_UPDATED,
      EventTopics.TITLE_ARCHIVED,
      EventTopics.WATCH_EVENTS,
      EventTopics.RATING_CHANGED,
      EventTopics.MYLIST_CHANGED,
      EventTopics.USER_DELETED,
    ]);
    await consumer.run(async (envelope, ctx) => {
      switch (ctx.topic) {
        case EventTopics.TITLE_PUBLISHED:
          await handler.handleTitlePublished(envelope);
          break;
        case EventTopics.TITLE_UPDATED:
          await handler.handleTitleUpdated(envelope);
          break;
        case EventTopics.TITLE_ARCHIVED:
          await handler.handleTitleArchived(envelope);
          break;
        case EventTopics.WATCH_EVENTS:
          await handler.handleWatchEvent(envelope);
          break;
        case EventTopics.RATING_CHANGED:
          await handler.handleRatingChanged(envelope);
          break;
        case EventTopics.MYLIST_CHANGED:
          await handler.handleMyListChanged(envelope);
          break;
        case EventTopics.USER_DELETED:
          await handler.handleUserDeleted(envelope);
          break;
      }
    });

    return async () => {
      await consumer.disconnect();
      await bus.disconnect();
    };
  },
});
