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

export function HomePage() {
  const { playbackClient, libraryClient } = useAuth();

  const [continueItems, setContinueItems] = useState<ContinueWatchingItem[]>([]);
  const [recRows, setRecRows] = useState<HydratedHomeRow[]>([]);
  const [catalogTitles, setCatalogTitles] = useState<CatalogTitleItem[]>([]);
  const [titleMap, setTitleMap] = useState<Map<string, CatalogTitleItem>>(new Map());
  const [heroTitle, setHeroTitle] = useState<CatalogTitleItem | null>(null);
  const [heroPlayHref, setHeroPlayHref] = useState<string>('/');
  const [myListIds, setMyListIds] = useState<Set<string>>(new Set());
  const [togglingHeroList, setTogglingHeroList] = useState(false);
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

        const pickedHero = selectHeroTitle(browse);
        let playTarget = pickedHero ? `/title/${encodeURIComponent(pickedHero.slug)}` : '/';

        if (pickedHero) {
          const detail = await playbackClient.getTitleBySlug(pickedHero.slug).catch(() => null);
          const readyVideo = detail?.videos?.find((v) => v.status.toUpperCase() === 'READY');
          if (readyVideo) {
            playTarget = buildWatchHref(readyVideo.id, pickedHero.id);
          }
        }

        if (!active) {
          return;
        }

        setTitleMap(map);
        setMyListIds(listSet);
        setContinueItems(cw.filter((item) => map.has(item.titleId)));
        setRecRows(hydrateHomeRows(recs.rows, map));
        setCatalogTitles(browse);
        setHeroTitle(pickedHero);
        setHeroPlayHref(playTarget);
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

  return (
    <div className="page-shell">
      {error ? (
        <div className="alert-error">
          <p>{error}</p>
        </div>
      ) : null}

      {heroTitle ? (
        <HeroBillboard
          title={heroTitle}
          playHref={heroPlayHref}
          inMyList={myListIds.has(heroTitle.id)}
          togglingList={togglingHeroList}
          onToggleMyList={(id) => void handleToggleHeroList(id)}
        />
      ) : null}

      {continueItems.length > 0 ? (
        <MediaRow title="Continue Watching" actionLabel="View History" actionTo="/history">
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
          <MediaRow key={row.key} title={isTrending ? 'Top Trending Now' : row.title}>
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

      <MediaRow title="Explore Full Catalog" actionLabel="Browse & Filter" actionTo="/search">
        {catalogTitles.length === 0 ? (
          <div className="card" style={{ minWidth: '340px' }}>
            <p style={{ margin: 0, color: 'var(--muted)' }}>
              No published titles found yet. Creators can upload and publish titles in{' '}
              <Link to="/studio" style={{ color: 'var(--text)', textDecoration: 'underline' }}>
                Creator Studio
              </Link>
              .
            </p>
          </div>
        ) : (
          catalogTitles.map((title) => (
            <TitleCard key={title.id} title={title} inCarousel variant="portrait" />
          ))
        )}
      </MediaRow>
    </div>
  );
}
