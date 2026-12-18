import { Mic } from 'lucide-react';
import { useEffect, useReducer } from 'react';
import type { Participant, PartySnapshot, QueueItem } from '../api';
import type { OpenParty } from '../party/PartyContext';
import type { PartyMixer } from '../rtc/party-mixer';
import { Avatar, LevelMeter, StatusBadge } from '../ui';
import { fullNames, micView, singerKicker, singersOf } from './stage';

/** Re-renders when the mixer's microphones, levels or connections change. */
export function useMixer(mixer: PartyMixer | null): void {
  const [, changed] = useReducer((value: number) => value + 1, 0);
  useEffect(() => mixer?.subscribe(changed), [mixer]);
}

/** Whether this tab mixes the party's sound. */
export const mixesHere = (party: OpenParty) => !!party.mixer?.isActive && !party.replaced;

export function receivesFrom(mixer: PartyMixer | null, participantId: string): boolean {
  return !!mixer?.peerStates().some((peer) => peer.participantId === participantId && peer.connection === 'connected' && peer.receiving);
}

/** The state and level of whoever sings: their phone, or this PC's microphone for the host. */
function SingerMic({ party, singers, meter }: { party: OpenParty; singers: Participant[]; meter: boolean }) {
  const { mixer, mics } = party;
  useMixer(mixer);
  const mixing = mixesHere(party);
  const views = singers.map((person) => {
    if (person.role === 'HOST') return { person, on: !!mixer?.hostMicEnabled, badge: null };
    const mic = mics.mics.find((item) => item.participantId === person.id);
    const view = micView(person, mic, { receiving: receivesFrom(mixer, person.id), mixing, now: Date.now() });
    return { person, on: view.kind === 'live', badge: view.kind === 'off' ? null : view.badge };
  });
  const live = views.filter((view) => view.on);
  if (live.length > 0)
    return (
      <span className="k-singer__level">
        <StatusBadge status="live" icon={Mic} label="Mic live" />
        {meter && mixing && mixer && (
          <LevelMeter
            label="Singer’s microphone level"
            read={() => Math.max(...live.map(({ person }) => (person.role === 'HOST' ? mixer.hostMicLevel() : mixer.level(person.id))))}
          />
        )}
      </span>
    );
  const badge = views.find((view) => view.badge)?.badge;
  if (!badge) return null;
  return <span className="k-singer__level"><StatusBadge status={badge.status} label={`Mic ${(badge.label ?? badge.status).toLowerCase()}`} /></span>;
}

/** Who is up: avatar, name, how many songs tonight, and their microphone. */
export function Singer({
  party,
  snapshot,
  item,
  avatar,
  meter = false,
  children,
}: {
  party: OpenParty;
  snapshot: PartySnapshot;
  item: QueueItem;
  avatar: number;
  meter?: boolean;
  children?: React.ReactNode;
}) {
  const singers = singersOf(item, snapshot.participants);
  const [first] = singers;
  return (
    <div className="k-singer" data-paused={snapshot.playback.status !== 'PLAYING' || undefined}>
      <Avatar name={first?.displayName ?? 'Someone'} size={avatar} decorative className="k-singer__avatar" />
      <div className="k-singer__text">
        <p className="k-micro">{singerKicker(snapshot.playback, singers.length === 1 ? (snapshot.songsSung[first.id] ?? 0) : null)}</p>
        <p className="k-singer__name">{fullNames(singers)}</p>
        <div className="k-singer__row">
          <SingerMic party={party} singers={singers} meter={meter} />
          {children}
        </div>
      </div>
    </div>
  );
}
