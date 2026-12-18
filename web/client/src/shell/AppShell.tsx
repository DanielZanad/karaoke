import { Outlet, useLocation } from 'react-router';
import type { ApiClient, Session } from '../api';
import { useLibrary } from '../library/useLibrary';
import { useParty } from '../party/PartyContext';
import { PlaybackBar } from './PlaybackBar';
import { Sidebar } from './Sidebar';
import './Shell.css';

/** Every signed-in desktop page: sidebar, the page, and the Playback Bar. */
export function AppShell({
  api,
  session,
  onSignOut,
}: {
  api: ApiClient;
  session: Session;
  onSignOut: () => void;
}) {
  const { open } = useParty();
  const library = useLibrary(api, onSignOut);
  const { pathname } = useLocation();
  // The party's own page has these controls on its stage.
  const hosted = open && !open.error && pathname !== `/party/${open.partyId}` ? open : null;
  return (
    <div className="k-shell">
      <Sidebar session={session} librarySize={library.songs?.length ?? null} onSignOut={onSignOut} />
      <div className="k-shell__main">
        <div className="k-shell__content" id="main">
          <Outlet context={library} />
        </div>
        {hosted && <PlaybackBar party={hosted} />}
      </div>
    </div>
  );
}
