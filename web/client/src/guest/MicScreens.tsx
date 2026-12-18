import { Ear, Info, ListMusic, LoaderCircle, Lock, Mic, MicOff, RotateCw, Ruler, Smartphone } from 'lucide-react';
import { useState } from 'react';
import { Button, StatusBadge } from '../ui';
import { AppBar } from './Brand';

const TIPS = [
  { icon: Smartphone, text: 'Keep this screen open while you sing' },
  { icon: Ruler, text: 'Hold it 10–15 cm from your mouth' },
  { icon: Ear, text: 'No headphones needed, echo is cancelled' },
];

/** Asks before the browser does, so its question doesn't come as a surprise. */
export function AllowMicScreen({ error, onAllow, onSkip }: { error: string | null; onAllow: () => Promise<void>; onSkip: () => void }) {
  const [asking, setAsking] = useState(false);
  return (
    <main className="k-root k-guest">
      <AppBar><StatusBadge status="ready" label="Joined" /></AppBar>
      <div className="k-guest__rings" aria-hidden><span><Mic size={30} /></span></div>
      <div className="k-guest__intro">
        <h1>Use your phone as a mic</h1>
        <p>Your voice goes live to the party speakers when it’s your turn. Nothing is recorded.</p>
      </div>
      <ul className="k-guest__tips">
        {TIPS.map(({ icon: Icon, text }) => (
          <li key={text}><span aria-hidden><Icon size={16} /></span>{text}</li>
        ))}
      </ul>
      {error && <p className="k-guest__error" role="alert">{error}</p>}
      <div className="k-guest__bottom">
        <button
          type="button"
          className="k-guest__cta"
          disabled={asking}
          aria-busy={asking || undefined}
          onClick={() => {
            setAsking(true);
            void onAllow().finally(() => setAsking(false));
          }}
        >
          {asking ? <LoaderCircle className="k-spin" size={20} aria-hidden /> : <Mic size={20} aria-hidden />}
          {asking ? 'Tap Allow in your browser' : 'Turn on my mic'}
        </button>
        <Button tone="ghost" icon={ListMusic} block className="k-guest__second" onClick={onSkip}>Stay without a mic</Button>
      </div>
    </main>
  );
}

const STEPS = [
  { icon: Lock, text: <>Tap the lock or <Info size={14} aria-label="information symbol" /> next to the address</> },
  { icon: Mic, text: 'Set Microphone to Allow' },
  { icon: RotateCw, text: 'Tap Try again below' },
];

/** The browser said no; only the guest can change that, so say how. */
export function BlockedScreen({ onRetry, onSkip }: { onRetry: () => Promise<void>; onSkip: () => void }) {
  const [tries, setTries] = useState(0);
  const [trying, setTrying] = useState(false);
  return (
    <main className="k-root k-guest">
      <AppBar />
      <div className="k-guest__blocked">
        <span className="k-guest__glyph k-guest__glyph--red" aria-hidden><MicOff size={44} /></span>
        <h1>The microphone is blocked</h1>
        <p>Your browser said no to the mic for this site. Allow it, then come back here.</p>
      </div>
      <ol className="k-guest__steps">
        {STEPS.map(({ icon: Icon, text }, index) => (
          <li key={index}><span className="k-guest__step" aria-hidden>{index + 1}</span><Icon size={16} aria-hidden /><span>{text}</span></li>
        ))}
      </ol>
      {tries > 0 && !trying && <p className="k-guest__error" role="alert">Still blocked. If you just allowed it, reload this page.</p>}
      <div className="k-guest__bottom">
        <button
          type="button"
          className="k-guest__cta"
          disabled={trying}
          onClick={() => {
            setTrying(true);
            void onRetry().finally(() => {
              setTrying(false);
              setTries(tries + 1);
            });
          }}
        >
          <RotateCw className={trying ? 'k-spin' : undefined} size={20} aria-hidden />
          Try again
        </button>
        <Button tone="ghost" icon={ListMusic} block className="k-guest__second" onClick={onSkip}>Stay without a mic</Button>
      </div>
    </main>
  );
}
