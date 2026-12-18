import { LibraryBig, ListMusic, LogOut, MicVocal, MonitorPlay, PartyPopper, Radio, Search, Settings2, Disc3 } from 'lucide-react';
import { useEffect, useRef, useState, type ComponentProps } from 'react';
import { Link, useHref, useLinkClickHandler, useLocation, useNavigate } from 'react-router';
import type { Session } from '../api';
import { useParty } from '../party/PartyContext';
import { openStage } from '../stage/openStage';
import { Avatar, Button, NavItem, StatusBadge } from '../ui';
import { count, spacedCode, stopwatch } from './format';
import { navTargets, selectedNav, type NavKey } from './nav';

/** A NavItem that navigates inside the app instead of reloading the page. */
function RouterNavItem({ to, ...rest }: Omit<ComponentProps<typeof NavItem>, 'href' | 'onClick'> & { to: string }) {
  const href = useHref(to);
  const onClick = useLinkClickHandler(to);
  return <NavItem href={href} onClick={onClick} title={rest.label} {...rest} />;
}

/** Ticks once a second; only this text re-renders. */
function Stopwatch({ since }: { since: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return <span className="k-live__elapsed">{stopwatch(now - new Date(since).getTime())}</span>;
}

function UserMenu({ session, onSignOut }: { session: Session; onSignOut: () => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => !root.current?.contains(event.target as Node) && setOpen(false);
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  const name = session.user.displayName;
  return (
    <div className="k-user" ref={root}>
      <button
        type="button"
        className="k-user__toggle"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Avatar name={name} decorative className="k-user__avatar" />
        {/* Also says it when the sidebar is a rail and the name is hidden. */}
        <span className="k-visually-hidden">{name}, account menu</span>
        <span className="k-user__text" aria-hidden>
          <span className="k-user__name">{name}</span>
          <span className="k-user__role">Host</span>
        </span>
        <Settings2 className="k-user__icon" size={18} aria-hidden />
      </button>
      {open && (
        <div className="k-user__menu" role="menu">
          <p className="k-user__email">{session.user.email}</p>
          <button type="button" role="menuitem" className="k-user__item" onClick={onSignOut} autoFocus>
            <LogOut size={16} aria-hidden /> Sign out
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * The app's navigation: pages, the host's parties, the live session and the
 * account. Below 1360 px it folds into an icon rail (CSS only).
 */
export function Sidebar({
  session,
  librarySize,
  onSignOut,
}: {
  session: Session;
  librarySize: number | null;
  onSignOut: () => void;
}) {
  const { open, parties } = useParty();
  const { pathname, hash } = useLocation();
  const navigate = useNavigate();
  const hosted = open && !open.error && open.snapshot ? open : null;
  const live = parties?.find((party) => party.id === hosted?.partyId) ?? parties?.find((party) => party.status === 'OPEN') ?? null;
  const focusId = hosted?.partyId ?? (live?.status === 'OPEN' ? live.id : null);
  const targets = navTargets(focusId);
  const selected = selectedNav(pathname, hash);

  // Fresh numbers for the party this tab hosts; the list's for the others.
  const snapshot = hosted?.partyId === live?.id ? hosted?.snapshot : null;
  const guests = snapshot
    ? snapshot.participants.filter((p) => p.role === 'GUEST' && p.status !== 'LEFT').length
    : live?.activeGuestCount ?? 0;
  const queued = snapshot ? snapshot.queue.filter((item) => item.status === 'QUEUED').length : live?.queuedCount;
  const micsLive = hosted && hosted.partyId === live?.id
    ? hosted.mics.mics.filter((mic) => mic.enabled && mic.connection === 'CONNECTED').length
    : null;

  const items: Array<{ key: NavKey; label: string; icon: typeof LibraryBig; count?: number }> = [
    { key: 'library', label: 'Library', icon: LibraryBig, count: librarySize ?? undefined },
    { key: 'search', label: 'Search', icon: Search },
    { key: 'now', label: 'Now Playing', icon: Disc3 },
    { key: 'parties', label: 'Parties', icon: PartyPopper, count: parties?.length },
    { key: 'queue', label: 'Queue', icon: ListMusic, count: live?.status === 'OPEN' ? queued : undefined },
  ];

  return (
    <aside className="k-sidebar" aria-label="Main">
      <Link to="/" className="k-logo" aria-label="Karaoke, library">
        <span className="k-logo__mark">
          <MicVocal size={18} aria-hidden />
        </span>
        <span className="k-logo__word">karaoke</span>
        <span className="k-logo__dot" aria-hidden />
      </Link>

      <nav className="k-sidebar__nav">
        {items.map((item) => (
          <RouterNavItem
            key={item.key}
            to={targets[item.key]}
            icon={item.icon}
            label={item.label}
            count={item.count}
            selected={selected === item.key}
          />
        ))}
      </nav>

      {parties && parties.length > 0 && (
        <section className="k-sidebar__parties" aria-labelledby="k-your-parties">
          <h2 id="k-your-parties" className="k-sidebar__micro">Your parties</h2>
          <ul>
            {parties.slice(0, 5).map((party) => (
              <li key={party.id}>
                <Link
                  to={party.status === 'OPEN' ? `/party/${party.id}` : '/parties'}
                  className="k-party-link"
                  data-live={party.status === 'OPEN' || undefined}
                >
                  <span className="k-party-link__dot" aria-hidden />
                  <span className="k-party-link__name">{party.name}</span>
                  <span className="k-party-link__state">{party.status === 'OPEN' ? 'Live' : 'Closed'}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="k-sidebar__spacer" />

      {live?.status === 'OPEN' && (
        <>
          <section className="k-live" aria-label="Live session">
            <div className="k-live__top">
              <StatusBadge status="live" label="Live session" />
              <Stopwatch since={live.createdAt} />
            </div>
            <div>
              <p className="k-live__name">{live.name}</p>
              <p className="k-live__stats">
                {count(guests, 'guest')}
                {micsLive !== null && ` · ${micsLive} ${micsLive === 1 ? 'mic' : 'mics'} live`}
              </p>
            </div>
            <div className="k-live__code">
              <span className="k-sidebar__micro">Code</span>
              <span className="k-live__code-value" aria-label={`Party code ${live.roomCode.split('').join(' ')}`}>
                {spacedCode(live.roomCode)}
              </span>
            </div>
            <Button tone="primary" icon={MonitorPlay} block onClick={() => openStage(navigate, live.id)}>
              Open stage
            </Button>
          </section>
          <Link to={`/party/${live.id}`} className="k-live-rail" aria-label={`Live session: ${live.name}`} title={live.name}>
            <Radio size={20} aria-hidden />
          </Link>
        </>
      )}

      <UserMenu session={session} onSignOut={onSignOut} />
    </aside>
  );
}
