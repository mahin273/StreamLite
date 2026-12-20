import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { TitleCard } from '../components/TitleCard.js';
import { ApiRequestError } from '../lib/api-error.js';
import type { CatalogSeasonGroup, CatalogTitleItem } from '../lib/playback-client.js';
import { formatDuration } from '../lib/player-state.js';
import { useAuth } from '../context/AuthContext.js';

export function TitleDetailPage() {
  const { slug } = useParams<{ slug: string }>();
  const { playbackClient, libraryClient } = useAuth();

  const [title, setTitle] = useState<CatalogTitleItem | null>(null);
  const [seasons, setSeasons] = useState<CatalogSeasonGroup[]>([]);
  const [similarTitles, setSimilarTitles] = useState<CatalogTitleItem[]>([]);
  const [inMyList, setInMyList] = useState(false);
  const [rating, setRating] = useState<1 | -1 | null>(null);
  const [mutatingLibrary, setMutatingLibrary] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!slug) {
      return;
    }

    const controller = new AbortController();
    let active = true;
    setLoading(true);
    setError(null);
    setActionError(null);

    void playbackClient
      .getTitleBySlug(slug)
      .then(async (detail) => {
        if (!active) {
          return;
        }
        setTitle(detail);

        const [seasonsRes, myListRes, similarRes] = await Promise.allSettled([
          detail.type === 'series'
            ? playbackClient.getTitleEpisodes(detail.id)
            : Promise.resolve([] as CatalogSeasonGroup[]),
          libraryClient.getMyList(50, undefined, controller.signal),
          libraryClient.getSimilarTitles(detail.id, 8, controller.signal),
        ]);

        if (!active) {
          return;
        }

        if (seasonsRes.status === 'fulfilled') {
          setSeasons(seasonsRes.value);
        }

        if (myListRes.status === 'fulfilled') {
          setInMyList(myListRes.value.items.some((entry) => entry.titleId === detail.id));
        }

        if (similarRes.status === 'fulfilled' && similarRes.value.items.length > 0) {
          const map = await libraryClient
            .hydrateTitlesByIds(similarRes.value.items, controller.signal)
            .catch(() => new Map<string, CatalogTitleItem>());
          if (active) {
            setSimilarTitles(
              similarRes.value.items
                .map((id) => map.get(id))
                .filter((card): card is CatalogTitleItem => card !== undefined),
            );
          }
        } else {
          setSimilarTitles([]);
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
      controller.abort();
    };
  }, [playbackClient, libraryClient, slug]);

  const handleToggleMyList = async () => {
    if (!title) {
      return;
    }
    setActionError(null);
    setMutatingLibrary(true);
    try {
      if (inMyList) {
        await libraryClient.removeFromMyList(title.id);
        setInMyList(false);
      } else {
        await libraryClient.addToMyList(title.id);
        setInMyList(true);
      }
    } catch (err) {
      setActionError(err instanceof ApiRequestError ? err.detail : 'Unable to update My List');
    } finally {
      setMutatingLibrary(false);
    }
  };

  const handleRate = async (value: 1 | -1) => {
    if (!title) {
      return;
    }
    setActionError(null);
    setMutatingLibrary(true);
    try {
      if (rating === value) {
        await libraryClient.removeRating(title.id);
        setRating(null);
      } else {
        const res = await libraryClient.setRating(title.id, value);
        setRating(res.value);
      }
    } catch (err) {
      setActionError(err instanceof ApiRequestError ? err.detail : 'Unable to save rating');
    } finally {
      setMutatingLibrary(false);
    }
  };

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

        {actionError ? (
          <div className="alert-error">
            <p>{actionError}</p>
          </div>
        ) : null}

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.65rem', marginBottom: '1.25rem' }}>
          {title.type === 'movie' ? (
            readyMovieVideo ? (
              <Link to={`/watch/${readyMovieVideo.id}`} className="btn btn-primary">
                Play Movie ({formatDuration(readyMovieVideo.durationSec)})
              </Link>
            ) : (
              <span className="pill">Video is not ready for streaming yet</span>
            )
          ) : null}

          <button
            type="button"
            className="btn"
            disabled={mutatingLibrary}
            onClick={() => void handleToggleMyList()}
          >
            {inMyList ? 'In My List (Remove)' : '+ Add to My List'}
          </button>

          <button
            type="button"
            className={rating === 1 ? 'btn btn-primary' : 'btn'}
            disabled={mutatingLibrary}
            onClick={() => void handleRate(1)}
          >
            Thumbs Up
          </button>

          <button
            type="button"
            className={rating === -1 ? 'btn btn-primary' : 'btn'}
            disabled={mutatingLibrary}
            onClick={() => void handleRate(-1)}
          >
            Thumbs Down
          </button>
        </div>

        {title.type === 'series' ? (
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
        ) : null}
      </div>

      {similarTitles.length > 0 ? (
        <section className="row-section">
          <div className="row-header">
            <h2>More Like This</h2>
          </div>
          <div className="grid-cards">
            {similarTitles.map((card) => (
              <TitleCard key={card.id} title={card} />
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
