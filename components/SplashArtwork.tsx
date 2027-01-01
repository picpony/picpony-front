/** The wordmark’s `cm` layer (lib/lottie/logoNonParallel.json), centred on the aperture.
 * Complete the pink blade under the brush so it stays in one piece as the iris closes. */
function ColourRing() {
  return (
    <>
      <g className="splash-aperture">
        <path
          fill="var(--md-sys-color-logo-red)"
          d="M16.1-30.5C9.2-34.6 2.6-35.6-.9-35.9L-12.1-16.5-14-5.4-7.9-12.1 7.3-18.8 29.5-17.7C27.6-20.7 23.4-26.2 16.1-30.5Z"
        />
        <path
          fill="var(--md-sys-color-logo-gold)"
          d="M30.4-16.5 7.8-17.7-2.9-13.7 5.4-13.3 19.7-1.2 30.3 17.9C31.8 15.3 35.2 8.9 35.1.1 35-8 31.9-13.9 30.4-16.5Z"
        />
        <path
          fill="var(--md-sys-color-logo-jade)"
          d="M18.8-.1 10.8-8.2 14 1 11.2 17.1-.2 35.8C3.1 35.9 11.8 35.5 20.1 29.6 25 26.1 27.9 21.9 29.5 19.2Z"
        />
        <path
          fill="var(--md-sys-color-logo-blue)"
          d="M-31 18.5A35.9 35.9 0 0 0-1.7 35.8L9.9 17 12.2 6.2 7.8 12.4-9.1 19.7Z"
        />
        <path
          fill="var(--md-sys-color-logo-pink)"
          d="M-6.6 13.3-21.8 2.4-32.3-16.5C-33.8-13.5-36.4-7.4-36.3.7-36.2 7.5-34.2 12.8-31.7 17.2L-9.3 18.4.4 14.2Z"
        />
        <path
          fill="var(--md-sys-color-logo-violet)"
          d="M-15.5 1-13.1-16.6-2.2-35.9C-4.9-36-12.3-35.9-19.8-31.1-27-26.6-30.3-20.3-31.4-17.8L-20.6 1.7-14 6.6Z"
        />
      </g>
      <g className="splash-brush">
        {/* One contour under the ferrule keeps the reveal even around the tapered shaft. */}
        <path
          fill="var(--md-sys-color-logo-wood)"
          stroke="var(--md-sys-color-surface)"
          strokeWidth="2.4"
          strokeLinejoin="round"
          paintOrder="stroke"
          d="M-26.8 12.4Q-9.4-.3 8-9.4L9.5-8.1 12.2 0Q-5 12-21.5 20.3Q-27.1 23.1-32.7 25.6A6.2 6.2 0 0 0-36.3 20Q-32 16.2-26.8 12.4Z"
        />
        <path
          fill="var(--md-sys-color-logo-paint)"
          d="M-37.7 34.3Q-45 21-52.5 27C-55.3 29.8-58.7 32.2-64.1 32.4-57.2 38.9-45.1 40-37.7 34.3Z"
        />
        <path
          fill="var(--md-sys-color-logo-bristles)"
          d="M-34.8 22.2C-37.6 18.7-43.2 20-43.7 20.1-47.6 21.1-48.7 23.4-52.5 27-50.8 33-45.1 30-42 31.2Q-39.4 31.7-37.7 34.3C-34.6 31.8-31.8 26-34.8 22.2Z"
        />
        <path
          fill="var(--md-sys-color-logo-ferrule)"
          d="M-26.8 12.4Q-32 16.2-36.3 20A6.2 6.2 0 0 1-32.7 25.6Q-27.1 23.1-21.5 20.3Q-22.9 15.5-26.8 12.4Z"
        />
      </g>
      <path
        className="splash-handle"
        fill="var(--md-sys-color-logo-tip)"
        d="M29.5-19.8C31.7-20.8 35.6-20.7 36-19.9Q36.6-18 32.6-14.6Z"
      />
    </>
  );
}

function ChristmasWreath() {
  return (
    <g className="splash-season" data-season="christmas">
      <defs>
        <g id="splash-sprig" fill="currentColor">
          <path d="M0 1Q-12-4-11-16Q-1-12 0 1ZM0-2Q-6-17 3-26Q8-13 0-2Z" />
          <path opacity=".66" d="M.5 1Q2-13 15-17Q13-3 .5 1Z" />
        </g>
        <g id="splash-bough">
          <path d="M0 70C52 71 99 42 86-25" stroke="currentColor" strokeWidth="1.8" fill="none" />
          <use href="#splash-sprig" transform="translate(16 69) rotate(78) scale(.86)" />
          <use href="#splash-sprig" transform="translate(41 63) rotate(69)" />
          <use href="#splash-sprig" transform="translate(66 49) rotate(51)" />
          <use href="#splash-sprig" transform="translate(82 27) rotate(23) scale(1.1)" />
          <use href="#splash-sprig" transform="translate(88 2) rotate(-4)" />
          <use href="#splash-sprig" transform="translate(86 -22) rotate(-23) scale(.76)" />
          <g fill="var(--seasonal-mark)">
            <circle cx="46" cy="63" r="4.2" />
            <circle cx="54" cy="65" r="3" />
            <circle cx="90" cy="8" r="4" />
            <circle cx="83" cy="11" r="3" />
            <circle cx="86" cy="3" r="2.6" />
          </g>
        </g>
        <g id="splash-crystal" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" fill="none">
          {[0, 60, 120].map((angle) => (
            <path key={angle} transform={`rotate(${angle})`} d="M0-11V11M-3-9 0-6 3-9M-3 9 0 6 3 9" />
          ))}
        </g>
      </defs>
      <g transform="scale(1.06 1.08)">
        <use className="splash-bough" href="#splash-bough" />
        <g transform="scale(-1 1)">
          <use className="splash-bough" href="#splash-bough" />
        </g>
        <g className="splash-bow" fill="var(--seasonal-mark)" transform="translate(0 69)">
          <path d="M0 0Q-5 14-23 20L-20 12-29 9Q-11 7 0-3Q11 7 29 9L20 12 23 20Q5 14 0 0Z" />
          <path d="M0-2C-28-25-29 7-20 7Q-11 7 0 1Q11 7 20 7C29 7 28-25 0-2Z" />
          <path
            fill="var(--md-sys-color-surface)"
            opacity=".55"
            d="M-4 0Q-20-8-19 0Q-17 4-4 0ZM4 0Q20-8 19 0Q17 4 4 0Z"
          />
          <circle r="5" fill="var(--seasonal-foil)" />
        </g>
      </g>
      <g className="splash-snow">
        <use href="#splash-crystal" transform="translate(-54 -49) rotate(14) scale(.85)" />
        <use href="#splash-crystal" transform="translate(36 -63) rotate(-9)" />
        <use href="#splash-crystal" transform="translate(60 18) scale(.62)" />
        <path
          fill="var(--md-sys-color-warning)"
          d="M-12-84Q-11-72-2-71Q-11-70-12-58Q-13-70-22-71Q-13-72-12-84ZM67-53Q68-46 73-45Q68-44 67-37Q66-44 61-45Q66-46 67-53ZM-64-9Q-63-1-57 0Q-63 1-64 9Q-65 1-71 0Q-65-1-64-9Z"
        />
        <g fill="currentColor" opacity=".5">
          <circle cx="-115" cy="-16" r="2" />
          <circle cx="-40" cy="-72" r="2" />
          <circle cx="13" cy="-54" r="2" />
          <circle cx="110" cy="35" r="2" />
        </g>
      </g>
    </g>
  );
}

function NewYearLanterns() {
  return (
    <g className="splash-season" data-season="newyear" fill="var(--seasonal-mark)">
      <defs>
        <g id="splash-lantern">
          <path
            d="M0-41V24M-4 35 0 22 4 35M0 23V38"
            fill="none"
            stroke="var(--seasonal-mark)"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <path d="M0-38 3-34 0-30-3-34Z" />
          <rect x="-8" y="-18" width="16" height="36" rx="2" />
          <rect x="-19" y="-14" width="38" height="28" rx="14" fill="var(--md-sys-color-primary)" />
          <ellipse rx="11" ry="14" fill="var(--md-sys-color-error-fill)" />
          <g fill="none" stroke="var(--seasonal-foil)" strokeWidth="1.4">
            <path d="M-6-14C-15-8-15 8-6 14M6-14C15-8 15 8 6 14M0-14V-7M0 7V14" />
            <path d="M0-7 6 0 0 7-6 0Z" strokeWidth="2.5" />
          </g>
          <circle cy="21" r="2.8" fill="currentColor" />
        </g>
        <g id="splash-burst">
          {[0, 60, 120, 180, 240, 300].map((angle) => (
            <g key={angle} transform={`rotate(${angle})`}>
              <path d="M0-3C-1-13 1-22 5-19Q7-17 4-16Q0-14 0-3ZM2-4Q5-14 8-11Q9-9 7-9Q5-9 2-4Z" />
              <circle cx="12" cy="-14" r="1.6" />
            </g>
          ))}
        </g>
        <path
          id="splash-cloud"
          d="M-43 8H18C44 8 44-10 30-10Q21-10 18-4C10-25-14-14-12-3C-20-9-28-5-30 0Q-32 7-43 8Z"
        />
      </defs>
      <g transform="translate(-90 -18) rotate(-7)">
        <use className="splash-lantern" href="#splash-lantern" />
      </g>
      <g transform="translate(87 -2) rotate(7) scale(.86)">
        <use className="splash-lantern" href="#splash-lantern" />
      </g>
      <g className="splash-clouds">
        <g transform="translate(-18 72)">
          <use href="#splash-cloud" opacity=".18" />
          <path
            d="M-48 8H0C25 8 12-12 2-6Q-3-3 2 0M-20 14H31M37 14H42"
            fill="none"
            stroke="var(--seasonal-mark)"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </g>
        <g transform="translate(47 56) scale(-.82 .82)">
          <use href="#splash-cloud" opacity=".32" />
          <path
            d="M-40 8H-2C22 8 14-12 2-6Q-3-3 2 0M-16 14H14"
            fill="none"
            stroke="var(--seasonal-mark)"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
        </g>
      </g>
      <g className="splash-fireworks">
        <use href="#splash-burst" transform="translate(-34 -66) rotate(16) scale(1.16)" />
        <use href="#splash-burst" transform="translate(24 -65) rotate(-8) scale(.74)" fill="currentColor" />
        <path d="M-64-28 -60-22-64-16-68-22ZM54-63 58-57 54-51 50-57ZM-53 48-49 54-53 60-57 54ZM57 12 60 17 57 22 54 17Z" />
        <circle cx="-78" cy="39" r="2.4" />
        <circle cx="2" cy="-49" r="2" />
        <circle cx="79" cy="45" r="1.8" />
      </g>
    </g>
  );
}

/** One decorative scene per document. CSS selects the edition before the first frame. */
export default function SplashArtwork() {
  return (
    <svg className="splash-art" viewBox="0 0 256 224" aria-hidden="true" focusable="false">
      <g transform="translate(128 112)">
        <ChristmasWreath />
        <NewYearLanterns />
        <ColourRing />
        <path
          className="splash-glint"
          fill="var(--md-sys-color-logo-gold)"
          d="M46-36Q47-27 53-26Q47-25 46-16Q45-25 39-26Q45-27 46-36Z"
        />
      </g>
    </svg>
  );
}
