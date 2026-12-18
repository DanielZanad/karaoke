import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { createBrowserRouter, Navigate, Route, Routes, useLocation, useParams } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { ApiClient, type Session } from './api';
import { SignInPage } from './auth/SignInPage';
import { EditorPage } from './editor/EditorPage';
import { GuestPage } from './guest/GuestPage';
import { PartyProvider } from './party/PartyContext';
import { PartiesPage } from './parties/PartiesPage';
import { LibraryPage } from './library/LibraryPage';
import { SearchPage } from './library/SearchPage';
import { AppShell } from './shell/AppShell';
import { CrashScreen } from './shell/CrashScreen';
import { legacyRedirect } from './shell/nav';
import { SongPage } from './song/SongPage';
import { HostStagePage } from './stage/HostStagePage';
import { TvStage } from './stage/TvStage';

// The design-system gallery (`/dev/ui`) exists only in development: in production
// `import.meta.env.DEV` is false, so the import below is dropped from the bundle.
const UiGallery = import.meta.env.DEV ? lazy(() => import('./dev/UiGallery')) : null;

const SESSION_KEY = 'karaoke.session';
// Songs opened in this browser, from before the server library list existed.
const LEGACY_RECENT_KEY = 'karaoke.recentSongs';

function loadSession(): Session | null {
  try {
    const session = JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null') as Session | null;
    return session && new Date(session.expiresAt) > new Date() ? session : null;
  } catch {
    return null;
  }
}

// One route for everything: the pages are `<Routes>` below. The data router is
// what lets the lyrics editor hold the browser's Back button, and shows
// `CrashScreen` when a page throws.
const router = createBrowserRouter([{ path: '*', element: <Root />, errorElement: <CrashScreen /> }]);

export function App() {
  return <RouterProvider router={router} />;
}

/**
 * Routes. Guests (`/join…`) never need an account; every other page asks the
 * host to sign in first and then shows inside the shell.
 */
function Root() {
  const [session, setSession] = useState<Session | null>(loadSession);
  const api = useMemo(() => new ApiClient(session?.accessToken ?? null), [session]);
  const location = useLocation();

  const signIn = useCallback((next: Session) => {
    localStorage.setItem(SESSION_KEY, JSON.stringify(next));
    setSession(next);
  }, []);
  const signOut = useCallback(() => {
    localStorage.removeItem(SESSION_KEY);
    setSession(null);
  }, []);
  useEffect(() => localStorage.removeItem(LEGACY_RECENT_KEY), []);

  const redirect = legacyRedirect(location.pathname, location.search);
  if (redirect) return <Navigate to={redirect} replace />;

  return (
    <Routes>
      {UiGallery && (
        <Route
          path="/dev/ui"
          element={
            <Suspense fallback={null}>
              <UiGallery />
            </Suspense>
          }
        />
      )}
      <Route path="/join" element={<GuestPage />} />
      <Route path="/join/:code" element={<GuestPage />} />
      <Route
        path="*"
        element={
          session ? (
            <SignedIn api={api} session={session} onSignOut={signOut} />
          ) : (
            <SignInPage api={api} onSession={signIn} />
          )
        }
      />
    </Routes>
  );
}

function SignedIn({ api, session, onSignOut }: { api: ApiClient; session: Session; onSignOut: () => void }) {
  return (
    <PartyProvider userApi={api} onUnauthorized={onSignOut}>
      <Routes>
        <Route path="/party/:partyId/stage" element={<StageRoute />} />
        <Route element={<AppShell api={api} session={session} onSignOut={onSignOut} />}>
          <Route index element={<LibraryPage api={api} />} />
          <Route path="search" element={<SearchPage api={api} />} />
          <Route path="songs/:songId" element={<SongRoute api={api} />} />
          <Route path="songs/:songId/lyrics" element={<LyricsRoute api={api} />} />
          <Route path="parties" element={<PartiesPage />} />
          <Route path="party/:partyId" element={<PartyRoute api={api} />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </PartyProvider>
  );
}

function SongRoute({ api }: { api: ApiClient }) {
  const { songId = '' } = useParams();
  return <SongPage key={songId} api={api} songId={songId} />;
}

function LyricsRoute({ api }: { api: ApiClient }) {
  const { songId = '' } = useParams();
  return <EditorPage key={songId} api={api} songId={songId} />;
}

function PartyRoute({ api }: { api: ApiClient }) {
  const { partyId = '' } = useParams();
  return <HostStagePage key={partyId} api={api} partyId={partyId} />;
}

/** The party without the shell, for the screen everyone watches. */
function StageRoute() {
  const { partyId = '' } = useParams();
  return <TvStage key={partyId} partyId={partyId} />;
}
