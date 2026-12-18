import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react';
import type { Socket } from 'socket.io-client';
import {
  ApiClient,
  ApiError,
  type HostParty,
  type Lyrics,
  type PartySettings,
  type PartySnapshot,
  type QueueItem,
} from '../api';
import { GuideTrack } from '../audio/guide';
import { AudioPlayer } from '../audio/player';
import { PartyMixer } from '../rtc/party-mixer';
import type { MicSnapshot } from './socket';
import { useHostQueue, type HostQueue } from './useHostQueue';
import { usePartySocket } from './usePartySocket';

export const hostTokenKey = (partyId: string) => `karaoke.host.${partyId}`;
// Parties used to be remembered in this browser, before `GET /parties`.
const LEGACY_PARTIES_KEY = 'karaoke.hostParties';

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong';
}

/** The party this tab hosts: its connection, mixer, and the instrumental playing. */
export interface OpenParty {
  partyId: string;
  /** Acts as the party's host (playback, queue, close). */
  partyApi: ApiClient;
  snapshot: PartySnapshot | null;
  mics: MicSnapshot;
  socket: Socket | null;
  connected: boolean;
  /** Why the party can't be shown (closed, or joining failed). */
  error: string | null;
  mixer: PartyMixer | null;
  /** Another tab took over as the party's mixer. */
  replaced: boolean;
  startMixer: () => Promise<void>;
  player: AudioPlayer | null;
  /** The original singer under the music; the fader is the mixer's `guide` level. */
  setGuide: (level: number) => void;
  guideError: string | null;
  /** Changes to the queue, shown in `snapshot` at once. */
  queue: HostQueue;
  /** The queue item playing or paused now. */
  current: QueueItem | null;
  lyrics: Lyrics | null;
  lyricsError: string | null;
  setLyrics: Dispatch<SetStateAction<Lyrics | null>>;
  setLyricsError: (message: string | null) => void;
  /** A playback report the server refused. */
  playbackError: string | null;
  setPlaybackError: (message: string | null) => void;
  skip: () => Promise<void>;
  /** Starts a waiting song: this one, or the next one that is ready. */
  playFromQueue: (queueItemId?: string) => Promise<void>;
}

interface PartyContextValue {
  open: OpenParty | null;
  /** Connects this tab to the party as its host (no-op if it already is). */
  openParty: (partyId: string) => void;
  /** The host's parties, open ones first; null until loaded. */
  parties: HostParty[] | null;
  partiesError: string | null;
  refreshParties: () => Promise<void>;
  createParty: (name: string, settings: Partial<PartySettings>) => Promise<string>;
  closeParty: (partyId: string) => Promise<void>;
}

const PartyContext = createContext<PartyContextValue | null>(null);

export function useParty(): PartyContextValue {
  const value = useContext(PartyContext);
  if (!value) throw new Error('useParty needs a PartyProvider');
  return value;
}

/**
 * Holds the open party for the whole signed-in app, so its music, mixer and
 * guest microphones keep running while the host moves between pages, and the
 * sidebar and Playback Bar can show it.
 */
export function PartyProvider({
  userApi,
  onUnauthorized,
  children,
}: {
  userApi: ApiClient;
  onUnauthorized: () => void;
  children: ReactNode;
}) {
  const [partyId, setPartyId] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [parties, setParties] = useState<HostParty[] | null>(null);
  const [partiesError, setPartiesError] = useState<string | null>(null);
  const renewed = useRef(false);

  const handle = useCallback(
    (caught: unknown, set: (message: string) => void) => {
      if (caught instanceof ApiError && caught.status === 401) onUnauthorized();
      else set(errorText(caught));
    },
    [onUnauthorized],
  );

  const refreshParties = useCallback(async () => {
    try {
      setParties(await userApi.parties());
      setPartiesError(null);
    } catch (caught) {
      handle(caught, setPartiesError);
    }
  }, [userApi, handle]);

  useEffect(() => {
    localStorage.removeItem(LEGACY_PARTIES_KEY);
    void refreshParties();
  }, [refreshParties]);

  const openParty = useCallback(
    (id: string) => {
      if (id === partyId) return;
      renewed.current = false;
      setPartyId(id);
      setToken(localStorage.getItem(hostTokenKey(id)));
      setError(null);
    },
    [partyId],
  );

  // No host token in this browser yet: ask the server for one.
  useEffect(() => {
    if (!partyId || token || error) return;
    let cancelled = false;
    userApi.hostSession(partyId).then(
      (session) => {
        if (cancelled) return;
        localStorage.setItem(hostTokenKey(partyId), session.participantToken);
        setToken(session.participantToken);
      },
      (caught: unknown) => !cancelled && handle(caught, setError),
    );
    return () => {
      cancelled = true;
    };
  }, [userApi, partyId, token, error, handle]);

  const connection = usePartySocket(token);
  const partyApi = useMemo(() => new ApiClient(token), [token]);
  // Until the new connection answers, the hook may still hold the previous party.
  const serverSnapshot = connection.snapshot?.party.id === partyId ? connection.snapshot : null;
  const { snapshot, queue } = useHostQueue(partyApi, partyId, serverSnapshot);

  // A stale or rotated host token: get a fresh host session once.
  useEffect(() => {
    if (!connection.fatal || !partyId) return;
    if (connection.fatal === 'PARTY_CLOSED') {
      setError('This party is closed.');
      void refreshParties();
    } else if (renewed.current) setError(`Could not join the party (${connection.fatal}).`);
    else {
      renewed.current = true;
      localStorage.removeItem(hostTokenKey(partyId));
      setToken(null);
    }
    // Only a new failure matters, not the party it happened in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection.fatal]);

  // --- Mixer and player: one of each per connection ------------------------
  const socket = connection.socket;
  const [mixer, setMixer] = useState<PartyMixer | null>(null);
  const [replaced, setReplaced] = useState(false);
  // The mixer takes over the player's audio element for good
  // (createMediaElementSource), so both are replaced together.
  const player = useMemo(() => (socket ? new AudioPlayer() : null), [socket]);
  const vocals = useMemo(() => (socket ? new Audio() : null), [socket]);
  useEffect(() => {
    setMixer(null);
    setReplaced(false);
  }, [socket]);
  useEffect(() => () => player?.load(null), [player]);
  useEffect(() => () => void mixer?.close(), [mixer]);
  useEffect(() => {
    if (!error) return;
    setMixer(null);
    player?.load(null);
  }, [error, player]);

  useEffect(() => {
    if (!socket) return;
    const onReplaced = () => {
      mixer?.standDown();
      setReplaced(true);
    };
    socket.on('mic:mixer-replaced', onReplaced);
    return () => {
      socket.off('mic:mixer-replaced', onReplaced);
    };
  }, [socket, mixer]);

  const iceConfig = useMemo(() => {
    let cached: Promise<RTCConfiguration> | null = null;
    return () => (cached ??= partyApi.rtcConfig(partyId ?? '').catch(() => ({ iceServers: [] })));
  }, [partyApi, partyId]);

  const startMixer = useCallback(async () => {
    if (!socket || !player || !vocals) return;
    const next = mixer ?? new PartyMixer(socket, iceConfig);
    await next.start();
    next.attachInstrumental(player.element as HTMLAudioElement);
    next.attachGuide(vocals);
    setReplaced(false);
    setMixer(next);
  }, [socket, player, vocals, mixer, iceConfig]);

  // --- The song playing now -------------------------------------------------
  const current = snapshot?.queue.find((item) => item.id === snapshot.playback.queueItemId) ?? null;
  const currentId = current?.id ?? null;
  const songId = current?.song.playable ? current.song.id : null;
  const [lyrics, setLyrics] = useState<Lyrics | null>(null);
  const [lyricsError, setLyricsError] = useState<string | null>(null);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const latest = useRef(snapshot);
  latest.current = snapshot;

  const { settle } = queue;
  const report = useCallback(
    async (action: 'play' | 'pause' | 'seek' | 'complete', body: object) => {
      if (!partyId) return;
      if (action === 'complete') await settle();
      partyApi.playback(partyId, action, body).catch((caught: unknown) => setPlaybackError(errorText(caught)));
    },
    [partyApi, partyId, settle],
  );

  useEffect(() => {
    if (!player) return;
    player.events = currentId
      ? {
          onPlay: () => report('play', { queueItemId: currentId }),
          onPause: (positionMs) => report('pause', { positionMs }),
          onSeek: (positionMs) => report('seek', { positionMs }),
          onEnded: () => report('complete', { queueItemId: currentId }),
        }
      : {};
  }, [player, currentId, report]);

  // Load the instrumental and lyrics whenever another queue item becomes current.
  useEffect(() => {
    setLyrics(null);
    setLyricsError(null);
    setPlaybackError(null);
    if (!player) return;
    if (!songId) {
      player.load(null);
      return;
    }
    let cancelled = false;
    partyApi.assetUrl(songId, 'instrumental').then(
      (url) => {
        if (cancelled) return;
        const playback = latest.current?.playback;
        player.load(url, { startAtMs: playback?.positionMs, autoPlay: playback?.status === 'PLAYING' });
      },
      (caught: unknown) => !cancelled && setPlaybackError(errorText(caught)),
    );
    partyApi.lyrics(songId).then(
      (next) => !cancelled && setLyrics(next),
      (caught: unknown) => !cancelled && setLyricsError(errorText(caught)),
    );
    return () => {
      cancelled = true;
    };
  }, [player, partyApi, songId, currentId]);

  // --- Guide vocal ----------------------------------------------------------
  const guide = useRef<GuideTrack | null>(null);
  const [guideError, setGuideError] = useState<string | null>(null);
  const followGuide = useCallback(() => {
    const track = guide.current;
    const level = mixer?.levels.guide ?? 0;
    track?.setEnabled(level > 0);
    // The vocals are as large as the instrumental: only fetched when wanted.
    if (!track || track.loaded || !songId || level === 0) return;
    setGuideError(null);
    partyApi.assetUrl(songId, 'vocals').then(
      (url) => {
        if (guide.current === track && !track.loaded) track.load(url);
      },
      () => guide.current === track && setGuideError('The vocals could not be loaded.'),
    );
  }, [mixer, partyApi, songId]);
  useEffect(() => {
    setGuideError(null);
    if (!player || !vocals || !songId) return;
    const track = new GuideTrack(player, vocals);
    track.onError = () => setGuideError('The vocals could not be loaded.');
    guide.current = track;
    followGuide();
    return () => {
      track.destroy();
      guide.current = null;
    };
  }, [player, vocals, songId, currentId, followGuide]);
  const setGuide = useCallback(
    (level: number) => {
      mixer?.setLevel('guide', level);
      followGuide();
    },
    [mixer, followGuide],
  );

  const command = useCallback(
    async (action: 'play' | 'skip', body?: object) => {
      if (!partyId) return;
      setPlaybackError(null);
      try {
        await settle();
        await partyApi.playback(partyId, action, body);
      } catch (caught) {
        setPlaybackError(errorText(caught));
      }
    },
    [partyApi, partyId, settle],
  );
  const skip = useCallback(() => command('skip'), [command]);
  const playFromQueue = useCallback(
    (queueItemId?: string) => command('play', queueItemId ? { queueItemId } : {}),
    [command],
  );

  // --- Creating and closing parties ----------------------------------------
  const createParty = useCallback(
    async (name: string, settings: Partial<PartySettings>) => {
      const created = await userApi.createParty(name, settings);
      localStorage.setItem(hostTokenKey(created.party.id), created.participantToken);
      await refreshParties();
      return created.party.id;
    },
    [userApi, refreshParties],
  );

  const closeParty = useCallback(
    async (id: string) => {
      const stored = id === partyId ? token : localStorage.getItem(hostTokenKey(id));
      try {
        if (!stored) throw new ApiError(401, undefined, 'No host token');
        await new ApiClient(stored).closeParty(id);
      } catch (caught) {
        if (!(caught instanceof ApiError) || caught.status !== 401) throw caught;
        // The token in this browser is gone or stale. A fresh host session
        // revokes it, which is fine: the party is closing anyway.
        const session = await userApi.hostSession(id);
        await new ApiClient(session.participantToken).closeParty(id);
      }
      localStorage.removeItem(hostTokenKey(id));
      await refreshParties();
    },
    [userApi, partyId, token, refreshParties],
  );

  const open = useMemo<OpenParty | null>(
    () =>
      partyId
        ? {
            partyId,
            partyApi,
            snapshot,
            mics: connection.mics,
            socket,
            connected: connection.connected,
            error,
            mixer,
            replaced,
            startMixer,
            player,
            setGuide,
            guideError,
            queue,
            current,
            lyrics,
            lyricsError,
            setLyrics,
            setLyricsError,
            playbackError,
            setPlaybackError,
            skip,
            playFromQueue,
          }
        : null,
    [
      partyId, partyApi, snapshot, connection.mics, socket, connection.connected, error, mixer, replaced,
      startMixer, player, setGuide, guideError, queue, current, lyrics, lyricsError, playbackError, skip, playFromQueue,
    ],
  );

  const value = useMemo(
    () => ({ open, openParty, parties, partiesError, refreshParties, createParty, closeParty }),
    [open, openParty, parties, partiesError, refreshParties, createParty, closeParty],
  );
  return <PartyContext.Provider value={value}>{children}</PartyContext.Provider>;
}
