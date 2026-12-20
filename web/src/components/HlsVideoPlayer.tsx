import { useCallback, useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import { buildProgressPayload } from '../lib/ui-helpers.js';
import type { NextEpisodeInfo, PlaybackClient, PlaybackSession } from '../lib/playback-client.js';
import {
  computeInitialSeek,
  formatDuration,
  mapHlsLevelsToQualityOptions,
  parseSignedManifestExpiry,
  type QualityOption,
} from '../lib/player-state.js';

export interface HlsVideoPlayerProps {
  videoId: string;
  titleId?: string | undefined;
  session: PlaybackSession;
  playbackClient: PlaybackClient;
  onSessionExpired: () => void;
  onSelectNextEpisode?: (next: NextEpisodeInfo) => void;
}

const HEARTBEAT_INTERVAL_MS = 15_000;

export function HlsVideoPlayer({
  videoId,
  titleId,
  session,
  playbackClient,
  onSessionExpired,
  onSelectNextEpisode,
}: HlsVideoPlayerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const releasedSessionRef = useRef<string | null>(null);
  const networkRetryUsedRef = useRef(false);

  const [qualityOptions, setQualityOptions] = useState<QualityOption[]>([
    { index: -1, label: 'Auto (ABR)', height: Number.MAX_SAFE_INTEGER, bitrate: 0 },
  ]);
  const [selectedLevel, setSelectedLevel] = useState<number>(-1);
  const [activeRenditionHeight, setActiveRenditionHeight] = useState<number | null>(null);
  const [selectedSubtitleLang, setSelectedSubtitleLang] = useState<string>('off');
  const [playerError, setPlayerError] = useState<string | null>(null);
  const [heartbeatStatus, setHeartbeatStatus] = useState<'active' | 'warning'>('active');
  const [showNextEpisodePrompt, setShowNextEpisodePrompt] = useState(false);

  const releaseOnce = useCallback(() => {
    if (releasedSessionRef.current === session.sessionId) {
      return;
    }
    releasedSessionRef.current = session.sessionId;
    playbackClient.releaseOnUnload(session.sessionId);
  }, [playbackClient, session.sessionId]);

  // 1. Attach HLS stream & configure resume seek + quality levels + error recovery
  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl) {
      return;
    }

    releasedSessionRef.current = null;
    networkRetryUsedRef.current = false;
    setPlayerError(null);
    setShowNextEpisodePrompt(false);

    if (Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
      });
      hlsRef.current = hls;

      hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
        setQualityOptions(mapHlsLevelsToQualityOptions(data.levels));
        setSelectedLevel(-1);

        const targetSeek = computeInitialSeek(
          session.resumePositionSec,
          Number.isFinite(videoEl.duration) ? videoEl.duration : undefined,
        );
        if (targetSeek > 0) {
          videoEl.currentTime = targetSeek;
        }
        void videoEl.play().catch(() => {
          // Autoplay may be blocked by browser policy until user clicks play
        });
      });

      hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
        const lvl = hls.levels[data.level];
        setActiveRenditionHeight(lvl ? lvl.height : null);
      });

      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) {
          return;
        }

        const httpStatus = (data.response as { code?: number } | undefined)?.code;
        if (httpStatus === 410 || httpStatus === 403) {
          onSessionExpired();
          return;
        }

        if (data.type === Hls.ErrorTypes.NETWORK_ERROR && !networkRetryUsedRef.current) {
          networkRetryUsedRef.current = true;
          hls.startLoad();
          return;
        }

        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          hls.recoverMediaError();
          return;
        }

        setPlayerError(`Stream playback interrupted (${data.details})`);
      });

      hls.loadSource(session.manifestUrl);
      hls.attachMedia(videoEl);

      return () => {
        hls.destroy();
        hlsRef.current = null;
      };
    }

    // Native HLS fallback (Safari / iOS)
    if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
      videoEl.src = session.manifestUrl;
      const handleLoaded = () => {
        const targetSeek = computeInitialSeek(session.resumePositionSec, videoEl.duration);
        if (targetSeek > 0) {
          videoEl.currentTime = targetSeek;
        }
      };
      videoEl.addEventListener('loadedmetadata', handleLoaded);
      return () => {
        videoEl.removeEventListener('loadedmetadata', handleLoaded);
        videoEl.removeAttribute('src');
        videoEl.load();
      };
    }

    setPlayerError('HLS video playback is not supported in this browser.');
    return undefined;
  }, [session.manifestUrl, session.resumePositionSec, onSessionExpired]);

  const syncProgress = useCallback(
    (state: 'playing' | 'paused' | 'ended', keepalive = false) => {
      if (!titleId || !videoRef.current) {
        return;
      }
      const el = videoRef.current;
      const payload = buildProgressPayload(
        titleId,
        videoId,
        el.currentTime,
        el.duration,
        state,
      );
      void playbackClient.reportProgress(payload, keepalive).catch(() => {});
    },
    [playbackClient, titleId, videoId],
  );

  // 2. Heartbeat every 15s + progress flush + keepalive DELETE slot release on pagehide & unmount
  useEffect(() => {
    const timer = window.setInterval(() => {
      void playbackClient
        .sendHeartbeat(session.sessionId)
        .then(() => {
          setHeartbeatStatus('active');
        })
        .catch(() => {
          setHeartbeatStatus('warning');
        });
      if (videoRef.current && !videoRef.current.paused) {
        syncProgress('playing');
      }
    }, HEARTBEAT_INTERVAL_MS);

    const handlePageHide = () => {
      syncProgress('paused', true);
      releaseOnce();
    };
    window.addEventListener('pagehide', handlePageHide);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener('pagehide', handlePageHide);
      syncProgress('paused', true);
      releaseOnce();
    };
  }, [playbackClient, releaseOnce, session.sessionId, syncProgress]);

  // 3. Keyboard shortcuts: Space/K play-pause, M mute, F fullscreen, ArrowLeft/Right +-10s
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) {
        return;
      }

      const videoEl = videoRef.current;
      if (!videoEl) {
        return;
      }

      switch (event.key.toLowerCase()) {
        case ' ':
        case 'k':
          event.preventDefault();
          if (videoEl.paused) {
            void videoEl.play();
          } else {
            videoEl.pause();
          }
          break;
        case 'm':
          event.preventDefault();
          videoEl.muted = !videoEl.muted;
          break;
        case 'f':
          event.preventDefault();
          if (document.fullscreenElement) {
            void document.exitFullscreen();
          } else if (containerRef.current?.requestFullscreen) {
            void containerRef.current.requestFullscreen();
          }
          break;
        case 'arrowleft':
          event.preventDefault();
          videoEl.currentTime = Math.max(0, videoEl.currentTime - 10);
          break;
        case 'arrowright':
          event.preventDefault();
          videoEl.currentTime = Math.min(
            Number.isFinite(videoEl.duration) ? videoEl.duration : videoEl.currentTime + 10,
            videoEl.currentTime + 10,
          );
          break;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  // 4. Sync subtitle track selection
  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl) {
      return;
    }
    const tracks = videoEl.textTracks;
    for (let i = 0; i < tracks.length; i += 1) {
      const track = tracks[i];
      if (!track) {
        continue;
      }
      track.mode =
        selectedSubtitleLang !== 'off' && track.language === selectedSubtitleLang
          ? 'showing'
          : 'disabled';
    }
  }, [selectedSubtitleLang, session.subtitles]);

  const handleQualityChange = (levelIndex: number) => {
    setSelectedLevel(levelIndex);
    if (hlsRef.current) {
      hlsRef.current.currentLevel = levelIndex;
    }
  };

  const handleTimeUpdate = () => {
    const videoEl = videoRef.current;
    if (!videoEl || !session.nextEpisode || !Number.isFinite(videoEl.duration)) {
      return;
    }
    const remaining = videoEl.duration - videoEl.currentTime;
    setShowNextEpisodePrompt(videoEl.duration > 0 && remaining <= 20);
  };

  const expUnix = parseSignedManifestExpiry(session.manifestUrl);

  return (
    <div ref={containerRef} className="player-container">
      {playerError ? (
        <div className="alert-error" style={{ margin: '1rem' }}>
          <h3>Stream Error</h3>
          <p>{playerError}</p>
        </div>
      ) : null}

      <video
        ref={videoRef}
        className="player-video"
        controls
        playsInline
        crossOrigin="anonymous"
        onTimeUpdate={handleTimeUpdate}
        onPause={() => syncProgress('paused')}
        onEnded={() => {
          syncProgress('ended');
          if (session.nextEpisode) {
            setShowNextEpisodePrompt(true);
          }
        }}
      >
        {session.subtitles.map((sub) => (
          <track
            key={sub.id}
            kind="subtitles"
            src={sub.url}
            srcLang={sub.lang}
            label={sub.label}
          />
        ))}
      </video>

      {showNextEpisodePrompt && session.nextEpisode && onSelectNextEpisode ? (
        <div className="next-episode-banner">
          <div>
            <div style={{ fontSize: '0.78rem', color: 'var(--muted)' }}>
              Up Next: S{session.nextEpisode.seasonNumber}E{session.nextEpisode.episodeNumber}
            </div>
            <strong>{session.nextEpisode.title}</strong>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => onSelectNextEpisode(session.nextEpisode!)}
          >
            Play Next
          </button>
        </div>
      ) : null}

      <div className="player-toolbar">
        <div className="player-controls-group">
          <label htmlFor="hls-quality-select" style={{ fontSize: '0.85rem', color: 'var(--muted)' }}>
            Quality:
          </label>
          <select
            id="hls-quality-select"
            className="select-control"
            value={selectedLevel}
            onChange={(e) => handleQualityChange(Number(e.target.value))}
          >
            {qualityOptions.map((opt) => (
              <option key={opt.index} value={opt.index}>
                {opt.label}
              </option>
            ))}
          </select>

          {activeRenditionHeight ? (
            <span className="pill">
              {selectedLevel === -1 ? `ABR ${activeRenditionHeight}p` : `${activeRenditionHeight}p`}
            </span>
          ) : null}

          {session.subtitles.length > 0 ? (
            <select
              aria-label="Subtitles"
              className="select-control"
              value={selectedSubtitleLang}
              onChange={(e) => setSelectedSubtitleLang(e.target.value)}
            >
              <option value="off">Subtitles: Off</option>
              {session.subtitles.map((sub) => (
                <option key={sub.id} value={sub.lang}>
                  {sub.label}
                </option>
              ))}
            </select>
          ) : null}
        </div>

        <div className="player-controls-group">
          {session.resumePositionSec > 0 ? (
            <span className="pill">Resumed from {formatDuration(session.resumePositionSec)}</span>
          ) : null}
          <span className="pill">
            Slot: {heartbeatStatus === 'active' ? 'Connected (15s)' : 'Retrying'}
          </span>
          {expUnix ? (
            <span className="pill">
              URL exp {new Date(expUnix * 1000).toLocaleTimeString()}
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
}
