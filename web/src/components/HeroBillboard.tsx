import { Link } from 'react-router-dom';
import { buildPosterUrl, type CatalogTitleItem } from '../lib/playback-client.js';
import { getCardBackdropGradient } from '../lib/ui-helpers.js';
import { CheckIcon, InfoIcon, PlayIcon, PlusIcon } from './Icons.js';

interface HeroBillboardProps {
  title: CatalogTitleItem;
  playHref: string;
  inMyList: boolean;
  togglingList: boolean;
  onToggleMyList: (titleId: string) => void;
}

export function HeroBillboard({
  title,
  playHref,
  inMyList,
  togglingList,
  onToggleMyList,
}: HeroBillboardProps) {
  const artworkUrl = buildPosterUrl(title.backdropKey ?? title.posterKey);
  const backdropStyle = artworkUrl
    ? undefined
    : { background: getCardBackdropGradient(title.name) };

  return (
    <section className="hero-billboard" style={backdropStyle}>
      {artworkUrl ? (
        <img
          src={artworkUrl}
          alt=""
          className="hero-backdrop-img"
          loading="eager"
        />
      ) : null}
      <div className="hero-vignette" />
      <div className="hero-content">
        <div className="hero-kicker-row">
          <span className="hero-badge">
            {title.featured ? 'FEATURED ORIGINAL' : title.type.toUpperCase()}
          </span>
          <span className="hero-meta-chip">{title.releaseYear}</span>
          <span className="hero-meta-chip">{title.ageRating}+</span>
          {title.genres.slice(0, 3).map((g) => (
            <span key={g} className="hero-meta-chip">
              {g}
            </span>
          ))}
        </div>

        <h1 className="hero-title">{title.name}</h1>

        {title.synopsis ? (
          <p className="hero-synopsis">{title.synopsis}</p>
        ) : null}

        <div className="hero-actions">
          <Link to={playHref} className="btn btn-hero-play">
            <PlayIcon size={18} />
            <span>Watch Now</span>
          </Link>

          <Link
            to={`/title/${encodeURIComponent(title.slug)}`}
            className="btn btn-glass"
          >
            <InfoIcon size={18} />
            <span>Details</span>
          </Link>

          <button
            type="button"
            className="btn btn-glass"
            disabled={togglingList}
            onClick={() => onToggleMyList(title.id)}
          >
            {inMyList ? <CheckIcon size={18} /> : <PlusIcon size={18} />}
            <span>{inMyList ? 'In My List' : 'My List'}</span>
          </button>
        </div>
      </div>
    </section>
  );
}
