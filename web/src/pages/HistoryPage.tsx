import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { PlayIcon, TrashIcon } from '../components/Icons.js';
import { GridSkeleton } from '../components/Skeletons.js';
import { TitleCard } from '../components/TitleCard.js';
import { ApiRequestError } from '../lib/api-error.js';
import type { WatchHistoryItem } from '../lib/library-client.js';
import type { CatalogTitleItem } from '../lib/playback-client.js';
import { formatDuration } from '../lib/player-state.js';
import { buildWatchHref } from '../lib/ui-helpers.js';
import { useAuth } from '../context/AuthContext.js';

export function HistoryPage() {
  const { libraryClient } = useAuth();

  const [entries, setEntries] = useState<WatchHistoryItem[]>([]);
  const [titleMap, setTitleMap] = useState<Map<string, CatalogTitleItem>>(new Map());
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hydrateEntries = useCallback(
    async (items: WatchHistoryItem[], signal?: AbortSignal) => {
      if (items.length === 0) {
        return;
      }
      const hydrated = await libraryClient.hydrateTitlesByIds(
        items.map((i) => i.titleId),
        signal,
      );
      setTitleMap((prev) => {
        const merged = new Map(prev);
        for (const [id, title] of hydrated) {
          merged.set(id, title);
        }
        return merged;
      });
    },
    [libraryClient],
  );

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    void libraryClient
      .getHistory(24, undefined, controller.signal)
      .then(async (page) => {
        if (!active) {
          return;
        }
        setEntries(page.items);
        setNextCursor(page.nextCursor);
        await hydrateEntries(page.items, controller.signal);
      })
      .catch((err) => {
        if (active && !(err instanceof DOMException && err.name === 'AbortError')) {
          setError(err instanceof ApiRequestError ? err.detail : 'Failed to load watch history');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [libraryClient, hydrateEntries]);

  const handleLoadMore = async () => {
    if (!nextCursor) {
      return;
    }
    setLoadingMore(true);
    try {
      const page = await libraryClient.getHistory(24, nextCursor);
      setEntries((prev) => [...prev, ...page.items]);
      setNextCursor(page.nextCursor);
      await hydrateEntries(page.items);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.detail : 'Failed to load more history');
    } finally {
      setLoadingMore(false);
    }
  };

  const handleDeleteItem = async (videoId: string) => {
    setError(null);
    try {
      await libraryClient.deleteHistoryItem(videoId);
      setEntries((prev) => prev.filter((item) => item.videoId !== videoId));
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.detail : 'Unable to delete history entry');
    }
  };

  const handleClearAll = async () => {
    setError(null);
    setClearing(true);
    try {
      await libraryClient.clearHistory();
      setEntries([]);
      setNextCursor(null);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.detail : 'Unable to clear watch history');
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="page-shell">
      <div className="page-header">
        <div>
          <h1>Watch History</h1>
          <p>Resume playback offsets &amp; completed titles for your active viewer profile.</p>
        </div>
        {entries.length > 0 ? (
          <button
            type="button"
            className="btn"
            disabled={clearing}
            onClick={() => void handleClearAll()}
          >
            <TrashIcon size={15} />
            <span>{clearing ? 'Clearing...' : 'Clear All History'}</span>
          </button>
        ) : null}
      </div>

      {error ? (
        <div className="alert-error">
          <p>{error}</p>
        </div>
      ) : null}

      {loading ? (
        <GridSkeleton count={6} />
      ) : entries.length === 0 ? (
        <div className="card">
          <p style={{ margin: 0, color: 'var(--muted)' }}>
            No watch history recorded yet. Start watching from{' '}
            <Link to="/" style={{ color: 'var(--text)', textDecoration: 'underline' }}>
              Home
            </Link>
            .
          </p>
        </div>
      ) : (
        <>
          <div className="grid-cards">
            {entries.map((entry) => {
              const title = titleMap.get(entry.titleId);
              if (!title) {
                return null;
              }
              const ratio = entry.durationSec > 0 ? entry.positionSec / entry.durationSec : 0;
              return (
                <TitleCard
                  key={entry.videoId}
                  title={title}
                  variant="landscape"
                  href={buildWatchHref(entry.videoId, entry.titleId)}
                  subtitle={
                    entry.completed
                      ? `Completed (${formatDuration(entry.durationSec)})`
                      : `Stopped at ${formatDuration(entry.positionSec)} / ${formatDuration(entry.durationSec)}`
                  }
                  progressRatio={entry.completed ? 1 : ratio}
                  badge={entry.completed ? 'COMPLETED' : 'WATCHED'}
                  footer={
                    <>
                      <Link
                        to={buildWatchHref(entry.videoId, entry.titleId)}
                        className="btn btn-primary"
                        style={{ flex: 1 }}
                      >
                        <PlayIcon size={14} />
                        <span>Resume</span>
                      </Link>
                      <button
                        type="button"
                        className="btn"
                        aria-label={`Remove ${title.name} from history`}
                        onClick={() => void handleDeleteItem(entry.videoId)}
                      >
                        <TrashIcon size={14} />
                      </button>
                    </>
                  }
                />
              );
            })}
          </div>
          {nextCursor ? (
            <div style={{ marginTop: '1.5rem', display: 'flex', justifyContent: 'center' }}>
              <button
                type="button"
                className="btn"
                disabled={loadingMore}
                onClick={() => void handleLoadMore()}
              >
                {loadingMore ? 'Loading...' : 'Load More'}
              </button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
