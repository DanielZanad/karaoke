import { HmacAccessTokenSigner } from '../../infra/auth/hmac-access-token.signer.js';
import { ScryptPasswordHasher } from '../../infra/auth/scrypt-password-hasher.js';
import {
  ConflictError,
  UnauthenticatedError,
  ValidationError,
} from '../shared/application.errors.js';
import type { UserRecord, UserRepository } from './auth.ports.js';
import { AuthUseCases } from './auth.use-cases.js';

class InMemoryUsers implements UserRepository {
  readonly users: UserRecord[] = [];
  async findById(id: string) {
    return this.users.find((u) => u.id === id) ?? null;
  }
  async findByEmail(email: string) {
    return this.users.find((u) => u.email === email) ?? null;
  }
  async create(input: {
    email: string;
    displayName: string;
    passwordHash: string;
  }) {
    if (await this.findByEmail(input.email)) return null;
    const user = {
      id: `user-${this.users.length + 1}`,
      createdAt: new Date(),
      ...input,
    };
    this.users.push(user);
    return user;
  }
  async hasAnyUser() {
    return this.users.length > 0;
  }
  async createFirst(input: {
    email: string;
    displayName: string;
    passwordHash: string;
  }) {
    return this.users.length > 0 ? null : this.create(input);
  }
}

function makeAuth(
  now = () => new Date('2026-12-17T00:00:00Z'),
  allowRegistration = true,
) {
  const users = new InMemoryUsers();
  const signer = new HmacAccessTokenSigner(Buffer.alloc(32, 7), 3600, now);
  return {
    users,
    auth: new AuthUseCases(users, new ScryptPasswordHasher(2 ** 10), signer, {
      allowRegistration,
    }),
  };
}

describe('AuthUseCases', () => {
  it('registers, logs in and authenticates a host without exposing the hash', async () => {
    const { auth, users } = makeAuth();
    const registered = await auth.register({
      email: ' Host@Example.com ',
      displayName: 'Host',
      password: 'correct horse',
    });
    expect(registered.user).toEqual({
      id: 'user-1',
      email: 'host@example.com',
      displayName: 'Host',
      createdAt: expect.any(Date),
    });
    expect(users.users[0].passwordHash).toMatch(/^scrypt\$/);
    const session = await auth.login({
      email: 'HOST@example.com',
      password: 'correct horse',
    });
    await expect(auth.authenticate(session.accessToken)).resolves.toMatchObject(
      {
        id: 'user-1',
      },
    );
  });

  it('rejects duplicate emails, weak passwords and bad credentials', async () => {
    const { auth } = makeAuth();
    const input = { email: 'a@b.co', displayName: 'A', password: 'password1' };
    await auth.register(input);
    await expect(auth.register(input)).rejects.toBeInstanceOf(ConflictError);
    await expect(
      auth.register({ ...input, email: 'c@d.co', password: 'short' }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      auth.login({ email: 'a@b.co', password: 'wrong-password' }),
    ).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
    await expect(
      auth.login({ email: 'nobody@b.co', password: 'password1' }),
    ).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
  });

  it('rejects tampered, expired and missing tokens', async () => {
    let now = new Date('2026-12-17T00:00:00Z');
    const { auth } = makeAuth(() => now);
    const { accessToken } = await auth.register({
      email: 'a@b.co',
      displayName: 'A',
      password: 'password1',
    });
    await expect(auth.authenticate(undefined)).rejects.toBeInstanceOf(
      UnauthenticatedError,
    );
    await expect(auth.authenticate(`${accessToken}x`)).rejects.toBeInstanceOf(
      UnauthenticatedError,
    );
    now = new Date(now.getTime() + 3601_000);
    await expect(auth.authenticate(accessToken)).rejects.toBeInstanceOf(
      UnauthenticatedError,
    );
  });

  it('refuses signing keys shorter than 32 bytes', () => {
    expect(() => new HmacAccessTokenSigner(Buffer.alloc(16), 3600)).toThrow(
      /32 bytes/,
    );
  });

  it('allows only the first account when registration is not open', async () => {
    const { auth, users } = makeAuth(undefined, false);
    await expect(auth.registration()).resolves.toEqual({
      open: true,
      firstAccount: true,
    });
    await auth.register({
      email: 'owner@b.co',
      displayName: 'Owner',
      password: 'password1',
    });
    await expect(auth.registration()).resolves.toEqual({
      open: false,
      firstAccount: false,
    });
    await expect(
      auth.register({
        email: 'guest@b.co',
        displayName: 'Guest',
        password: 'password1',
      }),
    ).rejects.toMatchObject({ code: 'REGISTRATION_CLOSED' });
    expect(users.users).toHaveLength(1);
    await expect(
      auth.login({ email: 'owner@b.co', password: 'password1' }),
    ).resolves.toMatchObject({ user: { email: 'owner@b.co' } });
  });
});
