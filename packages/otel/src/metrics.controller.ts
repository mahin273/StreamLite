import { Controller, Get, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { Public } from '@streamlite/authn';
import { MetricsRegistry } from './metrics.registry.js';

@Controller()
@Public()
export class MetricsController {
  constructor(private readonly metrics: MetricsRegistry) {}

  @Get('metrics')
  async getMetrics(@Res() reply: FastifyReply): Promise<FastifyReply> {
    const payload = await this.metrics.getMetricsText();
    return reply
      .code(200)
      .header('content-type', this.metrics.getContentType())
      .send(payload);
  }
}
