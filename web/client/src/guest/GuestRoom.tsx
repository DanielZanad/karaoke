import { CircleAlert, Clock, Info, ListPlus, LogOut, Mic, MicOff, Play, Plus, RefreshCw, Settings2, Wifi } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Socket } from 'socket.io-client';
import { ApiClient, type Lyrics, type PartySnapshot, type QueueItem } from '../api';
import { activeLineIndex, applyOffset } from '../lyrics';
import { GuestMicrophone, type GuestMicStatus } from '../rtc/guest-microphone';
import { meterPosition } from '../rtc/meters';
import { clock } from '../shell/format';
import { firstNames, singersOf } from '../stage/stage';
import { Artwork, Avatar, Button, Dialog, IconButton, LevelMeter, StatusBadge } from '../ui';
import { useDismiss } from '../ui/useDismiss';
import { AddSongScreen } from './AddSongScreen';
import { AppBar } from './Brand';
import { banner, levelText, micFace, placeText, positionAtSnapshot, signalBars, SLOW_MS, turns, waitText, type Banner } from './guest';
import { AllowMicScreen, BlockedScreen } from './MicScreens';
import type { GuestSession } from './session';

/** Where the current song is, in ms. Counts on from the last snapshot and re-renders as it goes. */
function usePosition(snapshot: PartySnapshot, everyMs: number): number {
  const start = useMemo(() => ({ at: performance.now(), position: positionAtSnapshot(snapshot.playback) }), [snapshot]);
  const playing = snapshot.playback.status === 'PLAYING';
  const [, tick] = useState(0);
  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => tick((n) => n + 1), everyMs);
    return () => window.clearInterval(timer);
  }, [playing, everyMs]);
  return start.position + (playing ? performance.now() - start.at : 0);
}

const meta = (item: QueueItem) => item.song.artist ?? clock((item.song.durationMs ?? 0) / 1000);

function SongCard({ item, kicker, children, mine = false }: { item: QueueItem; kicker: ReactNode; children?: ReactNode; mine?: boolean }) {
  return (
    <div className="k-guest__card" data-mine={mine || undefined}>
      <Artwork src={item.song.thumbnailUrl} seed={item.song.id} size={48} radius={6} />
      <div className="k-guest__card-text">
        <p className="k-micro">{kicker}</p>
        <p className="k-guest__card-title">{item.song.title}</p>
        <p className="k-guest__card-meta">{meta(item)}</p>
      </div>
      {children}
    </div>
  );
}

/** The guest's own song: on stage now, or the next one and how long it takes. */
function TurnCard({ snapshot, selfId, onPick }: { snapshot: PartySnapshot; selfId: string; onPick: () => void }) {
  const position = usePosition(snapshot, 1000);
  const { current, myTurn, mine } = turns(snapshot, selfId, position);
  if (current && myTurn) {
    const { status } = snapshot.playback;
    const length = current.song.durationMs ?? 0;
    const state = status === 'PLAYING' || position > 0 ? `${clock(Math.min(position, length || position) / 1000)} / ${clock(length / 1000)}` : 'up now';
    return (
      <SongCard item={current} kicker={`Your turn · ${state}`} mine>
        {status === 'PLAYING' ? <StatusBadge status="live" /> : position > 0 ? <StatusBadge status="paused" /> : <StatusBadge status="paused" label="Get ready" icon={Clock} />}
      </SongCard>
    );
  }
  if (mine) {
    const wait = waitText(mine.waitMs);
    return (
      <SongCard item={mine.item} kicker={mine.place === 0 ? 'You’re next' : `Your next song · ${placeText(mine.place)}`}>
        {wait && <span className="k-guest__wait">{wait}</span>}
      </SongCard>
    );
  }
  return (
    <button type="button" className="k-guest__card k-guest__card--pick" onClick={onPick}>
      <span className="k-guest__found-icon" aria-hidden><Plus size={20} /></span>
      <span className="k-guest__card-text">
        <span className="k-guest__card-title">Pick a song to sing</span>
        <span className="k-guest__card-meta">You have none in the queue</span>
      </span>
    </button>
  );
}

/** One line about everybody else: who sings now, or who comes after this guest. */
function OthersRow({ snapshot, selfId }: { snapshot: PartySnapshot; selfId: string }) {
  const position = usePosition(snapshot, 1000);
  const { current, myTurn, next } = turns(snapshot, selfId, position);
  const item = myTurn ? next : current;
  if (!item) return null;
  const singers = singersOf(item, snapshot.participants);
  const left = current?.song.durationMs ? Math.max(0, current.song.durationMs - position) : null;
  return (
    <div className="k-guest__others">
      <Avatar name={singers[0]?.displayName ?? 'Someone'} size={24} decorative />
      <p>{myTurn ? 'After you' : 'On stage'}: {firstNames(singers)}, {item.song.title}</p>
      {left !== null && <span>{clock(left / 1000)}</span>}
    </div>
  );
}

/** The line to sing, so the phone helps when the TV is out of sight. */
function SingNow({ api, snapshot, item }: { api: ApiClient; snapshot: PartySnapshot; item: QueueItem }) {
  const [lyrics, setLyrics] = useState<Lyrics | null>(null);
  const songId = item.song.id;
  // Loaded again when playback changes: the host may have chosen other lyrics or moved them.
  const { version } = snapshot.playback;
  useEffect(() => {
    let cancelled = false;
    api.lyrics(songId).then((next) => !cancelled && setLyrics(next), () => undefined);
    return () => {
      cancelled = true;
    };
  }, [api, songId, version]);
  const position = usePosition(snapshot, 200);
  const lines = useMemo(() => (lyrics?.status === 'SYNCED' ? applyOffset(lyrics.lines, lyrics.offsetMs ?? 0) : []), [lyrics]);
  if (lines.length === 0) return null;
  const active = activeLineIndex(lines, position);
  const current = lines[active]?.text.trim();
  const upcoming = lines.slice(active + 1).find((line) => line.text.trim())?.text;
  if (!current && !upcoming) return null;
  return (
    <div className="k-guest__line">
      <p className="k-micro">{current ? 'Sing now' : 'Coming up'}</p>
      <p className="k-guest__line-text" data-now={current ? true : undefined}>
        {current && <Play size={10} aria-hidden />}
        <span>{current || upcoming}</span>
      </p>
    </div>
  );
}

function LatencyChip({ latencyMs }: { latencyMs: number }) {
  const bars = signalBars(latencyMs);
  return (
    <span className="k-guest__latency" data-slow={latencyMs > SLOW_MS || undefined} title="Time your voice takes to the host’s computer and back">
      <span aria-hidden>{[0, 1, 2, 3].map((bar) => <span key={bar} data-on={bar < bars || undefined} />)}</span>
      {Math.round(latencyMs)} ms
    </span>
  );
}

function BannerCard({ value, onRetry }: { value: Banner; onRetry: () => void }) {
  return (
    <div className="k-guest__banner" data-tone={value.tone} role="status">
      {value.tone === 'info' ? <Info size={18} aria-hidden /> : <Wifi size={18} aria-hidden />}
      <div>
        <p className="k-guest__banner-title">{value.title}</p>
        <p>{value.body}</p>
      </div>
      {value.retry && <Button icon={RefreshCw} onClick={onRetry}>Retry</Button>}
    </div>
  );
}

/** The level in words; changes a few times a second, not on every frame. */
function LevelWords({ mic, sending }: { mic: GuestMicrophone; sending: boolean }) {
  const [value, setValue] = useState(levelText(0));
  useEffect(() => {
    if (!sending) return;
    let peak = 0;
    let reads = 0;
    const timer = window.setInterval(() => {
      peak = Math.max(peak * 0.8, mic.rms());
      if (++reads % 4 === 0) setValue(levelText(peak));
    }, 60);
    return () => window.clearInterval(timer);
  }, [mic, sending]);
  return <span className="k-guest__level-words" data-tone={sending ? value.tone : 'idle'}>{sending ? value.text : 'not sending'}</span>;
}

/** The round mic button. Its rings swell with the voice. */
function MicStage({ mic, status, myTurn, onTurnOn }: { mic: GuestMicrophone; status: GuestMicStatus; myTurn: boolean; onTurnOn: () => void }) {
  const { face, label, hint } = micFace(status, myTurn);
  const stage = useRef<HTMLDivElement>(null);
  const moving = face === 'live';
  useEffect(() => {
    const element = stage.current;
    if (!moving || !element || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let frame = 0;
    let level = 0;
    const draw = () => {
      level = Math.max(meterPosition(mic.rms()), level * 0.9);
      element.style.setProperty('--level', level.toFixed(3));
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      element.style.removeProperty('--level');
    };
  }, [mic, moving]);
  const on = status.enabled && !status.muted;
  return (
    <div className="k-guest__stage" data-face={face} ref={stage}>
      <div className="k-guest__mic">
        <button
          type="button"
          aria-label={!status.enabled ? 'Turn on my microphone' : on ? 'Mute my microphone' : 'Unmute my microphone'}
          onClick={() => (status.enabled ? mic.setMuted(!status.muted) : onTurnOn())}
        >
          {face === 'live' || face === 'connecting' ? <Mic aria-hidden /> : <MicOff aria-hidden />}
          <span>{label}</span>
        </button>
      </div>
      {(face !== 'live' || !myTurn) && <p className="k-guest__hint">{hint}</p>}
    </div>
  );
}

/** Which microphone, and turning it off. */
function MicMenu({ mic, status, name }: { mic: GuestMicrophone; status: GuestMicStatus; name: string }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useDismiss(root, open, () => setOpen(false));
  return (
    <div className="k-guest__menu" ref={root}>
      <IconButton icon={Settings2} label="Microphone settings" aria-expanded={open} onClick={() => setOpen(!open)} />
      {open && (
        <div className="k-guest__menu-panel" role="group" aria-label="Microphone settings">
          <p>You are <strong>{name}</strong></p>
          {status.devices.length > 1 && (
            <label>
              <span>Microphone</span>
              <select value={status.deviceId ?? ''} onChange={(event) => void mic.selectDevice(event.target.value)}>
                {status.devices.map((device) => <option key={device.deviceId} value={device.deviceId}>{device.label}</option>)}
              </select>
            </label>
          )}
          {status.enabled ? (
            <Button icon={MicOff} block onClick={() => { mic.disable(); setOpen(false); }}>Turn off my mic</Button>
          ) : (
            <p>Your microphone is off.</p>
          )}
        </div>
      )}
    </div>
  );
}

/** Inside the party: the phone is a wireless microphone, and a way to pick songs. */
export function GuestRoom({
  session,
  snapshot,
  socket,
  connected,
  onLeft,
}: {
  session: GuestSession;
  snapshot: PartySnapshot;
  socket: Socket;
  connected: boolean;
  onLeft: () => void;
}) {
  const api = useMemo(() => new ApiClient(session.token), [session.token]);
  const [mic, setMic] = useState<GuestMicrophone | null>(null);
  const [status, setStatus] = useState<GuestMicStatus | null>(null);
  /** `ask` explains the microphone first; skipping it leads to the room with the mic off. */
  const [view, setView] = useState<'ask' | 'room' | 'songs'>('ask');
  const [leaving, setLeaving] = useState(false);
  const [busy, setBusy] = useState(false);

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
  const selfId = session.participantId;
  const { current, myTurn } = turns(snapshot, selfId, 0);

  const enable = async () => {
    await mic.enable();
    if (mic.status.enabled) setView('room');
  };
  if (view === 'ask')
    return status.permission === 'denied' ? (
      <BlockedScreen onRetry={enable} onSkip={() => setView('room')} />
    ) : (
      <AllowMicScreen error={status.error} onAllow={enable} onSkip={() => setView('room')} />
    );
  if (view === 'songs')
    return <AddSongScreen api={api} partyId={session.partyId} snapshot={snapshot} mic={micFace(status, myTurn).face} onBack={() => setView('room')} />;

  const problem = banner(status, connected);
  const sending = status.enabled && !status.muted && !status.hostMuted;
  const turnOn = () => (status.permission === 'denied' ? setView('ask') : void enable().then(() => mic.status.permission === 'denied' && setView('ask')));
  const leave = async () => {
    setBusy(true);
    await api.leaveParty(session.partyId).catch(() => undefined);
    onLeft();
  };

  return (
    <main className="k-root k-guest k-guest--room">
      <AppBar>
        <span className="k-guest__bar-end">
          {status.latencyMs !== null && !status.reconnecting && <LatencyChip latencyMs={status.latencyMs} />}
          <MicMenu mic={mic} status={status} name={snapshot.self.displayName} />
        </span>
      </AppBar>
      <h1 className="k-visually-hidden">{snapshot.party.name}</h1>
      <p className="k-visually-hidden" role="status">{myTurn && current ? `It’s your turn: ${current.song.title}` : ''}</p>
      {problem && <BannerCard value={problem} onRetry={() => mic.retry()} />}
      {/* Staying without a mic is a choice, not a problem to keep repeating. */}
      {status.error && status.permission !== 'denied' && (
        <div className="k-guest__problem" role="alert"><CircleAlert size={18} aria-hidden /><p>{status.error}</p></div>
      )}
      <TurnCard snapshot={snapshot} selfId={selfId} onPick={() => setView('songs')} />
      <MicStage mic={mic} status={status} myTurn={myTurn} onTurnOn={turnOn} />
      {status.enabled && (
        <div className="k-guest__level">
          <p className="k-micro">Input level<LevelWords mic={mic} sending={sending} /></p>
          <LevelMeter label="Your microphone level" read={() => (sending ? meterPosition(mic.rms()) : 0)} />
        </div>
      )}
      {myTurn && current && <SingNow key={current.id} api={api} snapshot={snapshot} item={current} />}
      <div className="k-guest__bottom">
        <OthersRow snapshot={snapshot} selfId={selfId} />
        <div className="k-guest__actions">
          {!status.enabled ? (
            <Button tone="primary" icon={Mic} onClick={turnOn}>Turn on mic</Button>
          ) : status.muted ? (
            <Button tone="primary" icon={Mic} onClick={() => mic.setMuted(false)}>Unmute</Button>
          ) : (
            <Button icon={MicOff} onClick={() => mic.setMuted(true)}>Mute</Button>
          )}
          <IconButton tone="secondary" icon={ListPlus} label="Add a song" onClick={() => setView('songs')} />
          <Button tone="danger" icon={LogOut} onClick={() => setLeaving(true)}>Leave</Button>
        </div>
      </div>
      <Dialog open={leaving} tone="danger" icon={LogOut} title="Leave the party?" confirmLabel="Leave" confirmIcon={LogOut} cancelLabel="Stay" busy={busy} onConfirm={() => void leave()} onCancel={() => setLeaving(false)}>
        Your microphone turns off. You can join again with the code {snapshot.party.roomCode}, as a new guest.
      </Dialog>
    </main>
  );
}
