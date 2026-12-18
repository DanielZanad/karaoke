import { ChevronDown, ChevronUp, Ellipsis, GripVertical, Play, Trash2, Undo2, X } from 'lucide-react';
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { ApiClient, PartySnapshot, QueueItem } from '../api';
import { upNext } from '../library/library';
import type { OpenParty } from '../party/PartyContext';
import { Artwork, Avatar, Button, IconButton } from '../ui';
import { AddSong } from './AddSong';
import { dropIndex, firstNames, fullNames, moveItem, queueMeta, queueStatus, singersOf } from './stage';

interface Drag {
  id: string;
  from: number;
  to: number;
  offset: number;
  step: number;
}

/** Near the edge of the list, a dragged row scrolls it. */
const EDGE = 48;

function Row({
  item,
  index,
  total,
  snapshot,
  drag,
  onGrab,
  onMove,
  onRemove,
  onPlay,
}: {
  item: QueueItem;
  index: number;
  total: number;
  snapshot: PartySnapshot;
  drag: Drag | null;
  onGrab: (event: ReactPointerEvent<HTMLElement>, item: QueueItem, index: number) => void;
  onMove: (to: number) => void;
  onRemove: () => void;
  onPlay: () => void;
}) {
  const singers = singersOf(item, snapshot.participants);
  const { title } = item.song;
  const dragging = drag?.id === item.id;
  // Rows between the old and the new place step aside.
  const aside = !drag || dragging ? 0 : index > drag.from && index <= drag.to ? -drag.step : index < drag.from && index >= drag.to ? drag.step : 0;
  const shift = dragging ? drag.offset : aside;
  return (
    <li
      className="k-queue__item"
      data-next={index === 0 || undefined}
      data-dragging={dragging || undefined}
      style={shift ? { transform: `translateY(${shift}px)${dragging ? ' rotate(0.6deg)' : ''}` } : undefined}
    >
      <span className="k-queue__handle" title="Drag to reorder" onPointerDown={(event) => onGrab(event, item, index)}>
        <GripVertical size={16} aria-hidden />
      </span>
      <span className="k-queue__position" aria-hidden>{String(index + 1).padStart(2, '0')}</span>
      <span className="k-queue__art">
        <Artwork src={item.song.thumbnailUrl} seed={item.song.id} size={40} radius={6} />
        {item.song.playable && (
          <button type="button" className="k-queue__play" aria-label={`Play ${title} now`} title="Play now" onClick={onPlay}>
            <Play size={18} aria-hidden />
          </button>
        )}
      </span>
      <div className="k-queue__info">
        <p className="k-queue__title">
          <span title={title}>{title}</span>
          {index === 0 && <span className="k-queue__next">Next up</span>}
        </p>
        <p className="k-queue__meta">{queueMeta(item)}</p>
      </div>
      <span className="k-queue__singer" title={fullNames(singers)}>
        <Avatar name={singers[0]?.displayName ?? 'Someone'} size={24} decorative />
        <span className="k-queue__name">{firstNames(singers)}</span>
      </span>
      <span className="k-queue__actions">
        {/* aria-disabled keeps the focus on the button when the song reaches an end. */}
        <IconButton icon={ChevronUp} label={`Move ${title} up`} className="k-queue__move" aria-disabled={index === 0} onClick={() => index > 0 && onMove(index - 1)} />
        <IconButton icon={ChevronDown} label={`Move ${title} down`} className="k-queue__move" aria-disabled={index === total - 1} onClick={() => index < total - 1 && onMove(index + 1)} />
        <IconButton icon={X} label={`Remove ${title}`} onClick={onRemove} />
      </span>
    </li>
  );
}

function UndoToast({ party, snapshot, item }: { party: OpenParty; snapshot: PartySnapshot; item: QueueItem }) {
  const root = useRef<HTMLDivElement>(null);
  // The row that had the focus is gone: continue from here.
  useEffect(() => root.current?.querySelector('button')?.focus({ preventScroll: true }), [item.id]);
  const singers = singersOf(item, snapshot.participants);
  return (
    <div className="k-queue__toast" ref={root}>
      <Trash2 size={16} aria-hidden />
      <p role="status">Removed “{item.song.title}”<span>{singers.length > 0 && `, ${firstNames(singers)}’s pick`}</span></p>
      <Button tone="primary" icon={Undo2} onClick={party.queue.undo}>Undo</Button>
    </div>
  );
}

/** Facts that depend on the clock: when the queue ends. */
function Status({ party, items }: { party: OpenParty; items: QueueItem[] }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const state = party.player?.getState();
  const left = state && party.current ? Math.max(0, state.duration - state.position) * 1000 : 0;
  return <p className="k-micro">{queueStatus(items, left, now)}</p>;
}

/** The waiting songs: add, reorder by dragging or with the arrows, remove with Undo, or play one now. */
export function QueuePanel({ api, party, snapshot, onRules }: { api: ApiClient; party: OpenParty; snapshot: PartySnapshot; onRules: () => void }) {
  const items = upNext(snapshot.queue);
  const { queue } = party;
  const [searching, setSearching] = useState(false);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [moved, setMoved] = useState('');
  const list = useRef<HTMLOListElement>(null);
  const latest = useRef(items);
  latest.current = items;

  function move(id: string, to: number) {
    const ids = latest.current.map((item) => item.id);
    const from = ids.indexOf(id);
    if (from < 0 || from === to) return;
    queue.reorder(moveItem(ids, from, to));
    setMoved(`${latest.current[from].song.title} is now number ${to + 1} of ${ids.length}`);
  }

  function grab(event: ReactPointerEvent<HTMLElement>, item: QueueItem, from: number) {
    const box = list.current;
    const row = event.currentTarget.closest('li');
    if (event.button !== 0 || !box || !row) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const step = row.getBoundingClientRect().height + (parseFloat(getComputedStyle(box).rowGap) || 0);
    const start = event.clientY + box.scrollTop;
    let state: Drag = { id: item.id, from, to: from, offset: 0, step };
    setDrag(state);
    const follow = (next: PointerEvent) => {
      const { top, bottom } = box.getBoundingClientRect();
      if (next.clientY < top + EDGE) box.scrollTop -= 8;
      else if (next.clientY > bottom - EDGE) box.scrollTop += 8;
      const offset = next.clientY + box.scrollTop - start;
      state = { ...state, offset, to: dropIndex(from, offset, step, latest.current.length) };
      setDrag(state);
    };
    const end = (drop: boolean) => {
      handle.removeEventListener('pointermove', follow);
      handle.removeEventListener('pointerup', release);
      handle.removeEventListener('pointercancel', cancel);
      document.removeEventListener('keydown', escape);
      setDrag(null);
      if (drop) move(item.id, state.to);
    };
    const release = () => end(true);
    const cancel = () => end(false);
    const escape = (key: KeyboardEvent) => key.key === 'Escape' && end(false);
    handle.addEventListener('pointermove', follow);
    handle.addEventListener('pointerup', release);
    handle.addEventListener('pointercancel', cancel);
    document.addEventListener('keydown', escape);
  }

  return (
    <section className="k-queue" id="queue" aria-labelledby="k-queue-title" tabIndex={-1}>
      <div className="k-queue__head">
        <div>
          <h2 id="k-queue-title">Up next</h2>
          <Status party={party} items={items} />
        </div>
        <IconButton icon={Ellipsis} label="Queue rules" onClick={onRules} />
      </div>
      <AddSong api={api} party={party} snapshot={snapshot} onSearchingChange={setSearching} />
      {queue.error && <p className="k-host__error" role="alert">{queue.error}</p>}
      {!searching && (
        <ol className="k-queue__list" ref={list} data-dragging={drag !== null || undefined}>
          {items.map((item, index) => (
            <Row
              key={item.id}
              item={item}
              index={index}
              total={items.length}
              snapshot={snapshot}
              drag={drag}
              onGrab={grab}
              onMove={(to) => move(item.id, to)}
              onRemove={() => queue.remove(item)}
              onPlay={() => void party.playFromQueue(item.id)}
            />
          ))}
          {items.length === 0 && <li className="k-queue__empty">Nothing is waiting. Search above to add a song for someone.</li>}
        </ol>
      )}
      <p className="k-visually-hidden" role="status">{moved}</p>
      {queue.undoable && <UndoToast party={party} snapshot={snapshot} item={queue.undoable} />}
    </section>
  );
}
