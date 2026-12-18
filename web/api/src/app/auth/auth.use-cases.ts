import type {
  AccessTokenSigner,
  AuthOptions,
  PasswordHasher,
  UserRecord,
  UserRepository,
} from './auth.ports.js';
import {
  ConflictError,
  ForbiddenError,
  UnauthenticatedError,
  ValidationError,
} from '../shared/application.errors.js';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 256;

export interface PublicUser {
  id: string;
  email: string;
  displayName: string;
  createdAt: Date;
}

export interface AuthSession {
  user: PublicUser;
  accessToken: string;
  expiresAt: Date;
}

export function toPublicUser(user: UserRecord): PublicUser {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    createdAt: user.createdAt,
  };
}

export function normalizeDisplayName(value: unknown): string {
  if (typeof value !== 'string')
    throw new ValidationError('displayName is required');
  const displayName = value.trim().replace(/\s+/g, ' ');
  if (displayName.length < 1 || displayName.length > 40)
    throw new ValidationError('displayName must be 1-40 characters');
  return displayName;
}

function registrationClosed(): ForbiddenError {
  return new ForbiddenError(
    'Registration is closed: sign in with the existing host account, or set ALLOW_REGISTRATION=true',
    'REGISTRATION_CLOSED',
  );
}

export class AuthUseCases {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly tokens: AccessTokenSigner,
    private readonly options: AuthOptions = { allowRegistration: true },
  ) {}

  /**
   * Whether `register` can currently succeed for a new email, and whether
   * this would be the instance's first account (initial setup).
   */
  async registration(): Promise<{ open: boolean; firstAccount: boolean }> {
    const firstAccount = !(await this.users.hasAnyUser());
    return {
      open: this.options.allowRegistration || firstAccount,
      firstAccount,
    };
  }

  async register(input: {
    email: unknown;
    displayName: unknown;
    password: unknown;
  }): Promise<AuthSession> {
    const email = this.normalizeEmail(input.email);
    const displayName = normalizeDisplayName(input.displayName);
    const password = this.validatePassword(input.password);
    // Checked before hashing so closed sign-up stays cheap to refuse.
    if (!(await this.registration()).open) throw registrationClosed();
    const account = {
      email,
      displayName,
      passwordHash: await this.hasher.hash(password),
    };
    if (!this.options.allowRegistration) {
      const first = await this.users.createFirst(account);
      if (!first) throw registrationClosed();
      return this.session(first);
    }
    const user = await this.users.create(account);
    if (!user)
      throw new ConflictError(
        'An account already exists for this email',
        'EMAIL_TAKEN',
      );
    return this.session(user);
  }

  async login(input: {
    email: unknown;
    password: unknown;
  }): Promise<AuthSession> {
    const invalid = new UnauthenticatedError(
      'Invalid email or password',
      'INVALID_CREDENTIALS',
    );
    if (typeof input.email !== 'string' || typeof input.password !== 'string')
      throw invalid;
    const user = await this.users.findByEmail(input.email.trim().toLowerCase());
    // Always run a hash comparison so unknown emails take as long as wrong
    // passwords and do not reveal which accounts exist.
    const valid = await this.hasher.verify(
      input.password,
      user?.passwordHash ?? null,
    );
    if (!user || !valid) throw invalid;
    return this.session(user);
  }

  /** Resolves a bearer access token to the registered user. */
  async authenticate(token: string | undefined): Promise<PublicUser> {
    const claims = token ? this.tokens.verify(token) : null;
    if (!claims) throw new UnauthenticatedError();
    const user = await this.users.findById(claims.userId);
    if (!user) throw new UnauthenticatedError();
    return toPublicUser(user);
  }

  private session(user: UserRecord): AuthSession {
    const { token, expiresAt } = this.tokens.sign(user.id);
    return { user: toPublicUser(user), accessToken: token, expiresAt };
  }

  private normalizeEmail(value: unknown): string {
    if (typeof value !== 'string')
      throw new ValidationError('email is required');
    const email = value.trim().toLowerCase();
    if (email.length > 320 || !EMAIL_PATTERN.test(email))
      throw new ValidationError('email must be a valid email address');
    return email;
  }

  private validatePassword(value: unknown): string {
    if (
      typeof value !== 'string' ||
      value.length < MIN_PASSWORD_LENGTH ||
      value.length > MAX_PASSWORD_LENGTH
    )
      throw new ValidationError(
        `password must be ${MIN_PASSWORD_LENGTH}-${MAX_PASSWORD_LENGTH} characters`,
      );
    return value;
  }
}
