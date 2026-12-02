import { Controller, Get, HttpCode, HttpStatus } from '@nestjs/common';
import { Public } from '@streamlite/authn';
import { UpstreamUnavailableError } from '../domain/errors.js';
import { StreamSlotService } from '../store/stream-slot.service.js';

@Controller()
@Public()
export class HealthController {
  constructor(private readonly streamSlots: StreamSlotService) {}

  @Get('healthz')
  @HttpCode(HttpStatus.OK)
  healthz(): { status: string } {
    return { status: 'ok' };
  }

  @Get('readyz')
  @HttpCode(HttpStatus.OK)
  async readyz(): Promise<{ status: string; redis: string }> {
    try {
      const ok = await this.streamSlots.ping();
      if (!ok) {
        throw new Error('Unexpected PING response');
      }
      return { status: 'ready', redis: 'ok' };
    } catch {
      throw new UpstreamUnavailableError('Redis stream store is unavailable');
    }
  }
}
