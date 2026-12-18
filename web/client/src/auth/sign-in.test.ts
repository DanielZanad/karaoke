import { describe, expect, it } from 'vitest';
import { signInError } from './sign-in';

describe('signInError', () => {
  it('puts a refused password on the password field', () => {
    expect(signInError('login', 401, 'Invalid email or password')).toEqual({
      field: 'password',
      message: 'Wrong email or password.',
    });
  });

  it('explains rate limits, closed sign-up and an unreachable server', () => {
    expect(signInError('login', 429, null).message).toMatch(/wait a minute/i);
    expect(signInError('register', 403, 'Registration is closed')).toEqual({
      field: null,
      message: 'Sign-up is closed on this server. Ask its host for access.',
    });
    expect(signInError('login', null, 'Failed to fetch').message).toMatch(/can’t be reached/);
  });

  it('passes the server’s own words on for anything else', () => {
    expect(signInError('register', 409, 'Email already registered')).toEqual({
      field: null,
      message: 'Email already registered',
    });
    expect(signInError('register', 500, '').message).toBe('Something went wrong. Try again.');
  });
});
