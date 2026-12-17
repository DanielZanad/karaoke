import { describe, expect, it, vi } from 'vitest';

vi.mock('../api', () => ({ API_URL: '/api' }));
const { newSessionId, socketTarget } = await import('./socket');

describe('socketTarget', () => {
  it('uses the same-origin proxy for a relative API URL', () => {
    expect(socketTarget('/api', 'https://192.168.1.10:5443')).toEqual({
      url: 'https://192.168.1.10:5443/parties',
      path: '/api/socket.io',
    });
  });

  it('connects straight to an absolute API URL', () => {
    expect(socketTarget('http://localhost:3000', 'http://localhost:5173')).toEqual({
      url: 'http://localhost:3000/parties',
      path: '/socket.io',
    });
    expect(socketTarget('https://karaoke.example/api/', 'https://other.example')).toEqual({
      url: 'https://karaoke.example/parties',
      path: '/api/socket.io',
    });
  });
});

describe('newSessionId', () => {
  it('matches the server session id format and is unique', () => {
    const ids = new Set(Array.from({ length: 50 }, newSessionId));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  });
});
