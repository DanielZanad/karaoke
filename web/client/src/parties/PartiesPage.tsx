import { ArrowRight, Check, Info, Link2, MonitorPlay, PartyPopper, Play, Plus, Power, QrCode } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { useNavigate } from 'react-router';
import type { HostParty } from '../api';
import { useJoinLink } from '../party/joinUrl';
import { useParty } from '../party/PartyContext';
import { openStage } from '../stage/openStage';
import { count, partyFacts, spacedCode } from '../shell/format';
import { Button, Dialog, StatusBadge, TextField, Toggle } from '../ui';
import './PartiesPage.css';

const SONGS_PER_GUEST = 3;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong';
}

/** Re-renders every minute, for "running 1 h 42". */
function useMinuteClock(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function CopyJoinLink({ party }: { party: HostParty }) {
  const link = useJoinLink(party.roomCode, party.joinUrl);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setCopied(true);
    } catch {
      // No clipboard (plain HTTP on another device): let the host copy it by hand.
      window.prompt('Copy the join link:', link.url);
    }
  };
  return (
    <Button tone="ghost" icon={copied ? Check : Link2} disabled={!link} onClick={() => void copy()} title={link?.url}>
      {copied ? 'Copied' : 'Copy join link'}
    </Button>
  );
}

function OpenPartyCard({ party, now, micsLive, onClose }: { party: HostParty; now: Date; micsLive?: number; onClose: () => void }) {
  const navigate = useNavigate();
  return (
    <article className="k-party-card" aria-labelledby={`party-${party.id}`}>
      <div className="k-party-card__top">
        <span className="k-party-tile k-party-tile--live" aria-hidden>
          <PartyPopper size={20} />
        </span>
        <div className="k-party-card__titles">
          <h3 id={`party-${party.id}`} className="k-party-card__name">
            {party.name} <StatusBadge status="live" label="Open" />
          </h3>
          <p className="k-party-card__facts">{partyFacts(party, now, micsLive)}</p>
        </div>
        <div className="k-party-card__code">
          <span className="k-micro">Code</span>
          <span className="k-party-card__code-value" aria-label={`Party code ${party.roomCode.split('').join(' ')}`}>
            {spacedCode(party.roomCode)}
          </span>
        </div>
      </div>
      <div className="k-party-card__actions">
        <Button tone="primary" icon={ArrowRight} onClick={() => navigate(`/party/${party.id}`)}>
          Open party
        </Button>
        <Button tone="secondary" icon={MonitorPlay} onClick={() => openStage(navigate, party.id)}>
          Open stage
        </Button>
        <span className="k-party-card__spacer" />
        <CopyJoinLink party={party} />
        <Button tone="ghost" icon={Power} onClick={onClose}>
          Close party
        </Button>
      </div>
    </article>
  );
}

function ClosedPartyRow({ party, now }: { party: HostParty; now: Date }) {
  return (
    <li className="k-party-row">
      <span className="k-party-tile" aria-hidden>
        <PartyPopper size={18} />
      </span>
      <div className="k-party-row__titles">
        <h3 className="k-party-row__name">
          {party.name} <StatusBadge status="closed" />
        </h3>
        <p className="k-party-row__facts">{partyFacts(party, now)}</p>
      </div>
      <span className="k-party-row__code" aria-label={`Code was ${party.roomCode.split('').join(' ')}`}>
        {spacedCode(party.roomCode)}
      </span>
    </li>
  );
}

function NewPartyForm({ nameInput }: { nameInput: RefObject<HTMLInputElement | null> }) {
  const { createParty } = useParty();
  const navigate = useNavigate();
  const [allowDuplicates, setAllowDuplicates] = useState(false);
  const [limit, setLimit] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const name = String(new FormData(event.currentTarget).get('name')).trim() || 'Karaoke night';
      const id = await createParty(name, {
        allowDuplicateRequests: allowDuplicates,
        maxQueuedPerParticipant: limit ? SONGS_PER_GUEST : null,
      });
      navigate(`/party/${id}`);
    } catch (caught) {
      setError(errorText(caught));
      setBusy(false);
    }
  }

  return (
    <form className="k-new-party" onSubmit={submit} aria-labelledby="k-new-party-title">
      <div className="k-new-party__head">
        <p className="k-micro k-parties__kicker">New party</p>
        <h2 id="k-new-party-title" className="k-new-party__title">Start a party</h2>
        <p className="k-new-party__sub">It opens right away. Guests join with its code or QR code.</p>
      </div>
      <TextField
        ref={nameInput}
        label="Party name"
        name="name"
        icon={PartyPopper}
        placeholder="Karaoke night"
        maxLength={80}
        hint="Shown to guests when they join."
      />
      <div className="k-new-party__rule">
        <div>
          <p className="k-new-party__rule-name" id="k-rule-dupes">Allow the same song twice</p>
          <p className="k-new-party__rule-hint">Lets two guests queue the same song.</p>
        </div>
        <Toggle checked={allowDuplicates} onCheckedChange={setAllowDuplicates} label="Allow the same song twice" />
      </div>
      <div className="k-new-party__rule">
        <div>
          <p className="k-new-party__rule-name">Limit songs per guest</p>
          <p className="k-new-party__rule-hint">
            Each guest can queue up to {SONGS_PER_GUEST} songs at a time.
          </p>
        </div>
        <Toggle checked={limit} onCheckedChange={setLimit} label="Limit songs per guest" />
      </div>
      {error && <p className="k-parties__error" role="alert">{error}</p>}
      <Button type="submit" tone="primary" icon={Play} block loading={busy}>
        Start party
      </Button>
      <p className="k-new-party__note">
        <QrCode size={14} aria-hidden />
        Guests open the join link or scan the QR code. Microphones need the HTTPS address on your network.
      </p>
    </form>
  );
}

/** The host's parties: the open one to jump back into, closed ones, and a new one. */
export function PartiesPage() {
  const { parties, partiesError, refreshParties, closeParty, open } = useParty();
  const now = useMinuteClock();
  const nameInput = useRef<HTMLInputElement>(null);
  const [closing, setClosing] = useState<HostParty | null>(null);
  const [closeBusy, setCloseBusy] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);

  useEffect(() => {
    void refreshParties();
  }, [refreshParties]);

  const openParties = parties?.filter((party) => party.status === 'OPEN') ?? [];
  const closedParties = parties?.filter((party) => party.status === 'CLOSED') ?? [];
  const hostedMics = (partyId: string) =>
    open?.partyId === partyId && open.snapshot
      ? open.mics.mics.filter((mic) => mic.enabled && mic.connection === 'CONNECTED').length
      : undefined;

  async function confirmClose() {
    if (!closing) return;
    setCloseBusy(true);
    setCloseError(null);
    try {
      await closeParty(closing.id);
      setClosing(null);
    } catch (caught) {
      setCloseError(errorText(caught));
    } finally {
      setCloseBusy(false);
    }
  }

  return (
    <div className="k-page k-parties">
      <header className="k-parties__header">
        <div className="k-parties__titles">
          <p className="k-micro k-parties__kicker">
            Host · {count(parties?.length ?? 0, 'party', 'parties')} · {openParties.length} open
          </p>
          <h1 className="k-title">Parties</h1>
          <p className="k-parties__sub">Open a party on the PC connected to the speakers. Guests join with its code.</p>
        </div>
        <Button tone="primary" icon={Plus} onClick={() => nameInput.current?.focus()}>
          New party
        </Button>
      </header>

      <div className="k-parties__grid">
        <div className="k-parties__lists">
          {partiesError && <p className="k-parties__error" role="alert">{partiesError}</p>}
          {parties === null && !partiesError && <p className="k-parties__muted">Loading parties…</p>}
          {parties?.length === 0 && (
            <div className="k-parties__empty">
              <PartyPopper size={28} aria-hidden />
              <p>No parties yet. Start one: guests join from their phones with its code.</p>
            </div>
          )}
          {openParties.length > 0 && (
            <section aria-labelledby="k-open-now">
              <h2 id="k-open-now" className="k-micro k-parties__section">Open now</h2>
              <div className="k-parties__stack">
                {openParties.map((party) => (
                  <OpenPartyCard
                    key={party.id}
                    party={party}
                    now={now}
                    micsLive={hostedMics(party.id)}
                    onClose={() => {
                      setCloseError(null);
                      setClosing(party);
                    }}
                  />
                ))}
              </div>
            </section>
          )}
          {closedParties.length > 0 && (
            <section aria-labelledby="k-closed">
              <h2 id="k-closed" className="k-micro k-parties__section">Closed</h2>
              <ul className="k-parties__stack">
                {closedParties.map((party) => (
                  <ClosedPartyRow key={party.id} party={party} now={now} />
                ))}
              </ul>
              <p className="k-parties__note">
                <Info size={14} aria-hidden />
                Closed parties stay in this list. Guests can no longer join them, and their codes stop working.
              </p>
            </section>
          )}
        </div>
        <NewPartyForm nameInput={nameInput} />
      </div>

      <Dialog
        open={closing !== null}
        tone="danger"
        icon={Power}
        title={`Close “${closing?.name ?? ''}”?`}
        confirmLabel="Close party"
        confirmIcon={Power}
        cancelLabel="Keep it open"
        busy={closeBusy}
        onConfirm={() => void confirmClose()}
        onCancel={() => setClosing(null)}
      >
        The music stops, every guest is disconnected and the code stops working. This can’t be undone.
        {closeError && (
          <span className="k-parties__dialog-error" role="alert">
            {closeError}
          </span>
        )}
      </Dialog>
    </div>
  );
}
