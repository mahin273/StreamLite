import { useRef, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeftIcon, ChevronRightIcon } from './Icons.js';

interface MediaRowProps {
  title: string;
  actionLabel?: string | undefined;
  actionTo?: string | undefined;
  children: ReactNode;
}

export function MediaRow({ title, actionLabel, actionTo, children }: MediaRowProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);

  const scrollTrack = (direction: -1 | 1) => {
    const el = trackRef.current;
    if (!el) {
      return;
    }
    const distance = Math.max(320, Math.round(el.clientWidth * 0.78));
    el.scrollBy({ left: direction * distance, behavior: 'smooth' });
  };

  return (
    <section className="row-section">
      <div className="row-header">
        <div style={{ display: 'flex', alignItems: 'baseline', gap: '1rem' }}>
          <h2>{title}</h2>
          {actionLabel && actionTo ? (
            <Link to={actionTo} className="row-link">
              {actionLabel} &rarr;
            </Link>
          ) : null}
        </div>
        <div className="carousel-nav-group">
          <button
            type="button"
            className="btn-icon"
            aria-label={`Scroll ${title} left`}
            onClick={() => scrollTrack(-1)}
          >
            <ChevronLeftIcon size={17} />
          </button>
          <button
            type="button"
            className="btn-icon"
            aria-label={`Scroll ${title} right`}
            onClick={() => scrollTrack(1)}
          >
            <ChevronRightIcon size={17} />
          </button>
        </div>
      </div>

      <div ref={trackRef} className="carousel-track">
        {children}
      </div>
    </section>
  );
}
