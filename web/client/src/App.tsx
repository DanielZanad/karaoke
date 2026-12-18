import { ArrowLeft, LogIn } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router';
import { ApiClient, type Session } from './api';
import { SignInPage } from './auth/SignInPage';
import { LyricsEditorPage } from './LyricsEditor';
import { GuestPartyPage } from './party/GuestParty';
import { HostPartyPage } from './party/HostParty';
import { PartyProvider } from './party/PartyContext';
import { PartiesPage } from './parties/PartiesPage';
import { LibraryPage, SongPage } from './pages/legacy';
import { AppShell } from './shell/AppShell';
import { legacyRedirect } from './shell/nav';
import { Button, CodeField } from './ui';
import { PARTY_CODE_LENGTH } from './ui/logic';
import './App.css';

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

export function App() {
  return (
    <BrowserRouter>
      <Root />
    </BrowserRouter>
  );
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
      <Route path="/join" element={<JoinWithCode />} />
      <Route path="/join/:code" element={<GuestRoute />} />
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
        <Route path="/party/:partyId/stage" element={<StageRoute api={api} />} />
        <Route element={<AppShell api={api} session={session} onSignOut={onSignOut} />}>
          <Route index element={<LibraryRoute api={api} onUnauthorized={onSignOut} />} />
          <Route path="search" element={<LibraryRoute api={api} onUnauthorized={onSignOut} />} />
          <Route path="songs/:songId" element={<SongRoute api={api} onUnauthorized={onSignOut} />} />
          <Route path="songs/:songId/lyrics" element={<LyricsRoute api={api} onUnauthorized={onSignOut} />} />
          <Route path="parties" element={<PartiesPage />} />
          <Route path="party/:partyId" element={<PartyRoute api={api} />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </PartyProvider>
  );
}

function LibraryRoute({ api, onUnauthorized }: { api: ApiClient; onUnauthorized: () => void }) {
  const navigate = useNavigate();
  return <LibraryPage api={api} onOpen={(song) => navigate(`/songs/${song.id}`)} onUnauthorized={onUnauthorized} />;
}

function SongRoute({ api, onUnauthorized }: { api: ApiClient; onUnauthorized: () => void }) {
  const { songId = '' } = useParams();
  const navigate = useNavigate();
  return (
    <SongPage
      key={songId}
      api={api}
      songId={songId}
      onUnauthorized={onUnauthorized}
      onDeleted={() => navigate('/')}
      onEditLyrics={() => navigate(`/songs/${songId}/lyrics`)}
    />
  );
}

function LyricsRoute({ api, onUnauthorized }: { api: ApiClient; onUnauthorized: () => void }) {
  const { songId = '' } = useParams();
  const navigate = useNavigate();
  return (
    <LyricsEditorPage
      key={songId}
      api={api}
      songId={songId}
      onUnauthorized={onUnauthorized}
      onClose={() => navigate(`/songs/${songId}`)}
    />
  );
}

function PartyRoute({ api }: { api: ApiClient }) {
  const { partyId = '' } = useParams();
  return <HostPartyPage key={partyId} userApi={api} partyId={partyId} />;
}

/** The party without the shell, for the screen everyone watches (redesigned in 6.6). */
function StageRoute({ api }: { api: ApiClient }) {
  const { partyId = '' } = useParams();
  const navigate = useNavigate();
  return (
    <div className="app k-stage-route">
      <div className="k-stage-route__bar">
        <Button tone="ghost" icon={ArrowLeft} onClick={() => navigate(`/party/${partyId}`)}>
          Leave the stage view
        </Button>
      </div>
      <HostPartyPage key={partyId} userApi={api} partyId={partyId} />
    </div>
  );
}

/** Guests on their phones, with the old look until stage 6.7. */
function GuestRoute() {
  const { code = '' } = useParams();
  const navigate = useNavigate();
  if (!/^[A-Za-z0-9]{4,12}$/.test(code)) return <Navigate to="/join" replace />;
  return (
    <div className="app">
      <header className="topbar">
        <button className="brand" onClick={() => navigate('/')}>
          Karaoke
        </button>
      </header>
      <GuestPartyPage roomCode={code} />
    </div>
  );
}

/** `/join` without a code: type the code the host shows (stage 6.7 designs this fully). */
function JoinWithCode() {
  const [code, setCode] = useState('');
  const navigate = useNavigate();
  const complete = code.length === PARTY_CODE_LENGTH;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (complete) navigate(`/join/${code}`);
  };
  return (
    <main className="k-root k-join">
      <form className="k-join__card" onSubmit={submit}>
        <p className="k-micro k-join__kicker">Join a party</p>
        <h1 className="k-title">Enter the party code</h1>
        <p className="k-join__sub">It’s on the host’s screen, under the QR code.</p>
        <CodeField label="Party code" value={code} onValueChange={setCode} autoFocus />
        <Button type="submit" tone="primary" icon={LogIn} block disabled={!complete}>
          Join
        </Button>
      </form>
    </main>
  );
}
