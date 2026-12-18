import { useEffect, useRef, type RefObject } from 'react';

/**
 * Closes a menu or popover on Escape and on a click outside `root` (which holds
 * both the panel and the button that opens it). Escape gives the focus back
 * to that button, found by its `aria-expanded`.
 */
export function useDismiss(root: RefObject<HTMLElement | null>, open: boolean, close: () => void): void {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) latest.current();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return;
      // Found now and not on opening: the panel may already have taken the focus.
      const opener = root.current?.querySelector<HTMLElement>('[aria-expanded="true"]');
      latest.current();
      opener?.focus();
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [root, open]);
}
