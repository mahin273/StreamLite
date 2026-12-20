import { Link } from 'react-router-dom';
import { buildPosterUrl, type CatalogTitleItem } from '../lib/playback-client.js';
import { buildWatchHref, getCardBackdropGradient } from '../lib/ui-helpers.js';
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  InfoIcon,
  PlayIcon,
  PlusIcon,
} from './Icons.js';

interface HeroBillboardProps {
  slides: readonly CatalogTitleItem[];
  activeIndex: number;
  playHrefMap: ReadonlyMap<string, string>;
  myListIds: ReadonlySet<string>;
  togglingList: boolean;
  onSelectSlide: (idx: number) => void;
  onToggleMyList: (titleId: string) => void;
}

export function HeroBillboard({
  slides,
  activeIndex,
  playHrefMap,
  myListIds,
  togglingList,
  onSelectSlide,
  onToggleMyList,
}: HeroBillboardProps) {
  const title = slides[activeIndex] ?? slides[0];
  if (!title) {
    return null;
  }

  const artworkUrl = buildPosterUrl(title.backdropKey ?? title.posterKey);
  const playHref = playHrefMap.get(title.id) ?? buildWatchHref(title.videos?.[0]?.id ?? '', title.id);
  const detailHref = `/title/${encodeURIComponent(title.slug)}`;
  const inMyList = myListIds.has(title.id);

  return (
    <section
      className="hero-bleed"
      style={artworkUrl ? undefined : { background: getCardBackdropGradient(title.name) }}
    >
      {artworkUrl ? (
        <img
          src={artworkUrl}
          alt={title.name}
          className="hero-backdrop-img"
          loading="eager"
        />
      ) : null}
      <div className="hero-bleed-vignette" aria-hidden="true" />

      <div className="hero-bleed-inner">
        <div className="hero-content-col">
          <div className="hero-kicker-row">
            <span className="prime-included-pill">INCLUDED WITH STREAMLITE</span>
            {title.featured ? <span className="hero-badge">ORIGINAL PREMIERE</span> : null}
            <span className="hero-meta-chip">{title.releaseYear}</span>
            <span className="hero-meta-chip">{title.ageRating}+</span>
            {title.genres.slice(0, 3).map((g) => (
              <span key={g} className="hero-meta-chip">
                {g}
              </span>
            ))}
          </div>

          <h1 className="hero-bleed-title">{title.name}</h1>

          {title.synopsis ? (
            <p className="hero-synopsis">{title.synopsis}</p>
          ) : null}

          <div className="hero-actions">
            <Link to={playHref === '/watch/?titleId=' + encodeURIComponent(title.id) ? detailHref : playHref} className="btn btn-apple-play">
              <PlayIcon size={18} />
              <span>Play</span>
            </Link>

            <button
              type="button"
              className="btn-circle-glass"
              disabled={togglingList}
              aria-label={inMyList ? 'Remove from My List' : 'Add to My List'}
              title={inMyList ? 'In My List' : 'Add to My List'}
              onClick={() => onToggleMyList(title.id)}
            >
              {inMyList ? <CheckIcon size={18} /> : <PlusIcon size={18} />}
            </button>

            <Link
              to={detailHref}
              className="btn-circle-glass"
              aria-label={`Details for ${title.name}`}
              title="More Details"
            >
              <InfoIcon size={18} />
            </Link>
          </div>
        </div>

        {slides.length > 1 ? (
          <div className="hero-slide-controls">
            <button
              type="button"
              className="btn-icon"
              aria-label="Previous featured title"
              onClick={() => onSelectSlide((activeIndex - 1 + slides.length) % slides.length)}
            >
              <ChevronLeftIcon size={16} />
            </button>
            <div className="hero-dots" role="tablist" aria-label="Featured slides">
              {slides.map((s, idx) => (
                <button
                  key={s.id}
                  type="button"
                  role="tab"
                  aria-selected={idx === activeIndex}
                  aria-label={`Show ${s.name}`}
                  className={idx === activeIndex ? 'hero-dot active' : 'hero-dot'}
                  onClick={() => onSelectSlide(idx)}
                />
              ))}
            </div>
            <button
              type="button"
              className="btn-icon"
              aria-label="Next featured title"
              onClick={() => onSelectSlide((activeIndex + 1) % slides.length)}
            >
              <ChevronRightIcon size={16} />
            </button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
