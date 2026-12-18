import { isMissingGroup } from './youtube-acquisition.worker.js';

describe('isMissingGroup', () => {
  it('recognizes the error Redis gives after it lost the consumer group', () => {
    expect(
      isMissingGroup(
        new Error(
          "NOGROUP No such key 'karaoke:youtube:acquisitions:v1' or consumer group 'karaoke-youtube-acquirers'",
        ),
      ),
    ).toBe(true);
    expect(isMissingGroup(new Error('Connection is closed.'))).toBe(false);
    expect(isMissingGroup('NOGROUP')).toBe(false);
  });
});
