import { Link2 } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Dialog, TextField } from '../ui';

/**
 * Copies a party's join link. Browsers only allow that on HTTPS and localhost;
 * elsewhere `dialog` shows the link, selected, to copy by hand.
 */
export function useCopyLink(): { copied: boolean; copy: (url: string) => Promise<void>; dialog: ReactNode } {
  const [copied, setCopied] = useState(false);
  const [byHand, setByHand] = useState<string | null>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setByHand(url);
    }
  };
  const close = () => setByHand(null);
  const dialog = (
    <Dialog open={byHand !== null} icon={Link2} title="Copy the join link" confirmLabel="Done" cancelLabel={null} onConfirm={close} onCancel={close}>
      This browser doesn’t let the app copy for you here. Copy the link below and send it to your guests.
      <TextField className="k-copy-link" label="Join link" value={byHand ?? ''} readOnly autoFocus onFocus={(event) => event.target.select()} />
    </Dialog>
  );
  return { copied, copy, dialog };
}
