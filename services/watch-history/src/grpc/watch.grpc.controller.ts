import { Controller } from '@nestjs/common';
import { GrpcMethod } from '@nestjs/microservices';
import type {
  GetPositionRequest,
  GetPositionResponse,
  WatchServiceController,
} from '@streamlite/proto-gen';
import { ProgressService } from '../domain/progress.service.js';
import { computeResumePosition } from '../domain/resume.js';

@Controller()
export class WatchGrpcController implements WatchServiceController {
  constructor(private readonly progressService: ProgressService) {}

  @GrpcMethod('WatchService', 'GetPosition')
  async getPosition(data: GetPositionRequest): Promise<GetPositionResponse> {
    const raw = await this.progressService.getRawProgressByIds(data.profileId, data.videoId);
    return {
      positionSec: computeResumePosition(raw.positionSec, raw.completed),
      durationSec: raw.durationSec,
      completed: raw.completed,
    };
  }
}
