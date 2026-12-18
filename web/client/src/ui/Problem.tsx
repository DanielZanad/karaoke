import { CircleAlert, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from './Button';
import { cx } from './cx';
import './Problem.css';

type Retry = () => void | Promise<unknown>;

function RetryButton({ onRetry, tone }: { onRetry: Retry; tone?: 'primary' }) {
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const retry = async () => {
    setBusy(true);
    try {
      await onRetry();
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  return <Button tone={tone} icon={RefreshCw} loading={busy} onClick={() => void retry()}>Try again</Button>;
}

/** Part of a page failed: what happened, and a way to try again when that can help. */
export function ErrorBanner({ children, onRetry, className }: { children: ReactNode; onRetry?: Retry; className?: string }) {
  return (
    <div className={cx('k-error', className)} role="alert">
      <CircleAlert size={18} aria-hidden />
      <div className="k-error__text">{children}</div>
      {onRetry && <RetryButton onRetry={onRetry} />}
    </div>
  );
}

/** The whole page failed. `children` are the ways out. */
export function PageProblem({ title, text, onRetry, children }: { title: string; text: string; onRetry?: Retry; children?: ReactNode }) {
  return (
    <div className="k-problem">
      <span className="k-problem__glyph" aria-hidden><CircleAlert size={30} /></span>
      <div role="alert">
        <h1>{title}</h1>
      </div>
      <p className="k-problem__text">{text}</p>
      <div className="k-problem__actions">
        {onRetry && <RetryButton onRetry={onRetry} tone="primary" />}
        {children}
      </div>
    </div>
  );
}
