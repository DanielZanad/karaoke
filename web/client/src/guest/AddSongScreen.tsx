import { Check, Info, Library, Mic, MicOff, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ApiError, type ApiClient, type PartySnapshot, type PartySong } from '../api';
import { songClock } from '../library/library';
import { Artwork, Button, Dialog, IconButton, SearchField } from '../ui';
import { AppBar } from './Brand';
import { ownRequests, picks, placeText, requestsText, type MicFace } from './guest';

/** How often songs being prepared are checked. */
const PREPARING_POLL_MS = 15_000;
/** Rows drawn at first; the search finds the rest. */
const PAGE = 60;

const errorText = (error: unknown) => (error instanceof ApiError ? error.message : 'The party can’t be reached. Check your Wi-Fi and try again.');

/** The host's library, for a guest to pick from. */
export function AddSongScreen({
  api,
  partyId,
  snapshot,
  mic,
  onBack,
}: {
  api: ApiClient;
  partyId: string;
  snapshot: PartySnapshot;
  mic: MicFace;
  onBack: () => void;
}) {
  const [songs, setSongs] = useState<PartySong[] | null>(null);
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(PAGE);
  const [adding, setAdding] = useState<string | null>(null);
  const [removing, setRemoving] = useState<{ id: string; title: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    () => api.partySongs(partyId).then((next) => { setSongs(next); setError(null); }, (caught: unknown) => setError(errorText(caught))),
    [api, partyId],
  );
  useEffect(() => void load(), [load]);
  const preparing = songs?.some((song) => !song.playable) ?? false;
  useEffect(() => {
    if (!preparing) return;
    const timer = window.setInterval(() => document.visibilityState === 'visible' && void load(), PREPARING_POLL_MS);
    return () => window.clearInterval(timer);
  }, [preparing, load]);

  const { settings } = snapshot.party;
  const selfId = snapshot.self.id;
  const own = ownRequests(snapshot.queue, selfId);
  const limit = settings.maxQueuedPerParticipant;
  const full = limit !== null && own >= limit;
  const rows = useMemo(() => picks(songs ?? [], query, snapshot.queue, selfId, settings), [songs, query, snapshot.queue, selfId, settings]);

  async function add(song: PartySong) {
    setAdding(song.id);
    setError(null);
    try {
      await api.addToQueue(partyId, song.id);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setAdding(null);
    }
  }

  async function remove() {
    if (!removing) return;
    setBusy(true);
    setError(null);
    try {
      await api.removeFromQueue(partyId, removing.id);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
      setRemoving(null);
    }
  }

  return (
    <main className="k-root k-guest">
      <AppBar />
      <div className="k-guest__intro k-guest__intro--songs">
        <p className="k-micro">{snapshot.party.name} · {requestsText(own, limit)}</p>
        <h1>Pick your next song</h1>
      </div>
      <SearchField
        label="Search the songs"
        placeholder="Title or artist"
        value={query}
        onValueChange={(next) => { setQuery(next); setShown(PAGE); }}
        source={{ label: 'Library', icon: Library }}
        shortcut={null}
        enterKeyHint="search"
      />
      {error && <p className="k-guest__error" role="alert">{error}{!songs && <> <button type="button" onClick={() => void load()}>Try again</button></>}</p>}
      {full && <p className="k-guest__notice" role="status">You have {own} {own === 1 ? 'song' : 'songs'} waiting, the most this party allows. Sing one or remove one to add another.</p>}
      {!songs && !error && <p className="k-guest__looking" role="status">Loading the songs…</p>}
      {songs && rows.length === 0 && (
        <p className="k-guest__looking">{songs.length === 0 ? 'The host has no songs yet.' : `No song matches “${query.trim()}”.`}</p>
      )}
      <ul className="k-guest__songs">
        {rows.slice(0, shown).map(({ song, state: pick }) => (
          <li key={song.id} data-mine={pick.kind === 'mine' || undefined}>
            <Artwork src={song.thumbnailUrl} seed={song.id} size={44} radius={6} />
            <div className="k-guest__card-text">
              <p className="k-guest__song-title">{song.title}</p>
              <p className="k-guest__card-meta">{[song.artist, songClock(song.durationMs)].filter(Boolean).join(' · ')}</p>
            </div>
            {pick.kind === 'add' && (
              <IconButton tone="primary" icon={Plus} label={`Add ${song.title}`} loading={adding === song.id} disabled={full || adding !== null} onClick={() => void add(song)} />
            )}
            {pick.kind === 'preparing' && <span className="k-guest__song-state">Preparing</span>}
            {pick.kind === 'taken' && <span className="k-guest__song-state">{pick.text}</span>}
            {pick.kind === 'mine' && (
              <>
                <span className="k-guest__song-state" data-mine><Check size={14} aria-hidden />{placeText(pick.place)}</span>
                {pick.itemId && <IconButton icon={Trash2} label={`Remove ${song.title}`} onClick={() => setRemoving({ id: pick.itemId!, title: song.title })} />}
              </>
            )}
          </li>
        ))}
      </ul>
      {rows.length > shown && <Button block className="k-guest__wide" onClick={() => setShown(shown + PAGE)}>Show more songs</Button>}
      <p className="k-guest__note"><Info size={14} aria-hidden />Songs come from the host’s library. Ask the host to add a new one from YouTube.</p>
      <div className="k-guest__bottom">
        <Button tone="primary" icon={mic === 'off' || mic === 'muted' ? MicOff : Mic} block className="k-guest__wide" onClick={onBack}>
          Back to my mic · {mic}
        </Button>
      </div>
      <Dialog open={removing !== null} tone="danger" icon={Trash2} title={`Remove “${removing?.title ?? ''}”?`} confirmLabel="Remove" confirmIcon={Trash2} cancelLabel="Keep it" busy={busy} onConfirm={() => void remove()} onCancel={() => setRemoving(null)}>
        You lose its place in the queue. Adding it again puts it at the end.
      </Dialog>
    </main>
  );
}
