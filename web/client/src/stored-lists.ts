import { ApiError } from './api';

/**
 * Lists kept in this browser (recent songs, hosted parties) can point at
 * things deleted on the server. These helpers drop such entries.
 */

/** Whether an API call failed because the thing no longer exists. */
export function isGone(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

/**
 * Keeps the entries whose `check` succeeds. Only a 404 removes an entry: an
 * offline API or another error must not wipe the lists.
 */
export async function withoutDeleted<T>(entries: T[], check: (entry: T) => Promise<unknown>): Promise<T[]> {
  const gone = await Promise.all(
    entries.map((entry) =>
      check(entry).then(
        () => false,
        (error: unknown) => isGone(error),
      ),
    ),
  );
  return entries.filter((_, index) => !gone[index]);
}
