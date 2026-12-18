export const USER_REPOSITORY = Symbol('USER_REPOSITORY');
export const PASSWORD_HASHER = Symbol('PASSWORD_HASHER');
export const ACCESS_TOKEN_SIGNER = Symbol('ACCESS_TOKEN_SIGNER');
export const AUTH_USE_CASES = Symbol('AUTH_USE_CASES');
/** HMAC key as a hex string (>= 32 bytes decoded), shared by token and URL signers. */
export const AUTH_SIGNING_KEY = Symbol('AUTH_SIGNING_KEY');

export interface UserRecord {
  id: string;
  email: string;
  displayName: string;
  passwordHash: string;
  createdAt: Date;
}

export interface UserRepository {
  findById(id: string): Promise<UserRecord | null>;
  findByEmail(email: string): Promise<UserRecord | null>;
  /** Returns null when the email is already registered. */
  create(input: {
    email: string;
    displayName: string;
    passwordHash: string;
  }): Promise<UserRecord | null>;
  hasAnyUser(): Promise<boolean>;
  /**
   * Creates the first account atomically: returns null when any account
   * already exists (two concurrent first sign-ups cannot both win).
   */
  createFirst(input: {
    email: string;
    displayName: string;
    passwordHash: string;
  }): Promise<UserRecord | null>;
}

export interface AuthOptions {
  /** When false, only the very first account can be registered. */
  allowRegistration: boolean;
}

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  /** With a null hash, compares against a dummy hash and returns false. */
  verify(password: string, hash: string | null): Promise<boolean>;
}

export interface AccessTokenClaims {
  userId: string;
  expiresAt: Date;
}

export interface AccessTokenSigner {
  sign(userId: string): { token: string; expiresAt: Date };
  /** Returns null for malformed, tampered, or expired tokens. */
  verify(token: string): AccessTokenClaims | null;
}
