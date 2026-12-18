import { ArrowRight, PartyPopper } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { ApiClient, type PartySnapshot } from '../api';
import { Button } from '../ui';
import { AppBar } from './Brand';
import { nightFacts } from './guest';
import type { GuestSession } from './session';

/** The host closed the party: thanks, and how the night went. */
export function EndedScreen({ session, last }: { session: GuestSession; last: PartySnapshot | null }) {
  const navigate = useNavigate();
  const [snapshot, setSnapshot] = useState(last);
  // A closed party still answers, with the final counts.
  useEffect(() => {
    let cancelled = false;
    new ApiClient(session.token).partySnapshot(session.partyId).then((next) => !cancelled && setSnapshot(next), () => undefined);
    return () => {
      cancelled = true;
    };
  }, [session]);
  const facts = snapshot && nightFacts(snapshot);
  return (
    <main className="k-root k-guest">
      <AppBar />
      <div className="k-guest__ended">
        <span className="k-guest__glyph" aria-hidden><PartyPopper size={40} /></span>
        <p className="k-micro">{facts ? `${facts.party} · closed` : 'Party closed'}</p>
        <h1>{facts ? `Thanks for singing, ${facts.name}` : 'Thanks for singing'}</h1>
        <p>The host closed the party. Your microphone is off and nothing was recorded.</p>
        {facts && (
          <dl className="k-guest__night">
            <div><dt className="k-micro">Songs sung</dt><dd>{facts.sung}</dd></div>
            <div><dt className="k-micro">Guests</dt><dd>{facts.guests}</dd></div>
          </dl>
        )}
      </div>
      <Button icon={ArrowRight} block className="k-guest__wide" onClick={() => navigate('/join')}>Join another party</Button>
    </main>
  );
}
