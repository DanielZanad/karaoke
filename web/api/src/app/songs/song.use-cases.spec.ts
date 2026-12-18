import type { ProviderLyrics } from './song.ports.js';
import { makeSongs, wav } from './song.test-support.js';

function entry(
  id: string | null,
  fields: Partial<ProviderLyrics> = {},
): ProviderLyrics {
  return {
    id,
    trackName: 'Song',
    artistName: 'Artist',
    albumName: 'Album',
    durationSeconds: 157,
    language: null,
    syncedLyrics: null,
    plainLyrics: null,
    instrumental: false,
    providerResponse: { id },
    ...fields,
  };
}

describe('SongUseCases', () => {
  it('validates uploads before storing anything', async () => {
    const env = makeSongs();
    await expect(
      env.songs.uploadSong(null, {
        title: 'x',
        permissionConfirmed: false,
        buffer: wav(),
      }),
    ).rejects.toMatchObject({ code: 'INVALID_AUDIO_UPLOAD' });
    await expect(
      env.songs.uploadSong(null, {
        title: 'x',
        permissionConfirmed: true,
        buffer: Buffer.from('not audio at all'),
      }),
    ).rejects.toMatchObject({ code: 'INVALID_AUDIO_UPLOAD' });
    await expect(
      env.songs.uploadSong(null, {
        title: 'x',
        permissionConfirmed: true,
        metadataProvider: 'youtube',
        sourceId: 'abc',
        sourceUrl: 'https://youtube.com',
        buffer: wav(),
      }),
    ).rejects.toMatchObject({ code: 'INVALID_AUDIO_UPLOAD' });
    expect(env.storage.files.size).toBe(0);
  });

  it('stores originals as READY with attribution and reuses identical audio', async () => {
    const env = makeSongs();
    const first = await env.upload();
    expect(first.duplicate).toBe(false);
    expect(first.song.addedByUserId).toBe('user-1');
    expect(first.song.audioAssets[0]).toMatchObject({
      role: 'ORIGINAL',
      status: 'READY',
    });
    const second = await env.upload();
    expect(second).toMatchObject({
      duplicate: true,
      song: { id: first.song.id },
    });
    expect(env.audioJobs).toHaveLength(1);
  });

  it('retries the failed job of a duplicate upload', async () => {
    const env = makeSongs();
    const { song } = await env.upload();
    await env.processing.handleWorkerStatus(song.jobs[0].id, {
      status: 'FAILED',
      attempt: 1,
      errorCode: 'INVALID_AUDIO',
      errorMessage: 'bad',
    });
    const again = await env.upload();
    expect(again.song.jobs[0]).toMatchObject({ status: 'QUEUED', attempt: 2 });
  });

  it('reuses an already stored object and only deletes files it created', async () => {
    const env = makeSongs();
    const failing = vi
      .spyOn(env.repository, 'createUploadedSong')
      .mockRejectedValueOnce(new Error('db down'));
    await expect(env.upload()).rejects.toThrow('db down');
    expect(env.storage.files.size).toBe(0);
    failing.mockRestore();

    // An orphan left by a crash between write and insert is adopted, not deleted.
    const first = await env.upload();
    const key = first.song.audioAssets[0].storageKey;
    env.repository.songs.clear();
    env.repository.assets.clear();
    env.repository.jobs.clear();
    const adopted = await env.upload();
    expect(adopted.duplicate).toBe(false);
    expect(adopted.song.audioAssets[0].storageKey).toBe(key);
    expect(env.storage.files.has(key)).toBe(true);
  });

  it('serves READY assets only', async () => {
    const env = makeSongs();
    const { song } = await env.upload();
    await expect(
      env.songs.findAsset(song.id, 'instrumental'),
    ).rejects.toMatchObject({
      code: 'SONG_NOT_FOUND',
    });
    const opened = await env.songs.openAsset(song.id, 'original');
    expect(opened.extension).toBe('wav');
  });

  it('fetches lyrics on first read, caches them, and stores instrumentals as NOT_FOUND', async () => {
    const env = makeSongs();
    const { song } = await env.upload();
    env.lyricsProvider.find.mockResolvedValueOnce({
      language: 'en',
      syncedLyrics: '[00:01.00]Hello\n[00:03.00]World',
      plainLyrics: 'Hello\nWorld',
      instrumental: false,
      providerResponse: {},
    } as never);
    const lyrics = await env.songs.getLyrics(song.id);
    expect(lyrics.status).toBe('SYNCED');
    expect(lyrics.lines.map((line) => line.text)).toEqual(['Hello', 'World']);
    await env.songs.getLyrics(song.id);
    expect(env.lyricsProvider.find).toHaveBeenCalledTimes(1);

    env.lyricsProvider.find.mockResolvedValueOnce({
      language: null,
      syncedLyrics: null,
      plainLyrics: null,
      instrumental: true,
      providerResponse: {},
    } as never);
    expect((await env.songs.refreshLyrics(song.id)).status).toBe('NOT_FOUND');
  });

  it('offers up to six lyrics candidates with previews and the current choice', async () => {
    const env = makeSongs();
    const { song } = await env.upload();
    env.lyricsProvider.find.mockResolvedValueOnce(
      entry('7', { syncedLyrics: '[00:01.00]Current' }),
    );
    await env.songs.getLyrics(song.id);
    env.lyricsProvider.search.mockResolvedValueOnce([
      entry('7', {
        syncedLyrics:
          '[00:00.00]Song - Artist\n[00:00.50]Produced by：Someone\n[00:04.13]First\n[00:07.00]Second\n[00:09.00]Third\n[00:11.00]Fourth',
      }),
      entry('8', {
        plainLyrics: 'Plain one\n\nPlain two',
        durationSeconds: 162,
      }),
      entry(null),
      ...['9', '10', '11', '12', '13'].map((id) => entry(id)),
    ]);
    const result = await env.songs.lyricsCandidates(song.id, '  artist song ');
    expect(env.lyricsProvider.search).toHaveBeenLastCalledWith(
      expect.objectContaining({ query: 'artist song' }),
      6,
    );
    expect(result.candidates).toHaveLength(6);
    expect(result.candidates[0]).toMatchObject({
      id: '7',
      selected: true,
      synced: true,
      firstLineMs: 4_130,
      preview: ['First', 'Second', 'Third'],
    });
    expect(result.candidates[1]).toMatchObject({
      id: '8',
      selected: false,
      synced: false,
      firstLineMs: null,
      durationSeconds: 162,
      preview: ['Plain one', 'Plain two'],
    });
    await expect(
      env.songs.lyricsCandidates(song.id, 'a'),
    ).rejects.toMatchObject({
      code: 'INVALID_LYRICS_REQUEST',
    });
  });

  it('switches to a chosen candidate and resets the timing shift', async () => {
    const env = makeSongs();
    const { song } = await env.upload();
    env.lyricsProvider.find.mockResolvedValueOnce(
      entry('7', { syncedLyrics: '[00:01.00]Old' }),
    );
    await env.songs.getLyrics(song.id);
    expect((await env.songs.setLyricsOffset(song.id, 4_800)).offsetMs).toBe(
      4_800,
    );

    await expect(env.songs.selectLyrics(song.id, 42)).rejects.toMatchObject({
      code: 'INVALID_LYRICS_REQUEST',
    });
    await expect(env.songs.selectLyrics(song.id, '../x')).rejects.toMatchObject(
      {
        code: 'INVALID_LYRICS_REQUEST',
      },
    );
    await expect(env.songs.selectLyrics(song.id, '404')).rejects.toMatchObject({
      code: 'LYRICS_CANDIDATE_NOT_FOUND',
    });
    env.lyricsProvider.getById.mockResolvedValueOnce(
      entry('9', { syncedLyrics: '[00:05.00]New' }),
    );
    const chosen = await env.songs.selectLyrics(song.id, '9');
    expect(env.lyricsProvider.getById).toHaveBeenLastCalledWith('9');
    expect(chosen).toMatchObject({
      status: 'SYNCED',
      providerId: '9',
      offsetMs: 0,
    });
    expect(chosen.lines.map((line) => line.text)).toEqual(['New']);
  });

  it('keeps every lyrics choice as a version and restores one with its shift', async () => {
    const env = makeSongs();
    const host = { id: 'host-1' };
    const { song } = await env.upload();
    env.lyricsProvider.find.mockResolvedValueOnce(
      entry('7', {
        syncedLyrics: '[00:01.00]Original',
        plainLyrics: 'Original',
      }),
    );
    const original = await env.songs.getLyrics(song.id);
    await env.songs.setLyricsOffset(song.id, 1_500);

    env.lyricsProvider.getById.mockResolvedValueOnce(
      entry('9', { syncedLyrics: '[00:05.00]Other' }),
    );
    const other = await env.songs.selectLyrics(song.id, '9', host);
    expect(other.offsetMs).toBe(0);

    const listed = await env.songs.lyricsVersions(song.id);
    expect(listed.activeVersionId).toBe(other.versionId);
    expect(listed.versions.map((v) => [v.number, v.providerId])).toEqual([
      [2, '9'],
      [1, '7'],
    ]);
    // The shift used with version 1 was remembered with it.
    expect(listed.versions[1]).toMatchObject({ offsetMs: 1_500 });
    expect(listed.versions[0].createdBy?.id).toBe('host-1');

    const restored = await env.songs.restoreLyricsVersion(
      song.id,
      original.versionId!,
    );
    expect(restored).toMatchObject({
      versionId: original.versionId,
      providerId: '7',
      offsetMs: 1_500,
    });
    expect(restored.lines.map((line) => line.text)).toEqual(['Original']);

    // Picking the same provider entry again reuses its version.
    env.lyricsProvider.getById.mockResolvedValueOnce(
      entry('9', { syncedLyrics: '[00:05.00]Other' }),
    );
    expect((await env.songs.selectLyrics(song.id, '9')).versionId).toBe(
      other.versionId,
    );
    expect((await env.songs.lyricsVersions(song.id)).versions).toHaveLength(2);

    await expect(
      env.songs.restoreLyricsVersion(song.id, 'missing'),
    ).rejects.toMatchObject({ code: 'LYRICS_VERSION_NOT_FOUND' });
    const { song: another } = await env.upload(1);
    await expect(
      env.songs.restoreLyricsVersion(another.id, original.versionId!),
    ).rejects.toMatchObject({ code: 'LYRICS_VERSION_NOT_FOUND' });
  });

  it('saves edited timing as a new version without touching the original', async () => {
    const env = makeSongs();
    const host = { id: 'host-1' };
    const { song } = await env.upload();
    env.lyricsProvider.find.mockResolvedValueOnce(
      entry('7', {
        syncedLyrics: '[00:01.00]One\n[00:02.00]Two',
        plainLyrics: 'One\nTwo',
      }),
    );
    const original = await env.songs.getLyrics(song.id);
    await env.songs.setLyricsOffset(song.id, 700);

    for (const lines of [
      undefined,
      [],
      [{ timestampMs: -1, text: 'x' }],
      [{ timestampMs: 1.5, text: 'x' }],
      [{ timestampMs: 1000, text: 5 }],
      [{ timestampMs: 1000, text: '   ' }],
      [{ timestampMs: 1000, text: 'x'.repeat(501) }],
    ])
      await expect(
        env.songs.saveEditedLyrics(host, song.id, { lines }),
      ).rejects.toMatchObject({ code: 'INVALID_LYRICS_REQUEST' });
    await expect(
      env.songs.saveEditedLyrics(host, song.id, {
        lines: [{ timestampMs: 0, text: 'x' }],
        basedOnVersionId: 'missing',
      }),
    ).rejects.toMatchObject({ code: 'LYRICS_VERSION_NOT_FOUND' });

    const edited = await env.songs.saveEditedLyrics(host, song.id, {
      lines: [
        { timestampMs: 2_900, text: ' Two ' },
        { timestampMs: 1_700, text: 'One' },
        { timestampMs: 2_900, text: '' },
      ],
      basedOnVersionId: original.versionId,
      note: '  Fixed the chorus  ',
    });
    expect(edited).toMatchObject({
      provider: 'EDIT',
      status: 'SYNCED',
      offsetMs: 0,
      rawSyncedLyrics: '[00:01.70]One\n[00:02.90]Two\n[00:02.90]',
    });
    expect(
      edited.lines.map((line) => [line.position, line.timestampMs, line.text]),
    ).toEqual([
      [0, 1_700, 'One'],
      [1, 2_900, 'Two'],
      [2, 2_900, ''],
    ]);
    const version = await env.songs.lyricsVersion(song.id, edited.versionId!);
    expect(version).toMatchObject({
      number: 2,
      note: 'Fixed the chorus',
      basedOnVersionId: original.versionId,
    });

    const first = await env.songs.lyricsVersion(song.id, original.versionId!);
    expect(first).toMatchObject({
      provider: 'LRCLIB',
      rawSyncedLyrics: '[00:01.00]One\n[00:02.00]Two',
      offsetMs: 700,
    });
    expect(first.lines.map((line) => line.timestampMs)).toEqual([1000, 2000]);
  });

  it('validates and stores the lyrics timing shift', async () => {
    const env = makeSongs();
    const { song } = await env.upload();
    await expect(env.songs.setLyricsOffset(song.id, 100)).rejects.toMatchObject(
      {
        code: 'LYRICS_NOT_FOUND',
      },
    );
    env.lyricsProvider.find.mockResolvedValueOnce(
      entry('7', { syncedLyrics: '[00:01.00]Line' }),
    );
    await env.songs.getLyrics(song.id);
    for (const bad of [1.5, '100', 120_001, -120_001, null])
      await expect(
        env.songs.setLyricsOffset(song.id, bad),
      ).rejects.toMatchObject({
        code: 'INVALID_LYRICS_REQUEST',
      });
    expect((await env.songs.setLyricsOffset(song.id, -2_500)).offsetMs).toBe(
      -2_500,
    );
    expect((await env.songs.getLyrics(song.id)).offsetMs).toBe(-2_500);
  });

  it('validates search queries and page tokens', async () => {
    const env = makeSongs();
    await expect(env.songs.searchSongs('a')).rejects.toMatchObject({
      code: 'INVALID_SEARCH_QUERY',
    });
    await expect(
      env.songs.searchSongs('hello', 10, 'bad token!'),
    ).rejects.toMatchObject({
      code: 'INVALID_SEARCH_QUERY',
    });
    await expect(env.songs.searchSongs('hello')).resolves.toEqual({
      results: [],
      nextPageToken: null,
    });
  });

  it('deletes a song with all its files, including unrecorded outputs', async () => {
    const env = makeSongs();
    const { song } = await env.upload();
    const kept = (await env.upload(7)).song;
    const jobId = song.jobs[0].id;
    const outputs = await env.writeOutputs(jobId);
    await env.processing.handleWorkerStatus(jobId, {
      status: 'SUCCEEDED',
      attempt: 1,
      outputs,
    });
    // A leftover of an earlier attempt that no asset points to.
    await env.storage.write(
      `processed/${song.id}/${jobId}/attempt-0/vocals.wav`,
      wav(8),
    );

    expect((await env.songs.listSongs()).map((item) => item.id)).toEqual(
      expect.arrayContaining([song.id, kept.id]),
    );
    await env.songs.deleteSong(song.id);
    expect((await env.songs.listSongs()).map((item) => item.id)).toEqual([
      kept.id,
    ]);

    await expect(env.songs.getSong(song.id)).rejects.toMatchObject({
      code: 'SONG_NOT_FOUND',
    });
    expect([...env.storage.files.keys()]).toEqual([
      kept.audioAssets[0].storageKey,
    ]);
    await expect(env.songs.deleteSong(song.id)).rejects.toMatchObject({
      code: 'SONG_NOT_FOUND',
    });
  });

  it('refuses to delete a song queued or playing in an open party', async () => {
    const env = makeSongs();
    const { song } = await env.upload();
    env.repository.inUse.add(song.id);
    await expect(env.songs.deleteSong(song.id)).rejects.toMatchObject({
      code: 'SONG_IN_USE',
    });
    expect(env.storage.files.size).toBe(1);
  });
});
