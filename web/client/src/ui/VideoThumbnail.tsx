import { Artwork } from './Artwork';
import './VideoThumbnail.css';

type VideoThumbnailProps = {
  src?: string | null;
  /** Picks the generated cover when there is no image, e.g. the video id. */
  seed: string;
  /** Length shown in the corner, like `3:47`. */
  duration?: string;
  /** Width in pixels; the height follows at 16:9. */
  width?: number;
};

/** A search result's 16:9 picture with its length in the corner. */
export function VideoThumbnail({ src, seed, duration, width = 128 }: VideoThumbnailProps) {
  return (
    <span className="k-video">
      <Artwork src={src} seed={seed} size={width} aspect={16 / 9} radius={6} />
      {duration && <span className="k-video__duration">{duration}</span>}
    </span>
  );
}
