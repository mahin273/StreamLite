import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { HlsVideoPlayer } from '../components/HlsVideoPlayer.js';
import { useAuth } from '../context/AuthContext.js';
import type { NextEpisodeInfo, PlaybackSession } from '../lib/playback-client.js';
import {
  formatPlaybackError,
  type PlaybackErrorPresentation,
} from '../lib/player-state.js';

export function WatchPage() {
  const { videoId } = useParams<{ videoId: string }>();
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
      navigate(`/watch/${next.videoId}`);
    },
    [navigate],
  );

  return (
    <div className="page-shell">
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: '1rem',
        }}
      >
        <Link to="/" className="btn">
          &larr; Back to Browse
        </Link>
        <span style={{ fontSize: '0.85rem', color: 'var(--muted)' }}>
          Shortcuts: Space / K Play&bull;Pause &bull; M Mute &bull; F Fullscreen &bull; &larr;/&rarr; 10s
        </span>
      </div>

      {loading ? (
        <div className="card">
          <p style={{ margin: 0, color: 'var(--muted)' }}>Authorizing stream &amp; loading manifest...</p>
        </div>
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

      {!loading && !errorInfo && session ? (
        <HlsVideoPlayer
          session={session}
          playbackClient={playbackClient}
          onSessionExpired={handleSessionExpired}
          onSelectNextEpisode={handleNextEpisode}
        />
      ) : null}
    </div>
  );
}
