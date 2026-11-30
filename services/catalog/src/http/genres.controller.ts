import { Controller, Get, HttpCode, HttpStatus, Req, Res, UseGuards } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { CurrentUser, JwtAuthGuard, type AuthenticatedUser } from '@streamlite/authn';
import { CatalogService } from '../domain/catalog.service.js';
import { applyCatalogCacheHeaders } from './etag.helper.js';

@Controller('genres')
@UseGuards(JwtAuthGuard)
export class GenresController {
  constructor(private readonly catalogService: CatalogService) {}

  @Get()
  @HttpCode(HttpStatus.OK)
  async listGenres(
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ): Promise<{ genres: string[] } | void> {
    const genres = await this.catalogService.getGenres(user);
    const body = { genres };
    if (applyCatalogCacheHeaders(req, res, body)) {
      res.code(HttpStatus.NOT_MODIFIED).send();
      return;
    }
    return body;
  }
}
