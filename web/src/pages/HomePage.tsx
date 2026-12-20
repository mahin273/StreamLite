import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { HeroBillboard } from '../components/HeroBillboard.js';
import { MediaRow } from '../components/MediaRow.js';
import { HomeSkeleton } from '../components/Skeletons.js';
import { TitleCard } from '../components/TitleCard.js';
import { ApiRequestError } from '../lib/api-error.js';
import {
  deduplicateTitleIds,
  hydrateHomeRows,
  type ContinueWatchingItem,
  type HydratedHomeRow,
} from '../lib/library-client.js';
import type { CatalogTitleItem } from '../lib/playback-client.js';
import { formatDuration } from '../lib/player-state.js';
import { buildWatchHref, selectHeroTitle } from '../lib/ui-helpers.js';
import { useAuth } from '../context/AuthContext.js';

type QuickCategory = 'all' | 'movie' | 'series';

export function HomePage() {
  const { playbackClient, libraryClient } = useAuth();

  const [continueItems, setContinueItems] = useState<ContinueWatchingItem[]>([]);
  const [recRows, setRecRows] = useState<HydratedHomeRow[]>([]);
  const [catalogTitles, setCatalogTitles] = useState<CatalogTitleItem[]>([]);
  const [titleMap, setTitleMap] = useState<Map<string, CatalogTitleItem>>(new Map());
  const [heroSlides, setHeroSlides] = useState<CatalogTitleItem[]>([]);
  const [heroIndex, setHeroIndex] = useState(0);
  const [playHrefMap, setPlayHrefMap] = useState<Map<string, string>>(new Map());
  const [myListIds, setMyListIds] = useState<Set<string>>(new Set());
  const [togglingHeroList, setTogglingHeroList] = useState(false);
  const [quickCat, setQuickCat] = useState<QuickCategory>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    async function loadHome() {
      try {
        const [cwRes, recsRes, browseRes, myListRes] = await Promise.allSettled([
          libraryClient.getContinueWatching(12, controller.signal),
          libraryClient.getHomeRecs(12, controller.signal),
          playbackClient.listTitles(),
          libraryClient.getMyList(50, undefined, controller.signal),
        ]);

        if (!active) {
          return;
        }

        const cw = cwRes.status === 'fulfilled' ? cwRes.value : [];
        const recs = recsRes.status === 'fulfilled' ? recsRes.value : { coldStart: true, rows: [] };
        const browse = browseRes.status === 'fulfilled' ? browseRes.value.items : [];
        const listSet = new Set(
          myListRes.status === 'fulfilled' ? myListRes.value.items.map((i) => i.titleId) : [],
        );

        if (browseRes.status === 'rejected' && recsRes.status === 'rejected') {
          const reason = browseRes.reason;
          setError(reason instanceof ApiRequestError ? reason.detail : 'Unable to load catalog');
        }

        const map = new Map<string, CatalogTitleItem>();
        for (const t of browse) {
          map.set(t.id, t);
        }

        const neededIds = deduplicateTitleIds([
          ...cw.map((item) => item.titleId),
          ...recs.rows.flatMap((row) => row.items),
        ]).filter((id) => !map.has(id));

        if (neededIds.length > 0) {
          const hydrated = await libraryClient
            .hydrateTitlesByIds(neededIds, controller.signal)
            .catch(() => new Map<string, CatalogTitleItem>());
          for (const [id, title] of hydrated) {
            map.set(id, title);
          }
        }

        const lead = selectHeroTitle(browse);
        const orderedSlides = lead
          ? [lead, ...browse.filter((t) => t.id !== lead.id)].slice(0, 4)
          : [];

        const hrefs = new Map<string, string>();
        await Promise.all(
          orderedSlides.map(async (slide) => {
            const detail = await playbackClient.getTitleBySlug(slide.slug).catch(() => null);
            const readyVideo = detail?.videos?.find((v) => v.status.toUpperCase() === 'READY');
            hrefs.set(
              slide.id,
              readyVideo
                ? buildWatchHref(readyVideo.id, slide.id)
                : `/title/${encodeURIComponent(slide.slug)}`,
            );
          }),
        );

        if (!active) {
          return;
        }

        setTitleMap(map);
        setMyListIds(listSet);
        setContinueItems(cw.filter((item) => map.has(item.titleId)));
        setRecRows(hydrateHomeRows(recs.rows, map));
        setCatalogTitles(browse);
        setHeroSlides(orderedSlides);
        setPlayHrefMap(hrefs);
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    }

    void loadHome();

    return () => {
      active = false;
      controller.abort();
    };
  }, [libraryClient, playbackClient]);

  const handleToggleHeroList = async (titleId: string) => {
    setError(null);
    setTogglingHeroList(true);
    const wasInList = myListIds.has(titleId);
    setMyListIds((prev) => {
      const next = new Set(prev);
      if (wasInList) next.delete(titleId);
      else next.add(titleId);
      return next;
    });

    try {
      if (wasInList) {
        await libraryClient.removeFromMyList(titleId);
      } else {
        await libraryClient.addToMyList(titleId);
      }
    } catch (err) {
      setMyListIds((prev) => {
        const reverted = new Set(prev);
        if (wasInList) reverted.add(titleId);
        else reverted.delete(titleId);
        return reverted;
      });
      setError(err instanceof ApiRequestError ? err.detail : 'Unable to update My List');
    } finally {
      setTogglingHeroList(false);
    }
  };

  if (loading) {
    return <HomeSkeleton />;
  }

  const filteredCatalog =
    quickCat === 'all' ? catalogTitles : catalogTitles.filter((t) => t.type === quickCat);

  return (
    <div>
      {heroSlides.length > 0 ? (
        <HeroBillboard
          slides={heroSlides}
          activeIndex={heroIndex}
          playHrefMap={playHrefMap}
          myListIds={myListIds}
          togglingList={togglingHeroList}
          onSelectSlide={setHeroIndex}
          onToggleMyList={(id) => void handleToggleHeroList(id)}
        />
      ) : null}

      <div className="page-shell" style={{ paddingTop: '1.25rem' }}>
        {error ? (
          <div className="alert-error">
            <p>{error}</p>
          </div>
        ) : null}

        {continueItems.length > 0 ? (
          <MediaRow title="Continue Watching" actionLabel="Watch History" actionTo="/history">
            {continueItems.map((item) => {
              const title = titleMap.get(item.titleId);
              if (!title) {
                return null;
              }
              const targetVideoId = item.nextEpisode?.videoId ?? item.videoId;
              const ratio = item.durationSec > 0 ? item.positionSec / item.durationSec : 0;
              const sub = item.nextEpisode
                ? `Up next: S${item.nextEpisode.seasonNumber}E${item.nextEpisode.episodeNumber}`
                : `Resume at ${formatDuration(item.positionSec)}`;
              return (
                <TitleCard
                  key={`${item.titleId}:${item.videoId}`}
                  title={title}
                  inCarousel
                  variant="landscape"
                  href={buildWatchHref(targetVideoId, title.id)}
                  subtitle={sub}
                  progressRatio={item.nextEpisode ? undefined : ratio}
                  badge={item.nextEpisode ? 'NEXT EP' : 'RESUME'}
                />
              );
            })}
          </MediaRow>
        ) : null}

        {recRows.map((row) => {
          const isTrending = row.key === 'trending';
          return (
            <MediaRow key={row.key} title={isTrending ? 'Top 10 Trending Now' : row.title}>
              {row.cards.map((title, idx) => (
                <TitleCard
                  key={title.id}
                  title={title}
                  inCarousel
                  variant="portrait"
                  rank={isTrending ? idx + 1 : undefined}
                />
              ))}
            </MediaRow>
          );
        })}

        <section className="row-section">
          <div className="row-header" style={{ flexWrap: 'wrap', gap: '0.85rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
              <h2>Browse Collection</h2>
              <div className="prime-segment-tabs" role="tablist" aria-label="Filter collection">
                <button
                  type="button"
                  role="tab"
                  aria-selected={quickCat === 'all'}
                  className={quickCat === 'all' ? 'prime-tab active' : 'prime-tab'}
                  onClick={() => setQuickCat('all')}
                >
                  All
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={quickCat === 'movie'}
                  className={quickCat === 'movie' ? 'prime-tab active' : 'prime-tab'}
                  onClick={() => setQuickCat('movie')}
                >
                  Movies
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={quickCat === 'series'}
                  className={quickCat === 'series' ? 'prime-tab active' : 'prime-tab'}
                  onClick={() => setQuickCat('series')}
                >
                  Series
                </button>
              </div>
            </div>
            <Link to="/search" className="row-link">
              All Filters &amp; Search &rarr;
            </Link>
          </div>

          {filteredCatalog.length === 0 ? (
            <div className="card">
              <p style={{ margin: 0, color: 'var(--muted)' }}>
                No published titles in this category yet. Creators can upload titles in{' '}
                <Link to="/studio" style={{ color: 'var(--text)', textDecoration: 'underline' }}>
                  Creator Studio
                </Link>
                .
              </p>
            </div>
          ) : (
            <div className="carousel-track">
              {filteredCatalog.map((title) => (
                <TitleCard key={title.id} title={title} inCarousel variant="portrait" />
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
