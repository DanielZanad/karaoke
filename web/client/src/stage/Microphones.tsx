import { Activity, Mic, MicOff, SlidersHorizontal, Volume2, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { Participant, PartySnapshot } from '../api';
import type { OpenParty } from '../party/PartyContext';
import { hostMicProblem, MAX_MIC_VOLUME } from '../rtc/hostMic';
import type { MixerBus, PartyMixer } from '../rtc/party-mixer';
import { timeOfDay } from '../shell/format';
import { Avatar, Button, IconButton, LevelMeter, Slider, StatusBadge, Toggle } from '../ui';
import { useDismiss } from '../ui/useDismiss';
import { mixesHere, receivesFrom, useMixer } from './Singer';
import { latencyText, micsOff, micView, singersOf, type MicView } from './stage';

/** Phones and wired microphones can be quieter than the music: their faders go past 100%. */
const BOOST = MAX_MIC_VOLUME;
const percent = (value: number) => `${Math.round(value * 100)}%`;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong';
}

function MicCard({ guest, view, mixer }: { guest: Participant; view: MicView; mixer: PartyMixer | null }) {
  const name = guest.displayName;
  const hostMuted = mixer?.isHostMuted(guest.id) ?? false;
  const volume = mixer?.volume(guest.id) ?? 1;
  const latency = mixer?.latency(guest.id) ?? null;
  const controls = mixer !== null && view.kind !== 'offline';
  return (
    <li className="k-mic" data-kind={view.kind}>
      <div className="k-mic__top">
        <Avatar name={name} decorative />
        <div className="k-mic__text">
          <p className="k-mic__name">{name}</p>
          <p className="k-mic__joined">Joined {timeOfDay(new Date(guest.joinedAt))}</p>
        </div>
        <StatusBadge {...view.badge} />
      </div>
      {mixer ? (
        <LevelMeter label={`${name}’s microphone level`} read={() => (view.kind === 'live' ? mixer.level(guest.id) : 0)} />
      ) : (
        <LevelMeter label={`${name}’s microphone level`} level={0} />
      )}
      <div className="k-mic__bottom">
        <Activity size={12} aria-hidden />
        <span className="k-mic__latency" title={view.note ? undefined : 'Network round trip to the phone'}>{view.note ?? latencyText(latency)}</span>
        <Slider
          label={`${name}’s volume`}
          max={BOOST}
          value={volume}
          valueText={percent(volume)}
          title={percent(volume)}
          disabled={!controls}
          onValueChange={(value) => mixer?.setGuestVolume(guest.id, value)}
        />
        <IconButton
          icon={hostMuted ? MicOff : Mic}
          tone={hostMuted ? 'secondary' : 'ghost'}
          label={hostMuted ? `Unmute ${name}` : `Mute ${name}`}
          disabled={!controls}
          onClick={() => mixer?.setGuestMuted(guest.id, !hostMuted)}
        />
      </div>
    </li>
  );
}

function Fader({ label, hint, value, max = 1, onChange, meter }: { label: string; hint: string; value: number; max?: number; onChange: (value: number) => void; meter?: () => number }) {
  return (
    <div className="k-fader">
      <div className="k-fader__head">
        <span className="k-fader__label">{label}</span>
        <span className="k-fader__hint">{hint}</span>
        <span className="k-fader__value" data-off={value === 0 || undefined}>{percent(value)}</span>
      </div>
      <Slider label={label} max={max} value={value} valueText={percent(value)} onValueChange={onChange} />
      {meter && <LevelMeter label={`${label} level`} read={meter} />}
    </div>
  );
}

function MixerPopover({ party, mixer, onClose }: { party: OpenParty; mixer: PartyMixer; onClose: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const title = useId();
  const close = useRef<HTMLDivElement>(null);
  useEffect(() => close.current?.querySelector('button')?.focus(), []);
  const { levels } = mixer;
  const bus = (name: MixerBus) => () => mixer.busLevel(name);
  const toggleMic = async (on: boolean) => {
    setError(null);
    if (!on) return mixer.disableHostMic();
    setBusy(true);
    try {
      await mixer.enableHostMic();
    } catch (caught) {
      setError(hostMicProblem(caught));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="k-pop k-mixer" role="group" aria-labelledby={title}>
      <div className="k-mixer__head" ref={close}>
        <div>
          <h3 id={title}>Mixer</h3>
          <p className="k-micro">Mixed on this PC · default audio output</p>
        </div>
        <IconButton icon={X} label="Close the mixer" onClick={onClose} />
      </div>
      <Fader label="Music" hint="instrumental" value={levels.music} onChange={(value) => mixer.setLevel('music', value)} meter={bus('music')} />
      <Fader label="Guide vocal" hint="the original singer, quietly" value={levels.guide} onChange={party.setGuide} />
      {party.guideError && <p className="k-host__error" role="alert">{party.guideError}</p>}
      <Fader label="Voices" hint="all microphones" max={BOOST} value={levels.voices} onChange={(value) => mixer.setLevel('voices', value)} meter={bus('voices')} />
      <Fader label="Master" hint="what the speakers play" value={levels.master} onChange={(value) => mixer.setLevel('master', value)} meter={bus('master')} />
      <div className="k-mixer__mic">
        <div>
          <p className="k-fader__label">Microphone on this PC</p>
          <p className="k-fader__hint">For the host or a wired mic. Mixed with the guests’ phones.</p>
        </div>
        <Toggle checked={mixer.hostMicEnabled} disabled={busy} label="Microphone on this PC" onCheckedChange={(on) => void toggleMic(on)} />
      </div>
      {mixer.hostMicEnabled && (
        <Fader label="This PC’s mic" hint="volume" max={BOOST} value={levels.hostMic} onChange={(value) => mixer.setLevel('hostMic', value)} meter={() => mixer.hostMicLevel()} />
      )}
      {error && <p className="k-host__error" role="alert">{error}</p>}
    </div>
  );
}

const ORDER = { live: 0, muted: 0, connecting: 0, offline: 1, off: 2 };

/** One card per guest microphone, and the mixer of this PC. */
export function Microphones({ party, snapshot }: { party: OpenParty; snapshot: PartySnapshot }) {
  const { mics, mixer, current } = party;
  useMixer(mixer);
  const [open, setOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  useDismiss(root, open, () => setOpen(false));
  const mixing = mixesHere(party);

  const guests = snapshot.participants.filter((person) => person.role === 'GUEST');
  // `Lost 0:12 ago` counts up.
  const lost = guests.some((guest) => guest.status === 'DISCONNECTED');
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!lost) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [lost]);

  const singing = new Set(current ? singersOf(current, snapshot.participants).map((person) => person.id) : []);
  const cards = guests
    .map((guest) => {
      const mic = mics.mics.find((item) => item.participantId === guest.id);
      return { guest, view: micView(guest, mic, { receiving: receivesFrom(mixer, guest.id), mixing, now }) };
    })
    .sort((a, b) => Number(singing.has(b.guest.id)) - Number(singing.has(a.guest.id)) || ORDER[a.view.kind] - ORDER[b.view.kind]);
  const shown = cards.filter(({ view }) => view.kind !== 'off');
  const off = micsOff(cards.filter(({ view }) => view.kind === 'off').map(({ guest }) => guest));

  async function start() {
    setStarting(true);
    setError(null);
    try {
      await party.startMixer();
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setStarting(false);
    }
  }

  return (
    <section className="k-mics" aria-labelledby="k-mics-title">
      <div className="k-mics__head" ref={root}>
        <h2 id="k-mics-title">Microphones</h2>
        <p className="k-micro">{mixing ? 'Mixed on this PC · default audio output' : party.replaced ? 'Mixed in another tab' : 'Party audio is off'}</p>
        {mixing && mixer ? (
          <Button icon={SlidersHorizontal} pressed={open} aria-expanded={open} onClick={() => setOpen(!open)}>Mixer</Button>
        ) : (
          <Button tone="primary" icon={Volume2} loading={starting} onClick={() => void start()}>
            {party.replaced ? 'Use this tab as the mixer' : 'Start party audio'}
          </Button>
        )}
        {open && mixing && mixer && <MixerPopover party={party} mixer={mixer} onClose={() => setOpen(false)} />}
      </div>
      {error && <p className="k-host__error" role="alert">{error}</p>}
      {!mixing && (
        <p className="k-mics__note">
          {party.replaced
            ? 'Another tab is now the party’s mixer, and the guests are connected to it.'
            : 'Start the audio on the PC connected to the speakers. The guests’ microphones are mixed here with the music.'}
        </p>
      )}
      {shown.length > 0 && (
        <ul className="k-mics__grid">
          {shown.map(({ guest, view }) => (
            <MicCard key={guest.id} guest={guest} view={view} mixer={mixing ? mixer : null} />
          ))}
        </ul>
      )}
      {guests.length === 0 && <p className="k-mics__note">No guests yet. They join with the code or the QR code above, then turn on their microphone.</p>}
      {off && <p className="k-mics__off"><MicOff size={14} aria-hidden />{off}</p>}
    </section>
  );
}
