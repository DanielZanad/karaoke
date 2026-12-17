import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import { withoutDeleted } from './stored-lists';

describe('withoutDeleted', () => {
  const entries = [{ id: 'kept' }, { id: 'deleted' }, { id: 'unreachable' }];

  it('drops only entries the server answers 404 for', async () => {
    const result = await withoutDeleted(entries, async ({ id }) => {
      if (id === 'deleted') throw new ApiError(404, 'SONG_NOT_FOUND', 'Song was not found');
      if (id === 'unreachable') throw new TypeError('Failed to fetch');
      return {};
    });
    expect(result.map(({ id }) => id)).toEqual(['kept', 'unreachable']);
  });

  it('keeps everything when the API is down', async () => {
    const result = await withoutDeleted(entries, async () => {
      throw new ApiError(503, 'UNAVAILABLE', 'down');
    });
    expect(result).toEqual(entries);
  });
});
