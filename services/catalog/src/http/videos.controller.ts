import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  CurrentUser,
  JwtAuthGuard,
  RequireEmailVerified,
  Roles,
  type AuthenticatedUser,
} from '@streamlite/authn';
import { ZodValidationPipe } from '@streamlite/http';
import { CatalogService } from '../domain/catalog.service.js';
import {
  CreateSubtitleUploadDtoSchema,
  type CreateSubtitleUploadDto,
  type PresignedUploadResponse,
} from './dto/catalog.dto.js';

@Controller('videos')
@UseGuards(JwtAuthGuard)
export class VideosController {
  constructor(private readonly catalogService: CatalogService) {}

  @Post(':id/subtitles')
  @HttpCode(HttpStatus.OK)
  @Roles('creator', 'admin')
  @RequireEmailVerified()
  async requestSubtitleUpload(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(CreateSubtitleUploadDtoSchema)) dto: CreateSubtitleUploadDto,
  ): Promise<PresignedUploadResponse> {
    return this.catalogService.requestSubtitleUpload(id, dto, user);
  }
}
