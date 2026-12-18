import { ArrowRight } from 'lucide-react';
import { useNavigate } from 'react-router';
import type { Participant, QueueItem } from '../api';
import { useParty } from '../party/PartyContext';
import { count } from '../shell/format';
import { Artwork, Avatar, Button } from '../ui';
import { queueFacts, upNext } from './library';

const SHOWN = 4;

export interface PartyQueue {
  partyId: string;
  partyName: string;
  count: number;
  /** Null when another tab (or nobody) hosts the party: only the count is known here. */
  items: QueueItem[] | null;
}

/** The queue of the party this tab hosts, or else the count of the host's open party. */
export function usePartyQueue(): PartyQueue | null {
  const { open, parties } = useParty();
  if (open && !open.error && open.snapshot) {
    const items = upNext(open.snapshot.queue);
    return { partyId: open.partyId, partyName: open.snapshot.party.name, count: items.length, items };
  }
  const party = parties?.find((item) => item.status === 'OPEN');
  return party ? { partyId: party.id, partyName: party.name, count: party.queuedCount, items: null } : null;
}

/** The next songs of the party, with who sings them. */
export function UpNextPanel({ queue, names }: { queue: PartyQueue; names?: Participant[] }) {
  const navigate = useNavigate();
  const { items } = queue;
  const singer = (item: QueueItem) =>
    names?.find((person) => person.id === (item.singerIds[0] ?? item.requestedById))?.displayName;
  return (
    <section className="k-panel k-next" aria-labelledby="k-next-title">
      <div className="k-next__head">
        <h2 id="k-next-title">Up next</h2>
        <span className="k-micro">{items ? queueFacts(items) : count(queue.count, 'song')}</span>
      </div>
      {items && items.length > 0 && (
        <ol className="k-next__list">
          {items.slice(0, SHOWN).map((item, index) => {
            const name = singer(item);
            return (
              <li key={item.id}>
                <span className="k-next__position">{String(index + 1).padStart(2, '0')}</span>
                <Artwork src={item.song.thumbnailUrl} seed={item.song.id} size={36} radius={6} />
                <span className="k-next__text">
                  <span className="k-next__title">{item.song.title}</span>
                  <span className="k-next__artist">
                    {[item.song.artist, !item.song.playable && (item.song.processing ? 'preparing' : 'no audio')].filter(Boolean).join(' · ')}
                  </span>
                </span>
                {name && <Avatar name={name} size={24} />}
              </li>
            );
          })}
        </ol>
      )}
      {items?.length === 0 && <p className="k-next__empty">Nothing is waiting in {queue.partyName}. Guests can add songs, or add one from the party’s page.</p>}
      {!items && <p className="k-next__empty">Open {queue.partyName} here to see its queue.</p>}
      <Button tone="ghost" icon={ArrowRight} block onClick={() => navigate(`/party/${queue.partyId}#queue`)}>
        {items ? 'Open full queue' : 'Open the party'}
      </Button>
    </section>
  );
}
