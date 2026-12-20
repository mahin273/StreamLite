import { useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { GridSkeleton } from '../components/Skeletons.js';
import { TitleCard } from '../components/TitleCard.js';
import { ApiRequestError } from '../lib/api-error.js';
import type { CatalogTitleItem } from '../lib/playback-client.js';
import { useAuth } from '../context/AuthContext.js';

export function SearchPage() {
  const { libraryClient } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialQuery = searchParams.get('q') ?? '';
  const paramType = searchParams.get('type');
  const initialType: '' | 'movie' | 'series' =
    paramType === 'movie' || paramType === 'series' ? paramType : '';

  const [queryText, setQueryText] = useState(initialQuery);
  const [genre, setGenre] = useState('');
  const [type, setType] = useState<'' | 'movie' | 'series'>(initialType);
  const [year, setYear] = useState('');
  const [sort, setSort] = useState<'newest' | 'year' | 'name'>('newest');

  const [genres, setGenres] = useState<string[]>([]);
  const [items, setItems] = useState<CatalogTitleItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setQueryText(initialQuery);
  }, [initialQuery]);

  useEffect(() => {
    setType(initialType);
  }, [initialType]);

  useEffect(() => {
    const controller = new AbortController();
    void libraryClient
      .getGenres(controller.signal)
      .then((list) => setGenres(list))
      .catch(() => {});
    return () => controller.abort();
  }, [libraryClient]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setLoading(true);
    setError(null);

    const trimmedQuery = queryText.trim();
    const timer = setTimeout(() => {
      if (trimmedQuery.length > 0) {
        void libraryClient
          .searchTitles(trimmedQuery, 24, controller.signal)
          .then((results) => {
            if (!active) {
              return;
            }
            const filtered = results.filter((item) => {
              if (type && item.type !== type) return false;
              if (genre && !item.genres.includes(genre)) return false;
              if (year && String(item.releaseYear) !== year.trim()) return false;
              return true;
            });
            setItems(filtered);
            setNextCursor(null);
          })
          .catch((err) => {
            if (active && !(err instanceof DOMException && err.name === 'AbortError')) {
              setError(err instanceof ApiRequestError ? err.detail : 'Search failed');
            }
          })
          .finally(() => {
            if (active) setLoading(false);
          });
      } else {
        const numericYear = Number(year);
        void libraryClient
          .browseTitles(
            {
              genre: genre || undefined,
              type: type || undefined,
              year: year && Number.isInteger(numericYear) ? numericYear : undefined,
              sort,
              limit: 24,
            },
            controller.signal,
          )
          .then((page) => {
            if (!active) {
              return;
            }
            setItems(page.items);
            setNextCursor(page.nextCursor);
          })
          .catch((err) => {
            if (active && !(err instanceof DOMException && err.name === 'AbortError')) {
              setError(err instanceof ApiRequestError ? err.detail : 'Failed to browse catalog');
            }
          })
          .finally(() => {
            if (active) setLoading(false);
          });
      }
    }, 180);

    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [libraryClient, queryText, genre, type, year, sort]);

  const handleLoadMore = async () => {
    if (!nextCursor || queryText.trim()) {
      return;
    }
    setLoadingMore(true);
    setError(null);
    try {
      const numericYear = Number(year);
      const page = await libraryClient.browseTitles({
        genre: genre || undefined,
        type: type || undefined,
        year: year && Number.isInteger(numericYear) ? numericYear : undefined,
        sort,
        cursor: nextCursor,
        limit: 24,
      });
      setItems((prev) => [...prev, ...page.items]);
      setNextCursor(page.nextCursor);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.detail : 'Unable to load more titles');
    } finally {
      setLoadingMore(false);
    }
  };

  const handleReset = (e: FormEvent) => {
    e.preventDefault();
    setQueryText('');
    setGenre('');
    setType('');
    setYear('');
    setSort('newest');
    setSearchParams({});
  };

  return (
    <div className="page-shell">
      <div className="page-header">
        <div>
          <h1>Explore Catalog</h1>
          <p>Full-text &amp; trigram search paired with cursor-paginated genre, year, and maturity filters.</p>
        </div>
      </div>

      <form className="card" onSubmit={handleReset}>
        <div className="filter-bar">
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label htmlFor="search-q">Search Query</label>
            <input
              id="search-q"
              type="search"
              placeholder="Title, synopsis, or cast..."
              value={queryText}
              onChange={(e) => {
                const v = e.target.value;
                setQueryText(v);
                setSearchParams(v.trim() ? { q: v.trim() } : {});
              }}
            />
          </div>

          <div className="form-group" style={{ marginBottom: 0 }}>
            <label htmlFor="filter-type">Type</label>
            <select
              id="filter-type"
              className="select-control"
              value={type}
              onChange={(e) => setType(e.target.value as '' | 'movie' | 'series')}
            >
              <option value="">Movies &amp; Series</option>
              <option value="movie">Movies</option>
              <option value="series">Series</option>
            </select>
          </div>

          <div className="form-group" style={{ marginBottom: 0 }}>
            <label htmlFor="filter-year">Release Year</label>
            <input
              id="filter-year"
              type="number"
              min={1888}
              max={2100}
              placeholder="Any year"
              value={year}
              onChange={(e) => setYear(e.target.value)}
            />
          </div>

          <div className="form-group" style={{ marginBottom: 0 }}>
            <label htmlFor="filter-sort">Sort (Browse)</label>
            <select
              id="filter-sort"
              className="select-control"
              value={sort}
              disabled={queryText.trim().length > 0}
              onChange={(e) => setSort(e.target.value as 'newest' | 'year' | 'name')}
            >
              <option value="newest">Newest Added</option>
              <option value="year">Release Year</option>
              <option value="name">Alphabetical (A–Z)</option>
            </select>
          </div>

          <button type="submit" className="btn">
            Reset All
          </button>
        </div>

        {genres.length > 0 ? (
          <div className="genre-chips" role="group" aria-label="Filter by genre">
            <button
              type="button"
              className={genre === '' ? 'chip-btn active' : 'chip-btn'}
              onClick={() => setGenre('')}
            >
              All Genres
            </button>
            {genres.map((g) => (
              <button
                key={g}
                type="button"
                className={genre === g ? 'chip-btn active' : 'chip-btn'}
                onClick={() => setGenre(genre === g ? '' : g)}
              >
                {g}
              </button>
            ))}
          </div>
        ) : null}
      </form>

      {error ? (
        <div className="alert-error" style={{ marginTop: '1rem' }}>
          <p>{error}</p>
        </div>
      ) : null}

      {loading ? (
        <GridSkeleton count={8} />
      ) : items.length === 0 ? (
        <div className="card" style={{ marginTop: '1.25rem' }}>
          <p style={{ margin: 0, color: 'var(--muted)' }}>
            No matching published titles within your profile&apos;s maturity limit.
          </p>
        </div>
      ) : (
        <>
          <div className="grid-cards">
            {items.map((item) => (
              <TitleCard key={item.id} title={item} />
            ))}
          </div>
          {nextCursor ? (
            <div style={{ marginTop: '1.75rem', display: 'flex', justifyContent: 'center' }}>
              <button
                type="button"
                className="btn"
                disabled={loadingMore}
                onClick={() => void handleLoadMore()}
              >
                {loadingMore ? 'Loading more...' : 'Load More'}
              </button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
