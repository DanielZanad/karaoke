import { Minus, Plus, SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import type { PartySettings } from '../api';
import type { OpenParty } from '../party/PartyContext';
import { Dialog, IconButton, Toggle } from '../ui';

const DEFAULT_LIMIT = 3;
const MAX_LIMIT = 20;

/** The party's rules. Mounted when opened, so it starts from the current ones. */
export function RulesDialog({ party, settings, onClose }: { party: OpenParty; settings: PartySettings; onClose: () => void }) {
  const [duplicates, setDuplicates] = useState(settings.allowDuplicateRequests);
  const [limit, setLimit] = useState(settings.maxQueuedPerParticipant);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    setBusy(true);
    setError(null);
    try {
      await party.partyApi.updateParty(party.partyId, { allowDuplicateRequests: duplicates, maxQueuedPerParticipant: limit });
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Something went wrong');
      setBusy(false);
    }
  }
  return (
    <Dialog open icon={SlidersHorizontal} title="Party rules" confirmLabel="Save" busy={busy} onConfirm={() => void save()} onCancel={onClose}>
      <span className="k-rules">
        <span className="k-rules__row">
          <span>Allow the same song twice</span>
          <Toggle checked={duplicates} onCheckedChange={setDuplicates} label="Allow the same song twice" />
        </span>
        <span className="k-rules__row">
          <span>Limit songs per guest</span>
          <Toggle checked={limit !== null} onCheckedChange={(on) => setLimit(on ? DEFAULT_LIMIT : null)} label="Limit songs per guest" />
        </span>
        {limit !== null && (
          <span className="k-rules__row">
            <span>Waiting songs each guest may have</span>
            <span className="k-rules__stepper" role="group" aria-label="Waiting songs each guest may have">
              <IconButton tone="secondary" icon={Minus} label="One fewer" disabled={limit <= 1} onClick={() => setLimit(limit - 1)} />
              <output aria-live="polite">{limit}</output>
              <IconButton tone="secondary" icon={Plus} label="One more" disabled={limit >= MAX_LIMIT} onClick={() => setLimit(limit + 1)} />
            </span>
          </span>
        )}
        <span>The limit counts songs guests add themselves, not the ones you add for them. Songs already waiting stay.</span>
        {error && <span className="k-host__dialog-error" role="alert">{error}</span>}
      </span>
    </Dialog>
  );
}
