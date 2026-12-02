import {
  Body,
  Controller,
  Delete,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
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
import { StreamingService } from '../domain/streaming.service.js';
import {
  StartPlaybackDtoSchema,
  type HeartbeatResponse,
  type StartPlaybackDto,
  type StartPlaybackResponse,
} from './dto/playback.dto.js';

@Controller('playback')
@UseGuards(JwtAuthGuard)
@RequireProfile()
export class PlaybackController {
  constructor(private readonly streamingService: StreamingService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async startPlayback(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(StartPlaybackDtoSchema)) dto: StartPlaybackDto,
  ): Promise<StartPlaybackResponse> {
    return this.streamingService.startPlayback(user, dto.videoId);
  }

  @Put(':sessionId/heartbeat')
  @HttpCode(HttpStatus.OK)
  async heartbeat(
    @CurrentUser() user: AuthenticatedUser,
    @Param('sessionId', new ParseUUIDPipe()) sessionId: string,
  ): Promise<HeartbeatResponse> {
    return this.streamingService.heartbeat(user, sessionId);
  }

  @Delete(':sessionId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async stopPlayback(
    @CurrentUser() user: AuthenticatedUser,
    @Param('sessionId', new ParseUUIDPipe()) sessionId: string,
  ): Promise<void> {
    await this.streamingService.stopPlayback(user, sessionId);
  }
}
