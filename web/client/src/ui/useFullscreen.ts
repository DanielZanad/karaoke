import { useCallback, useEffect, useState, type RefObject } from 'react';
import { isFullscreenKey } from './logic';

/** Makes everything outside `element` unreachable by Tab and screen readers; returns the undo. */
function isolate(element: HTMLElement): () => void {
  const changed: HTMLElement[] = [];
  for (let node: HTMLElement | null = element; node && node !== document.body; node = node.parentElement) {
    for (const sibling of node.parentElement?.children ?? []) {
      if (sibling === node || !(sibling instanceof HTMLElement) || sibling.inert) continue;
      sibling.inert = true;
      changed.push(sibling);
    }
  }
  return () => changed.forEach((sibling) => { sibling.inert = false; });
}

/**
 * Full screen for one element, toggled by the caller or the F key, and left with Esc.
 * The element should cover the window while `active`: that is all a browser that
 * refuses real full screen (such as Safari on iPhone) shows.
 */
export function useFullscreen(target: RefObject<HTMLElement | null>, enabled: boolean): { active: boolean; toggle: () => void } {
  const [wanted, setWanted] = useState(false);
  const active = wanted && enabled;

  const leave = useCallback(() => {
    setWanted(false);
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  }, []);
  const toggle = useCallback(() => {
    if (active) return leave();
    setWanted(true);
    void target.current?.requestFullscreen?.().catch(() => undefined);
  }, [active, leave, target]);

  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return;
      if (isFullscreenKey(event)) {
        event.preventDefault();
        toggle();
      } else if (event.key === 'Escape' && active) leave();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled, active, toggle, leave]);

  useEffect(() => {
    if (!active) return;
    // The browser's own ways out: Esc, F11, or a system gesture.
    const onChange = () => !document.fullscreenElement && setWanted(false);
    document.addEventListener('fullscreenchange', onChange);
    const restore = target.current ? isolate(target.current) : undefined;
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      restore?.();
    };
  }, [active, target]);

  return { active, toggle };
}
