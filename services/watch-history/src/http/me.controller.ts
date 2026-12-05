import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  CurrentUser,
  JwtAuthGuard,
  RequireProfile,
  type AuthenticatedUser,
} from '@streamlite/authn';
import {
  CursorPaginationQuerySchema,
  type CursorPaginationQuery,
  type PaginatedResponse,
} from '@streamlite/contracts';
import { ZodValidationPipe } from '@streamlite/http';
import { LibraryService } from '../domain/library.service.js';
import {
  ContinueWatchingQuerySchema,
  PutRatingDtoSchema,
  type ContinueWatchingItem,
  type ContinueWatchingQueryDto,
  type MyListItem,
  type PutRatingDto,
  type RatingResponse,
  type WatchHistoryItem,
} from './dto/library.dto.js';

@Controller('me')
@UseGuards(JwtAuthGuard)
@RequireProfile()
export class MeController {
  constructor(private readonly libraryService: LibraryService) {}

  @Get('continue-watching')
  @HttpCode(HttpStatus.OK)
  async getContinueWatching(
    @CurrentUser() user: AuthenticatedUser,
    @Query(new ZodValidationPipe(ContinueWatchingQuerySchema)) query: ContinueWatchingQueryDto,
  ): Promise<ContinueWatchingItem[]> {
    return this.libraryService.getContinueWatching(user, query.limit);
  }

  @Get('history')
  @HttpCode(HttpStatus.OK)
  async listHistory(
    @CurrentUser() user: AuthenticatedUser,
    @Query(new ZodValidationPipe(CursorPaginationQuerySchema)) query: CursorPaginationQuery,
  ): Promise<PaginatedResponse<WatchHistoryItem>> {
    return this.libraryService.listHistory(user, query.limit, query.cursor);
  }

  @Delete('history/:videoId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteHistoryItem(
    @CurrentUser() user: AuthenticatedUser,
    @Param('videoId', new ParseUUIDPipe()) videoId: string,
  ): Promise<void> {
    await this.libraryService.deleteHistoryItem(user, videoId);
  }

  @Delete('history')
  @HttpCode(HttpStatus.NO_CONTENT)
  async clearHistory(@CurrentUser() user: AuthenticatedUser): Promise<void> {
    await this.libraryService.clearHistory(user);
  }

  @Get('list')
  @HttpCode(HttpStatus.OK)
  async getMyList(
    @CurrentUser() user: AuthenticatedUser,
    @Query(new ZodValidationPipe(CursorPaginationQuerySchema)) query: CursorPaginationQuery,
  ): Promise<PaginatedResponse<MyListItem>> {
    return this.libraryService.getMyList(user, query.limit, query.cursor);
  }

  @Put('list/:titleId')
  @HttpCode(HttpStatus.OK)
  async addToMyList(
    @CurrentUser() user: AuthenticatedUser,
    @Param('titleId', new ParseUUIDPipe()) titleId: string,
  ): Promise<MyListItem> {
    return this.libraryService.addToMyList(user, titleId);
  }

  @Delete('list/:titleId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async removeFromMyList(
    @CurrentUser() user: AuthenticatedUser,
    @Param('titleId', new ParseUUIDPipe()) titleId: string,
  ): Promise<void> {
    await this.libraryService.removeFromMyList(user, titleId);
  }

  @Put('ratings/:titleId')
  @HttpCode(HttpStatus.OK)
  async setRating(
    @CurrentUser() user: AuthenticatedUser,
    @Param('titleId', new ParseUUIDPipe()) titleId: string,
    @Body(new ZodValidationPipe(PutRatingDtoSchema)) dto: PutRatingDto,
  ): Promise<RatingResponse> {
    return this.libraryService.setRating(user, titleId, dto.value);
  }

  @Delete('ratings/:titleId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async removeRating(
    @CurrentUser() user: AuthenticatedUser,
    @Param('titleId', new ParseUUIDPipe()) titleId: string,
  ): Promise<void> {
    await this.libraryService.removeRating(user, titleId);
  }
}
