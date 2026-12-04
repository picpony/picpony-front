import { getAboutQrGeometry, type AboutQrItem } from './aboutQrData';

/**
 * Theme-adaptive vector QR artwork for `/about`.
 *
 * Every fill resolves live CSS custom properties (`--qr-*`) from the enclosing `.about-qr-scope`,
 * so light/dark switches, character palettes, `sky` time phases, harmony modes and Windows forced
 * colours update in place with zero re-encoding.
 */
export default function AboutQrArtwork({ item, className = '' }: { item: AboutQrItem; className?: string }) {
  const g = getAboutQrGeometry(item);
  const haloXY = g.center - g.haloSize / 2;
  const badgeXY = g.center - g.badgeSize / 2;

  return (
    <svg
      viewBox={`0 0 ${g.viewBox} ${g.viewBox}`}
      role="img"
      aria-label={`${item.title}二维码`}
      shapeRendering="geometricPrecision"
      className={className || 'block size-full'}
    >
      <rect width={g.viewBox} height={g.viewBox} style={{ fill: 'var(--qr-paper)' }} />
      <path d={g.dataPath} style={{ fill: 'var(--qr-ink)' }} />
      <path d={g.eyeRingPath} fillRule="evenodd" style={{ fill: 'var(--qr-eye-ring)' }} />
      <path d={g.eyeCorePath} style={{ fill: 'var(--qr-eye-core)' }} />
      <rect
        x={haloXY}
        y={haloXY}
        width={g.haloSize}
        height={g.haloSize}
        rx={g.haloRx}
        style={{ fill: 'var(--qr-paper)' }}
      />
      <rect
        x={badgeXY}
        y={badgeXY}
        width={g.badgeSize}
        height={g.badgeSize}
        rx={g.badgeRx}
        style={{ fill: 'var(--qr-badge-bg)' }}
      />
      <g
        transform={`translate(${g.iconOffsetX} ${g.iconOffsetY}) scale(${g.iconScale})`}
        style={
          g.emblemStroke > 0
            ? { fill: 'var(--qr-badge-fg)', stroke: 'var(--qr-badge-fg)' }
            : { fill: 'var(--qr-badge-fg)' }
        }
        strokeWidth={g.emblemStroke > 0 ? g.emblemStroke : undefined}
        strokeLinejoin={g.emblemStroke > 0 ? 'round' : undefined}
        strokeLinecap={g.emblemStroke > 0 ? 'round' : undefined}
      >
        <path d={g.emblemPath} />
      </g>
    </svg>
  );
}
