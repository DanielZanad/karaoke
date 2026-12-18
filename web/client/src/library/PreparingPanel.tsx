import { Check, LoaderCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import type { ApiClient, Song } from '../api';
import { Artwork, StatusBadge } from '../ui';
import type { WorkersHealth } from '../workers';
import { prepSteps, songBadge, sourceLabel, type LyricsLookup } from './library';

/**
 * Looks the song's lyrics up while its audio is being prepared. The server
 * keeps what it finds, so they are there when the song is ready.
 */
function useLyricsLookup(api: ApiClient, songId: string): LyricsLookup {
  const [lookup, setLookup] = useState<LyricsLookup>('searching');
  useEffect(() => {
    let cancelled = false;
    api.lyrics(songId).then(
      (lyrics) => !cancelled && setLookup(lyrics.status),
      () => !cancelled && setLookup('error'),
    );
    return () => {
      cancelled = true;
    };
  }, [api, songId]);
  return lookup;
}

/** The song being prepared now: download, vocals, lyrics. */
export function PreparingPanel({ api, song, total, workers }: { api: ApiClient; song: Song; total: number; workers: WorkersHealth | null }) {
  const lyrics = useLyricsLookup(api, song.id);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const steps = prepSteps(song, lyrics, now);
  const working = steps.some((step) => step.key !== 'lyrics' && step.state === 'active');
  return (
    <section className="k-panel k-prep" aria-labelledby="k-prep-title">
      <div className="k-prep__head">
        <h2 id="k-prep-title" className="k-micro">Preparing · 1 of {total}</h2>
        <StatusBadge {...songBadge(song.playback, workers)} />
      </div>
      <div className="k-prep__song">
        <Artwork src={song.thumbnailUrl} seed={song.id} size={48} radius={6} />
        <div className="k-prep__text">
          <Link to={`/songs/${song.id}`} className="k-prep__title">{song.title}</Link>
          <p className="k-prep__meta">{[song.artist, `from ${song.source === 'youtube' ? sourceLabel(song.source) : 'a file'}`].filter(Boolean).join(' · ')}</p>
        </div>
      </div>
      <ol className="k-prep__steps">
        {steps.map((step) => (
          <li key={step.key} data-state={step.state}>
            <span className="k-prep__dot" aria-hidden>
              {step.state === 'done' && <Check size={12} />}
              {step.state === 'active' && <LoaderCircle size={12} className="k-spin" />}
            </span>
            <span className="k-prep__label">{step.label}</span>
            <span className="k-prep__value">{step.value}</span>
          </li>
        ))}
      </ol>
      {/* No percentage exists for the long step, so the bar only shows that work is going on. */}
      <div className="k-prep__bar" data-working={working || undefined} aria-hidden>
        {Array.from({ length: 25 }, (_, index) => (
          <span key={index} style={{ animationDelay: `${index * 60}ms` }} />
        ))}
      </div>
      <p className="k-micro k-prep__foot">You can leave this page</p>
    </section>
  );
}
