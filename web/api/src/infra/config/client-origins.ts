/**
 * Which browser origins may call the API (REST CORS and Socket.IO).
 *
 * With `CLIENT_ORIGIN` set, exactly those origins. Without it, any page
 * served from the same local network: localhost, private and link-local IP
 * addresses, and `.local` (mDNS) names. The app then keeps working when the
 * host machine moves to another network and gets a new address.
 */
export type OriginCallback = (error: Error | null, allow?: boolean) => void;
export type OriginPolicy =
  string[] | ((origin: string | undefined, callback: OriginCallback) => void);

function ipv4(host: string): number[] | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const octets = parts.map((part) =>
    /^\d{1,3}$/.test(part) ? Number(part) : NaN,
  );
  return octets.every((octet) => octet >= 0 && octet <= 255) ? octets : null;
}

/** Whether a host name or IP address belongs to the local network. */
export function isLocalNetworkHost(hostname: string): boolean {
  const host = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.local$/.test(host)) return true;
  const v4 = ipv4(host);
  if (v4) {
    const [a, b] = v4;
    return (
      a === 127 ||
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254)
    );
  }
  if (!host.includes(':')) return false;
  // IPv6: loopback, unique local (fc00::/7) and link-local (fe80::/10).
  return (
    host === '::1' ||
    /^f[cd][0-9a-f]{0,2}:/.test(host) ||
    /^fe[89ab][0-9a-f]?:/.test(host)
  );
}

/** Whether a browser `Origin` header comes from the local network. */
export function isLocalNetworkOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      isLocalNetworkHost(url.hostname)
    );
  } catch {
    return false;
  }
}

export function clientOriginPolicy(raw: string | undefined): OriginPolicy {
  const origins = (raw ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  if (origins.length > 0) return origins;
  return (origin, callback) =>
    // No Origin header: same-origin navigation, curl, server-to-server.
    callback(null, origin === undefined || isLocalNetworkOrigin(origin));
}
