import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  CurrentUser,
  JwtAuthGuard,
  RequireProfile,
  type AuthenticatedUser,
} from '@streamlite/authn';
import { ForbiddenError, ZodValidationPipe } from '@streamlite/http';
import { HomeRecsService } from '../domain/home-recs.service.js';
import { TrendingService } from '../domain/trending.service.js';
import {
  HomeQuerySchema,
  SimilarQuerySchema,
  TrendingQuerySchema,
  type HomeQueryDto,
  type HomeRecsResponse,
  type SimilarQueryDto,
  type SimilarTitlesResponse,
  type TrendingQueryDto,
  type TrendingResponse,
} from './dto/recs.dto.js';

@Controller('recs')
@UseGuards(JwtAuthGuard)
@RequireProfile()
export class RecsController {
  constructor(
    private readonly trendingService: TrendingService,
    private readonly homeRecsService: HomeRecsService,
  ) {}

  @Get('home')
  @HttpCode(HttpStatus.OK)
  async getHome(
    @CurrentUser() user: AuthenticatedUser,
    @Query(new ZodValidationPipe(HomeQuerySchema)) query: HomeQueryDto,
  ): Promise<HomeRecsResponse> {
    if (!user.pid) {
      throw new ForbiddenError('Profile-scoped token is required');
    }
    const profileAge = typeof user.age === 'number' ? user.age : 0;
    const preferredGenres = query.genres
      ? query.genres
          .split(',')
          .map((g) => g.trim())
          .filter(Boolean)
      : undefined;

    return this.homeRecsService.getHomeRows({
      profileId: user.pid,
      profileAge,
      preferredGenres,
      limit: query.limit,
    });
  }

  @Get('similar/:titleId')
  @HttpCode(HttpStatus.OK)
  async getSimilar(
    @CurrentUser() user: AuthenticatedUser,
    @Param('titleId', new ParseUUIDPipe()) titleId: string,
    @Query(new ZodValidationPipe(SimilarQuerySchema)) query: SimilarQueryDto,
  ): Promise<SimilarTitlesResponse> {
    const profileAge = typeof user.age === 'number' ? user.age : 0;
    const items = await this.homeRecsService.getSimilarTitleIds({
      titleId,
      profileAge,
      limit: query.limit,
    });
    return { titleId, items };
  }

  @Get('trending')
  @HttpCode(HttpStatus.OK)
  async getTrending(
    @CurrentUser() user: AuthenticatedUser,
    @Query(new ZodValidationPipe(TrendingQuerySchema)) query: TrendingQueryDto,
  ): Promise<TrendingResponse> {
    const profileAge = typeof user.age === 'number' ? user.age : 0;
    const items = await this.trendingService.getTrendingIds({
      profileAge,
      genre: query.genre,
      limit: query.limit,
    });

    return {
      items,
      ...(query.genre ? { genre: query.genre } : {}),
    };
  }
}
