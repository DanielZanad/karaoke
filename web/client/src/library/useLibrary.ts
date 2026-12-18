import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useOutletContext } from 'react-router';
import { ApiError, type ApiClient, type Song } from '../api';
import { songGroup } from './library';

export interface Library {
  /** Every song on the server, newest first; null until loaded. */
  songs: Song[] | null;
  error: string | null;
  refresh: () => Promise<void>;
  /** For a 401 from a page's own requests. */
  onUnauthorized: () => void;
}

/**
 * The song library, loaded once by the shell: for the sidebar's count and,
 * through the router's outlet, for the pages. Refreshed on every page change
 * and every few seconds while a song is still being prepared.
 */
export function useLibrary(api: ApiClient, onUnauthorized: () => void): Library {
  const [songs, setSongs] = useState<Song[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { pathname } = useLocation();
  const requests = useRef({ started: 0, shown: 0 });

  const refresh = useCallback(async () => {
    const request = ++requests.current.started;
    // Answers can arrive out of order: an older one never replaces a newer one.
    const isNews = () => request > requests.current.shown;
    try {
      const body = await api.songs();
      if (!isNews()) return;
      requests.current.shown = request;
      setSongs(body.songs);
      setError(null);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) onUnauthorized();
      else if (isNews()) setError(caught instanceof Error ? caught.message : 'Something went wrong');
    }
  }, [api, onUnauthorized]);

  useEffect(() => {
    void refresh();
  }, [refresh, pathname]);

  const preparing = songs?.some((song) => songGroup(song.playback) === 'preparing') ?? false;
  useEffect(() => {
    if (!preparing) return;
    const timer = window.setInterval(() => void refresh(), 5_000);
    return () => window.clearInterval(timer);
  }, [refresh, preparing]);

  return useMemo(() => ({ songs, error, refresh, onUnauthorized }), [songs, error, refresh, onUnauthorized]);
}

/** The library the shell loaded, for the page shown inside it. */
export function useShellLibrary(): Library {
  return useOutletContext<Library>();
}
