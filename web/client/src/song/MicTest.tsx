import { Mic, MicOff, X } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { MAX_MIC_VOLUME } from '../rtc/hostMic';
import { LevelWords } from '../rtc/LevelWords';
import { meterPosition } from '../rtc/meters';
import { Button, IconButton, LevelMeter, Slider } from '../ui';
import { useDismiss } from '../ui/useDismiss';
import type { MicTest as MicTestState } from './useMicTest';

/**
 * Lets the host try this computer's microphone over the song. Closing the
 * panel keeps the mic on, to sing with the lyrics in view.
 */
export function MicTest({ mic, partyMicOn }: { mic: MicTestState; partyMicOn: boolean }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const title = useId();
  const hide = () => {
    setOpen(false);
    // Read by now; it shouldn't be there the next time.
    mic.clearError();
  };
  useDismiss(root, open, hide);
  const close = () => {
    hide();
    root.current?.querySelector<HTMLElement>('[aria-expanded]')?.focus();
  };
  const percent = `${Math.round(mic.volume * 100)}%`;
  return (
    <div className="k-mictest" ref={root}>
      <Button
        tone={mic.on ? 'primary' : 'secondary'}
        icon={Mic}
        block
        loading={mic.busy && !open}
        aria-expanded={open}
        title={mic.on ? 'Microphone settings' : 'Sing over the song and hear yourself'}
        onClick={() => {
          if (open) return hide();
          if (!mic.on) mic.turnOn();
          setOpen(true);
        }}
      >
        {mic.on ? 'Mic on' : 'Test my mic'}
      </Button>
      {open && (
        <div className="k-mictest__panel" role="group" aria-labelledby={title}>
          <div className="k-mictest__head">
            <h2 id={title}>Microphone test</h2>
            <IconButton icon={X} label="Close the microphone test" onClick={close} />
          </div>
          {mic.error && <p className="k-mictest__error" role="alert">{mic.error}</p>}
          {mic.busy && !mic.on && <p role="status">Allow the microphone in your browser…</p>}
          {mic.on && (
            <>
              <p>Play the song and sing: you hear yourself as the party will.</p>
              <div className="k-mictest__level">
                <p className="k-micro">Input level<LevelWords read={mic.rms} /></p>
                <LevelMeter label="Your microphone level" read={() => meterPosition(mic.rms())} />
              </div>
              <div className="k-deck__fader">
                <span className="k-micro" aria-hidden>Mic volume</span>
                <span className="k-deck__percent" aria-hidden>{percent}</span>
                <Slider label="Mic volume" max={MAX_MIC_VOLUME} value={mic.volume} valueText={percent} onValueChange={mic.setVolume} />
              </div>
              {mic.devices.length > 1 && (
                <label className="k-mictest__device">
                  <span className="k-micro">Microphone</span>
                  <select value={mic.deviceId ?? ''} disabled={mic.busy} onChange={(event) => mic.choose(event.target.value)}>
                    {mic.devices.map((device) => <option key={device.deviceId} value={device.deviceId}>{device.label}</option>)}
                  </select>
                </label>
              )}
              {partyMicOn && <p className="k-mictest__warning">This mic is also on in your party, so you hear it twice.</p>}
              <p className="k-mictest__note">If it whistles, lower the volume or use headphones. The party’s mixer keeps this microphone and volume.</p>
            </>
          )}
          {mic.on ? (
            <Button icon={MicOff} block onClick={() => { mic.turnOff(); close(); }}>Turn off the mic</Button>
          ) : (
            !mic.busy && <Button tone="primary" icon={Mic} block onClick={mic.turnOn}>Try again</Button>
          )}
        </div>
      )}
    </div>
  );
}
