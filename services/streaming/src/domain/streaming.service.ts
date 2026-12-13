import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { AuthenticatedUser } from '@streamlite/authn';
import { ConflictError, ForbiddenError, NotFoundError } from '@streamlite/http';
import { logger } from '@streamlite/logger';
import { MetricsRegistry } from '@streamlite/otel';
import { STREAMING_CONFIG, type StreamingConfig } from '../config.js';
import {
  CATALOG_PLAYBACK_PORT,
  type CatalogPlaybackPort,
} from '../grpc/catalog-playback.client.js';
import {
  WATCH_POSITION_PORT,
  type WatchPositionPort,
} from '../grpc/watch-position.client.js';
import type {
  HeartbeatResponse,
  NextEpisodeResponse,
  StartPlaybackResponse,
} from '../http/dto/playback.dto.js';
import { StreamSlotService } from '../store/stream-slot.service.js';
import { StreamLimitExceededError } from './errors.js';
import { signMediaUrl } from './media-signer.js';

@Injectable()
export class StreamingService {
  constructor(
    @Inject(STREAMING_CONFIG) private readonly config: StreamingConfig,
    @Inject(CATALOG_PLAYBACK_PORT) private readonly catalogClient: CatalogPlaybackPort,
    @Inject(WATCH_POSITION_PORT) private readonly watchClient: WatchPositionPort,
    private readonly streamSlots: StreamSlotService,
    @Optional() private readonly metrics?: MetricsRegistry,
  ) {}

  /**
   * Authorizes video playback for a profile-scoped user:
   * 1. Confirms profile claim (`pid`)
   * 2. Verifies playable `READY` video & published title via `catalog` gRPC
   * 3. Enforces parental maturity (`title.ageRating <= token.age`, fail closed)
   * 4. Acquires atomic concurrent-stream slot in Redis (`streams:{userId}`)
   * 5. Reads resume position via circuit-broken `watch` gRPC (degrading to 0)
   * 6. Signs expiring MD5 `secure_link` manifest URL
   */
  async startPlayback(
    user: AuthenticatedUser,
    videoId: string,
  ): Promise<StartPlaybackResponse> {
    if (!user.pid) {
      throw new ForbiddenError('Profile-scoped token is required for playback');
    }

    // 1. Verify video status and title publish state via catalog-svc
    const playable = await this.catalogClient.getPlayableVideo(videoId, user.sub);
    if (!playable.titlePublished) {
      throw new NotFoundError('Requested title is not published');
    }
    if (playable.status.toUpperCase() !== 'READY') {
      this.metrics?.playbackAuthorizationsTotal.inc({ result: 'not_ready' });
      throw new ConflictError(`Video is not ready for playback (status: ${playable.status})`);
    }

    // 2. Enforce maturity rating (fail closed if age claim is absent)
    const profileAge = typeof user.age === 'number' ? user.age : 0;
    if (playable.ageRating > profileAge) {
      this.metrics?.playbackAuthorizationsTotal.inc({ result: 'maturity_denied' });
      throw new ForbiddenError(
        `Video maturity rating (${playable.ageRating}+) exceeds profile limit (${profileAge}+)`,
      );
    }

    // 3. Acquire concurrent stream slot atomically in Redis before signing URL
    const sessionId = randomUUID();
    const slot = await this.streamSlots.acquireSlot(
      user.sub,
      sessionId,
      this.config.maxConcurrentStreams,
      this.config.streamSlotTtlSec,
    );

    if (!slot.acquired) {
      this.metrics?.playbackAuthorizationsTotal.inc({ result: 'stream_limit' });
      throw new StreamLimitExceededError(
        this.config.maxConcurrentStreams,
        this.config.streamSlotTtlSec,
      );
    }

    this.metrics?.playbackAuthorizationsTotal.inc({ result: 'allowed' });
    this.metrics?.activeStreams.set(slot.activeCount);

    try {
      // 4. Fetch resume position (degrades to 0) and best-effort next episode concurrently
      const [resumePositionSec, nextEpisodeRaw] = await Promise.all([
        this.watchClient.getPosition(user.pid, videoId),
        this.catalogClient.getNextEpisode(videoId),
      ]);

      const signed = signMediaUrl(
        videoId,
        this.config.mediaBaseUrl,
        this.config.mediaSecret,
        this.config.signedUrlTtlSec,
      );

      let nextEpisode: NextEpisodeResponse | undefined;
      if (nextEpisodeRaw.hasNext && nextEpisodeRaw.nextVideoId) {
        nextEpisode = {
          videoId: nextEpisodeRaw.nextVideoId,
          title: nextEpisodeRaw.title,
          episodeNumber: nextEpisodeRaw.episodeNumber,
          seasonNumber: nextEpisodeRaw.seasonNumber,
        };
      }

      logger.info(
        {
          userId: user.sub,
          profileId: user.pid,
          videoId,
          sessionId,
          activeStreams: slot.activeCount,
          resumePositionSec,
        },
        'Playback authorized and signed manifest URL issued',
      );

      return {
        sessionId,
        manifestUrl: signed.url,
        expiresAt: signed.expiresAt,
        resumePositionSec,
        subtitles: [],
        ...(nextEpisode !== undefined ? { nextEpisode } : {}),
      };
    } catch (err) {
      // Compensating release so unexpected downstream errors never leak a Redis slot
      await this.streamSlots.releaseSlot(user.sub, sessionId).catch((releaseErr) => {
        logger.error({ releaseErr, userId: user.sub, sessionId }, 'Failed to release stream slot after error');
      });
      throw err;
    }
  }

  /**
   * Renews an active playback session slot TTL on periodic client heartbeats.
   */
  async heartbeat(user: AuthenticatedUser, sessionId: string): Promise<HeartbeatResponse> {
    if (!user.pid) {
      throw new ForbiddenError('Profile-scoped token is required for playback');
    }

    const renewed = await this.streamSlots.renewSlot(
      user.sub,
      sessionId,
      this.config.streamSlotTtlSec,
    );

    if (!renewed.renewed) {
      throw new NotFoundError('Playback session not found or already expired');
    }

    return {
      sessionId,
      expiresAt: renewed.expiresAt,
    };
  }

  /**
   * Explicitly frees an account's playback slot when the viewer stops or exits.
   */
  async stopPlayback(user: AuthenticatedUser, sessionId: string): Promise<void> {
    if (!user.pid) {
      throw new ForbiddenError('Profile-scoped token is required for playback');
    }

    await this.streamSlots.releaseSlot(user.sub, sessionId);
    this.metrics?.activeStreams.dec();
    logger.info({ userId: user.sub, profileId: user.pid, sessionId }, 'Playback slot released');
  }
}
