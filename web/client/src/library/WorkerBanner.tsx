import { ServerOff } from 'lucide-react';
import type { WorkerNotice } from '../workers';
import './WorkerBanner.css';

/** Says which worker is offline while songs wait for it. */
export function WorkerBanner({ notice }: { notice: WorkerNotice }) {
  return (
    <div className="k-banner" role="status">
      <ServerOff size={18} aria-hidden />
      <div className="k-banner__text">
        <p className="k-banner__title">{notice.title}</p>
        <p className="k-banner__body">{notice.body}</p>
      </div>
      {notice.lastSeen && <span className="k-micro k-banner__meta">{notice.lastSeen}</span>}
    </div>
  );
}
