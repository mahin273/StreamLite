import { Controller, Get, HttpCode, HttpStatus } from '@nestjs/common';
import { Public } from '@streamlite/authn';
import { AppError } from '@streamlite/http';
import { TrendingService } from '../domain/trending.service.js';
import { RecoRepository } from '../store/reco.repository.js';

class RecoReadinessError extends AppError {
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
    private readonly repository: RecoRepository,
    private readonly trendingService: TrendingService,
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
      throw new RecoReadinessError('Recommendation PostgreSQL database is unavailable');
    }
    const redisOk = await this.trendingService.pingRedis().catch(() => false);
    if (!redisOk) {
      throw new RecoReadinessError('Recommendation Redis store is unavailable');
    }
    return { status: 'ready', postgres: 'ok', redis: 'ok' };
  }
}
