import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ApiRequestError } from '../lib/api-error.js';
import type { CatalogSeasonGroup, CatalogTitleItem } from '../lib/playback-client.js';
import { formatDuration } from '../lib/player-state.js';
import { useAuth } from '../context/AuthContext.js';

export function TitleDetailPage() {
  const { slug } = useParams<{ slug: string }>();
  const { playbackClient } = useAuth();

  const [title, setTitle] = useState<CatalogTitleItem | null>(null);
  const [seasons, setSeasons] = useState<CatalogSeasonGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!slug) {
      return;
    }

    let active = true;
    void playbackClient
      .getTitleBySlug(slug)
      .then(async (detail) => {
        if (!active) {
          return;
        }
        setTitle(detail);
        if (detail.type === 'series') {
          const epSeasons = await playbackClient.getTitleEpisodes(detail.id).catch(() => []);
          if (active) {
            setSeasons(epSeasons);
          }
        }
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof ApiRequestError ? err.detail : 'Unable to load title details');
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [playbackClient, slug]);

  if (loading) {
    return (
      <div className="page-shell">
        <p style={{ color: 'var(--muted)' }}>Loading title details...</p>
      </div>
    );
  }

  if (error || !title) {
    return (
      <div className="page-shell">
        <div className="alert-error">
          <h3>Title Unavailable</h3>
          <p>{error ?? 'Title not found'}</p>
        </div>
        <Link to="/" className="btn">
          Back to Browse
        </Link>
      </div>
    );
  }

  const readyMovieVideo = title.videos?.find((v) => v.status.toUpperCase() === 'READY');

  return (
    <div className="page-shell">
      <Link to="/" className="btn" style={{ marginBottom: '1.25rem' }}>
        &larr; Back to Browse
      </Link>

      <div className="card">
        <h1 style={{ marginTop: 0 }}>{title.name}</h1>
        <p style={{ color: 'var(--muted)' }}>
          {title.releaseYear} &bull; Rated {title.ageRating}+ &bull; {title.genres.join(', ')}
        </p>
        <p>{title.synopsis}</p>

        {title.type === 'movie' ? (
          readyMovieVideo ? (
            <Link to={`/watch/${readyMovieVideo.id}`} className="btn btn-primary">
              Play Movie ({formatDuration(readyMovieVideo.durationSec)})
            </Link>
          ) : (
            <span className="pill">Video is not ready for streaming yet</span>
          )
        ) : (
          <div style={{ marginTop: '1.5rem' }}>
            <h2>Episodes</h2>
            {seasons.length === 0 ? (
              <p style={{ color: 'var(--muted)' }}>No episodes published yet.</p>
            ) : (
              seasons.map((season) => (
                <div key={season.id} style={{ marginBottom: '1.25rem' }}>
                  <h3>Season {season.number}</h3>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                    {season.episodes.map((ep) => (
                      <div
                        key={ep.id}
                        className="card"
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          padding: '0.85rem 1rem',
                        }}
                      >
                        <div>
                          <strong>
                            E{ep.episodeNumber ?? '-'}: {ep.name}
                          </strong>
                          <div style={{ fontSize: '0.82rem', color: 'var(--muted)' }}>
                            {formatDuration(ep.durationSec)} &bull; {ep.status}
                          </div>
                        </div>
                        {ep.status.toUpperCase() === 'READY' ? (
                          <Link to={`/watch/${ep.id}`} className="btn btn-primary">
                            Watch
                          </Link>
                        ) : (
                          <span className="pill">{ep.status}</span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}
