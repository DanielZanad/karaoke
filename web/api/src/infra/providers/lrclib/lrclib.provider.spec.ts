import type { ConfigService } from '@nestjs/config';
import { LRCLibProvider } from './lrclib.provider.js';

const config = {
  get: (_key: string, fallback: string) => fallback,
} as unknown as ConfigService;

const lookup = {
  title: 'Charli xcx - Wink Wink (Official Video)',
  artist: 'Charli xcx',
  album: null,
  durationSeconds: 137,
};

function lrclib(id: number, fields: Record<string, unknown> = {}) {
  return {
    id,
    trackName: 'Wink Wink',
    artistName: 'Charli xcx',
    albumName: 'Wink Wink',
    duration: 137,
    instrumental: false,
    syncedLyrics: `[00:01.00]Line ${id}`,
    plainLyrics: `Line ${id}`,
    ...fields,
  };
}

describe('LRCLibProvider', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('ranks search results, drops duplicates and honours a custom query', async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: URL) => {
        urls.push(url.toString());
        return Response.json([
          lrclib(1, { trackName: 'Other song', artistName: 'Someone' }),
          lrclib(2),
          lrclib(3, { syncedLyrics: '[00:01.00]Line 2' }),
          lrclib(4, { duration: 180 }),
          { broken: true },
        ]);
      }),
    );
    const provider = new LRCLibProvider(config);
    const results = await provider.search(lookup, 6);
    expect(new URL(urls[0]).searchParams.get('q')).toBe('Wink Wink Charli xcx');
    // 3 repeats 2's lyrics for the same track and length.
    expect(results.map((r) => r.id)).toEqual(['2', '4', '1']);
    expect(results[0]).toMatchObject({
      trackName: 'Wink Wink',
      albumName: 'Wink Wink',
      durationSeconds: 137,
    });

    await provider.search({ ...lookup, query: 'wink wink brat' }, 2);
    expect(new URL(urls[1]).searchParams.get('q')).toBe('wink wink brat');
  });

  it('fetches one entry by id', async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: URL) => {
        urls.push(url.toString());
        return url.pathname.endsWith('/404')
          ? new Response(null, { status: 404 })
          : Response.json(lrclib(36368911));
      }),
    );
    const provider = new LRCLibProvider(config);
    expect(await provider.getById('36368911')).toMatchObject({
      id: '36368911',
      syncedLyrics: '[00:01.00]Line 36368911',
    });
    expect(urls[0]).toBe('https://lrclib.net/api/get/36368911');
    expect(await provider.getById('404')).toBeNull();
  });
});
