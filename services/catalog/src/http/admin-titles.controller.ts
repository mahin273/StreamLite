import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser, JwtAuthGuard, Roles, type AuthenticatedUser } from '@streamlite/authn';
import { ZodValidationPipe } from '@streamlite/http';
import { CatalogService } from '../domain/catalog.service.js';
import { SetFeaturedDtoSchema, type SetFeaturedDto, type TitleResponse } from './dto/catalog.dto.js';

@Controller('admin/titles')
@UseGuards(JwtAuthGuard)
export class AdminTitlesController {
  constructor(private readonly catalogService: CatalogService) {}

  @Patch(':id/featured')
  @HttpCode(HttpStatus.OK)
  @Roles('admin')
  async setFeatured(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(SetFeaturedDtoSchema)) dto: SetFeaturedDto,
  ): Promise<TitleResponse> {
    return this.catalogService.setFeatured(id, dto.featured, admin);
  }
}
