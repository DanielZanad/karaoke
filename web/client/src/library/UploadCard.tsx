import { CircleCheck, FileMusic, Info, MicVocal, Music, Upload } from 'lucide-react';
import { useState, type DragEvent, type FormEvent, type RefObject } from 'react';
import { Link } from 'react-router';
import { ApiError, type ApiClient } from '../api';
import { Button, TextField } from '../ui';
import { fileFacts, namesFromFile } from './library';

/** The length of an audio file, which helps find its lyrics; null if the browser can't read it. */
function audioDurationMs(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const audio = new Audio();
    const finish = (seconds: number) => {
      window.clearTimeout(timer);
      URL.revokeObjectURL(url);
      resolve(Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : null);
    };
    const timer = window.setTimeout(() => finish(0), 3_000);
    audio.preload = 'metadata';
    audio.onloadedmetadata = () => finish(audio.duration);
    audio.onerror = () => finish(0);
    audio.src = url;
  });
}

/** Adds an audio file the host owns: pick or drop it, name it, and send it. */
export function UploadCard({
  api,
  fileInput,
  onUploaded,
  onUnauthorized,
}: {
  api: ApiClient;
  /** Lets the page's "Upload a file" button open the file picker. */
  fileInput: RefObject<HTMLInputElement | null>;
  onUploaded: () => Promise<void>;
  onUnauthorized: () => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [artist, setArtist] = useState('');
  const [permitted, setPermitted] = useState(false);
  const [dragging, setDragging] = useState(false);
  /** Share sent, 0 to 1; null when not uploading. */
  const [sent, setSent] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<{ id: string; title: string; duplicate: boolean } | null>(null);
  const busy = sent !== null;

  function choose(next: File | undefined) {
    if (!next || busy) return;
    const before = file && namesFromFile(file.name);
    const names = namesFromFile(next.name);
    // Keep what the host typed; replace only what came from the last file.
    if (!title || title === before?.title) setTitle(names.title);
    if (!artist || artist === before?.artist) setArtist(names.artist);
    setFile(next);
    setError(null);
    setAdded(null);
  }

  function drop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    choose(event.dataTransfer.files[0]);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!file) return setError('Choose an audio file first.');
    setError(null);
    setSent(0);
    try {
      const form = new FormData();
      form.set('title', title.trim());
      if (artist.trim()) form.set('artist', artist.trim());
      form.set('permissionConfirmed', String(permitted));
      const durationMs = await audioDurationMs(file);
      if (durationMs) form.set('durationMs', String(durationMs));
      form.set('audio', file);
      const { song, duplicate } = await api.upload(form, setSent);
      await onUploaded();
      setAdded({ id: song.id, title: song.title, duplicate });
      setFile(null);
      setTitle('');
      setArtist('');
      setPermitted(false);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) onUnauthorized();
      else if (caught instanceof ApiError && caught.status === 413) setError('This file is larger than the server accepts.');
      else setError(caught instanceof Error ? caught.message : 'Something went wrong');
    } finally {
      setSent(null);
    }
  }

  return (
    <form className="k-upload" onSubmit={(event) => void submit(event)} aria-labelledby="k-upload-title">
      <div className="k-upload__head">
        <p className="k-micro k-library__kicker">Upload a file</p>
        <h2 id="k-upload-title" className="k-heading">Add your own audio</h2>
        <p className="k-upload__body">For songs that aren’t on YouTube. The vocals are removed and lyrics searched the same way.</p>
      </div>
      <label
        className="k-drop"
        data-dragging={dragging || undefined}
        data-disabled={busy || undefined}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={drop}
      >
        <input
          ref={fileInput}
          type="file"
          accept="audio/*"
          className="k-visually-hidden"
          aria-label="Audio file"
          disabled={busy}
          onChange={(event) => {
            choose(event.target.files?.[0]);
            // So picking the same file again still counts as a change.
            event.target.value = '';
          }}
        />
        <span className="k-drop__glyph" aria-hidden>
          <FileMusic size={20} />
        </span>
        <span className="k-drop__name">{file ? file.name : 'Choose a file or drop it here'}</span>
        <span className="k-drop__meta">{file ? `${fileFacts(file)} · drop another file to replace` : 'One song at a time'}</span>
      </label>
      <TextField label="Title" icon={Music} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Song title" required maxLength={500} disabled={busy} />
      <TextField label="Artist (optional)" icon={MicVocal} value={artist} onChange={(event) => setArtist(event.target.value)} placeholder="Who sings it?" maxLength={500} disabled={busy} />
      <label className="k-check">
        <input type="checkbox" checked={permitted} onChange={(event) => setPermitted(event.target.checked)} required disabled={busy} />
        <span>I have the right to upload and process this audio.</span>
      </label>
      {error && <p className="k-library__error" role="alert">{error}</p>}
      <Button type="submit" tone="primary" icon={Upload} block loading={busy}>
        {sent === null ? 'Upload and prepare' : sent < 1 ? `Uploading… ${Math.round(sent * 100)}%` : 'Saving…'}
      </Button>
      {added && (
        <p className="k-upload__added" role="status">
          <CircleCheck size={14} aria-hidden />
          <span>
            {added.duplicate ? 'Already in the library: ' : 'Added '}
            <Link to={`/songs/${added.id}`}>{added.title}</Link>
            {added.duplicate ? '.' : '. It’s ready once the vocals are removed.'}
          </span>
        </p>
      )}
      <p className="k-upload__note">
        <Info size={14} aria-hidden />
        MP3, FLAC, WAV, OGG or M4A, up to 100 MB. A file already in the library is reused, not stored twice.
      </p>
    </form>
  );
}
