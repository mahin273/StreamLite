import { Controller, Get, HttpCode, HttpStatus, Query, UseGuards } from '@nestjs/common';
import {
  CurrentUser,
  JwtAuthGuard,
  RequireProfile,
  type AuthenticatedUser,
} from '@streamlite/authn';
import { ZodValidationPipe } from '@streamlite/http';
import { TrendingService } from '../domain/trending.service.js';
import {
  TrendingQuerySchema,
  type TrendingQueryDto,
  type TrendingResponse,
} from './dto/recs.dto.js';

@Controller('recs')
@UseGuards(JwtAuthGuard)
@RequireProfile()
export class RecsController {
  constructor(private readonly trendingService: TrendingService) {}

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
