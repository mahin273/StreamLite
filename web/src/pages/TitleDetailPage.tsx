import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  CheckIcon,
  PlayIcon,
  PlusIcon,
  ThumbsDownIcon,
  ThumbsUpIcon,
} from '../components/Icons.js';
import { MediaRow } from '../components/MediaRow.js';
import { TitleCard } from '../components/TitleCard.js';
import { ApiRequestError } from '../lib/api-error.js';
import {
  buildPosterUrl,
  type CatalogSeasonGroup,
  type CatalogTitleItem,
} from '../lib/playback-client.js';
import { formatDuration } from '../lib/player-state.js';
import { buildWatchHref, getCardBackdropGradient } from '../lib/ui-helpers.js';
import { useAuth } from '../context/AuthContext.js';

export function TitleDetailPage() {
  const { slug } = useParams<{ slug: string }>();
  const { playbackClient, libraryClient } = useAuth();

  const [title, setTitle] = useState<CatalogTitleItem | null>(null);
  const [seasons, setSeasons] = useState<CatalogSeasonGroup[]>([]);
  const [activeSeasonNum, setActiveSeasonNum] = useState<number>(1);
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
          if (seasonsRes.value[0]) {
            setActiveSeasonNum(seasonsRes.value[0].number);
          }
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
        <div className="skeleton skeleton-hero" />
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
  const artworkUrl = buildPosterUrl(title.backdropKey ?? title.posterKey);
  const selectedSeason = seasons.find((s) => s.number === activeSeasonNum) ?? seasons[0];

  return (
    <div className="page-shell">
      <div style={{ marginBottom: '1rem' }}>
        <Link to="/" className="btn">
          &larr; Back to Home
        </Link>
      </div>

      <section
        className="detail-hero"
        style={artworkUrl ? undefined : { background: getCardBackdropGradient(title.name) }}
      >
        {artworkUrl ? (
          <img src={artworkUrl} alt="" className="hero-backdrop-img" />
        ) : null}
        <div className="hero-vignette" />

        <div style={{ position: 'relative', zIndex: 2, maxWidth: '720px' }}>
          <div className="hero-kicker-row">
            <span className="hero-badge">{title.type.toUpperCase()}</span>
            <span className="hero-meta-chip">{title.releaseYear}</span>
            <span className="hero-meta-chip">Rated {title.ageRating}+</span>
            {title.genres.map((g) => (
              <span key={g} className="hero-meta-chip">
                {g}
              </span>
            ))}
          </div>

          <h1 className="hero-title" style={{ marginBottom: '0.85rem' }}>
            {title.name}
          </h1>
          <p style={{ color: '#d7deef', fontSize: '1rem', lineHeight: 1.6, marginBottom: '1.5rem' }}>
            {title.synopsis}
          </p>

          {actionError ? (
            <div className="alert-error">
              <p>{actionError}</p>
            </div>
          ) : null}

          <div className="hero-actions">
            {title.type === 'movie' ? (
              readyMovieVideo ? (
                <Link to={buildWatchHref(readyMovieVideo.id, title.id)} className="btn btn-hero-play">
                  <PlayIcon size={18} />
                  <span>Play Movie ({formatDuration(readyMovieVideo.durationSec)})</span>
                </Link>
              ) : (
                <span className="pill">Video is still transcoding</span>
              )
            ) : selectedSeason?.episodes[0] && selectedSeason.episodes[0].status.toUpperCase() === 'READY' ? (
              <Link
                to={buildWatchHref(selectedSeason.episodes[0].id, title.id)}
                className="btn btn-hero-play"
              >
                <PlayIcon size={18} />
                <span>Play S{selectedSeason.number}E{selectedSeason.episodes[0].episodeNumber ?? 1}</span>
              </Link>
            ) : null}

            <button
              type="button"
              className="btn btn-glass"
              disabled={mutatingLibrary}
              onClick={() => void handleToggleMyList()}
            >
              {inMyList ? <CheckIcon size={18} /> : <PlusIcon size={18} />}
              <span>{inMyList ? 'In My List' : 'My List'}</span>
            </button>

            <button
              type="button"
              className={rating === 1 ? 'btn btn-primary' : 'btn btn-glass'}
              disabled={mutatingLibrary}
              onClick={() => void handleRate(1)}
              aria-label="Thumbs Up"
              title="Thumbs Up"
            >
              <ThumbsUpIcon size={17} />
            </button>

            <button
              type="button"
              className={rating === -1 ? 'btn btn-primary' : 'btn btn-glass'}
              disabled={mutatingLibrary}
              onClick={() => void handleRate(-1)}
              aria-label="Thumbs Down"
              title="Thumbs Down"
            >
              <ThumbsDownIcon size={17} />
            </button>
          </div>
        </div>
      </section>

      {title.type === 'series' ? (
        <section className="card" style={{ marginBottom: '1.75rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.85rem', marginBottom: '1rem' }}>
            <h2 style={{ margin: 0 }}>Episodes</h2>
            {seasons.length > 0 ? (
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                {seasons.map((season) => (
                  <button
                    key={season.id}
                    type="button"
                    className={selectedSeason?.number === season.number ? 'chip-btn active' : 'chip-btn'}
                    onClick={() => setActiveSeasonNum(season.number)}
                  >
                    Season {season.number}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          {!selectedSeason || selectedSeason.episodes.length === 0 ? (
            <p style={{ color: 'var(--muted)', margin: 0 }}>No episodes published yet.</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              {selectedSeason.episodes.map((ep) => (
                <div key={ep.id} className="episode-card">
                  <div>
                    <strong>
                      E{ep.episodeNumber ?? '-'}: {ep.name}
                    </strong>
                    <div style={{ fontSize: '0.82rem', color: 'var(--muted)', marginTop: '0.2rem' }}>
                      {formatDuration(ep.durationSec)} &bull; {ep.status.toUpperCase()}
                    </div>
                  </div>
                  {ep.status.toUpperCase() === 'READY' ? (
                    <Link
                      to={buildWatchHref(ep.id, title.id)}
                      className="btn btn-primary"
                    >
                      <PlayIcon size={15} />
                      <span>Watch</span>
                    </Link>
                  ) : (
                    <span className="pill">{ep.status}</span>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      ) : null}

      {similarTitles.length > 0 ? (
        <MediaRow title="More Like This">
          {similarTitles.map((card) => (
            <TitleCard key={card.id} title={card} inCarousel />
          ))}
        </MediaRow>
      ) : null}
    </div>
  );
}
