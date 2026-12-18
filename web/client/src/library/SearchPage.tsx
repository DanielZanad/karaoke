import { ArrowRight, Check, ListMusic, LoaderCircle, MonitorPlay, Play, Plus, TriangleAlert } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { ApiError, type ApiClient, type Song, type SongSearchCandidate } from '../api';
import { useParty } from '../party/PartyContext';
import { count } from '../shell/format';
import { Artwork, Button, Chip, Dialog, SearchField, StatusBadge, VideoThumbnail } from '../ui';
import { useWorkersHealth } from '../workers';
import { preparingSong, songClock, songGroup } from './library';
import { PreparingPanel } from './PreparingPanel';
import {
  filterResults,
  MIN_QUERY,
  RESULT_FILTERS,
  resultState,
  SearchCache,
  searchErrorText,
  type ResultFilter,
  type ResultState,
  type SearchResults,
} from './search';
import { UpNextPanel, usePartyQueue } from './UpNextPanel';
import { useShellLibrary } from './useLibrary';
import './Library.css';

/** One cache per signed-in session, kept while the host visits other pages. */
const caches = new WeakMap<ApiClient, SearchCache>();
function searchCache(api: ApiClient): SearchCache {
  let cache = caches.get(api);
  if (!cache) caches.set(api, (cache = new SearchCache((query, pageToken) => api.searchSongs(query, pageToken))));
  return cache;
}

function ResultAction({ state, title, adding, onAdd, onOpen }: { state: ResultState; title: string; adding: boolean; onAdd: () => void; onOpen: () => void }) {
  if (adding || state.action === 'adding')
    return (
      <Button tone="primary" icon={LoaderCircle} className="k-result__adding" disabled={adding} aria-label={`Adding ${title}: see its progress`} onClick={onOpen}>
        Adding…
      </Button>
    );
  if (state.action === 'library')
    return (
      <Button icon={Check} className="k-result__added" aria-label={`In library: open ${title}`} onClick={onOpen}>
        In library
      </Button>
    );
  if (state.action === 'failed')
    return (
      <Button icon={TriangleAlert} aria-label={`See what went wrong with ${title}`} onClick={onOpen}>
        View
      </Button>
    );
  return (
    <Button
      tone="primary"
      icon={Plus}
      disabled={state.action === 'blocked'}
      title={state.action === 'blocked' ? 'This server only downloads from channels its operator allowed.' : undefined}
      aria-label={`Add ${title}`}
      onClick={onAdd}
    >
      Add
    </Button>
  );
}

function RecentCard({ song }: { song: Song }) {
  return (
    <li>
      <Link to={`/songs/${song.id}`} className="k-song-card">
        <span className="k-song-card__art">
          <Artwork src={song.thumbnailUrl} seed={song.id} size="100%" />
          <span className="k-song-card__play" aria-hidden>
            <Play size={18} />
          </span>
        </span>
        <span className="k-song-card__text">
          <span className="k-song-card__title">{song.title}</span>
          <span className="k-song-card__meta">
            {[song.artist, song.durationMs && songClock(song.durationMs)].filter(Boolean).join(' · ')}
          </span>
        </span>
      </Link>
    </li>
  );
}

/** Search YouTube and add songs, next to what is being prepared and what plays next. */
export function SearchPage({ api }: { api: ApiClient }) {
  const { songs, error: libraryError, refresh, onUnauthorized } = useShellLibrary();
  const { open } = useParty();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const query = (params.get('q') ?? '').trim();
  const [text, setText] = useState(query);
  const [found, setFound] = useState<(SearchResults & { query: string }) | null>(null);
  const [searching, setSearching] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<ResultFilter>('all');
  // Searching the same words again after a failure.
  const [attempt, setAttempt] = useState(0);
  const [confirming, setConfirming] = useState<SongSearchCandidate | null>(null);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const workers = useWorkersHealth(api, songs?.map((song) => song.playback) ?? []);
  const queue = usePartyQueue();

  // The address holds the search, so Back and reload bring it back.
  useEffect(() => {
    setText(query);
    setError(null);
    setFilter('all');
    if (query.length < MIN_QUERY) {
      setFound(null);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    searchCache(api)
      .search(query)
      .then(
        (next) => !cancelled && setFound({ ...next, query }),
        (caught: unknown) => {
          if (cancelled) return;
          if (caught instanceof ApiError && caught.status === 401) return onUnauthorized();
          setFound(null);
          setError(searchErrorText(caught));
        },
      )
      .finally(() => !cancelled && setSearching(false));
    return () => {
      cancelled = true;
    };
  }, [api, query, attempt, onUnauthorized]);

  function submit(event: FormEvent) {
    event.preventDefault();
    const next = text.trim();
    if (next.length < MIN_QUERY) return setError('Type at least two characters.');
    if (next === query) setAttempt((value) => value + 1);
    else setParams({ q: next });
  }

  async function more() {
    const asked = query;
    setLoadingMore(true);
    setError(null);
    try {
      const next = await searchCache(api).more(asked);
      setFound((current) => (current?.query === asked ? { ...next, query: asked } : current));
    } catch (caught) {
      setError(searchErrorText(caught));
    } finally {
      setLoadingMore(false);
    }
  }

  async function confirmAdd() {
    if (!confirming) return;
    setAdding(true);
    setAddError(null);
    try {
      await api.addFromYouTube(confirming.providerId);
      await refresh();
      setConfirming(null);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) onUnauthorized();
      else setAddError(searchErrorText(caught));
    } finally {
      setAdding(false);
    }
  }

  const results = found?.results ?? [];
  const shown = filterResults(results, filter);
  const recent = songs?.filter((song) => songGroup(song.playback) === 'ready').slice(0, 4) ?? [];
  const preparing = songs && preparingSong(songs);
  const noneAllowed = results.length > 0 && results.every((result) => resultState(result, songs).action === 'blocked');

  return (
    <div className="k-page k-library k-search-page">
      <div className="k-search-page__top">
        <form role="search" className="k-search-page__form" onSubmit={submit}>
          <SearchField
            label="Search songs on YouTube"
            placeholder="Search a song or artist"
            value={text}
            onValueChange={(next) => {
              setText(next);
              if (next === '' && query) setParams({});
            }}
            loading={searching}
            source={{ label: 'YouTube', icon: MonitorPlay }}
            maxLength={200}
            autoFocus={!query}
            enterKeyHint="search"
          />
        </form>
        {queue && (
          <Button icon={ListMusic} className="k-search-page__queue" onClick={() => navigate(`/party/${queue.partyId}#queue`)}>
            Queue · {queue.count}
          </Button>
        )}
      </div>

      {found && results.length > 0 && (
        <div className="k-search-page__filters">
          <div className="k-library__chips" role="group" aria-label="Filter the results">
            {RESULT_FILTERS.map(({ key, label }) => (
              <Chip key={key} selected={filter === key} onClick={() => setFilter(key)}>
                {label}
              </Chip>
            ))}
          </div>
          <p className="k-micro k-search-page__facts" role="status">
            {filter === 'all' ? count(results.length, 'result') : `${shown.length} of ${count(results.length, 'result')}`} ·{' '}
            {(found.tookMs / 1000).toFixed(2)} s
          </p>
        </div>
      )}

      <div className="k-search-page__columns" data-rail={Boolean(preparing || queue) || undefined}>
        <div className="k-search-page__main">
          <section className="k-search-page__results" aria-labelledby="k-results-title">
            <div>
              <h1 id="k-results-title" className="k-search-page__heading">
                {query.length >= MIN_QUERY ? `Results for “${query}”` : 'Find a song'}
              </h1>
              <p className="k-search-page__sub">Pick a video. We download it, remove the vocals and find synced lyrics.</p>
            </div>
            {(error ?? libraryError) && <p className="k-library__error" role="alert">{error ?? libraryError}</p>}
            {searching && !found && <p className="k-library__muted" role="status">Searching YouTube…</p>}
            {found && results.length === 0 && <p className="k-library__muted" role="status">No videos found. Try the artist and the title together.</p>}
            {noneAllowed && (
              <p className="k-library__muted">
                None of these can be added: this server only downloads from YouTube channels its operator allowed (
                <code>YOUTUBE_ALLOWED_CHANNEL_IDS</code>). You can <Link to="/">upload a file you own</Link> instead.
              </p>
            )}
            {results.length > 0 && shown.length === 0 && (
              <p className="k-library__muted">None of the loaded results match this filter.{found?.nextPageToken ? ' Load more, or show all results.' : ''}</p>
            )}
            {shown.length > 0 && (
              <ul className="k-search-page__list" aria-busy={searching || undefined}>
                {shown.map((result) => {
                  const state = resultState(result, songs, workers);
                  return (
                    <li key={result.providerId} className="k-result">
                      <VideoThumbnail
                        src={result.thumbnailUrl}
                        seed={result.providerId}
                        duration={result.durationMs ? songClock(result.durationMs) : undefined}
                      />
                      <div className="k-result__info">
                        <h2 className="k-result__title">
                          {state.songId ? <Link to={`/songs/${state.songId}`}>{result.title}</Link> : result.title}
                        </h2>
                        <p className="k-result__channel">{result.artist}</p>
                      </div>
                      {state.badge && <StatusBadge {...state.badge} />}
                      <ResultAction
                        state={state}
                        title={result.title}
                        adding={adding && confirming?.providerId === result.providerId}
                        onAdd={() => {
                          setAddError(null);
                          setConfirming(result);
                        }}
                        onOpen={() => state.songId && navigate(`/songs/${state.songId}`)}
                      />
                    </li>
                  );
                })}
              </ul>
            )}
            {found?.nextPageToken && (
              <Button tone="ghost" className="k-search-page__more" loading={loadingMore} onClick={() => void more()}>
                More results
              </Button>
            )}
          </section>

          {songs && recent.length > 0 && (
            <section className="k-search-page__recent" aria-labelledby="k-recent-title">
              <div className="k-search-page__recent-head">
                <h2 id="k-recent-title">Recently added</h2>
                <Link to="/" className="k-micro">
                  {songs.length === 1 ? 'Library' : `All ${songs.length} songs`} <ArrowRight size={12} aria-hidden />
                </Link>
              </div>
              <ul className="k-search-page__cards">
                {recent.map((song) => (
                  <RecentCard key={song.id} song={song} />
                ))}
              </ul>
            </section>
          )}
        </div>

        {(preparing || queue) && (
          <aside className="k-search-page__rail" aria-label="In progress">
            {preparing && <PreparingPanel key={preparing.song.id} api={api} {...preparing} workers={workers} />}
            {queue && <UpNextPanel queue={queue} names={open?.snapshot?.participants} />}
          </aside>
        )}
      </div>

      <Dialog
        open={confirming !== null}
        icon={Plus}
        title={`Add “${confirming?.title ?? ''}”?`}
        confirmLabel="Add song"
        confirmIcon={Plus}
        busy={adding}
        onConfirm={() => void confirmAdd()}
        onCancel={() => setConfirming(null)}
      >
        The server will download this video’s audio and remove the vocals. Only add songs you own or have permission to
        download and process.
        {addError && (
          <span className="k-library__dialog-error" role="alert">
            {addError}
          </span>
        )}
      </Dialog>
    </div>
  );
}
