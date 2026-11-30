import { Controller } from '@nestjs/common';
import { GrpcMethod, RpcException } from '@nestjs/microservices';
import { status as GrpcStatus } from '@grpc/grpc-js';
import type {
  BatchGetTitleCardsRequest,
  BatchGetTitleCardsResponse,
  CatalogServiceController,
  CheckVideoOwnershipRequest,
  CheckVideoOwnershipResponse,
  GetNextEpisodeRequest,
  GetNextEpisodeResponse,
  GetPlayableVideoRequest,
  GetPlayableVideoResponse,
} from '@streamlite/proto-gen';
import { CatalogService } from '../domain/catalog.service.js';

@Controller()
export class CatalogGrpcController implements CatalogServiceController {
  constructor(private readonly catalogService: CatalogService) {}

  @GrpcMethod('CatalogService', 'CheckVideoOwnership')
  async checkVideoOwnership(
    data: CheckVideoOwnershipRequest,
  ): Promise<CheckVideoOwnershipResponse> {
    return this.catalogService.checkVideoOwnership(data.videoId, data.userId);
  }

  @GrpcMethod('CatalogService', 'GetPlayableVideo')
  async getPlayableVideo(data: GetPlayableVideoRequest): Promise<GetPlayableVideoResponse> {
    const playable = await this.catalogService.getPlayableVideo(data.videoId);
    if (!playable) {
      throw new RpcException({
        code: GrpcStatus.NOT_FOUND,
        message: `Video ${data.videoId} not found`,
      });
    }
    return playable;
  }

  @GrpcMethod('CatalogService', 'GetNextEpisode')
  async getNextEpisode(data: GetNextEpisodeRequest): Promise<GetNextEpisodeResponse> {
    return this.catalogService.getNextEpisode(data.currentVideoId);
  }

  @GrpcMethod('CatalogService', 'BatchGetTitleCards')
  async batchGetTitleCards(
    data: BatchGetTitleCardsRequest,
  ): Promise<BatchGetTitleCardsResponse> {
    return this.catalogService.batchGetTitleCards(data.titleIds ?? []);
  }
}
