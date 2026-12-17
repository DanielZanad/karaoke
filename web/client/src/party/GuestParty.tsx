import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { ApiClient, type PartyInfo, type PartySnapshot } from '../api';
import { GuestMicrophone, type GuestMicStatus } from '../rtc/guest-microphone';
import { LevelMeter } from './LevelMeter';
import { usePartySocket } from './usePartySocket';

interface GuestSession {
  partyId: string;
  participantId: string;
  token: string;
}

const guestKey = (roomCode: string) => `karaoke.guest.${roomCode.toUpperCase()}`;

function loadGuest(roomCode: string): GuestSession | null {
  try {
    return JSON.parse(localStorage.getItem(guestKey(roomCode)) ?? 'null') as GuestSession | null;
  } catch {
    return null;
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong';
}

/** Mobile guest view: join by code, then use the phone as a wireless microphone. */
export function GuestPartyPage({ roomCode }: { roomCode: string }) {
  const [session, setSession] = useState<GuestSession | null>(() => loadGuest(roomCode));
  const [notice, setNotice] = useState<string | null>(null);
  const connection = usePartySocket(session?.token ?? null);

  useEffect(() => {
    if (!connection.fatal) return;
    localStorage.removeItem(guestKey(roomCode));
    setSession(null);
    setNotice(
      connection.fatal === 'PARTY_CLOSED'
        ? 'This party has ended.'
        : 'Your guest session expired or you were removed. Join again to continue.',
    );
  }, [connection.fatal, roomCode]);

  if (!session) return <JoinForm roomCode={roomCode} notice={notice} onJoined={setSession} />;
  if (!connection.snapshot || !connection.socket)
    return <main className="panel narrow"><p className="muted">Connecting to the party…</p></main>;
  return (
    <GuestRoom
      session={session}
      snapshot={connection.snapshot}
      socket={connection.socket}
      connected={connection.connected}
      mixerAvailable={connection.mics.mixerAvailable}
      onLeft={() => {
        localStorage.removeItem(guestKey(roomCode));
        setSession(null);
        setNotice('You left the party.');
      }}
    />
  );
}

function JoinForm({
  roomCode,
  notice,
  onJoined,
}: {
  roomCode: string;
  notice: string | null;
  onJoined: (session: GuestSession) => void;
}) {
  const api = useMemo(() => new ApiClient(null), []);
  const [party, setParty] = useState<PartyInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.previewParty(roomCode).then(
      (preview) => setParty(preview.party),
      (caught: unknown) => setError(errorText(caught)),
    );
  }, [api, roomCode]);

  async function join(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const displayName = String(new FormData(event.currentTarget).get('displayName')).trim();
      const joined = await api.joinParty(roomCode, displayName);
      const session = {
        partyId: joined.party.id,
        participantId: joined.participant.id,
        token: joined.participantToken,
      };
      localStorage.setItem(guestKey(roomCode), JSON.stringify(session));
      onJoined(session);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="panel narrow">
      <h1>{party ? party.name : 'Join the party'}</h1>
      <p className="muted">
        Room <strong className="code">{roomCode.toUpperCase()}</strong>
      </p>
      {notice && <p className="muted">{notice}</p>}
      {party?.status === 'CLOSED' ? (
        <p className="error">This party has ended.</p>
      ) : (
        <form onSubmit={join} className="stack">
          <label>
            Your name
            <input name="displayName" required maxLength={40} autoComplete="nickname" />
          </label>
          <button type="submit" disabled={busy || !party}>{busy ? 'Joining…' : 'Join'}</button>
        </form>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </main>
  );
}

function GuestRoom({
  session,
  snapshot,
  socket,
  connected,
  mixerAvailable,
  onLeft,
}: {
  session: GuestSession;
  snapshot: PartySnapshot;
  socket: NonNullable<ReturnType<typeof usePartySocket>['socket']>;
  connected: boolean;
  mixerAvailable: boolean;
  onLeft: () => void;
}) {
  const api = useMemo(() => new ApiClient(session.token), [session.token]);
  const current = snapshot.queue.find((item) => item.id === snapshot.playback.queueItemId) ?? null;
  const next = snapshot.queue.find((item) => item.status === 'QUEUED' && item.id !== current?.id) ?? null;

  const leave = async () => {
    await api.leaveParty(session.partyId).catch(() => undefined);
    onLeft();
  };

  return (
    <main className="panel narrow guest">
      <header>
        <h1>{snapshot.party.name}</h1>
        <p className="muted small">
          You are <strong>{snapshot.self.displayName}</strong>
          {!connected && <span className="badge warn">reconnecting…</span>}
        </p>
      </header>
      <section className="card">
        <p className="muted small">Now singing</p>
        <p className="now">{current ? current.song.title : 'Nothing yet'}</p>
        {next && <p className="muted small">Up next: {next.song.title}</p>}
      </section>
      <MicPanel socket={socket} session={session} api={api} mixerAvailable={mixerAvailable} />
      <button className="link" onClick={() => void leave()}>Leave the party</button>
    </main>
  );
}

const CONNECTION_TEXT: Record<GuestMicStatus['connection'], string> = {
  IDLE: 'Off',
  CONNECTING: 'Connecting to the host…',
  CONNECTED: 'Live — the host can hear you',
  FAILED: 'Connection failed, retrying…',
};

function MicPanel({
  socket,
  session,
  api,
  mixerAvailable,
}: {
  socket: NonNullable<ReturnType<typeof usePartySocket>['socket']>;
  session: GuestSession;
  api: ApiClient;
  mixerAvailable: boolean;
}) {
  const [mic, setMic] = useState<GuestMicrophone | null>(null);
  const [status, setStatus] = useState<GuestMicStatus | null>(null);

  useEffect(() => {
    let cached: Promise<RTCConfiguration> | null = null;
    const iceConfig = () => (cached ??= api.rtcConfig(session.partyId).catch(() => ({ iceServers: [] })));
    const next = new GuestMicrophone(socket, session.participantId, iceConfig);
    const unsubscribe = next.subscribe(setStatus);
    setMic(next);
    return () => {
      unsubscribe();
      next.destroy();
    };
  }, [socket, session.participantId, session.partyId, api]);

  if (!mic || !status) return null;
  const waiting = status.enabled && !mixerAvailable;

  return (
    <section className="card mic-panel">
      <h2>Your microphone</h2>
      {!status.enabled ? (
        <>
          <button className="play big" onClick={() => void mic.enable()}>Enable microphone</button>
          <p className="muted small">
            Your browser will ask for permission. Your voice goes straight to the host's computer and is only
            used live; it is not recorded.
          </p>
        </>
      ) : (
        <>
          <p className={`status ${status.connection === 'CONNECTED' && !waiting ? 'ok' : ''}`}>
            {waiting ? 'Waiting for the host to start the party audio…' : CONNECTION_TEXT[status.connection]}
          </p>
          {status.hostMuted && <p className="badge warn">The host muted your microphone</p>}
          <LevelMeter level={() => (status.muted ? 0 : mic.level())} label="Your microphone level" />
          <div className="row">
            <button className={status.muted ? 'danger big' : 'big'} onClick={() => mic.setMuted(!status.muted)}>
              {status.muted ? 'Unmute' : 'Mute'}
            </button>
            <button onClick={() => mic.disable()}>Turn off</button>
          </div>
          {status.devices.length > 1 && (
            <label>
              Microphone
              <select value={status.deviceId ?? ''} onChange={(event) => void mic.selectDevice(event.target.value)}>
                {status.devices.map((device) => (
                  <option key={device.deviceId} value={device.deviceId}>
                    {device.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <ul className="tips small muted">
            <li>Keep this page open and the screen on while you sing.</li>
            <li>Hold the phone close to your mouth and away from the speakers to avoid echo.</li>
          </ul>
        </>
      )}
      {status.error && <p className="error" role="alert">{status.error}</p>}
      {status.permission === 'denied' && (
        <p className="muted small">Allow the microphone for this site in your browser settings, then reload.</p>
      )}
    </section>
  );
}
