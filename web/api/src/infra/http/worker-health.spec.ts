import { summarizeWorkerGroup } from './worker-health.js';

const group = 'karaoke-audio-workers';

describe('summarizeWorkerGroup', () => {
  it('reports an online worker from flat XINFO replies', () => {
    const groups = [
      ['name', 'other', 'consumers', 1, 'pending', 9, 'lag', 9],
      ['name', group, 'consumers', 2, 'pending', 1, 'lag', 3],
    ];
    const consumers = [
      ['name', 'old', 'pending', 0, 'idle', 9_000_000],
      ['name', 'live', 'pending', 1, 'idle', 4_200],
    ];
    expect(summarizeWorkerGroup(group, groups, consumers)).toEqual({
      online: true,
      consumers: 2,
      lastSeenMs: 4_200,
      inProgress: 1,
      waiting: 3,
    });
  });

  it('reports offline when every consumer has been silent too long', () => {
    const summary = summarizeWorkerGroup(
      group,
      [['name', group, 'pending', 0, 'lag', 2]],
      [['name', 'gone', 'idle', 181_000]],
    );
    expect(summary).toMatchObject({ online: false, waiting: 2 });
  });

  it('reports offline with unknown backlog when nothing exists yet', () => {
    expect(summarizeWorkerGroup(group, [], [])).toEqual({
      online: false,
      consumers: 0,
      lastSeenMs: null,
      inProgress: 0,
      waiting: null,
    });
  });
});
