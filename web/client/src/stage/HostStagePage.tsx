import { Check, Ellipsis, Link2, Power, SlidersHorizontal } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import type { ApiClient, PartySnapshot } from '../api';
import { useJoinLink } from '../party/joinUrl';
import { useParty, type OpenParty } from '../party/PartyContext';
import { useCopyLink } from '../party/useCopyLink';
import { count, spacedCode, stopwatch, timeOfDay } from '../shell/format';
import { Avatar, Button, Dialog, IconButton, Loading, PageProblem, Skeleton, StatusBadge } from '../ui';
import { useDismiss } from '../ui/useDismiss';
import { usePageTitle } from '../ui/usePageTitle';
import { JoinCard } from './JoinCard';
import { Microphones } from './Microphones';
import { leaveStageFullscreen } from './openStage';
import { QueuePanel } from './QueuePanel';
import { RulesDialog } from './RulesDialog';
import { Stage } from './Stage';
import './Stage.css';

const AVATARS = 6;

/** `Started 20:14 · running 01:42:10`; only this text ticks. */
function Running({ since }: { since: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return <span className="k-micro">Started {timeOfDay(new Date(since))} · running {stopwatch(now - Date.parse(since))}</span>;
}

function SessionMenu({ party, onRules }: { party: PartySnapshot['party']; onRules: () => void }) {
  const [open, setOpen] = useState(false);
  const { copied, copy, dialog } = useCopyLink();
  const link = useJoinLink(party.roomCode, party.joinUrl);
  const root = useRef<HTMLDivElement>(null);
  useDismiss(root, open, () => setOpen(false));
  return (
    <div className="k-host__menu" ref={root}>
      <IconButton tone="secondary" icon={Ellipsis} label="More about this party" aria-expanded={open} onClick={() => setOpen(!open)} />
      {open && (
        <div className="k-pop k-host__menu-panel">
          <Button tone="ghost" icon={copied ? Check : Link2} block disabled={!link} autoFocus onClick={() => link && void copy(link.url)}>
            {copied ? 'Copied' : 'Copy join link'}
          </Button>
          <Button tone="ghost" icon={SlidersHorizontal} block onClick={() => { setOpen(false); onRules(); }}>Party rules…</Button>
        </div>
      )}
      {dialog}
    </div>
  );
}

function SessionHeader({ party, snapshot, onRules, onClose }: { party: OpenParty; snapshot: PartySnapshot; onRules: () => void; onClose: () => void }) {
  const info = snapshot.party;
  const guests = snapshot.participants.filter((person) => person.role === 'GUEST');
  const micsLive = party.mics.mics.filter((mic) => mic.enabled && mic.connection === 'CONNECTED').length;
  const queued = snapshot.queue.filter((item) => item.status === 'QUEUED').length;
  return (
    <header className="k-host__header">
      <div className="k-host__session">
        <div className="k-host__badges">
          {party.connected ? <StatusBadge status="live" label="Live session" /> : <StatusBadge status="connecting" label="Reconnecting" />}
          <Running since={info.createdAt} />
        </div>
        <h1 title={info.name}>{info.name}</h1>
        <div className="k-host__guests">
          {guests.length > 0 && (
            <span className="k-host__avatars" aria-hidden>
              {guests.slice(0, AVATARS).map((guest) => <Avatar key={guest.id} name={guest.displayName} size={28} decorative />)}
              {guests.length > AVATARS && <span className="k-host__more">+{guests.length - AVATARS}</span>}
            </span>
          )}
          <p>{count(guests.length, 'guest')} · {count(micsLive, 'mic')} live · {count(queued, 'song')} queued</p>
        </div>
      </div>
      <JoinCard party={info} />
      <div className="k-host__actions">
        <Button icon={Power} onClick={onClose}>Close party</Button>
        <SessionMenu party={info} onRules={onRules} />
      </div>
    </header>
  );
}

function Room({ api, party, snapshot }: { api: ApiClient; party: OpenParty; snapshot: PartySnapshot }) {
  const { closeParty } = useParty();
  const navigate = useNavigate();
  const { hash } = useLocation();
  const [rules, setRules] = useState(false);
  const [closing, setClosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const guests = snapshot.participants.filter((person) => person.role === 'GUEST').length;

  // The sidebar's Queue entry leads here.
  useEffect(() => {
    if (hash !== '#queue') return;
    const queue = document.getElementById('queue');
    queue?.scrollIntoView({ block: 'nearest' });
    queue?.focus({ preventScroll: true });
  }, [hash]);

  async function close() {
    setBusy(true);
    setError(null);
    try {
      await closeParty(party.partyId);
      navigate('/parties');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Something went wrong');
      setBusy(false);
    }
  }

  return (
    <div className="k-page k-host">
      <SessionHeader party={party} snapshot={snapshot} onRules={() => setRules(true)} onClose={() => { setError(null); setClosing(true); }} />
      <div className="k-host__columns">
        <div className="k-host__main">
          <Stage api={api} party={party} snapshot={snapshot} />
          <Microphones party={party} snapshot={snapshot} />
        </div>
        <div className="k-host__queue">
          <div>
            <QueuePanel api={api} party={party} snapshot={snapshot} onRules={() => setRules(true)} />
          </div>
        </div>
      </div>
      {rules && <RulesDialog party={party} settings={snapshot.party.settings} onClose={() => setRules(false)} />}
      <Dialog
        open={closing}
        tone="danger"
        icon={Power}
        title={`Close ${snapshot.party.name}?`}
        confirmLabel="Close party"
        confirmIcon={Power}
        cancelLabel="Keep it open"
        busy={busy}
        onConfirm={() => void close()}
        onCancel={() => setClosing(false)}
      >
        Playback stops, {guests === 0 ? 'nobody else can join' : guests === 1 ? 'the guest is disconnected' : `the ${guests} guests are disconnected`} and the
        code {spacedCode(snapshot.party.roomCode)} stops working. The songs stay in your library.
        {error && <span className="k-host__dialog-error" role="alert">{error}</span>}
      </Dialog>
    </div>
  );
}

/**
 * The host's view of a party, on the PC connected to the speakers. The
 * connection, mixer and music live in the party context, so they keep running
 * on other pages.
 */
export function HostStagePage({ api, partyId }: { api: ApiClient; partyId: string }) {
  const { open, openParty } = useParty();
  const navigate = useNavigate();
  useEffect(() => openParty(partyId), [openParty, partyId]);
  // Coming back from the TV stage with the browser's Back button.
  useEffect(leaveStageFullscreen, []);
  const party = open?.partyId === partyId ? open : null;
  usePageTitle(party?.snapshot?.party.name);
  if (party?.snapshot && party.socket && !party.error) return <Room api={api} party={party} snapshot={party.snapshot} />;
  return (
    <div className="k-page k-host">
      {party?.error ? (
        <PageProblem title="The party can’t be shown" text={party.error}>
          <Button tone="primary" onClick={() => navigate('/parties')}>Back to the parties</Button>
        </PageProblem>
      ) : (
        <Loading label="Connecting to the party…" page className="k-host__loading">
          <Skeleton width={150} height={18} />
          <Skeleton width={320} height={34} />
          <div className="k-host__columns">
            <Skeleton height={460} radius={16} soft />
            <Skeleton height={460} radius={16} soft />
          </div>
        </Loading>
      )}
    </div>
  );
}
