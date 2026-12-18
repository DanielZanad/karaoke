/**
 * What the sign-in form says when the server refuses. A refused password is
 * shown on the password field; anything else above the button.
 */
export function signInError(
  mode: 'login' | 'register',
  status: number | null,
  message: string | null,
): { field: 'password' | null; message: string } {
  if (status === 429) return { field: null, message: 'Too many tries. Wait a minute, then try again.' };
  if (mode === 'login' && status === 401) return { field: 'password', message: 'Wrong email or password.' };
  if (status === null) return { field: null, message: 'The server can’t be reached. Check that it is running.' };
  if (mode === 'register' && status === 403)
    return { field: null, message: 'Sign-up is closed on this server. Ask its host for access.' };
  return { field: null, message: message || 'Something went wrong. Try again.' };
}
