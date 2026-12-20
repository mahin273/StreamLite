import fastifyCookie from '@fastify/cookie';
import { ProblemDetailsFilter } from '@streamlite/http';
import { logger } from '@streamlite/logger';
import { bootstrapService } from '@streamlite/otel';
import { AuthModule, AUTH_CONFIG } from './auth.module.js';
import type { AuthConfig } from './config.js';
import { EmailService } from './email/email.service.js';
import type { AuthDatabase } from './store/database.js';
import { AUTH_DATABASE } from './store/user.repository.js';

const tempConfig = (await import('./config.js')).loadAuthConfig();

await bootstrapService({
  serviceName: 'auth-svc',
  module: AuthModule.register({ authConfig: tempConfig }),
  port: tempConfig.port,
  configureApp: async (app) => {
    await app.register(fastifyCookie as never);
    app.useGlobalFilters(new ProblemDetailsFilter());
  },
  startWorkers: (app) => {
    const authDb = app.get<AuthDatabase>(AUTH_DATABASE);
    const emailService = app.get(EmailService);
    const cfg = app.get<AuthConfig>(AUTH_CONFIG);
    let stopped = false;

    const interval = setInterval(() => {
      if (stopped) return;
      void emailService.processOutboxBatch(authDb, 20).catch((err) => {
        logger.warn({ err, service: cfg.port }, 'Auth email outbox sweep failed');
      });
    }, 1000);
    interval.unref?.();

    return async () => {
      stopped = true;
      clearInterval(interval);
    };
  },
});
