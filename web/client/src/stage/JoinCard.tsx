import { Check, Link2, TriangleAlert } from 'lucide-react';
import QRCode from 'qrcode';
import { useEffect, useId, useRef, useState } from 'react';
import type { PartyInfo } from '../api';
import { useJoinLink, type JoinLink } from '../party/joinUrl';
import { spacedCode } from '../shell/format';
import { Button } from '../ui';
import { useDismiss } from '../ui/useDismiss';
import { joinAddress } from './stage';

function Qr({ url, size }: { url: string; size: number }) {
  const [image, setImage] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(url, { margin: 2, width: size * 2, color: { dark: '#101210', light: '#f5f7f5' } }).then(
      (next) => !cancelled && setImage(next),
      () => !cancelled && setImage(null),
    );
    return () => {
      cancelled = true;
    };
  }, [url, size]);
  return <span className="k-qr" style={{ width: size, height: size }}>{image && <img src={image} alt={`QR code for ${url}`} width={size} height={size} />}</span>;
}

function Code({ code }: { code: string }) {
  return <span className="k-join-card__code" aria-label={`Party code ${code.split('').join(' ')}`}>{spacedCode(code)}</span>;
}

const scanText = (link: JoinLink | null) => `Scan or go to ${link ? joinAddress(link.url) : '…'}`;

export function useCopied(): [boolean, (text: string) => Promise<void>] {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      // No clipboard (plain HTTP on another device): let the host copy it by hand.
      window.prompt('Copy the join link:', text);
    }
  };
  return [copied, copy];
}

/** How guests join: the code, and a small QR code that opens into one a phone can scan from the couch. */
export function JoinCard({ party }: { party: PartyInfo }) {
  const link = useJoinLink(party.roomCode, party.joinUrl);
  const [open, setOpen] = useState(false);
  const [copied, copy] = useCopied();
  const root = useRef<HTMLDivElement>(null);
  const panel = useId();
  useDismiss(root, open, () => setOpen(false));
  return (
    <div className="k-join-card-wrap" ref={root}>
      <button
        type="button"
        className="k-join-card"
        aria-expanded={open}
        aria-controls={panel}
        title="Show a larger QR code"
        onClick={() => setOpen(!open)}
      >
        <span className="k-join-card__text">
          <span className="k-micro">{scanText(link)}</span>
          <Code code={party.roomCode} />
        </span>
        {link && <Qr url={link.url} size={64} />}
      </button>
      {open && (
        <div className="k-pop k-join-pop" id={panel} role="group" aria-label="Join the party">
          {link && <Qr url={link.url} size={248} />}
          <p className="k-join-pop__url">{link?.url}</p>
          {link && (
            <Button icon={copied ? Check : Link2} block onClick={() => void copy(link.url)}>
              {copied ? 'Copied' : 'Copy join link'}
            </Button>
          )}
        </div>
      )}
      {link?.warning && (
        <p className="k-join-card__warning"><TriangleAlert size={12} aria-hidden />{link.warning}</p>
      )}
    </div>
  );
}

/** The large card of the TV stage. */
export function TvJoinCard({ party }: { party: PartyInfo }) {
  const link = useJoinLink(party.roomCode, party.joinUrl);
  return (
    <div className="k-join-card k-join-card--tv">
      <span className="k-join-card__text">
        <span className="k-micro">{scanText(link)}</span>
        <Code code={party.roomCode} />
      </span>
      {link && <Qr url={link.url} size={176} />}
    </div>
  );
}
