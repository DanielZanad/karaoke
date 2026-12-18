import { ArrowRight, CircleAlert, CircleCheck, LoaderCircle, PartyPopper, RefreshCw, ScanQrCode, UserRound } from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ApiClient, type PartyPreview } from '../api';
import { Button, CodeField, TextField } from '../ui';
import { PARTY_CODE_LENGTH } from '../ui/logic';
import { AppBar } from './Brand';
import { joinProblem, NO_PARTY, previewFacts, type JoinProblem } from './guest';
import { lastName, loadGuest, rememberName, type GuestSession } from './session';

// The scanner brings its own QR reader for browsers without one: load it only when asked for.
const ScanScreen = lazy(() => import('./ScanScreen'));

/** Join with the code on the TV: the code, the party it opens, and a name. */
export function JoinScreen({
  code: initialCode,
  notice,
  onJoined,
}: {
  /** From the join link; empty when the guest types it. */
  code: string;
  notice: string | null;
  onJoined: (code: string, session: GuestSession) => void;
}) {
  const api = useMemo(() => new ApiClient(null), []);
  const [code, setCode] = useState(initialCode);
  const [found, setFound] = useState<{ code: string; preview: PartyPreview } | null>(null);
  const [problem, setProblem] = useState<JoinProblem | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [name, setName] = useState(lastName);
  const [nameError, setNameError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const [scanning, setScanning] = useState(false);
  const nameField = useRef<HTMLInputElement>(null);
  const joined = useRef(onJoined);
  joined.current = onJoined;

  const complete = code.length === PARTY_CODE_LENGTH;
  const preview = found?.code === code ? found.preview : null;
  useEffect(() => {
    if (!complete) return;
    // Already in this party: no need to ask for a name again.
    const saved = code === initialCode ? null : loadGuest(code);
    if (saved) return joined.current(code, saved);
    let cancelled = false;
    api.previewParty(code).then(
      (next) => {
        if (cancelled) return;
        if (next.party.status === 'CLOSED') return setProblem(NO_PARTY);
        setFound({ code, preview: next });
        // Typed codes go on to the name; a link shouldn't open the keyboard by itself.
        if (code !== initialCode) nameField.current?.focus();
      },
      (error: unknown) => !cancelled && setProblem(joinProblem(error)),
    );
    return () => {
      cancelled = true;
    };
  }, [api, code, complete, initialCode, attempt]);

  function changeCode(next: string) {
    setCode(next);
    setProblem(null);
  }

  async function join(event: FormEvent) {
    event.preventDefault();
    if (!preview || joining) return;
    const displayName = name.trim();
    if (!displayName) {
      setNameError('Type your name first');
      nameField.current?.focus();
      return;
    }
    setJoining(true);
    setProblem(null);
    try {
      const result = await api.joinParty(code, displayName);
      rememberName(displayName);
      onJoined(code, { partyId: result.party.id, participantId: result.participant.id, token: result.participantToken });
    } catch (error) {
      setProblem(joinProblem(error));
      setJoining(false);
    }
  }

  return (
    <main className="k-root k-guest">
      <AppBar />
      <form className="k-guest__form" onSubmit={(event) => void join(event)} noValidate>
        <div className="k-guest__intro k-guest__intro--join">
          <p className="k-micro">Join a party</p>
          <h1>Sing from your phone</h1>
          <p>Type the code shown on the TV, or scan its QR code with your camera.</p>
        </div>
        {notice && <p className="k-guest__notice" role="status">{notice}</p>}
        <div className="k-guest__code">
          <span className="k-field__label" aria-hidden>Party code</span>
          <CodeField label="Party code" value={code} onValueChange={changeCode} error={problem?.code} autoFocus={!initialCode} />
        </div>
        {problem ? (
          <div className="k-guest__problem" role="alert">
            <CircleAlert size={18} aria-hidden />
            <div>
              <p className="k-guest__problem-title">{problem.title}</p>
              <p>{problem.body}</p>
            </div>
            {!problem.code && !preview && (
              <Button icon={RefreshCw} onClick={() => { setProblem(null); setAttempt(attempt + 1); }}>Retry</Button>
            )}
          </div>
        ) : preview ? (
          <div className="k-guest__found" role="status">
            <span className="k-guest__found-icon" aria-hidden><PartyPopper size={20} /></span>
            <div>
              <p className="k-guest__found-name">{preview.party.name}</p>
              <p>{previewFacts(preview)}</p>
            </div>
            <CircleCheck size={20} aria-hidden />
          </div>
        ) : (
          complete && <p className="k-guest__looking" role="status"><LoaderCircle className="k-spin" size={16} aria-hidden />Looking for the party…</p>
        )}
        {!problem?.code && (
          <TextField
            ref={nameField}
            label="Your name"
            icon={UserRound}
            value={name}
            onChange={(event) => { setName(event.target.value); setNameError(null); }}
            maxLength={40}
            autoComplete="nickname"
            enterKeyHint="go"
            hint="Shown on the stage when it is your turn."
            error={nameError ?? undefined}
          />
        )}
        <div className="k-guest__bottom">
          <button type="submit" className="k-guest__cta" disabled={!preview || joining} aria-busy={joining || undefined}>
            {joining ? <LoaderCircle className="k-spin" size={20} aria-hidden /> : <ArrowRight size={20} aria-hidden />}
            {joining ? 'Joining…' : 'Join party'}
          </button>
          <Button tone="ghost" icon={ScanQrCode} block className="k-guest__second" onClick={() => setScanning(true)}>Scan QR code instead</Button>
        </div>
      </form>
      {scanning && (
        <Suspense fallback={null}>
          <ScanScreen onCode={(next) => { setScanning(false); changeCode(next); }} onClose={() => setScanning(false)} />
        </Suspense>
      )}
    </main>
  );
}
