import type { PALETTES } from '@/lib/generated/themeColors';

export type Season = Extract<(typeof PALETTES)[number], { limited: true }>['id'];

/** The same two-ink cutout hangs from the app bar and the corresponding palette card.
 * The bar inherits its ink; a card must supply its own even when another palette is active. */
export default function SeasonalPendant({
  season,
  ink = 'currentColor',
  foil = 'var(--seasonal-foil)',
  paper = 'var(--md-sys-color-primary)',
}: {
  season: Season;
  ink?: string;
  foil?: string;
  paper?: string;
}) {
  return (
    <svg aria-hidden="true" className="seasonal-pendant" data-season={season} viewBox="0 0 96 64" fill={ink}>
      <path stroke={foil} strokeWidth="1.3" d="M48 0v15" />
      {season === 'christmas' ? (
        <>
          {/* The fir cutouts share the spacing and stagger of the New Year strings. */}
          <path d="M16 0v19M80 0v8" stroke={foil} strokeWidth="1.3" />
          {[16, 80].map((x, i) => (
            <g key={x} transform={`translate(${x} ${i ? 8 : 19})`}>
              <circle cy="-1.5" r="2.3" fill={foil} />
              <rect x="-2" y="21" width="4" height="6" rx="1" fill={foil} />
              <path d="M0 0Q-2 4.5-6 9l3-.3q-2 4-5 7l3.3-.3Q-7 19-10 22q10 3.5 20 0-3-3-5.3-6.6l3.3.3q-3-3-5-7l3 .3Q2 4.5 0 0Z" />
              <path d="M-3 8.7q3 1.5 6 0M-5 15.4q5 2 10 0" fill="none" stroke={paper} strokeWidth="1.5" />
            </g>
          ))}
          {/* The open centre keeps the crystal legible at half size. */}
          <path
            d="M48 12C33 16 36-1 48 12 60-1 63 16 48 12Z"
            fill="none"
            stroke={foil}
            strokeWidth="2"
            strokeLinejoin="round"
          />
          <rect x="42" y="15" width="12" height="6" rx="2" fill={foil} />
          <circle cx="48" cy="37" r="18.5" />
          <g fill="none" stroke={paper}>
            <circle cx="48" cy="37" r="16" strokeWidth="1.25" opacity=".32" />
            <g strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M48 32.4 52 34.7v4.6l-4 2.3-4-2.3v-4.6Z" />
              {[0, 60, 120].map((angle) => (
                <path
                  key={angle}
                  transform={`rotate(${angle} 48 37)`}
                  d="M48 24v8.4M44.5 25.5l3.5 3.5 3.5-3.5M48 41.6V50m-3.5-1.5L48 45l3.5 3.5"
                />
              ))}
            </g>
          </g>
        </>
      ) : (
        <>
          <path fill={foil} d="M48 5l3 4-3 4-3-4z" />
          {/* Staggered strings of paired crackers flank the pleated silk lantern. */}
          {[16, 80].map((x, i) => (
            <g key={x} transform={`translate(${x} ${i ? -9 : 4})`}>
              <path d="M0-4V37m-3 5 3-5 3 5m-3-5v6" fill="none" stroke={foil} strokeWidth="1.3" strokeLinecap="round" />
              {(i ? [12, 24] : [0, 12, 24]).map((y) => (
                <g key={y} transform={`translate(0 ${y})`}>
                  <path d="M-4 2 0 0l4 2" stroke={foil} strokeWidth="1.3" fill="none" />
                  <rect x="-5.4" y="3" width="5" height="9.5" rx="1" transform="rotate(26)" />
                  <rect x=".4" y="3" width="5" height="9.5" rx="1" transform="rotate(-26)" />
                  <path d="M-9.2 6.6l4.5 2.2M9.2 6.6 4.7 8.8" fill="none" stroke={paper} />
                </g>
              ))}
            </g>
          ))}
          <path d="M48 42v8m-3 6 3-6 3 6m-3-6v8" stroke={foil} strokeWidth="1.6" strokeLinecap="round" fill="none" />
          <rect x="40" y="14" width="16" height="31" rx="2" fill={foil} />
          <rect x="31" y="17" width="34" height="25" rx="12.5" />
          <path
            d="M43 17.5c-8.5 5-8.5 19 0 24m10-24c8.5 5 8.5 19 0 24M48 17v7m0 11v7"
            fill="none"
            stroke={paper}
            strokeWidth="1.4"
            opacity=".8"
          />
          <path d="M48 23l6 6.5-6 6.5-6-6.5Z" fill={paper} />
          <path d="M48 26.5l2.6 3-2.6 3-2.6-3Z" fill={ink} />
        </>
      )}
    </svg>
  );
}
