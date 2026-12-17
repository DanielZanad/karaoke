import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { PasswordHasher } from '../../app/auth/auth.ports.js';

const KEY_LENGTH = 64;

function derive(password: string, salt: Buffer, cost: number): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(
      password,
      salt,
      KEY_LENGTH,
      { N: cost, r: 8, p: 1, maxmem: 256 * cost * 8 },
      (error, key) => (error ? reject(error) : resolve(key)),
    ),
  );
}

/** Hashes are stored as `scrypt$<N>$<salt b64url>$<key b64url>`. */
export class ScryptPasswordHasher implements PasswordHasher {
  private readonly dummy: Promise<string>;

  constructor(private readonly cost = 2 ** 15) {
    this.dummy = this.hash(randomBytes(16).toString('hex'));
  }

  async hash(password: string): Promise<string> {
    const salt = randomBytes(16);
    const key = await derive(password, salt, this.cost);
    return `scrypt$${this.cost}$${salt.toString('base64url')}$${key.toString('base64url')}`;
  }

  async verify(password: string, hash: string | null): Promise<boolean> {
    const stored = hash ?? (await this.dummy);
    const [scheme, rawCost, rawSalt, rawKey] = stored.split('$');
    const cost = Number(rawCost);
    if (
      scheme !== 'scrypt' ||
      !Number.isInteger(cost) ||
      cost < 2 ||
      cost > 2 ** 20 ||
      !rawSalt ||
      !rawKey
    )
      return false;
    const expected = Buffer.from(rawKey, 'base64url');
    const actual = await derive(
      password,
      Buffer.from(rawSalt, 'base64url'),
      cost,
    );
    return (
      hash !== null &&
      expected.length === actual.length &&
      timingSafeEqual(expected, actual)
    );
  }
}
