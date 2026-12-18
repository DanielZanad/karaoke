import { PencilLine, Play, Save } from 'lucide-react';
import { useState } from 'react';
import type { LyricsVersionSummary } from '../api';
import type { AudioPlayer } from '../audio/player';
import { usePlayerState } from '../audio/usePlayer';
import { Button, TextField } from '../ui';
import { formatStamp, versionMeta, versionTitle, type previewLines } from './editor';
import { usePlayingLine } from './LinesPanel';

function PreviewClock({ player }: { player: AudioPlayer }) {
  return <>{formatStamp(Math.round(usePlayerState(player).position * 1000))}</>;
}

/** The edited timing as singers would see it. */
export function PreviewPanel({ player, preview }: { player: AudioPlayer; preview: ReturnType<typeof previewLines> }) {
  const active = usePlayingLine(player, preview);
  const text = (index: number) => preview[index] && (preview[index].text || '♪');
  return (
    <section className="k-panel k-preview" aria-label="Preview">
      <h2 className="k-micro">Preview · <PreviewClock player={player} /></h2>
      {preview.length === 0 ? (
        <p className="k-preview__line">Time a line to see it here.</p>
      ) : (
        <>
          <p className="k-preview__line">{text(active - 1)}</p>
          <p className="k-preview__line" data-current>
            {active >= 0 && <Play size={14} aria-hidden />}
            <span>{text(active)}</span>
          </p>
          <p className="k-preview__line">{text(active + 1)}</p>
        </>
      )}
    </section>
  );
}

export function SavePanel({
  next,
  hint,
  busy,
  disabled,
  note,
  onNote,
  onSave,
}: {
  next: number;
  hint: string;
  busy: boolean;
  disabled: boolean;
  note: string;
  onNote: (note: string) => void;
  onSave: () => void;
}) {
  return (
    <section className="k-panel k-save" aria-label="Save">
      <h2 className="k-micro">Save as a new version</h2>
      <TextField label="Note (optional)" icon={PencilLine} value={note} maxLength={200} placeholder="Fixed the second verse" onChange={(event) => onNote(event.target.value)} />
      <div className="k-save__row">
        <Button tone="primary" icon={Save} loading={busy} disabled={disabled} onClick={onSave}>Save v{next}</Button>
        <span className="k-micro">Ctrl+S</span>
      </div>
      <p className="k-save__hint" role="status">{hint}</p>
    </section>
  );
}

const SHOWN = 3;

export function VersionsPanel({
  versions,
  activeId,
  baseId,
  onOpen,
  onRestore,
}: {
  versions: LyricsVersionSummary[];
  activeId: string | null;
  baseId: string | null;
  onOpen: (version: LyricsVersionSummary) => void;
  onRestore: (version: LyricsVersionSummary) => void;
}) {
  const [all, setAll] = useState(false);
  const now = new Date();
  // The versions in use and being edited always show, however old they are.
  const shown = all ? versions : versions.filter((version, index) => index < SHOWN || version.id === activeId || version.id === baseId);
  const hidden = versions.length - shown.length;
  return (
    <section className="k-panel k-history" aria-label="Versions">
      <h2 className="k-micro">Versions</h2>
      {versions.length === 0 && <p className="k-save__hint">No saved lyrics yet.</p>}
      <ol>
        {shown.map((version) => (
          <li key={version.id} className="k-history__item" data-editing={version.id === baseId || undefined}>
            <div className="k-history__text" title={version.preview.join(' / ') || undefined}>
              <h3>{versionTitle(version)}</h3>
              <p>{versionMeta(version, now)}</p>
            </div>
            <div className="k-history__actions">
              {version.id === activeId ? (
                <span className="k-micro" data-tone="good">In use</span>
              ) : (
                <button type="button" aria-label={`Restore v${version.number}`} title="Use this version for the song" onClick={() => onRestore(version)}>Restore</button>
              )}
              {version.id === baseId ? (
                version.id !== activeId && <span className="k-micro">Editing</span>
              ) : (
                <button type="button" aria-label={`Edit from v${version.number}`} title="Open this version in the editor" onClick={() => onOpen(version)}>Edit</button>
              )}
            </div>
          </li>
        ))}
      </ol>
      {(hidden > 0 || all) && versions.length > SHOWN && (
        <button type="button" className="k-history__more" aria-expanded={all} onClick={() => setAll((open) => !open)}>
          {all ? 'Show fewer' : `${hidden} older ${hidden === 1 ? 'version' : 'versions'}`}
        </button>
      )}
    </section>
  );
}
