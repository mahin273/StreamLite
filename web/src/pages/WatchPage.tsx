import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { HlsVideoPlayer } from '../components/HlsVideoPlayer.js';
import { useAuth } from '../context/AuthContext.js';
import type { NextEpisodeInfo, PlaybackSession } from '../lib/playback-client.js';
import {
  formatPlaybackError,
  type PlaybackErrorPresentation,
} from '../lib/player-state.js';
import { buildWatchHref } from '../lib/ui-helpers.js';

export function WatchPage() {
  const { videoId } = useParams<{ videoId: string }>();
  const [searchParams] = useSearchParams();
  const titleId = searchParams.get('titleId') ?? undefined;
  const navigate = useNavigate();
  const { playbackClient } = useAuth();

  const [session, setSession] = useState<PlaybackSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorInfo, setErrorInfo] = useState<PlaybackErrorPresentation | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);

  useEffect(() => {
    if (!videoId) {
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setErrorInfo(null);

    void playbackClient
      .startPlayback(videoId, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setSession(res);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setSession(null);
          setErrorInfo(formatPlaybackError(err));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [playbackClient, videoId, refreshNonce]);

  const handleSessionExpired = useCallback(() => {
    setSession(null);
    setRefreshNonce((n) => n + 1);
  }, []);

  const handleNextEpisode = useCallback(
    (next: NextEpisodeInfo) => {
      navigate(buildWatchHref(next.videoId, titleId));
    },
    [navigate, titleId],
  );

  return (
    <div className="page-shell">
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '0.75rem',
          marginBottom: '1.1rem',
        }}
      >
        <Link to="/" className="btn">
          &larr; Back to Home
        </Link>
        <span className="pill">
          Space / K Play &bull; M Mute &bull; F Fullscreen &bull; &larr;/&rarr; 10s
        </span>
      </div>

      {loading ? (
        <div className="skeleton skeleton-hero" />
      ) : null}

      {!loading && errorInfo ? (
        <div className="alert-error">
          <h3>{errorInfo.heading}</h3>
          <p>{errorInfo.message}</p>
          <div style={{ display: 'flex', gap: '0.65rem', marginTop: '0.9rem' }}>
            {errorInfo.canRetry ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setRefreshNonce((n) => n + 1)}
              >
                Retry Playback
              </button>
            ) : null}
            {errorInfo.suggestProfileSwitch ? (
              <Link to="/profiles" className="btn">
                Switch Profile
              </Link>
            ) : null}
          </div>
        </div>
      ) : null}

      {!loading && !errorInfo && session && videoId ? (
        <HlsVideoPlayer
          videoId={videoId}
          titleId={titleId}
          session={session}
          playbackClient={playbackClient}
          onSessionExpired={handleSessionExpired}
          onSelectNextEpisode={handleNextEpisode}
        />
      ) : null}
    </div>
  );
}
