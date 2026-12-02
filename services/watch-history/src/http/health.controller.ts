import { Controller, Get, HttpCode, HttpStatus } from '@nestjs/common';
import { Public } from '@streamlite/authn';
import { AppError } from '@streamlite/http';
import { ProgressBufferStore } from '../store/progress-buffer.store.js';
import { WatchRepository } from '../store/watch.repository.js';

class ReadinessError extends AppError {
  constructor(detail: string) {
    super({
      statusCode: 503,
      title: 'Service Unavailable',
      detail,
      code: 'SERVICE_UNAVAILABLE',
      type: 'https://streamlite.dev/errors/service-unavailable',
    });
  }
}

@Controller()
@Public()
export class HealthController {
  constructor(
    private readonly repository: WatchRepository,
    private readonly bufferStore: ProgressBufferStore,
  ) {}

  @Get('healthz')
  @HttpCode(HttpStatus.OK)
  healthz(): { status: string } {
    return { status: 'ok' };
  }

  @Get('readyz')
  @HttpCode(HttpStatus.OK)
  async readyz(): Promise<{ status: string; postgres: string; redis: string }> {
    const dbOk = await this.repository.healthCheck().catch(() => false);
    if (!dbOk) {
      throw new ReadinessError('Watch PostgreSQL database is unavailable');
    }

    const redisOk = await this.bufferStore.ping().catch(() => false);
    return {
      status: 'ready',
      postgres: 'ok',
      redis: redisOk ? 'ok' : 'degraded',
    };
  }
}
