import {
  AudioWaveform,
  Ban,
  CircleCheck,
  Clock3,
  Download,
  LoaderCircle,
  Lock,
  MicOff,
  Pause,
  Radio,
  TriangleAlert,
  WifiOff,
  type LucideIcon,
} from 'lucide-react';
import { cx } from './cx';
import { BADGE_LABELS, type BadgeStatus } from './logic';
import './StatusBadge.css';

const ICONS: Record<BadgeStatus, LucideIcon> = {
  ready: CircleCheck,
  processing: AudioWaveform,
  downloading: Download,
  queued: Clock3,
  failed: TriangleAlert,
  unavailable: Ban,
  live: Radio,
  paused: Pause,
  muted: MicOff,
  connecting: LoaderCircle,
  offline: WifiOff,
  closed: Lock,
};

type StatusBadgeProps = {
  status: BadgeStatus;
  /** Replaces the status's default wording. */
  label?: string;
  icon?: LucideIcon;
  className?: string;
};

/** Small monospace status chip: ready, processing, live, muted, failed… */
export function StatusBadge({ status, label, icon, className }: StatusBadgeProps) {
  const Icon = icon ?? ICONS[status];
  return (
    <span className={cx('k-badge', `k-badge--${status}`, className)}>
      <Icon className={cx(status === 'connecting' && 'k-spin')} size={12} aria-hidden />
      <span>{label ?? BADGE_LABELS[status]}</span>
    </span>
  );
}
