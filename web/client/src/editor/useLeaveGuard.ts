import { useEffect, useRef } from 'react';
import { useBlocker } from 'react-router';

/**
 * While `active`, every way to another page (links, buttons, the browser's Back)
 * waits for `ask`, which calls `leave` or `stay`. Closing the tab asks in the
 * browser's own words.
 */
export function useLeaveGuard(active: boolean, ask: (leave: () => void, stay: () => void) => void): void {
  const latest = useRef(ask);
  latest.current = ask;
  const blocker = useBlocker(({ currentLocation, nextLocation }) => active && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (blocker.state === 'blocked') latest.current(() => blocker.proceed(), () => blocker.reset());
  }, [blocker]);
  useEffect(() => {
    if (!active) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [active]);
}
