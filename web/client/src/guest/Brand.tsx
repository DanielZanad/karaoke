import { MicVocal } from 'lucide-react';
import type { ReactNode } from 'react';

/** The top of every guest screen: the name, and a status on the right. */
export function AppBar({ children }: { children?: ReactNode }) {
  return (
    <header className="k-guest__bar">
      <span className="k-guest__brand">
        <span className="k-guest__mark" aria-hidden><MicVocal size={15} /></span>
        karaoke
      </span>
      {children}
    </header>
  );
}
