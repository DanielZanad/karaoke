import { ArrowRight, AudioWaveform, CircleAlert, Info, LockKeyhole, LogIn, Mail, MicVocal, Play, ShieldCheck, Smartphone, UserRound, Wifi } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, type ApiClient, type Session } from '../api';
import { Button, StatusBadge, TextField } from '../ui';
import { usePageTitle } from '../ui/usePageTitle';
import { signInError } from './sign-in';
import './SignInPage.css';

type Mode = 'login' | 'register';

/** Sign in, or create the server's first (host) account on a fresh install. */
export function SignInPage({ api, onSession }: { api: ApiClient; onSession: (session: Session) => void }) {
  const [mode, setMode] = useState<Mode>('login');
  usePageTitle(mode === 'login' ? 'Sign in' : 'Create account');
  const [error, setError] = useState<{ field: 'password' | null; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // Unknown until the API answers; sign-in works either way.
  const [registration, setRegistration] = useState<{ open: boolean; firstAccount: boolean } | null>(null);

  useEffect(() => {
    let active = true;
    api.registration().then(
      (state) => {
        if (!active) return;
        setRegistration(state);
        // A fresh install has no account yet: start with creating it.
        if (state.firstAccount) setMode('register');
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [api]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const email = String(form.get('email'));
      const password = String(form.get('password'));
      onSession(
        mode === 'login'
          ? await api.login(email, password)
          : await api.register(email, String(form.get('displayName')), password),
      );
    } catch (caught) {
      setError(signInError(mode, caught instanceof ApiError ? caught.status : null, caught instanceof Error ? caught.message : null));
      setBusy(false);
    }
  }

  const firstStart = mode === 'register' && registration?.firstAccount;
  const switchMode = (next: Mode) => {
    setMode(next);
    setError(null);
  };

  return (
    <div className="k-root k-signin">
      <section className="k-signin__hero" aria-label="About Karaoke">
        <div className="k-signin__logo">
          <span className="k-signin__mark">
            <MicVocal size={20} aria-hidden />
          </span>
          karaoke
        </div>
        <div className="k-signin__pitch">
          <p className="k-micro k-signin__kicker">Self-hosted karaoke · runs on this PC</p>
          <h1 className="k-display">Search a song, sing it with everyone’s phones.</h1>
          <p className="k-signin__lead">
            Pick a YouTube song: the server removes the vocals and finds synced lyrics. Guests scan a code and their
            phones become microphones, mixed live on this PC.
          </p>
          <div className="k-signin__demo" aria-hidden>
            <div className="k-signin__demo-top">
              <StatusBadge status="live" label="Mic live" />
              <span className="k-micro">Bia Ramos · Satellite Hearts</span>
            </div>
            <p className="k-signin__line">Static on the radio tonight</p>
            <p className="k-signin__line k-signin__line--now">
              <Play size={18} aria-hidden />
              <span>Calling out across the static</span>
            </p>
            <p className="k-signin__line">Every signal finds a way back home</p>
          </div>
          <ul className="k-signin__features">
            <li><AudioWaveform size={16} aria-hidden /> Vocals removed on GPU or CPU</li>
            <li><Smartphone size={16} aria-hidden /> Phones as mics</li>
            <li><Wifi size={16} aria-hidden /> Works on your LAN</li>
          </ul>
        </div>
      </section>

      <main className="k-signin__side">
        <form className="k-signin__card" onSubmit={submit} noValidate={false}>
          <div className="k-signin__head">
            <p className="k-micro k-signin__kicker">{firstStart ? 'First start · no host yet' : mode === 'login' ? 'Host sign in' : 'New host account'}</p>
            <h2 className="k-title">{firstStart ? 'Create the host account' : mode === 'login' ? 'Welcome back' : 'Create an account'}</h2>
            <p className="k-signin__sub">
              {firstStart
                ? 'This account owns the server. Once it exists, nobody else can sign up unless the server allows it.'
                : 'Sign in to manage songs and start parties. Guests don’t need an account: they join with the party code.'}
            </p>
          </div>

          {mode === 'register' && (
            <TextField
              key="name"
              label="Your name"
              name="displayName"
              icon={UserRound}
              required
              maxLength={40}
              autoComplete="name"
              hint="Shown to guests as the host."
              autoFocus
            />
          )}
          <TextField
            label="Email"
            name="email"
            type="email"
            icon={Mail}
            required
            autoComplete="email"
            autoFocus={mode === 'login'}
          />
          <TextField
            key={mode}
            label="Password"
            name="password"
            type="password"
            icon={LockKeyhole}
            required
            minLength={8}
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            hint={mode === 'register' ? 'At least 8 characters.' : undefined}
            error={error?.field === 'password' ? error.message : undefined}
          />
          {error && !error.field && (
            <p className="k-signin__error" role="alert">
              <CircleAlert size={16} aria-hidden /> {error.message}
            </p>
          )}
          <Button type="submit" tone="primary" block icon={mode === 'login' ? LogIn : ArrowRight} loading={busy}>
            {mode === 'login' ? 'Sign in' : 'Create account'}
          </Button>

          <p className="k-signin__note">
            {mode === 'login' ? <ShieldCheck size={14} aria-hidden /> : <Info size={14} aria-hidden />}
            <span>
              {mode === 'register'
                ? 'Forgot it later? Reset it on the server: see docs/self-hosting.md.'
                : registration?.open
                  ? 'After 10 tries in a minute, wait a minute before trying again.'
                  : 'Sign-up is closed: this server already has its host. After 10 tries in a minute, wait a minute before trying again.'}
            </span>
          </p>
          {mode === 'login' && registration?.open && (
            <button type="button" className="k-signin__switch" onClick={() => switchMode('register')}>
              Need an account? Create one
            </button>
          )}
          {mode === 'register' && !registration?.firstAccount && (
            <button type="button" className="k-signin__switch" onClick={() => switchMode('login')}>
              Have an account? Sign in
            </button>
          )}
        </form>
      </main>
    </div>
  );
}
