import { ProblemDetailsFilter } from '@streamlite/http';
import { bootstrapService } from '@streamlite/otel';
import { loadStreamingConfig } from './config.js';
import { StreamingModule } from './streaming.module.js';

const cfg = loadStreamingConfig();

await bootstrapService({
  serviceName: 'streaming-svc',
  module: StreamingModule.register({ streamingConfig: cfg }),
  port: cfg.httpPort,
  configureApp: (app) => {
    app.useGlobalFilters(new ProblemDetailsFilter());
  },
});
