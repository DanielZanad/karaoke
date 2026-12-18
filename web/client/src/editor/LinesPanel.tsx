import { Play, Plus, Timer, Trash2, TriangleAlert } from 'lucide-react';
import { memo, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { AudioPlayer } from '../audio/player';
import { activeLineIndex } from '../lyrics';
import { Button, IconButton } from '../ui';
import { formatStamp, parseStamp, plainToLines, type EditorLine, type previewLines } from './editor';

export interface LineActions {
  select: (index: number) => void;
  /** Times the line at the playhead and moves on. */
  stamp: (index: number) => void;
  setTime: (index: number, ms: number | null) => void;
  setText: (index: number, text: string) => void;
  play: (ms: number) => void;
  insertAfter: (index: number) => void;
  remove: (index: number) => void;
}

/** A line's time, editable as text ("1:05.30"). */
function StampInput({ value, label, problem, tabIndex, onChange }: { value: number | null; label: string; problem: boolean; tabIndex: number; onChange: (ms: number | null) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const cancelled = useRef(false);
  const commit = () => {
    if (draft !== null && !cancelled.current) {
      const text = draft.trim();
      const ms = text === '' ? null : parseStamp(text);
      if ((text === '' || ms !== null) && text !== (value === null ? '' : formatStamp(value))) onChange(ms);
    }
    cancelled.current = false;
    setDraft(null);
  };
  return (
    <input
      className="k-stamp"
      value={draft ?? formatStamp(value)}
      data-empty={value === null || undefined}
      aria-label={label}
      aria-invalid={problem || undefined}
      title="Start time (minutes:seconds)"
      inputMode="decimal"
      tabIndex={tabIndex}
      onFocus={(event) => {
        setDraft(value === null ? '' : formatStamp(value));
        const input = event.currentTarget;
        requestAnimationFrame(() => input.select());
      }}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== 'Escape') return;
        cancelled.current = event.key === 'Escape';
        event.currentTarget.blur();
      }}
    />
  );
}

const LineRow = memo(function LineRow({
  line,
  index,
  selected,
  playing,
  before,
  removable,
  actions,
}: {
  line: EditorLine;
  index: number;
  selected: boolean;
  playing: boolean;
  /** The earlier line this one starts before, when out of order. */
  before: number | undefined;
  removable: boolean;
  actions: LineActions;
}) {
  const row = useRef<HTMLLIElement>(null);
  // Scrolls only the list: scrollIntoView would move the page as well.
  useEffect(() => {
    const item = row.current;
    const box = item?.parentElement;
    if (!selected || !item || !box) return;
    if (item.offsetTop < box.scrollTop) box.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > box.scrollTop + box.clientHeight)
      box.scrollTop = item.offsetTop + item.offsetHeight - box.clientHeight;
  }, [selected]);
  // Tab goes through the selected line only; the arrow keys change lines.
  const tabIndex = selected ? 0 : -1;
  const number = index + 1;
  return (
    <li
      ref={row}
      className="k-row"
      data-playing={playing || undefined}
      aria-current={selected || undefined}
      onClick={() => actions.select(index)}
    >
      <span className="k-row__index">{String(number).padStart(2, '0')}</span>
      <StampInput value={line.timestampMs} label={`Line ${number} start time`} problem={before !== undefined} tabIndex={tabIndex} onChange={(ms) => actions.setTime(index, ms)} />
      <input
        className="k-row__text"
        value={line.text}
        maxLength={500}
        placeholder="♪ (instrumental)"
        aria-label={`Line ${number} text`}
        tabIndex={tabIndex}
        onChange={(event) => actions.setText(index, event.target.value)}
        onFocus={() => actions.select(index)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur();
        }}
      />
      {before !== undefined && (
        <span className="k-row__warning">
          <TriangleAlert size={13} aria-hidden /> Before line {before + 1}’s time
        </span>
      )}
      {/* These pick the next line themselves; a click on the row would pick this one again. */}
      <span className="k-row__actions" onClick={(event) => event.stopPropagation()}>
        <IconButton icon={Timer} label={`Set line ${number} to the playhead`} title="Set to the playhead (Enter)" tabIndex={tabIndex} onClick={() => actions.stamp(index)} />
        <IconButton
          icon={Play}
          label={`Play from line ${number}`}
          title="Play from this line (P)"
          tabIndex={tabIndex}
          disabled={line.timestampMs === null}
          onClick={() => {
            actions.select(index);
            actions.play(line.timestampMs as number);
          }}
        />
        <IconButton icon={Plus} label={`Add a line after line ${number}`} tabIndex={tabIndex} onClick={() => actions.insertAfter(index)} />
        <IconButton icon={Trash2} label={`Remove line ${number}`} tabIndex={tabIndex} disabled={!removable} onClick={() => actions.remove(index)} />
      </span>
    </li>
  );
});

/** Which line the audio is at; re-renders when it changes, not on every frame. */
export function usePlayingLine(player: AudioPlayer, preview: ReturnType<typeof previewLines>): number {
  const read = useCallback(() => activeLineIndex(preview, player.getState().position * 1000), [player, preview]);
  return useSyncExternalStore(player.subscribe, read);
}

function Paste({ onUse }: { onUse: (text: string) => void }) {
  const [text, setText] = useState('');
  return (
    <div className="k-paste">
      <label htmlFor="k-paste">Paste the lyrics, one line per line, then time them while the song plays.</label>
      <textarea id="k-paste" rows={8} value={text} onChange={(event) => setText(event.target.value)} />
      <Button tone="primary" disabled={!plainToLines(text).length} onClick={() => onUse(text)}>Use these lines</Button>
    </div>
  );
}

export function LinesPanel({
  player,
  lines,
  preview,
  problems,
  selected,
  actions,
  onPaste,
}: {
  player: AudioPlayer;
  lines: EditorLine[];
  preview: ReturnType<typeof previewLines>;
  problems: ReadonlyMap<number, number>;
  selected: number;
  actions: LineActions;
  onPaste: (text: string) => void;
}) {
  const playing = preview[usePlayingLine(player, preview)]?.position ?? -1;
  const untimed = lines.filter((line) => line.timestampMs === null).length;
  const empty = lines.length === 1 && !lines[0].text && untimed === 1;
  return (
    <section className="k-panel k-lines" aria-label="Lines">
      <div className="k-lines__head">
        <h2 className="k-micro">
          Lines · {lines.length}
          {untimed > 0 && ` · ${untimed} untimed`}
          {problems.size > 0 && ` · ${problems.size} out of order`}
        </h2>
        <p className="k-micro">Enter times the selected line and moves on</p>
      </div>
      {empty && <Paste onUse={onPaste} />}
      <ol className="k-lines__list">
        {lines.map((line, index) => (
          <LineRow
            key={line.key}
            line={line}
            index={index}
            selected={index === selected}
            playing={index === playing}
            before={problems.get(index)}
            removable={lines.length > 1}
            actions={actions}
          />
        ))}
      </ol>
    </section>
  );
}
