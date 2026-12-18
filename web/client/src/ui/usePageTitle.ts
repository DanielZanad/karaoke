import { useEffect } from 'react';

/** Where page changes are announced to screen readers; the shell renders it. */
export const ANNOUNCER_ID = 'k-announcer';

/** Names the browser tab after the page. Inside the app a page change is silent otherwise, so it is also announced. */
export function usePageTitle(title: string | null | undefined): void {
  useEffect(() => {
    if (!title) return;
    document.title = `${title} · Karaoke`;
    const announcer = document.getElementById(ANNOUNCER_ID);
    if (announcer) announcer.textContent = title;
  }, [title]);
}
