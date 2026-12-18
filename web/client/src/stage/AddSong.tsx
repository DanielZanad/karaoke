import { LoaderCircle, MonitorPlay, Plus } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ApiError, type ApiClient, type Participant, type PartySnapshot, type Song, type SongSearchCandidate } from '../api';
import { songBadge, songClock } from '../library/library';
import { MIN_QUERY, resultState, searchCache, searchErrorText } from '../library/search';
import { useShellLibrary } from '../library/useLibrary';
import type { OpenParty } from '../party/PartyContext';
import { Artwork, Button, Chip, Dialog, SearchField } from '../ui';
import { firstName, firstNames, librarySuggestions } from './stage';

/** The API allows this many singers for one song. */
const MAX_SINGERS = 4;

function SongRow({ art, seed, title, meta, action }: { art: string | null; seed: string; title: string; meta: string; action: React.ReactNode }) {
  return (
    <li className="k-add__row">
      <Artwork src={art} seed={seed} size={40} radius={6} />
      <div className="k-queue__info">
        <p className="k-queue__title"><span title={title}>{title}</span></p>
        <p className="k-queue__meta">{meta}</p>
      </div>
      {action}
    </li>
  );
}

function Singers({ people, chosen, onToggle }: { people: Participant[]; chosen: string[]; onToggle: (id: string) => void }) {
  return (
    <div className="k-add__singers" role="group" aria-label="Who sings it">
      <span className="k-micro">For</span>
      {people.map((person) => (
        <Chip key={person.id} size="micro" selected={chosen.includes(person.id)} disabled={!chosen.includes(person.id) && chosen.length >= MAX_SINGERS} onClick={() => onToggle(person.id)}>
          {firstName(person.displayName)}
        </Chip>
      ))}
    </div>
  );
}

/** Search the library and YouTube, and queue a song for anyone at the party. */
export function AddSong({ api, party, snapshot, onSearchingChange }: { api: ApiClient; party: OpenParty; snapshot: PartySnapshot; onSearchingChange: (searching: boolean) => void }) {
  const { songs, refresh, onUnauthorized } = useShellLibrary();
  const [text, setText] = useState('');
  const [found, setFound] = useState<{ query: string; results: SongSearchCandidate[] } | null>(null);
  const [searching, setSearching] = useState(false);
  const [singers, setSingers] = useState<string[]>([]);
  const [adding, setAdding] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<SongSearchCandidate | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState('');
  const asked = useRef('');
  const heading = useId();

  const query = text.trim();
  const open = query.length > 0;
  useEffect(() => onSearchingChange(open), [open, onSearchingChange]);

  const people = [...snapshot.participants].sort((a, b) => Number(a.role === 'HOST') - Number(b.role === 'HOST'));
  const chosen = singers.filter((id) => people.some((person) => person.id === id));
  const picked = people.filter((person) => chosen.includes(person.id));

  function change(next: string) {
    setText(next);
    setError(null);
    setAdded('');
    if (!next.trim()) {
      setFound(null);
      asked.current = '';
    }
  }

  async function searchYouTube(event?: FormEvent) {
    event?.preventDefault();
    if (query.length < MIN_QUERY || searching) return;
    asked.current = query;
    setSearching(true);
    setError(null);
    try {
      const { results } = await searchCache(api).search(query);
      if (asked.current === query) setFound({ query, results });
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) return onUnauthorized();
      if (asked.current === query) setError(searchErrorText(caught));
    } finally {
      setSearching(false);
    }
  }

  async function queue(songId: string, title: string) {
    // The same song may be on its way out: the server must not see both.
    await party.queue.settle();
    await party.partyApi.addToQueue(party.partyId, songId, chosen.length > 0 ? chosen : undefined);
    change('');
    setSingers([]);
    setAdded(`Added “${title}”${picked.length > 0 ? ` for ${firstNames(picked)}` : ''}`);
  }

  async function run(key: string, work: () => Promise<void>) {
    setAdding(key);
    setError(null);
    try {
      await work();
    } catch (caught) {
      setError(searchErrorText(caught));
    } finally {
      setAdding(null);
    }
  }

  const addSong = (songId: string, title: string) => run(songId, () => queue(songId, title));
  const download = (video: SongSearchCandidate) =>
    run(video.providerId, async () => {
      const { songId } = await api.addFromYouTube(video.providerId);
      setConfirming(null);
      await Promise.all([refresh(), queue(songId, video.title)]);
    });

  const matches = librarySuggestions(songs, query);
  const addButton = (key: string, title: string, onClick: () => void, disabled = false) => (
    <Button tone="primary" icon={Plus} aria-label={`Add ${title} to the queue`} loading={adding === key} disabled={disabled || adding !== null} onClick={onClick}>
      Add
    </Button>
  );
  const songMeta = (song: Song) => {
    const badge = songBadge(song.playback);
    return [song.artist, songClock(song.durationMs), badge.status !== 'ready' && 'preparing'].filter(Boolean).join(' · ');
  };

  return (
    <div className="k-add" data-open={open || undefined}>
      <form role="search" onSubmit={(event) => void searchYouTube(event)}>
        <SearchField
          className="k-add__field"
          label="Add a song to the queue"
          placeholder="Add a song for someone…"
          value={text}
          onValueChange={change}
          loading={searching}
          source={{ label: 'YouTube', icon: MonitorPlay }}
          shortcut={null}
          maxLength={200}
          enterKeyHint="search"
        />
      </form>
      {added && <p className="k-add__added" role="status">{added}</p>}
      {error && !confirming && <p className="k-host__error" role="alert">{error}</p>}
      {open && (
        <div className="k-add__results">
          <Singers people={people} chosen={chosen} onToggle={(id) => setSingers(chosen.includes(id) ? chosen.filter((item) => item !== id) : [...chosen, id])} />
          <h3 className="k-micro" id={`${heading}-library`}>In your library</h3>
          {matches.length > 0 ? (
            <ul aria-labelledby={`${heading}-library`}>
              {matches.map((song) => (
                <SongRow key={song.id} art={song.thumbnailUrl} seed={song.id} title={song.title} meta={songMeta(song)} action={addButton(song.id, song.title, () => void addSong(song.id, song.title))} />
              ))}
            </ul>
          ) : (
            <p className="k-add__none">{songs ? 'No song matches.' : 'Loading the library…'}</p>
          )}
          <h3 className="k-micro" id={`${heading}-youtube`}>On YouTube</h3>
          {found && found.query === query ? (
            found.results.length > 0 ? (
              <ul aria-labelledby={`${heading}-youtube`}>
                {found.results.map((video) => {
                  const state = resultState(video, songs);
                  const { songId } = state;
                  const usable = state.action === 'add' || (songId !== null && state.action !== 'failed');
                  return (
                    <SongRow
                      key={video.providerId}
                      art={video.thumbnailUrl}
                      seed={video.providerId}
                      title={video.title}
                      meta={[video.artist, songClock(video.durationMs), state.action === 'library' && 'in library', state.action === 'failed' && 'could not be prepared', state.action === 'blocked' && 'not allowed on this server'].filter(Boolean).join(' · ')}
                      action={addButton(songId ?? video.providerId, video.title, () => (songId ? void addSong(songId, video.title) : (setError(null), setConfirming(video))), !usable)}
                    />
                  );
                })}
              </ul>
            ) : (
              <p className="k-add__none">No videos found. Try the artist and the title together.</p>
            )
          ) : (
            <Button icon={searching ? LoaderCircle : MonitorPlay} className="k-add__search" loading={searching} disabled={query.length < MIN_QUERY} onClick={() => void searchYouTube()}>
              Search YouTube for “{query}”
            </Button>
          )}
        </div>
      )}
      <Dialog
        open={confirming !== null}
        icon={Plus}
        title={`Add “${confirming?.title ?? ''}”?`}
        confirmLabel="Add to queue"
        confirmIcon={Plus}
        busy={adding !== null}
        onConfirm={() => confirming && void download(confirming)}
        onCancel={() => setConfirming(null)}
      >
        The server will download this video’s audio and remove the vocals; it can be played once that is done. Only add
        songs you own or have permission to download and process.
        {error && <span className="k-host__dialog-error" role="alert">{error}</span>}
      </Dialog>
    </div>
  );
}
