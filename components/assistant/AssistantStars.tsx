import { cn } from '@/lib/utils';
import styles from './AssistantStars.module.css';

/** Four-pointed sparkle centred in a 100-unit box, concave sides between the four points. */
const STAR_PATH = 'M50 21C52 40 60 48 79 50C60 52 52 60 50 79C48 60 40 52 21 50C40 48 48 40 50 21Z';

interface AssistantStarsProps {
  /** Freeze the loop while the enclosing panel is closed or exiting. */
  paused?: boolean;
  className?: string;
}

/**
 * Decorative "彩彩 AI is working" glyph: a large four-pointed star bottom-left and a small one
 * top-right. The large star turns 90° into the small slot while shrinking, the small star turns
 * another 90° towards the top-right corner and disappears, and a new large star spins into the
 * vacated bottom-left slot. The strip's live text already announces the status.
 */
export default function AssistantStars({ paused = false, className = '' }: AssistantStarsProps) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        styles.root,
        'relative inline-block size-5 shrink-0 text-primary-ink',
        paused && styles.paused,
        className,
      )}
    >
      {[0, 1, 2].map((index) => (
        <span key={index} className={styles.star}>
          <svg viewBox="0 0 100 100" focusable="false" className="block size-full">
            <path d={STAR_PATH} fill="currentColor" />
          </svg>
        </span>
      ))}
    </span>
  );
}
