import { useEffect, useState } from 'react';

/** This machine's LAN addresses, published by the client server at `/lan.json`. */
export interface LanInfo {
  /** Private IPv4 addresses, the one with the default route first. */
  ips: string[];
  /** Port of the HTTPS client server, if any. */
  httpsPort: number | null;
}

export interface JoinLink {
  url: string;
  /** Why phones may not be able to use the link, if they may not. */
  warning: string | null;
}

/** Whether only this machine can reach the host name. */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127\./.test(host);
}

/**
 * The guest join link for this party, built from the address the host opened
 * the app with, so it works on whatever network the machine is on.
 *
 * - Opened via localhost: the machine's LAN IP instead, which phones can reach.
 * - Opened over HTTP: the HTTPS port, since phones only allow microphones on
 *   secure origins.
 */
export function buildJoinLink(
  roomCode: string,
  location: Pick<Location, 'protocol' | 'hostname' | 'port'>,
  lan: LanInfo | null,
): JoinLink {
  let hostname = location.hostname;
  let warning: string | null = null;
  if (isLoopbackHost(hostname)) {
    const lanIp = lan?.ips[0];
    if (lanIp) hostname = lanIp;
    else
      warning =
        'Phones cannot open a localhost address. Open this page using your computer’s network address, or set PUBLIC_CLIENT_URL.';
  }
  if (hostname.includes(':') && !hostname.startsWith('[')) hostname = `[${hostname}]`;

  let protocol = location.protocol;
  let port = location.port;
  if (protocol !== 'https:') {
    if (lan?.httpsPort) {
      protocol = 'https:';
      port = String(lan.httpsPort);
    } else {
      warning ??= 'This link uses HTTP, so guests will not be able to use their phone as a microphone.';
    }
  }
  const defaultPort = protocol === 'https:' ? '443' : '80';
  const origin = `${protocol}//${hostname}${port && port !== defaultPort ? `:${port}` : ''}`;
  return { url: `${origin}/join/${encodeURIComponent(roomCode)}`, warning };
}

function parseLanInfo(value: unknown): LanInfo | null {
  if (typeof value !== 'object' || value === null) return null;
  const { ips, httpsPort } = value as { ips?: unknown; httpsPort?: unknown };
  return {
    ips: Array.isArray(ips)
      ? ips.filter((ip): ip is string => typeof ip === 'string' && /^\d{1,3}(\.\d{1,3}){3}$/.test(ip))
      : [],
    httpsPort:
      typeof httpsPort === 'number' && Number.isInteger(httpsPort) && httpsPort > 0 && httpsPort < 65536
        ? httpsPort
        : null,
  };
}

/** Fetches `/lan.json` (null when the server does not publish it). */
export async function fetchLanInfo(): Promise<LanInfo | null> {
  try {
    const response = await fetch('/lan.json', { cache: 'no-store' });
    return response.ok ? parseLanInfo(await response.json()) : null;
  } catch {
    return null;
  }
}

/**
 * The join link to show the host: the API's when PUBLIC_CLIENT_URL is set,
 * otherwise one built from this page's address (null while loading).
 */
export function useJoinLink(roomCode: string, configuredUrl: string | null | undefined): JoinLink | null {
  const [lan, setLan] = useState<LanInfo | null | undefined>(undefined);
  useEffect(() => {
    if (configuredUrl) return;
    let cancelled = false;
    void fetchLanInfo().then((info) => !cancelled && setLan(info));
    return () => {
      cancelled = true;
    };
  }, [configuredUrl]);
  if (configuredUrl) return { url: configuredUrl, warning: null };
  if (lan === undefined) return null;
  return buildJoinLink(roomCode, window.location, lan);
}
