import { Controller, Get, HttpCode, HttpStatus, Inject, ServiceUnavailableException } from '@nestjs/common';
import type pg from 'pg';
import { Public } from '@streamlite/authn';
import { TRANSCODER_POOL } from '../store/database.js';

@Controller()
@Public()
export class HealthController {
  constructor(@Inject(TRANSCODER_POOL) private readonly pool: pg.Pool) {}

  @Get('healthz')
  @HttpCode(HttpStatus.OK)
  healthz(): { status: string } {
    return { status: 'ok' };
  }

  @Get('readyz')
  @HttpCode(HttpStatus.OK)
  async readyz(): Promise<{ status: string; postgres: string }> {
    try {
      await this.pool.query('SELECT 1');
      return { status: 'ready', postgres: 'ok' };
    } catch {
      throw new ServiceUnavailableException('Transcoder database is unavailable');
    }
  }
}
