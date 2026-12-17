import { createHmac, timingSafeEqual } from 'node:crypto';
import type {
  AccessTokenClaims,
  AccessTokenSigner,
} from '../../app/auth/auth.ports.js';

/**
 * Compact signed bearer token: `v1.<payload b64url>.<HMAC-SHA256 b64url>`.
 * The payload only carries the user ID and expiry; the user is reloaded on
 * every request so deleted accounts stop working immediately.
 */
export class HmacAccessTokenSigner implements AccessTokenSigner {
  constructor(
    private readonly key: Buffer,
    private readonly ttlSeconds: number,
    private readonly now: () => Date = () => new Date(),
  ) {
    if (key.length < 32)
      throw new Error('AUTH_TOKEN_SECRET must be at least 32 bytes');
    if (!Number.isInteger(ttlSeconds) || ttlSeconds < 60)
      throw new Error('Access token TTL must be at least 60 seconds');
  }

  sign(userId: string): { token: string; expiresAt: Date } {
    const expiresAt = new Date(this.now().getTime() + this.ttlSeconds * 1000);
    const payload = Buffer.from(
      JSON.stringify({
        sub: userId,
        exp: Math.floor(expiresAt.getTime() / 1000),
      }),
    ).toString('base64url');
    return { token: `v1.${payload}.${this.mac(payload)}`, expiresAt };
  }

  verify(token: string): AccessTokenClaims | null {
    const [version, payload, signature] = token.split('.');
    if (version !== 'v1' || !payload || !signature) return null;
    const expected = Buffer.from(this.mac(payload), 'base64url');
    const actual = Buffer.from(signature, 'base64url');
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual))
      return null;
    try {
      const claims = JSON.parse(
        Buffer.from(payload, 'base64url').toString('utf8'),
      ) as { sub?: unknown; exp?: unknown };
      if (typeof claims.sub !== 'string' || typeof claims.exp !== 'number')
        return null;
      const expiresAt = new Date(claims.exp * 1000);
      if (expiresAt.getTime() <= this.now().getTime()) return null;
      return { userId: claims.sub, expiresAt };
    } catch {
      return null;
    }
  }

  private mac(payload: string): string {
    return createHmac('sha256', this.key).update(payload).digest('base64url');
  }
}
