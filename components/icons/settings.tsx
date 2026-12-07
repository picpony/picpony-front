/** Material 24x24 glyphs for the settings chunk, extracted verbatim from react-icons/md. */
import { pathIcon, SvgIcon, type IconProps } from './SvgIcon';

export const MdAutoAwesome = /*#__PURE__*/ pathIcon(
  'm19 9 1.25-2.75L23 5l-2.75-1.25L19 1l-1.25 2.75L15 5l2.75 1.25zm-7.5.5L9 4 6.5 9.5 1 12l5.5 2.5L9 20l2.5-5.5L17 12zM19 15l-1.25 2.75L15 19l2.75 1.25L19 23l1.25-2.75L23 19l-2.75-1.25z',
);
/** Botanical twin-leaf scalloped holly sprig with a nestled 3-berry cluster for the Christmas theme card. */
export interface HollySprigProps {
  leafColor: string;
  berryColor: string;
  seamColor: string;
  gleamColor?: string;
  /** Selects the forced-colours seam colour (`Highlight` on a selected card, `Canvas` at rest). */
  selected?: boolean;
  className?: string;
}

const HOLLY_LEFT_LEAF =
  'M20.6 13.7 C19.6 11.2 18.5 9.3 17.1 8.3 C16.0 9.0 14.9 8.9 14.0 8.1 C12.7 6.1 11.2 4.8 9.6 4.4 C8.4 5.7 7.2 6.0 5.9 5.5 C4.5 5.0 3.1 4.9 1.7 5.6 C2.5 7.4 3.1 8.8 3.6 10.3 C4.8 10.7 5.7 11.4 6.2 12.6 C7.7 12.9 8.9 13.6 9.8 15.0 C11.4 15.1 12.7 15.8 13.6 17.2 C15.3 17.1 16.6 17.6 17.8 18.6 C19.5 17.4 20.5 15.7 20.6 13.7 Z';

const HOLLY_RIGHT_LEAF =
  'M23.4 13.7 C24.4 11.2 25.5 9.3 26.9 8.3 C28.0 9.0 29.1 8.9 30.0 8.1 C31.3 6.1 32.8 4.8 34.4 4.4 C35.6 5.7 36.8 6.0 38.1 5.5 C39.5 5.0 40.9 4.9 42.3 5.6 C41.5 7.4 40.9 8.8 40.4 10.3 C39.2 10.7 38.3 11.4 37.8 12.6 C36.3 12.9 35.1 13.6 34.2 15.0 C32.6 15.1 31.3 15.8 30.4 17.2 C28.7 17.1 27.4 17.6 26.2 18.6 C24.5 17.4 23.5 15.7 23.4 13.7 Z';

export function HollySprigIcon({
  leafColor,
  berryColor,
  seamColor,
  gleamColor = 'var(--md-sys-color-on-fill)',
  selected = false,
  className,
}: HollySprigProps) {
  const berryForcedClass = selected
    ? 'forced-colors:fill-current forced-colors:stroke-[color:Highlight]'
    : 'forced-colors:fill-current forced-colors:stroke-[color:Canvas]';
  return (
    <svg viewBox="0 0 44 28" fill="none" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" className={className}>
      <g>
        <path d={HOLLY_LEFT_LEAF} fill={leafColor} className="forced-colors:fill-current" />
        <path
          d="M18.6 14.2 Q12.3 11.0 5.8 7.3"
          stroke={seamColor}
          strokeOpacity={0.3}
          strokeWidth={0.9}
          strokeLinecap="round"
          className="forced-colors:hidden"
        />
      </g>
      <g transform="rotate(-3 22 14.5)">
        <path d={HOLLY_RIGHT_LEAF} fill={leafColor} className="forced-colors:fill-current" />
        <path
          d="M25.4 14.2 Q31.7 11.0 38.2 7.3"
          stroke={seamColor}
          strokeOpacity={0.3}
          strokeWidth={0.9}
          strokeLinecap="round"
          className="forced-colors:hidden"
        />
      </g>
      <circle
        cx={24.5}
        cy={20.4}
        r={3.6}
        fill={berryColor}
        stroke={seamColor}
        strokeWidth={0.85}
        className={berryForcedClass}
      />
      <ellipse
        cx={23.9}
        cy={19.6}
        rx={0.92}
        ry={0.62}
        transform="rotate(-35 23.9 19.6)"
        fill={gleamColor}
        fillOpacity={0.76}
        className="forced-colors:hidden"
      />
      <circle
        cx={19.1}
        cy={19.8}
        r={3.7}
        fill={berryColor}
        stroke={seamColor}
        strokeWidth={0.85}
        className={berryForcedClass}
      />
      <ellipse
        cx={18.0}
        cy={18.6}
        rx={0.98}
        ry={0.66}
        transform="rotate(-35 18.0 18.6)"
        fill={gleamColor}
        fillOpacity={0.76}
        className="forced-colors:hidden"
      />
      <circle
        cx={21.9}
        cy={14.9}
        r={3.75}
        fill={berryColor}
        stroke={seamColor}
        strokeWidth={0.85}
        className={berryForcedClass}
      />
      <ellipse
        cx={20.8}
        cy={13.7}
        rx={1}
        ry={0.68}
        transform="rotate(-35 20.8 13.7)"
        fill={gleamColor}
        fillOpacity={0.76}
        className="forced-colors:hidden"
      />
    </svg>
  );
}
export const MdBrightness6 = /*#__PURE__*/ pathIcon(
  'M20 15.31 23.31 12 20 8.69V4h-4.69L12 .69 8.69 4H4v4.69L.69 12 4 15.31V20h4.69L12 23.31 15.31 20H20zM12 18V6c3.31 0 6 2.69 6 6s-2.69 6-6 6',
);
export const MdColorize = /*#__PURE__*/ pathIcon(
  'm20.71 5.63-2.34-2.34a.996.996 0 0 0-1.41 0l-3.12 3.12-1.93-1.91-1.41 1.41 1.42 1.42L3 16.25V21h4.75l8.92-8.92 1.42 1.42 1.41-1.41-1.92-1.92 3.12-3.12c.4-.4.4-1.03.01-1.42M6.92 19 5 17.08l8.06-8.06 1.92 1.92z',
);
export const MdCreateNewFolder = /*#__PURE__*/ pathIcon(
  'M20 6h-8l-2-2H4c-1.11 0-1.99.89-1.99 2L2 18c0 1.11.89 2 2 2h16c1.11 0 2-.89 2-2V8c0-1.11-.89-2-2-2m-1 8h-3v3h-2v-3h-3v-2h3V9h2v3h3z',
);
export const MdEmojiEmotions = /*#__PURE__*/ pathIcon(
  'M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2M8.5 8c.83 0 1.5.67 1.5 1.5S9.33 11 8.5 11 7 10.33 7 9.5 7.67 8 8.5 8M12 18c-2.28 0-4.22-1.66-5-4h10c-.78 2.34-2.72 4-5 4m3.5-7c-.83 0-1.5-.67-1.5-1.5S14.67 8 15.5 8s1.5.67 1.5 1.5-.67 1.5-1.5 1.5',
);
export const MdFilterList = /*#__PURE__*/ pathIcon('M10 18h4v-2h-4zM3 6v2h18V6zm3 7h12v-2H6z');
export const MdImageNotSupported = /*#__PURE__*/ pathIcon(
  'm21.9 21.9-8.49-8.49-9.82-9.82L2.1 2.1.69 3.51 3 5.83V19c0 1.1.9 2 2 2h13.17l2.31 2.31zM5 18l3.5-4.5 2.5 3.01L12.17 15l3 3zm16 .17L5.83 3H19c1.1 0 2 .9 2 2z',
);
export const MdLink = /*#__PURE__*/ pathIcon(
  'M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7c-2.76 0-5 2.24-5 5s2.24 5 5 5h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1M8 13h8v-2H8zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4c2.76 0 5-2.24 5-5s-2.24-5-5-5',
);
export const MdLinkOff = /*#__PURE__*/ pathIcon(
  'M17 7h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1 0 1.43-.98 2.63-2.31 2.98l1.46 1.46C20.88 15.61 22 13.95 22 12c0-2.76-2.24-5-5-5m-1 4h-2.19l2 2H16zM2 4.27l3.11 3.11A4.99 4.99 0 0 0 2 12c0 2.76 2.24 5 5 5h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1 0-1.59 1.21-2.9 2.76-3.07L8.73 11H8v2h2.73L13 15.27V17h1.73l4.01 4L20 19.74 3.27 3z',
);
export const MdMarkEmailRead = /*#__PURE__*/ pathIcon(
  'M12 19a6.995 6.995 0 0 1 10-6.32V6c0-1.1-.9-2-2-2H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h8.08c-.05-.33-.08-.66-.08-1M4 6l8 5 8-5v2l-8 5-8-5zm13.34 16-3.54-3.54 1.41-1.41 2.12 2.12 4.24-4.24L23 16.34z',
);
export const MdOpenInNew = /*#__PURE__*/ pathIcon(
  'M19 19H5V5h7V3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14c1.1 0 2-.9 2-2v-7h-2zM14 3v2h3.59l-9.83 9.83 1.41 1.41L19 6.41V10h2V3z',
);
export const MdOutlineViewSidebar = /*#__PURE__*/ pathIcon(
  'M2 4v16h20V4zm18 4.67h-2.5V6H20zm-2.5 2H20v2.67h-2.5zM4 6h11.5v12H4zm13.5 12v-2.67H20V18z',
);
export function MdPets(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <circle key="0" cx="4.5" cy="9.5" r="2.5" />
      <circle key="1" cx="9" cy="5.5" r="2.5" />
      <circle key="2" cx="15" cy="5.5" r="2.5" />
      <circle key="3" cx="19.5" cy="9.5" r="2.5" />
      <path
        key="4"
        d="M17.34 14.86c-.87-1.02-1.6-1.89-2.48-2.91-.46-.54-1.05-1.08-1.75-1.32q-.165-.06-.33-.09c-.25-.04-.52-.04-.78-.04s-.53 0-.79.05q-.165.03-.33.09c-.7.24-1.28.78-1.75 1.32-.87 1.02-1.6 1.89-2.48 2.91-1.31 1.31-2.92 2.76-2.62 4.79.29 1.02 1.02 2.03 2.33 2.32.73.15 3.06-.44 5.54-.44h.18c2.48 0 4.81.58 5.54.44 1.31-.29 2.04-1.31 2.33-2.32.31-2.04-1.3-3.49-2.61-4.8"
      />
    </SvgIcon>
  );
}
export function MdPhotoCamera(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <circle key="0" cx="12" cy="12" r="3.2" />
      <path
        key="1"
        d="M9 2 7.17 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2h-3.17L15 2zm3 15c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5"
      />
    </SvgIcon>
  );
}
export const MdRestartAlt = /*#__PURE__*/ pathIcon(
  'M12 5V2L8 6l4 4V7c3.31 0 6 2.69 6 6 0 2.97-2.17 5.43-5 5.91v2.02c3.95-.49 7-3.85 7-7.93 0-4.42-3.58-8-8-8M6 13c0-1.65.67-3.15 1.76-4.24L6.34 7.34A8.01 8.01 0 0 0 4 13c0 4.08 3.05 7.44 7 7.93v-2.02c-2.83-.48-5-2.94-5-5.91',
);
export const MdRotateRight = /*#__PURE__*/ pathIcon(
  'M15.55 5.55 11 1v3.07C7.06 4.56 4 7.92 4 12s3.05 7.44 7 7.93v-2.02c-2.84-.48-5-2.94-5-5.91s2.16-5.43 5-5.91V10zM19.93 11a7.9 7.9 0 0 0-1.62-3.89l-1.42 1.42c.54.75.88 1.6 1.02 2.47zM13 17.9v2.02c1.39-.17 2.74-.71 3.9-1.61l-1.44-1.44c-.75.54-1.59.89-2.46 1.03m3.89-2.42 1.42 1.41c.9-1.16 1.45-2.5 1.62-3.89h-2.02c-.14.87-.48 1.72-1.02 2.48',
);
export const MdSpeed = /*#__PURE__*/ pathIcon(
  'm20.38 8.57-1.23 1.85a8 8 0 0 1-.22 7.58H5.07A8 8 0 0 1 15.58 6.85l1.85-1.23A10 10 0 0 0 3.35 19a2 2 0 0 0 1.72 1h13.85a2 2 0 0 0 1.74-1 10 10 0 0 0-.27-10.44zm-9.79 6.84a2 2 0 0 0 2.83 0l5.66-8.49-8.49 5.66a2 2 0 0 0 0 2.83',
);
export const MdStar = /*#__PURE__*/ pathIcon(
  'M12 17.27 18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z',
);
export function MdTroubleshoot(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path
        key="0"
        d="m22 20.59-4.69-4.69A7.9 7.9 0 0 0 19 11c0-4.42-3.58-8-8-8-4.08 0-7.44 3.05-7.93 7h2.02C5.57 7.17 8.03 5 11 5c3.31 0 6 2.69 6 6s-2.69 6-6 6c-2.42 0-4.5-1.44-5.45-3.5H3.4C4.45 16.69 7.46 19 11 19c1.85 0 3.55-.63 4.9-1.69L20.59 22z"
      />
      <path
        key="1"
        d="M8.43 9.69 9.65 15h1.64l1.26-3.78.95 2.28h2V12h-1l-1.25-3h-1.54l-1.12 3.37L9.35 7H7.7l-1.25 4H1v1.5h6.55z"
      />
    </SvgIcon>
  );
}
export const MdVerifiedUser = /*#__PURE__*/ pathIcon(
  'M12 1 3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5zm-2 16-4-4 1.41-1.41L10 14.17l6.59-6.59L18 9z',
);
export function MdZoomIn(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path
        key="0"
        d="M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14"
      />
      <path key="1" d="M12 10h-2v2H9v-2H7V9h2V7h1v2h2z" />
    </SvgIcon>
  );
}
export const MdZoomOut = /*#__PURE__*/ pathIcon(
  'M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14M7 9h5v1H7z',
);
