import {
  Body,
  Controller,
  Delete,
  Get,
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
import { UploadService } from '../domain/upload.service.js';
import {
  CompleteUploadDtoSchema,
  CreateUploadDtoSchema,
  PresignPartsDtoSchema,
  type CompleteUploadDto,
  type CompleteUploadResponse,
  type CreateUploadDto,
  type CreateUploadResponse,
  type PresignPartsDto,
  type PresignPartsResponse,
  type UploadStatusResponse,
} from './dto/upload.dto.js';

@Controller('uploads')
@UseGuards(JwtAuthGuard)
@Roles('creator', 'admin')
@RequireEmailVerified()
export class UploadsController {
  constructor(private readonly uploadService: UploadService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async createUpload(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(CreateUploadDtoSchema)) dto: CreateUploadDto,
  ): Promise<CreateUploadResponse> {
    return this.uploadService.createUpload(user, dto);
  }

  @Get(':id')
  @HttpCode(HttpStatus.OK)
  async getUploadStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<UploadStatusResponse> {
    return this.uploadService.getUploadStatus(id, user);
  }

  @Post(':id/parts')
  @HttpCode(HttpStatus.OK)
  async presignParts(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(PresignPartsDtoSchema)) dto: PresignPartsDto,
  ): Promise<PresignPartsResponse> {
    return this.uploadService.presignParts(id, user, dto);
  }

  @Post(':id/complete')
  @HttpCode(HttpStatus.OK)
  async completeUpload(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(CompleteUploadDtoSchema)) dto: CompleteUploadDto,
  ): Promise<CompleteUploadResponse> {
    return this.uploadService.completeUpload(id, user, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  async abortUpload(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<{ uploadId: string; status: string }> {
    return this.uploadService.abortUpload(id, user);
  }
}
