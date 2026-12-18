import { useEffect, useRef, useState } from 'react';
import { levelText } from './meters';
import './LevelWords.css';

/** A microphone's level in words; changes a few times a second, not on every frame. */
export function LevelWords({ read, sending = true }: { /** RMS, 1 is full scale. */ read: () => number; sending?: boolean }) {
  const [value, setValue] = useState(() => levelText(0));
  const reader = useRef(read);
  reader.current = read;
  useEffect(() => {
    if (!sending) return;
    let peak = 0;
    let reads = 0;
    const timer = window.setInterval(() => {
      peak = Math.max(peak * 0.8, reader.current());
      if (++reads % 4 === 0) setValue(levelText(peak));
    }, 60);
    return () => window.clearInterval(timer);
  }, [sending]);
  return <span className="k-level-words" data-tone={sending ? value.tone : 'idle'}>{sending ? value.text : 'not sending'}</span>;
}
