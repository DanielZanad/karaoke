/** Where the sidebar's entries lead, and which one is the current page. */

export type NavKey = 'library' | 'search' | 'now' | 'parties' | 'queue';

export interface NavTargets {
  library: string;
  search: string;
  now: string;
  parties: string;
  queue: string;
}

/**
 * Now Playing and Queue belong to a party: the one this tab hosts, or else
 * the host's open party. Without one they lead to the party list.
 */
export function navTargets(partyId: string | null): NavTargets {
  return {
    library: '/',
    search: '/search',
    now: partyId ? `/party/${partyId}` : '/parties',
    parties: '/parties',
    queue: partyId ? `/party/${partyId}#queue` : '/parties',
  };
}

/** The entry to highlight for a location; songs belong to the library. */
export function selectedNav(pathname: string, hash: string): NavKey | null {
  if (pathname === '/' || pathname.startsWith('/songs/')) return 'library';
  if (pathname === '/search') return 'search';
  if (pathname === '/parties') return 'parties';
  if (pathname.startsWith('/party/')) return hash === '#queue' ? 'queue' : 'now';
  return null;
}

/**
 * Links from before the redesign: `/?song=<id>` and `/?song=<id>&edit=lyrics`.
 * Returns the new address, or null when the URL is not an old link.
 */
export function legacyRedirect(pathname: string, search: string): string | null {
  if (pathname !== '/') return null;
  const params = new URLSearchParams(search);
  const song = params.get('song');
  if (!song) return null;
  const id = encodeURIComponent(song);
  return params.get('edit') === 'lyrics' ? `/songs/${id}/lyrics` : `/songs/${id}`;
}
