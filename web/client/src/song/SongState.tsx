import { CircleCheck, CircleDashed, CircleX, Cookie, Cpu, ListPlus, Loader, RotateCcw, Trash2, TriangleAlert, type LucideIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Lyrics, Song } from '../api';
import { Button } from '../ui';
import { lastSeen, type WorkerHealth, type WorkersHealth } from '../workers';
import { cueTime, previewLines, songSteps, type SongFailure, type SongStep, type StepState } from './song';

const GLYPHS: Record<StepState, LucideIcon> = { done: CircleCheck, active: Loader, waiting: CircleDashed, failed: CircleX };
const SPOKEN: Record<StepState, string> = { done: 'Done', active: 'In progress', waiting: 'Not yet', failed: 'Failed' };
const HINTS: Record<SongFailure['hints'][number]['icon'], LucideIcon> = { retry: RotateCcw, memory: Cpu, cookies: Cookie, delete: Trash2 };

function Steps({ steps }: { steps: SongStep[] }) {
  return (
    <ol className="k-steps">
      {steps.map(({ key, state, title, detail, value }) => {
        const Glyph = GLYPHS[state];
        return (
          <li key={key} data-state={state}>
            <span className="k-steps__glyph">
              <Glyph size={16} className={state === 'active' ? 'k-spin' : undefined} aria-hidden />
              <span className="k-visually-hidden">{SPOKEN[state]}:</span>
            </span>
            <div className="k-steps__text">
              <p className="k-steps__title">{title}</p>
              <p className="k-steps__detail">{detail}</p>
              {/* The worker reports no percentage, so the bar only shows that it is busy. */}
              {state === 'active' && key !== 'lyrics' && <span className="k-steps__bar" aria-hidden />}
            </div>
            {value && <span className="k-steps__value">{value}</span>}
          </li>
        );
      })}
    </ol>
  );
}

interface StateProps {
  song: Song;
  lyrics: Lyrics | null;
  lyricsFailed: boolean;
}

/** While the song is downloaded and its vocals are removed. */
export function PreparingState({ song, lyrics, lyricsFailed }: StateProps) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const preview = lyrics?.status === 'SYNCED' ? previewLines(lyrics.lines) : [];
  return (
    <div className="k-song-state">
      <section className="k-song-steps" aria-labelledby="k-preparing-title">
        <div className="k-song-steps__head">
          <h2 id="k-preparing-title">Getting it ready to sing</h2>
          <p>You can leave this page: the server keeps working and the song appears in the library when it’s ready.</p>
        </div>
        <Steps steps={songSteps(song, lyrics, lyricsFailed, now)} />
      </section>
      <aside className="k-song-side">
        {preview.length > 0 && (
          <section className="k-side-card" aria-label="Lyrics preview">
            <h2 className="k-micro">Lyrics preview · {lyrics?.provider}</h2>
            <ul>
              {preview.map((line) => (
                <li key={line.position} className="k-side-card__line">
                  <span>{cueTime(line.timestampMs)}</span>
                  <span>{line.text}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        <section className="k-side-card k-side-card--tip">
          <h2><ListPlus size={16} aria-hidden /> Singing it at a party?</h2>
          <p>You can queue it now. Until it’s ready, the party plays the next ready song first.</p>
        </section>
      </aside>
    </div>
  );
}

function WorkerCard({ title, worker }: { title: string; worker: WorkerHealth | undefined }) {
  const rows: Array<[string, string | number, boolean?]> = worker
    ? [
        ['Status', worker.online ? 'online' : (lastSeen(worker.lastSeenMs) ?? 'never started'), worker.online],
        ['Jobs in progress', worker.inProgress],
        ['Jobs waiting', worker.waiting ?? '–'],
      ]
    : [['Status', 'checking…']];
  return (
    <section className="k-side-card" aria-label={title}>
      <h2 className="k-micro">{title}</h2>
      <dl>
        {rows.map(([name, value, good]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd data-good={good}>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** When the download or the vocal removal failed: why, and what to do. */
export function FailedState({
  song,
  lyrics,
  lyricsFailed,
  failure,
  workers,
  retrying,
  onRetry,
}: StateProps & { failure: SongFailure; workers: WorkersHealth | null; retrying: boolean; onRetry: () => void }) {
  return (
    <div className="k-song-state">
      <section className="k-song-steps" aria-label="What happened">
        <div className="k-failure" role="alert">
          <TriangleAlert size={20} aria-hidden />
          <div>
            <h2>{failure.title}</h2>
            <p>{failure.body}</p>
          </div>
          {failure.retry && <Button tone="primary" icon={RotateCcw} loading={retrying} onClick={onRetry}>Try again</Button>}
        </div>
        <Steps steps={songSteps(song, lyrics, lyricsFailed, 0)} />
        <div className="k-song-hints">
          <h3 className="k-micro">What you can do</h3>
          <ul>
            {failure.hints.map(({ icon, text }) => {
              const Icon = HINTS[icon];
              return <li key={icon}><Icon size={14} aria-hidden /> {text}</li>;
            })}
          </ul>
        </div>
      </section>
      {failure.kind !== 'audio' && (
        <aside className="k-song-side">
          <WorkerCard title={failure.kind === 'download' ? 'YouTube downloader' : 'Audio worker'} worker={failure.kind === 'download' ? workers?.youtube : workers?.audio} />
        </aside>
      )}
    </div>
  );
}
