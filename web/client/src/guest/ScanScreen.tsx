import { X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { IconButton } from '../ui';
import { codeFromScan } from './guest';
import { openQrReader } from './qrReader';

const SCAN_EVERY_MS = 150;

function cameraProblem(error: unknown): string {
  const name = error instanceof DOMException ? error.name : '';
  if (name === 'NotAllowedError') return 'The camera is blocked for this site. Allow it in the browser, or type the code.';
  if (name === 'NotFoundError') return 'No camera was found. Type the code instead.';
  return 'The camera couldn’t be opened. Type the code, or scan with your phone’s camera app.';
}

/** Reads the QR code on the TV with the phone's camera. The picture never leaves the phone. */
export default function ScanScreen({ onCode, onClose }: { onCode: (code: string) => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const found = useRef(onCode);
  found.current = onCode;
  const [problem, setProblem] = useState<string | null>(null);
  const [hint, setHint] = useState('Point the camera at the QR code on the TV');

  useEffect(() => dialog.current?.showModal(), []);
  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | null = null;
    let timer = 0;
    async function scan() {
      // Plain http has no camera access at all.
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('No camera access');
      const opened = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      if (stopped || !video.current) return opened.getTracks().forEach((track) => track.stop());
      stream = opened;
      video.current.srcObject = stream;
      await video.current.play();
      const read = await openQrReader();
      const look = async () => {
        if (stopped || !video.current) return;
        const text = await read(video.current).catch(() => null);
        if (stopped) return;
        const code = text === null ? null : codeFromScan(text);
        if (code) return found.current(code);
        if (text !== null) setHint('That QR code isn’t a party’s. Use the one on the TV.');
        timer = window.setTimeout(() => void look(), SCAN_EVERY_MS);
      };
      void look();
    }
    scan().catch((error: unknown) => !stopped && setProblem(cameraProblem(error)));
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  return (
    <dialog ref={dialog} className="k-scan" aria-label="Scan the party’s QR code" onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <video ref={video} className="k-scan__video" playsInline muted />
      {!problem && <span className="k-scan__frame" aria-hidden />}
      <IconButton tone="secondary" icon={X} label="Stop scanning" className="k-scan__close" onClick={onClose} />
      <p className="k-scan__text" role={problem ? 'alert' : 'status'}>{problem ?? hint}</p>
    </dialog>
  );
}
