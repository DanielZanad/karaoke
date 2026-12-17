import { useState, type FormEvent } from 'react';
import { ApiError, type ApiClient, type SongSearchCandidate } from './api';
import { formatTime } from './lyrics';

export interface PickedSong {
  id: string;
  title: string;
}

function searchErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.errorCode === 'YOUTUBE_NOT_CONFIGURED')
      return 'YouTube search is not configured on this server. Set YOUTUBE_API_KEY in the API settings.';
    if (error.status === 401) return 'Your session expired. Sign in again.';
  }
  return error instanceof Error ? error.message : 'Something went wrong';
}

/**
 * Search YouTube by song name and add a result to the library. Adding a
 * result downloads its audio on the server and separates the vocals from the
 * instrumental; `onPick` is called with the song as soon as it exists (it
 * becomes playable when processing finishes).
 */
export function SongSearch({
  api,
  onPick,
  pickLabel = 'Open',
  autoFocus,
}: {
  api: ApiClient;
  onPick: (song: PickedSong) => void | Promise<void>;
  /** Label for songs already in the library. */
  pickLabel?: string;
  autoFocus?: boolean;
}) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SongSearchCandidate[] | null>(null);
  const [nextPage, setNextPage] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);

  async function search(event?: FormEvent<HTMLFormElement>, pageToken?: string) {
    event?.preventDefault();
    const text = query.trim();
    if (text.length < 2) return setError('Type at least two characters.');
    setSearching(true);
    setError(null);
    try {
      const page = await api.searchSongs(text, pageToken);
      setResults((current) => (pageToken && current ? [...current, ...page.results] : page.results));
      setNextPage(page.nextPageToken);
    } catch (caught) {
      setError(searchErrorText(caught));
    } finally {
      setSearching(false);
    }
  }

  async function add(result: SongSearchCandidate) {
    setAdding(result.providerId);
    setError(null);
    try {
      const started = await api.addFromYouTube(result.providerId);
      setResults(
        (current) =>
          current?.map((item) =>
            item.providerId === result.providerId
              ? { ...item, songId: started.songId, acquisitionStatus: started.acquisition.status }
              : item,
          ) ?? null,
      );
      setConfirming(null);
      await onPick({ id: started.songId, title: result.title });
    } catch (caught) {
      setError(searchErrorText(caught));
    } finally {
      setAdding(null);
    }
  }

  return (
    <div className="song-search">
      <form onSubmit={(event) => void search(event)} className="row" role="search">
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search a song or artist…"
          aria-label="Search songs on YouTube"
          maxLength={200}
          autoFocus={autoFocus}
        />
        <button type="submit" disabled={searching}>{searching ? 'Searching…' : 'Search'}</button>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
      {results && results.length === 0 && <p className="muted">No results.</p>}
      {results && results.length > 0 && results.every((result) => !result.acquirable && !result.songId) && (
        <p className="muted small">
          None of these can be added: this server only downloads from YouTube channels its operator allowlisted
          (<code>YOUTUBE_ALLOWED_CHANNEL_IDS</code>) for audio they may use. You can upload an audio file you own
          instead.
        </p>
      )}
      {results && results.length > 0 && (
        <ul className="results">
          {results.map((result) => (
            <li key={result.providerId}>
              {result.thumbnailUrl ? (
                <img src={result.thumbnailUrl} alt="" className="result-thumb" loading="lazy" />
              ) : (
                <span className="result-thumb" />
              )}
              <div className="result-text">
                <span className="result-title">{result.title}</span>
                <span className="muted small">
                  {result.artist}
                  {result.durationMs ? ` · ${formatTime(result.durationMs / 1000)}` : ''}
                </span>
                {confirming === result.providerId && (
                  <span className="confirm small">
                    The server will download this video's audio and remove the vocals. Only add songs you
                    own or have permission to download and process.
                  </span>
                )}
              </div>
              <div className="result-actions">
                {result.songId ? (
                  <button onClick={() => void onPick({ id: result.songId!, title: result.title })}>
                    {result.acquisitionStatus === 'FAILED' ? 'View' : pickLabel}
                  </button>
                ) : !result.acquirable ? (
                  <span className="muted small" title="The server only downloads from channels its operator allowlisted.">
                    Not available
                  </span>
                ) : confirming === result.providerId ? (
                  <>
                    <button className="play" disabled={adding !== null} onClick={() => void add(result)}>
                      {adding === result.providerId ? 'Adding…' : 'Confirm'}
                    </button>
                    <button className="link" onClick={() => setConfirming(null)}>Cancel</button>
                  </>
                ) : (
                  <button onClick={() => setConfirming(result.providerId)}>Add</button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {nextPage && (
        <button className="link" disabled={searching} onClick={() => void search(undefined, nextPage)}>
          More results
        </button>
      )}
    </div>
  );
}
