import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { TrashIcon } from '../components/Icons.js';
import { GridSkeleton } from '../components/Skeletons.js';
import { TitleCard } from '../components/TitleCard.js';
import { ApiRequestError } from '../lib/api-error.js';
import type { MyListItem } from '../lib/library-client.js';
import type { CatalogTitleItem } from '../lib/playback-client.js';
import { useAuth } from '../context/AuthContext.js';

export function MyListPage() {
  const { libraryClient } = useAuth();

  const [entries, setEntries] = useState<MyListItem[]>([]);
  const [titleMap, setTitleMap] = useState<Map<string, CatalogTitleItem>>(new Map());
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hydrateEntries = useCallback(
    async (listItems: MyListItem[], signal?: AbortSignal) => {
      if (listItems.length === 0) {
        return;
      }
      const hydrated = await libraryClient.hydrateTitlesByIds(
        listItems.map((i) => i.titleId),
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
      .getMyList(24, undefined, controller.signal)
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
          setError(err instanceof ApiRequestError ? err.detail : 'Failed to load My List');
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
      const page = await libraryClient.getMyList(24, nextCursor);
      setEntries((prev) => [...prev, ...page.items]);
      setNextCursor(page.nextCursor);
      await hydrateEntries(page.items);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.detail : 'Failed to load more saved titles');
    } finally {
      setLoadingMore(false);
    }
  };

  const handleRemove = async (titleId: string) => {
    setError(null);
    try {
      await libraryClient.removeFromMyList(titleId);
      setEntries((prev) => prev.filter((item) => item.titleId !== titleId));
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.detail : 'Unable to remove title');
    }
  };

  return (
    <div className="page-shell">
      <div className="page-header">
        <div>
          <h1>My List</h1>
          <p>Bookmarked movies and series saved for your active viewer profile.</p>
        </div>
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
            Your list is empty. Explore titles on{' '}
            <Link to="/search" style={{ color: 'var(--text)', textDecoration: 'underline' }}>
              Browse &amp; Search
            </Link>{' '}
            to add favorites.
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
              return (
                <TitleCard
                  key={entry.titleId}
                  title={title}
                  footer={
                    <button
                      type="button"
                      className="btn"
                      style={{ width: '100%' }}
                      onClick={() => void handleRemove(entry.titleId)}
                    >
                      <TrashIcon size={14} />
                      <span>Remove</span>
                    </button>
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
