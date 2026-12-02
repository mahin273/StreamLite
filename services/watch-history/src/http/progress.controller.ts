import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Put,
  UseGuards,
} from '@nestjs/common';
import {
  CurrentUser,
  JwtAuthGuard,
  RequireProfile,
  type AuthenticatedUser,
} from '@streamlite/authn';
import { ZodValidationPipe } from '@streamlite/http';
import { ProgressService } from '../domain/progress.service.js';
import {
  PutProgressDtoSchema,
  type ProgressResponse,
  type PutProgressDto,
  type PutProgressResponse,
} from './dto/progress.dto.js';

@Controller('progress')
@UseGuards(JwtAuthGuard)
@RequireProfile()
export class ProgressController {
  constructor(private readonly progressService: ProgressService) {}

  @Put()
  @HttpCode(HttpStatus.OK)
  async recordProgress(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(PutProgressDtoSchema)) dto: PutProgressDto,
  ): Promise<PutProgressResponse> {
    return this.progressService.recordProgress(user, dto);
  }

  @Get(':videoId')
  @HttpCode(HttpStatus.OK)
  async getProgress(
    @CurrentUser() user: AuthenticatedUser,
    @Param('videoId', new ParseUUIDPipe()) videoId: string,
  ): Promise<ProgressResponse> {
    return this.progressService.getProgress(user, videoId);
  }
}
