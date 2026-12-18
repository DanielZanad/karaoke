/**
 * Development-only gallery of the design-system components (`/dev/ui`), each
 * section next to its export from docs/design.pen. Vite drops this module
 * from production builds (see App.tsx).
 */
import { ListMusic, LibraryBig, Mic, Plus, Power, RotateCcw, SkipForward, Trash2, UserRound, PartyPopper, MonitorPlay, Music } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import {
  Artwork,
  Avatar,
  Button,
  Chip,
  CodeField,
  Dialog,
  ErrorBanner,
  IconButton,
  LevelMeter,
  Loading,
  NavItem,
  PageProblem,
  PlayButton,
  SearchField,
  SkeletonRows,
  Slider,
  StatusBadge,
  TextField,
  Toggle,
  type BadgeStatus,
  type ButtonTone,
  VideoThumbnail,
} from '../ui';
import controls from './design/controls.webp';
import foundations from './design/foundations.webp';
import musicComponents from './design/music-components.webp';
import shellComponents from './design/shell-components.webp';
import './UiGallery.css';

const COLORS = [
  'bg', 'bg-2', 'surface', 'surface-2', 'border', 'border-strong',
  'green', 'green-2', 'green-muted', 'green-a14', 'green-a40', 'muted-a10',
  'text', 'text-2', 'text-3', 'white-a08', 'amber', 'red',
];
const STATES = ['default', 'hover', 'active', 'disabled', 'loading'] as const;
type State = (typeof STATES)[number];
const BUTTON_SAMPLES: Array<[ButtonTone, string, typeof Plus]> = [
  ['primary', 'Add to queue', Plus],
  ['secondary', 'Choose lyrics', ListMusic],
  ['ghost', 'Reset', RotateCcw],
  ['danger', 'Remove', Trash2],
];
const BADGES: BadgeStatus[] = [
  'ready', 'processing', 'downloading', 'queued', 'failed', 'unavailable',
  'live', 'paused', 'muted', 'connecting', 'offline', 'closed',
];

const stateProps = (state: State) => ({
  'data-hover': state === 'hover' ? '' : undefined,
  pressed: state === 'active' ? true : undefined,
  disabled: state === 'disabled',
  loading: state === 'loading',
});

function Section({ title, image, children }: { title: string; /** Absent for pieces the design doesn't draw. */ image?: string; children: ReactNode }) {
  const [showDesign, setShowDesign] = useState(Boolean(image));
  return (
    <section className="gallery__section">
      <header className="gallery__head">
        <h2 className="k-title">{title}</h2>
        {image && (
          <Button tone="ghost" pressed={showDesign} onClick={() => setShowDesign(!showDesign)}>
            Design reference
          </Button>
        )}
      </header>
      <div className={showDesign ? 'gallery__compare' : undefined}>
        <div className="gallery__live">{children}</div>
        {showDesign && <img className="gallery__design" src={image} alt={`${title} in docs/design.pen`} />}
      </div>
    </section>
  );
}

function Label({ children }: { children: ReactNode }) {
  return <p className="k-micro gallery__label">{children}</p>;
}

export default function UiGallery() {
  const [search, setSearch] = useState('mr brightside');
  const [code, setCode] = useState('K7');
  const [toggle, setToggle] = useState(true);
  const [volume, setVolume] = useState(0.72);
  const [name, setName] = useState('Bia');
  const [dialog, setDialog] = useState<'danger' | 'default' | null>(null);
  const [playing, setPlaying] = useState(false);
  const [chip, setChip] = useState(0);
  const live = () => 0.55 + 0.35 * Math.sin(performance.now() / 180) * Math.sin(performance.now() / 530);

  return (
    <main className="k-root gallery">
      <header className="gallery__intro">
        <p className="k-micro gallery__kicker">Design system · stage 6.1 · development only</p>
        <h1 className="k-display">Components</h1>
        <p className="k-body gallery__lead">
          Built from <code>src/ui</code>, next to the matching frame exported from <code>docs/design.pen</code>.
          Hover, pressed and loading looks are forced here; on real screens they follow the pointer and the app state.
        </p>
      </header>

      <Section title="Foundations" image={foundations}>
        <Label>Colour</Label>
        <div className="gallery__swatches">
          {COLORS.map((color) => (
            <div key={color} className="gallery__swatch">
              <span style={{ background: `var(--${color})` }} />
              <code className="k-micro">--{color}</code>
            </div>
          ))}
        </div>
        <Label>Type</Label>
        <div className="gallery__stack">
          <p className="k-display">Satellite Hearts</p>
          <p className="k-title">Friday Night Karaoke</p>
          <p className="k-heading">Up next in the queue</p>
          <p className="k-body gallery__muted">Guests join from their phones and sing through their own microphones.</p>
          <p className="k-caption gallery__muted">Mira Vale · Night Swim · 2024</p>
          <p className="k-micro gallery__green-muted">Karaoke design system · v1.0</p>
          <p className="k-readout gallery__green">01:12.40 +4.80 s</p>
        </div>
        <Label>Elevation</Label>
        <div className="gallery__row">
          <div className="gallery__elevation">Flat</div>
          <div className="gallery__elevation gallery__elevation--raised">Raised</div>
          <div className="gallery__elevation gallery__elevation--glow">Glow</div>
        </div>
      </Section>

      <Section title="Buttons & controls" image={controls}>
        <Label>Button · tone × state</Label>
        <div className="gallery__grid gallery__grid--5">
          {BUTTON_SAMPLES.map(([tone, text, icon]) =>
            STATES.map((state) => (
              <Button key={tone + state} tone={tone} icon={icon} {...stateProps(state)}>
                {state === 'loading' ? 'Working…' : text}
              </Button>
            )),
          )}
        </div>
        <Label>Icon button · play button</Label>
        <div className="gallery__row gallery__row--top">
          <div className="gallery__grid gallery__grid--4">
            {(['ghost', 'secondary', 'primary'] as const).map((tone) =>
              STATES.filter((state) => state !== 'loading').map((state) => (
                <IconButton key={tone + state} tone={tone} icon={SkipForward} label="Next song" {...stateProps(state)} />
              )),
            )}
          </div>
          <div className="gallery__row">
            <PlayButton playing={false} />
            <PlayButton playing />
            <PlayButton playing={false} data-hover="" />
            <PlayButton playing={false} loading />
            <PlayButton playing={false} disabled />
            <PlayButton playing={playing} size="small" onClick={() => setPlaying(!playing)} />
          </div>
        </div>
        <Label>Input · search · toggle · code</Label>
        <div className="gallery__row gallery__row--top">
          <div className="gallery__stack gallery__fields">
            <TextField label="Your name" icon={UserRound} placeholder="How the host will see you" hint="Shown on the stage when it is your turn." />
            <TextField label="Your name" icon={UserRound} value={name} onChange={(event) => setName(event.target.value)} hint="Shown on the stage when it is your turn." autoFocus />
            <TextField label="Your name" icon={UserRound} defaultValue="Bia Ramos" hint="Shown on the stage when it is your turn." />
            <TextField label="Your name" icon={UserRound} defaultValue="B" error="Use at least 2 characters." />
            <TextField label="Your name" icon={UserRound} placeholder="Locked while you sing" hint="Shown on the stage when it is your turn." disabled />
          </div>
          <div className="gallery__stack gallery__search">
            <SearchField label="Search YouTube" value="" onValueChange={() => undefined} placeholder="Search YouTube for a song, artist or video" source={{ label: 'YouTube', icon: MonitorPlay }} shortcut={null} />
            <SearchField label="Search YouTube" value={search} onValueChange={setSearch} source={{ label: 'YouTube', icon: MonitorPlay }} />
            <SearchField label="Search YouTube" value="mr brightside" onValueChange={() => undefined} loading source={{ label: 'YouTube', icon: MonitorPlay }} shortcut={null} />
            <div className="gallery__row">
              <Toggle checked={toggle} onCheckedChange={setToggle} label="Allow the same song twice" />
              <Toggle checked={false} onCheckedChange={() => undefined} label="Off" />
              <Toggle checked={false} onCheckedChange={() => undefined} label="Disabled" disabled />
            </div>
            <div className="gallery__codes">
              <CodeField label="Party code" value={code} onValueChange={setCode} />
              <CodeField label="Wrong party code" value="K7QX4Z" onValueChange={() => undefined} error readOnly />
            </div>
          </div>
        </div>
        <Label>Filter chip</Label>
        <div className="gallery__row">
          {['All results', 'Official videos', 'Lyric videos'].map((label, index) => (
            <Chip key={label} selected={chip === index} onClick={() => setChip(index)}>{label}</Chip>
          ))}
          {['All 24', 'Ready 21', 'Failed 1'].map((label, index) => (
            <Chip key={label} size="micro" selected={chip === index} onClick={() => setChip(index)}>{label}</Chip>
          ))}
        </div>
        <Label>Navigation item · status badge · level meter</Label>
        <div className="gallery__row gallery__row--top">
          <div className="gallery__stack gallery__nav">
            <NavItem icon={LibraryBig} label="Library" count={24} href="#library" />
            <NavItem icon={LibraryBig} label="Library" count={24} href="#library" data-hover="" />
            <NavItem icon={LibraryBig} label="Library" count={24} href="#library" selected />
          </div>
          <div className="gallery__stack gallery__badges">
            {BADGES.map((status) => (
              <StatusBadge key={status} status={status} />
            ))}
          </div>
          <div className="gallery__stack gallery__meters">
            <LevelMeter label="Level, mid" level={15 / 24} />
            <LevelMeter label="Level, idle" level={0} />
            <LevelMeter label="Level, low" level={7 / 24} />
            <LevelMeter label="Level, peak" level={23 / 24} />
            <LevelMeter label="Live level" read={live} />
          </div>
        </div>
      </Section>

      <Section title="Music components" image={musicComponents}>
        <Label>Avatar</Label>
        <div className="gallery__row">
          {['Bia Ramos', 'Jonas Weber', 'Mei Tanaka', 'Rafa Costa', 'Lucas Nunes', 'Sara Kim', 'Alex'].map((person) => (
            <Avatar key={person} name={person} />
          ))}
          <Avatar name="Bia Ramos" size={64} />
        </div>
        <Label>Artwork (generated for uploads)</Label>
        <div className="gallery__row">
          {['satellite-hearts', 'since-u-been-gone', 'dancing-queen', 'toxic', 'valerie', 'mr-brightside', 'bohemian'].map((seed) => (
            <Artwork key={seed} seed={seed} size={64} />
          ))}
          <Artwork seed="cover" size={120} />
          <VideoThumbnail seed="video" duration="3:47" />
        </div>
        <Label>Slider</Label>
        <div className="gallery__row gallery__slider">
          <Music size={16} aria-hidden />
          <Slider label="Music volume" value={volume} onValueChange={setVolume} valueText={`${Math.round(volume * 100)} percent`} />
          <span className="k-micro">{Math.round(volume * 100)}%</span>
        </div>
      </Section>

      <Section title="Shell components" image={shellComponents}>
        <Label>Dialog</Label>
        <div className="gallery__row">
          <Button tone="danger" icon={Trash2} onClick={() => setDialog('danger')}>
            Remove “Toxic”…
          </Button>
          <Button tone="secondary" icon={PartyPopper} onClick={() => setDialog('default')}>
            Start a party…
          </Button>
        </div>
        <Dialog
          open={dialog === 'danger'}
          tone="danger"
          icon={Trash2}
          title="Remove “Toxic” from the queue?"
          confirmLabel="Remove song"
          cancelLabel="Keep it"
          onConfirm={() => setDialog(null)}
          onCancel={() => setDialog(null)}
        >
          It was Jonas’s pick, 4th in line. Everyone after moves up one place.
        </Dialog>
        <Dialog
          open={dialog === 'default'}
          icon={Mic}
          title="Start “Saturday singalong”?"
          confirmLabel="Start party"
          confirmIcon={Power}
          onConfirm={() => setDialog(null)}
          onCancel={() => setDialog(null)}
        >
          Guests can join with the code as soon as it opens.
        </Dialog>
      </Section>

      <Section title="Loading & problems">
        <Label>Skeleton rows · Error banner · Page problem</Label>
        <Loading label="Loading the songs…"><SkeletonRows count={3} /></Loading>
        <ErrorBanner onRetry={() => new Promise((done) => window.setTimeout(done, 1200))}>The songs could not be loaded. The server had a problem. Try again in a moment.</ErrorBanner>
        <PageProblem title="The song could not be loaded" text="The server had a problem. Try again in a moment." onRetry={() => undefined}>
          <Button>Back to the library</Button>
        </PageProblem>
      </Section>
    </main>
  );
}
