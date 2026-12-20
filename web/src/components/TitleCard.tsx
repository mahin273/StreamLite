import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { buildPosterUrl, type CatalogTitleItem } from '../lib/playback-client.js';
import { getCardBackdropGradient } from '../lib/ui-helpers.js';
import { PlayIcon } from './Icons.js';

interface TitleCardProps {
  title: CatalogTitleItem;
  href?: string | undefined;
  subtitle?: string | undefined;
  progressRatio?: number | undefined;
  badge?: string | undefined;
  footer?: ReactNode | undefined;
  inCarousel?: boolean | undefined;
}

export function TitleCard({
  title,
  href,
  subtitle,
  progressRatio,
  badge,
  footer,
  inCarousel = false,
}: TitleCardProps) {
  const posterUrl = buildPosterUrl(title.posterKey);
  const destination = href ?? `/title/${encodeURIComponent(title.slug)}`;
  const clampedProgress =
    progressRatio !== undefined ? Math.max(0, Math.min(1, progressRatio)) : undefined;

  return (
    <article className={inCarousel ? 'title-card carousel-item' : 'title-card'}>
      <Link to={destination} className="title-card-link">
        <div
          className="poster-frame"
          style={posterUrl ? undefined : { background: getCardBackdropGradient(title.name) }}
        >
          {posterUrl ? (
            <img src={posterUrl} alt={title.name} loading="lazy" />
          ) : (
            <div className="poster-fallback-art">
              <span className="poster-fallback-type">{title.type.toUpperCase()}</span>
              <span className="poster-fallback-title">{title.name}</span>
            </div>
          )}

          <div className="poster-scrim" />

          <div className="poster-play-hover" aria-hidden="true">
            <PlayIcon size={18} />
          </div>

          {badge ? <span className="poster-badge">{badge}</span> : null}
          <span className="poster-age-badge">{title.ageRating}+</span>

          {clampedProgress !== undefined ? (
            <div className="progress-track">
              <div
                className="progress-fill"
                style={{ width: `${Math.round(clampedProgress * 100)}%` }}
              />
            </div>
          ) : null}
        </div>

        <div className="title-card-body">
          <strong className="title-card-name">{title.name}</strong>
          <div className="title-card-meta">
            {subtitle ??
              `${title.releaseYear} \u2022 ${title.genres.slice(0, 2).join(', ') || title.type}`}
          </div>
        </div>
      </Link>
      {footer ? <div className="title-card-footer">{footer}</div> : null}
    </article>
  );
}
