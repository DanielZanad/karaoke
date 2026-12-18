import { useEffect, useState } from 'react';
import { Outlet, useLocation } from 'react-router';
import { ApiError, type ApiClient, type Session } from '../api';
import { useParty } from '../party/PartyContext';
import { PlaybackBar } from './PlaybackBar';
import { Sidebar } from './Sidebar';
import './Shell.css';

/** Songs in the library, for the sidebar; refreshed on every page change. */
function useLibrarySize(api: ApiClient, onUnauthorized: () => void): number | null {
  const [size, setSize] = useState<number | null>(null);
  const { pathname } = useLocation();
  useEffect(() => {
    let cancelled = false;
    api.songs().then(
      (body) => !cancelled && setSize(body.songs.length),
      (caught: unknown) => {
        if (caught instanceof ApiError && caught.status === 401) onUnauthorized();
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api, pathname, onUnauthorized]);
  return size;
}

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
  const librarySize = useLibrarySize(api, onSignOut);
  const hosted = open && !open.error ? open : null;
  return (
    <div className="k-shell">
      <Sidebar session={session} librarySize={librarySize} onSignOut={onSignOut} />
      <div className="k-shell__main">
        <div className="k-shell__content" id="main">
          <Outlet />
        </div>
        {hosted && <PlaybackBar party={hosted} />}
      </div>
    </div>
  );
}
