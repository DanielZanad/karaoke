import { useState } from 'react';
import { cx } from './cx';
import { artworkBackground } from './logic';
import './Artwork.css';

type ArtworkProps = {
  /** Cover image, such as a YouTube thumbnail. */
  src?: string | null;
  /** Picks the generated cover when there is no image (or it fails to load), e.g. the song id. */
  seed: string;
  /** Size in pixels (square). */
  size?: number;
  radius?: number | string;
  /** Alternative text; empty (decorative) by default, since a title is usually shown next to it. */
  alt?: string;
  className?: string;
};

/** Square song cover: the thumbnail, or a generated gradient for uploads. */
export function Artwork({ src, seed, size = 48, radius, alt = '', className }: ArtworkProps) {
  const [failed, setFailed] = useState<string | null>(null);
  const showImage = Boolean(src) && failed !== src;
  return (
    <span
      className={cx('k-art', className)}
      style={{ width: size, height: size, borderRadius: radius, background: artworkBackground(seed) }}
      {...(!showImage && alt ? { role: 'img', 'aria-label': alt } : {})}
    >
      {showImage && (
        <img
          className="k-art__image"
          src={src ?? undefined}
          alt={alt}
          loading="lazy"
          decoding="async"
          onError={() => setFailed(src ?? null)}
        />
      )}
    </span>
  );
}
