import { useEffect, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';
import type { PartySnapshot } from '../api';
import { usePartySocket } from '../party/usePartySocket';
import { normalizeCode, PARTY_CODE_LENGTH } from '../ui/logic';
import { usePageTitle } from '../ui/usePageTitle';
import { AppBar } from './Brand';
import { EndedScreen } from './EndedScreen';
import { GuestRoom } from './GuestRoom';
import { JoinScreen } from './JoinScreen';
import { forgetGuest, loadGuest, saveGuest, type GuestSession } from './session';
import './Guest.css';

/** `/join` and `/join/:code`: a guest's phone, from the code to the microphone. */
export function GuestPage() {
  const { code: raw } = useParams();
  const code = normalizeCode(raw ?? '');
  if (raw !== undefined && code.length !== PARTY_CODE_LENGTH) return <Navigate to="/join" replace />;
  return <Guest key={code} code={code} />;
}

function Guest({ code }: { code: string }) {
  const navigate = useNavigate();
  const [session, setSession] = useState<GuestSession | null>(() => (code ? loadGuest(code) : null));
  const [ended, setEnded] = useState<{ session: GuestSession; last: PartySnapshot | null } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const connection = usePartySocket(session?.token ?? null);
  const { fatal, snapshot } = connection;
  usePageTitle(session ? snapshot?.party.name : ended ? 'Party ended' : 'Join a party');

  useEffect(() => {
    if (!fatal || !session) return;
    forgetGuest(code);
    if (fatal === 'PARTY_CLOSED') setEnded({ session, last: snapshot });
    else setNotice('You are no longer in this party. Join again to continue.');
    setSession(null);
  }, [fatal, session, snapshot, code]);

  if (ended) return <EndedScreen session={ended.session} last={ended.last} />;
  if (!session)
    return (
      <JoinScreen
        code={code}
        notice={notice}
        onJoined={(joinedCode, next) => {
          saveGuest(joinedCode, next);
          // The address keeps the code, so a reload returns to the same party.
          if (joinedCode !== code) return navigate(`/join/${joinedCode}`, { replace: true });
          setNotice(null);
          setSession(next);
        }}
      />
    );
  if (!snapshot || !connection.socket)
    return (
      <main className="k-root k-guest">
        <AppBar />
        <p className="k-guest__looking" role="status">Connecting to the party…</p>
      </main>
    );
  return (
    <GuestRoom
      session={session}
      snapshot={snapshot}
      socket={connection.socket}
      connected={connection.connected}
      onLeft={() => {
        forgetGuest(code);
        setSession(null);
        setNotice('You left the party. You can join again with the same code.');
      }}
    />
  );
}
