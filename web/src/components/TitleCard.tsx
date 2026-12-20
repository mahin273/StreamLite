import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { buildPosterUrl, type CatalogTitleItem } from '../lib/playback-client.js';

interface TitleCardProps {
  title: CatalogTitleItem;
  href?: string | undefined;
  subtitle?: string | undefined;
  progressRatio?: number | undefined;
  badge?: string | undefined;
  footer?: ReactNode | undefined;
}

export function TitleCard({
  title,
  href,
  subtitle,
  progressRatio,
  badge,
  footer,
}: TitleCardProps) {
  const posterUrl = buildPosterUrl(title.posterKey);
  const destination = href ?? `/title/${encodeURIComponent(title.slug)}`;
  const clampedProgress =
    progressRatio !== undefined ? Math.max(0, Math.min(1, progressRatio)) : undefined;

  return (
    <div className="title-card">
      <Link to={destination} style={{ display: 'block' }}>
        <div className="poster-frame" style={{ position: 'relative' }}>
          {posterUrl ? (
            <img src={posterUrl} alt={title.name} loading="lazy" />
          ) : (
            <span>{title.type.toUpperCase()}</span>
          )}
          {badge ? (
            <span
              className="pill"
              style={{
                position: 'absolute',
                top: '0.5rem',
                left: '0.5rem',
                background: 'rgba(11, 13, 19, 0.85)',
                color: '#fff',
              }}
            >
              {badge}
            </span>
          ) : null}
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
          <strong>{title.name}</strong>
          <div style={{ fontSize: '0.82rem', color: 'var(--muted)' }}>
            {subtitle ??
              `${title.releaseYear} \u2022 ${title.ageRating}+ \u2022 ${title.genres.slice(0, 2).join(', ') || title.type}`}
          </div>
        </div>
      </Link>
      {footer ? <div className="title-card-footer">{footer}</div> : null}
    </div>
  );
}
