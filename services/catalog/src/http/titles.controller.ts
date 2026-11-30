import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  CurrentUser,
  JwtAuthGuard,
  RequireEmailVerified,
  Roles,
  type AuthenticatedUser,
} from '@streamlite/authn';
import type { PaginatedResponse } from '@streamlite/contracts';
import { ZodValidationPipe } from '@streamlite/http';
import { CatalogService } from '../domain/catalog.service.js';
import {
  CreateEpisodeDtoSchema,
  CreateImageUploadDtoSchema,
  CreateSeasonDtoSchema,
  CreateTitleDtoSchema,
  ListTitlesQuerySchema,
  SearchTitlesQuerySchema,
  UpdateTitleDtoSchema,
  type CreateEpisodeDto,
  type CreateImageUploadDto,
  type CreateSeasonDto,
  type CreateTitleDto,
  type ListTitlesQueryDto,
  type PresignedUploadResponse,
  type SearchTitlesQueryDto,
  type SeasonWithEpisodesResponse,
  type TitleResponse,
  type UpdateTitleDto,
  type VideoResponse,
} from './dto/catalog.dto.js';
import { applyCatalogCacheHeaders } from './etag.helper.js';

@Controller('titles')
@UseGuards(JwtAuthGuard)
export class TitlesController {
  constructor(private readonly catalogService: CatalogService) {}

  @Get()
  @HttpCode(HttpStatus.OK)
  async listTitles(
    @CurrentUser() user: AuthenticatedUser,
    @Query(new ZodValidationPipe(ListTitlesQuerySchema)) query: ListTitlesQueryDto,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ): Promise<PaginatedResponse<TitleResponse> | void> {
    const result = await this.catalogService.listTitles(query, user);
    if (applyCatalogCacheHeaders(req, res, result)) {
      res.code(HttpStatus.NOT_MODIFIED).send();
      return;
    }
    return result;
  }

  @Get('search')
  @HttpCode(HttpStatus.OK)
  async searchTitles(
    @CurrentUser() user: AuthenticatedUser,
    @Query(new ZodValidationPipe(SearchTitlesQuerySchema)) query: SearchTitlesQueryDto,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ): Promise<TitleResponse[] | void> {
    const result = await this.catalogService.searchTitles(query, user);
    if (applyCatalogCacheHeaders(req, res, result)) {
      res.code(HttpStatus.NOT_MODIFIED).send();
      return;
    }
    return result;
  }

  @Get('by-slug/:slug')
  @HttpCode(HttpStatus.OK)
  async getTitleBySlug(
    @CurrentUser() user: AuthenticatedUser,
    @Param('slug') slug: string,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ): Promise<TitleResponse | void> {
    const result = await this.catalogService.getTitleBySlug(slug, user);
    if (applyCatalogCacheHeaders(req, res, result)) {
      res.code(HttpStatus.NOT_MODIFIED).send();
      return;
    }
    return result;
  }

  @Get(':id/episodes')
  @HttpCode(HttpStatus.OK)
  async getTitleEpisodes(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ): Promise<SeasonWithEpisodesResponse[] | void> {
    const result = await this.catalogService.getTitleEpisodes(id, user);
    if (applyCatalogCacheHeaders(req, res, result)) {
      res.code(HttpStatus.NOT_MODIFIED).send();
      return;
    }
    return result;
  }

  @Get(':id')
  @HttpCode(HttpStatus.OK)
  async getTitleById(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ): Promise<TitleResponse | void> {
    const result = await this.catalogService.getTitleById(id, user);
    if (applyCatalogCacheHeaders(req, res, result)) {
      res.code(HttpStatus.NOT_MODIFIED).send();
      return;
    }
    return result;
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Roles('creator', 'admin')
  @RequireEmailVerified()
  async createTitle(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(CreateTitleDtoSchema)) dto: CreateTitleDto,
  ): Promise<TitleResponse> {
    return this.catalogService.createTitle(dto, user);
  }

  @Patch(':id')
  @HttpCode(HttpStatus.OK)
  @Roles('creator', 'admin')
  @RequireEmailVerified()
  async updateTitle(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(UpdateTitleDtoSchema)) dto: UpdateTitleDto,
  ): Promise<TitleResponse> {
    return this.catalogService.updateTitle(id, dto, user);
  }

  @Post(':id/seasons')
  @HttpCode(HttpStatus.CREATED)
  @Roles('creator', 'admin')
  @RequireEmailVerified()
  async createSeason(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(CreateSeasonDtoSchema)) dto: CreateSeasonDto,
  ): Promise<SeasonWithEpisodesResponse> {
    return this.catalogService.createSeason(id, dto, user);
  }

  @Post(':id/episodes')
  @HttpCode(HttpStatus.CREATED)
  @Roles('creator', 'admin')
  @RequireEmailVerified()
  async createEpisode(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(CreateEpisodeDtoSchema)) dto: CreateEpisodeDto,
  ): Promise<VideoResponse> {
    return this.catalogService.createEpisode(id, dto, user);
  }

  @Post(':id/images')
  @HttpCode(HttpStatus.OK)
  @Roles('creator', 'admin')
  @RequireEmailVerified()
  async requestImageUpload(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(CreateImageUploadDtoSchema)) dto: CreateImageUploadDto,
  ): Promise<PresignedUploadResponse> {
    return this.catalogService.requestImageUpload(id, dto, user);
  }

  @Post(':id/publish')
  @HttpCode(HttpStatus.OK)
  @Roles('creator', 'admin')
  @RequireEmailVerified()
  async publishTitle(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<TitleResponse> {
    return this.catalogService.publishTitle(id, user);
  }

  @Post(':id/archive')
  @HttpCode(HttpStatus.OK)
  @Roles('creator', 'admin')
  @RequireEmailVerified()
  async archiveTitle(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<TitleResponse> {
    return this.catalogService.archiveTitle(id, user);
  }
}
