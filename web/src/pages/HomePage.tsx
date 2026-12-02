import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiRequestError } from '../lib/api-error.js';
import { buildPosterUrl, type CatalogTitleItem } from '../lib/playback-client.js';
import { useAuth } from '../context/AuthContext.js';

export function HomePage() {
  const { playbackClient, profile } = useAuth();
  const [titles, setTitles] = useState<CatalogTitleItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void playbackClient
      .listTitles()
      .then((res) => {
        if (active) {
          setTitles(res.items);
        }
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof ApiRequestError ? err.detail : 'Unable to load catalog');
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
  }, [playbackClient]);

  return (
    <div className="page-shell">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h1 style={{ marginBottom: '0.3rem' }}>Browse Titles</h1>
          <p style={{ marginTop: 0, color: 'var(--muted)' }}>
            Filtered for {profile ? `${profile.name} (${profile.ageLimit}+)` : 'your profile'}.
          </p>
        </div>
        <Link to="/profiles" className="btn">
          Switch Profile
        </Link>
      </div>

      {error ? (
        <div className="alert-error">
          <p>{error}</p>
        </div>
      ) : null}

      {loading ? (
        <p style={{ color: 'var(--muted)' }}>Loading catalog...</p>
      ) : titles.length === 0 ? (
        <div className="card">
          <p style={{ margin: 0, color: 'var(--muted)' }}>
            No published titles found yet. Upload and publish a video to stream it here.
          </p>
        </div>
      ) : (
        <div className="grid-cards">
          {titles.map((title) => {
            const posterUrl = buildPosterUrl(title.posterKey);
            return (
              <Link key={title.id} to={`/title/${encodeURIComponent(title.slug)}`} className="title-card">
                <div className="poster-frame">
                  {posterUrl ? (
                    <img src={posterUrl} alt={title.name} loading="lazy" />
                  ) : (
                    <span>{title.type.toUpperCase()}</span>
                  )}
                </div>
                <div className="title-card-body">
                  <strong>{title.name}</strong>
                  <div style={{ fontSize: '0.82rem', color: 'var(--muted)' }}>
                    {title.releaseYear} &bull; {title.ageRating}+ &bull; {title.genres.slice(0, 2).join(', ')}
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
