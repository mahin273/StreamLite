import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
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
import { useAuth } from '../context/AuthContext.js';

export function HomePage() {
  const { playbackClient, libraryClient, profile } = useAuth();

  const [continueItems, setContinueItems] = useState<ContinueWatchingItem[]>([]);
  const [recRows, setRecRows] = useState<HydratedHomeRow[]>([]);
  const [catalogTitles, setCatalogTitles] = useState<CatalogTitleItem[]>([]);
  const [titleMap, setTitleMap] = useState<Map<string, CatalogTitleItem>>(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    async function loadHome() {
      try {
        const [cwRes, recsRes, browseRes] = await Promise.allSettled([
          libraryClient.getContinueWatching(12, controller.signal),
          libraryClient.getHomeRecs(12, controller.signal),
          playbackClient.listTitles(),
        ]);

        if (!active) {
          return;
        }

        const cw = cwRes.status === 'fulfilled' ? cwRes.value : [];
        const recs = recsRes.status === 'fulfilled' ? recsRes.value : { coldStart: true, rows: [] };
        const browse = browseRes.status === 'fulfilled' ? browseRes.value.items : [];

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

        if (!active) {
          return;
        }

        setTitleMap(map);
        setContinueItems(cw.filter((item) => map.has(item.titleId)));
        setRecRows(hydrateHomeRows(recs.rows, map));
        setCatalogTitles(browse);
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

  return (
    <div className="page-shell">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <h1 style={{ marginBottom: '0.3rem' }}>Browse Titles</h1>
          <p style={{ marginTop: 0, color: 'var(--muted)' }}>
            Personalized &amp; age-filtered for{' '}
            {profile ? `${profile.name} (${profile.ageLimit}+)` : 'your active profile'}.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.6rem' }}>
          <Link to="/search" className="btn">
            Search &amp; Filter
          </Link>
          <Link to="/profiles" className="btn">
            Switch Profile
          </Link>
        </div>
      </div>

      {error ? (
        <div className="alert-error">
          <p>{error}</p>
        </div>
      ) : null}

      {loading ? (
        <p style={{ color: 'var(--muted)' }}>Loading your home feed...</p>
      ) : (
        <>
          {continueItems.length > 0 ? (
            <section className="row-section">
              <div className="row-header">
                <h2>Continue Watching</h2>
                <Link to="/history" style={{ fontSize: '0.88rem', color: 'var(--muted)' }}>
                  View History &rarr;
                </Link>
              </div>
              <div className="grid-cards">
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
                      href={`/watch/${encodeURIComponent(targetVideoId)}`}
                      subtitle={sub}
                      progressRatio={item.nextEpisode ? undefined : ratio}
                      badge={item.nextEpisode ? 'NEXT EP' : 'RESUME'}
                    />
                  );
                })}
              </div>
            </section>
          ) : null}

          {recRows.map((row) => (
            <section key={row.key} className="row-section">
              <div className="row-header">
                <h2>{row.title}</h2>
              </div>
              <div className="grid-cards">
                {row.cards.map((title) => (
                  <TitleCard key={title.id} title={title} />
                ))}
              </div>
            </section>
          ))}

          <section className="row-section">
            <div className="row-header">
              <h2>All Published Titles</h2>
            </div>
            {catalogTitles.length === 0 ? (
              <div className="card">
                <p style={{ margin: 0, color: 'var(--muted)' }}>
                  No published titles found yet. Creators can upload and publish titles in{' '}
                  <Link to="/studio" style={{ color: 'var(--text)', textDecoration: 'underline' }}>
                    Creator Studio
                  </Link>
                  .
                </p>
              </div>
            ) : (
              <div className="grid-cards">
                {catalogTitles.map((title) => (
                  <TitleCard key={title.id} title={title} />
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
