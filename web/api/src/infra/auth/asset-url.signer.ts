import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Short-lived signed asset URLs. Media elements (`<audio src>`) cannot send an
 * Authorization header, so an authenticated client first asks for a signed
 * URL and then streams it, including HTTP Range requests while seeking.
 */
export class AssetUrlSigner {
  constructor(
    private readonly key: Buffer,
    private readonly ttlSeconds: number,
    private readonly now: () => Date = () => new Date(),
  ) {}

  sign(songId: string, role: string): { expires: number; signature: string } {
    const expires = Math.floor(this.now().getTime() / 1000) + this.ttlSeconds;
    return { expires, signature: this.mac(songId, role, expires) };
  }

  verify(
    songId: string,
    role: string,
    expires: unknown,
    signature: unknown,
  ): boolean {
    const exp = Number(expires);
    if (!Number.isSafeInteger(exp) || typeof signature !== 'string')
      return false;
    if (exp <= Math.floor(this.now().getTime() / 1000)) return false;
    const expected = Buffer.from(this.mac(songId, role, exp), 'base64url');
    const actual = Buffer.from(signature, 'base64url');
    return (
      expected.length === actual.length && timingSafeEqual(expected, actual)
    );
  }

  private mac(songId: string, role: string, expires: number): string {
    return createHmac('sha256', this.key)
      .update(`asset:v1:${songId}:${role.toLowerCase()}:${expires}`)
      .digest('base64url');
  }
}
