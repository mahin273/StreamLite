import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ZodValidationPipe } from '@streamlite/http';
import { AuthService } from '../domain/auth.service.js';
import { JwtAuthGuard } from '../security/jwt-auth.guard.js';
import { CurrentUser } from '../security/current-user.decorator.js';
import type { StreamLiteJwtPayload } from '../security/jwt.service.js';
import {
  CreateProfileDtoSchema,
  UpdateProfileDtoSchema,
  type CreateProfileDto,
  type UpdateProfileDto,
  type ProfileResponse,
} from './dto/profile.dto.js';

@Controller('profiles')
@UseGuards(JwtAuthGuard)
export class ProfilesController {
  constructor(private readonly authService: AuthService) {}

  @Get()
  @HttpCode(HttpStatus.OK)
  async listProfiles(@CurrentUser() user: StreamLiteJwtPayload): Promise<ProfileResponse[]> {
    return this.authService.listProfiles(user.sub);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async createProfile(
    @CurrentUser() user: StreamLiteJwtPayload,
    @Body(new ZodValidationPipe(CreateProfileDtoSchema)) dto: CreateProfileDto,
  ): Promise<ProfileResponse> {
    return this.authService.createProfile(user.sub, dto);
  }

  @Patch(':id')
  @HttpCode(HttpStatus.OK)
  async updateProfile(
    @CurrentUser() user: StreamLiteJwtPayload,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(UpdateProfileDtoSchema)) dto: UpdateProfileDto,
  ): Promise<ProfileResponse> {
    return this.authService.updateProfile(id, user.sub, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  async deleteProfile(
    @CurrentUser() user: StreamLiteJwtPayload,
    @Param('id') id: string,
  ): Promise<{ message: string }> {
    return this.authService.deleteProfile(id, user.sub);
  }
}
