/**
 * Static QR payloads, verified ISO/IEC 18004 matrices and pure vector geometry for `/about`.
 *
 * Keeping the precomputed binary matrices here avoids pulling a runtime QR encoder into the
 * route chunk while letting both the React artwork and the unit scannability test share one
 * exact geometry pipeline.
 */

export type AboutQrTone = 'community' | 'patron';

export interface AboutQrItem {
  readonly id: AboutQrTone;
  readonly title: string;
  readonly subtitle: string;
  readonly actionLabel: string;
  readonly copyAriaLabel: string;
  readonly url: string;
  readonly version: number;
  readonly errorCorrection: 'H' | 'M';
  readonly maskPattern: number;
  readonly quiet: number;
  readonly haloSize: number;
  readonly badgeSize: number;
  readonly emblemPath: string;
  /** Scale of the 24×24 emblem box relative to `badgeSize` (optical mass balance per silhouette). */
  readonly emblemScale: number;
  /** Optical centring nudge `[dx, dy]` inside the emblem's own 24×24 coordinate space. */
  readonly emblemOffset?: readonly [number, number];
  /** Line weight added to the mark in its own 24-unit box, for a mark drawn as a thin outline. */
  readonly emblemStroke?: number;
  readonly matrix: readonly string[];
}

/**
 * Version 4 (33×33), EC-H (30% recovery), Mask 3 — `https://qm.qq.com/q/760M9Xw5nq`.
 * V4 places its only alignment pattern at (26, 26), leaving the geometric centre (16, 16)
 * completely clear of functional modules.
 */
export const QQ_MATRIX = [
  '111111100110101110100101101111111',
  '100000100101100001101101001000001',
  '101110100110101010111001001011101',
  '101110100000110110001011001011101',
  '101110101111110000001101001011101',
  '100000100100011111011000101000001',
  '111111101010101010101010101111111',
  '000000001011110011000011000000000',
  '001100111011000111111110011010000',
  '010111000111000011100010011001001',
  '011100110010001110100111001000111',
  '100001011010111110011110000111000',
  '111100101011110111000110110011000',
  '000100011110010110010100110100000',
  '101001101011011010111100000001100',
  '101001011011001010001111011010101',
  '111101110110011111010100101110110',
  '001101011001010011011111001010101',
  '110101100111111001000010000010110',
  '011110010010011001011010011110001',
  '011001111101101111111100010101111',
  '111110001111001111000000000001001',
  '000010111100111101111000001010001',
  '011110001101001100110001110100000',
  '101001101011111001000111111110011',
  '000000001001111011001010100011010',
  '111111101110001011001011101011000',
  '100000100111001101010110100010111',
  '101110100111001111101001111111110',
  '101110101010101011010100100101000',
  '101110101010011111001101111001100',
  '100000100110101100101001101000001',
  '111111100110000101100010000110100',
] as const;

/**
 * Version 6 (41×41), EC-M (15% recovery), Mask 2 —
 * `https://www.ifdian.net/u/d1af2bcac58111ea9fef52540025c377?utm_source=qrpic&utm_medium=link`.
 * V6 is the highest version without a centre alignment pattern (its only alignment pattern
 * sits at (34, 34)), leaving the geometric centre (20, 20) unobstructed and every RS block with
 * at least 50% spare recovery headroom after the centre emblem cutout.
 */
export const AFDIAN_MATRIX = [
  '11111110000010011011100100001101101111111',
  '10000010001100010010001010011100101000001',
  '10111010100011101000100010100011101011101',
  '10111010110001010010111000010101101011101',
  '10111010111101111001000110101011001011101',
  '10000010101010100000001011111100101000001',
  '11111110101010101010101010101010101111111',
  '00000000110101001000010100011000100000000',
  '10111110010111101110101011110100101111100',
  '11011101111000111011110110001101101110111',
  '01001010000111100010111010011010101100000',
  '01010000000100010011111100110011100101000',
  '11101010001100011111000101000111010001100',
  '01000101010001101100101010111001101110001',
  '11001110010100011001010000100110110001010',
  '00000001101010110001111010101000001011001',
  '11100111000110011001101001000101110100110',
  '11011001001110001101110101101110101110011',
  '11111110000100011100110011110110110011100',
  '00111000101101101110111111000000101010000',
  '00110111101001110000110010110011100001110',
  '01000100001110100111001100001011011111011',
  '01000011011111100100001000111100100110000',
  '01100101100000110000110000010001000111011',
  '01011110101101110100001011110100000100111',
  '11100101000001010011010101001001001011011',
  '10101110011001101110000000010010101100000',
  '01000000110110101010110010101001100111000',
  '10100111110110111110100011101111000001101',
  '11110001101100010100011001010101111111011',
  '10010011111010010100100110111100011000100',
  '10010101110110111000011100110000111010000',
  '10010110101110101100100101111101111111100',
  '00000000111100000011100100101100100011001',
  '11111110010000000010001000011101101011110',
  '10000010100011010001100010111111100010010',
  '10111010111010011010111010011000111111100',
  '10111010111011000101010101100010010100100',
  '10111010101110010100111010011101011111000',
  '10000010011010101100111100110000110011010',
  '11111110111101001110101011110111000111100',
] as const;

/** Tencent QQ's penguin mark, verbatim from Simple Icons in its 24×24 box. */
export const COMMUNITY_EMBLEM_PATH =
  'M21.395 15.035a40 40 0 0 0-.803-2.264l-1.079-2.695c.001-.032.014-.562.014-.836C19.526 4.632 17.351 0 12 0S4.474 4.632 4.474 9.241c0 .274.013.804.014.836l-1.08 2.695a39 39 0 0 0-.802 2.264c-1.021 3.283-.69 4.643-.438 4.673.54.065 2.103-2.472 2.103-2.472 0 1.469.756 3.387 2.394 4.771-.612.188-1.363.479-1.845.835-.434.32-.379.646-.301.778.343.578 5.883.369 7.482.189 1.6.18 7.14.389 7.483-.189.078-.132.132-.458-.301-.778-.483-.356-1.233-.646-1.846-.836 1.637-1.384 2.393-3.302 2.393-4.771 0 0 1.563 2.537 2.103 2.472.251-.03.581-1.39-.438-4.673';

/** 爱发电's own mark, verbatim from Simple Icons in its 24×24 box. */
export const AFDIAN_EMBLEM_PATH =
  'M9 14.234a.567.567 0 1 0 0 1.134.567.567 0 0 0 0-1.134m5.351 1.705a.567.567 0 1 0 0 1.135.567.567 0 0 0 0-1.135m8.401 1.436c-.189.095-.461.1-.713.013-.169-.06-.352-.116-.534-.172-.339-.104-.904-.276-1.011-.407a.533.533 0 1 0-.853.643c.059.08.139.146.22.209-.816 1.131-4.398 3.382-9.464 2.273-2.283-.5-3.819-1.413-4.444-2.639-.451-.885-.348-1.797-.133-2.293.62-1.29 5.097-4.261 7.955-5.943a.537.537 0 0 0 .188-.733c-.149-.254-.49-.356-.73-.189-.231.135-1.015.601-2.015 1.236-.338-.227-.923-.508-1.86-.6-1.486-.148-4.92-.805-6.029-1.275C2.535 7.162.731 6.27 1.131 5.267c.092-.234.527-.613 1.47-.974a8.5 8.5 0 0 1 1.995-.492l-.212.103c-.642.312-1.343.662-1.813 1.075-.034-.022-.07-.044-.094-.069a.527.527 0 0 0-.754-.017.533.533 0 0 0-.017.756c.19.2.471.35.829.465l.039.014c1.245.383 3.458.336 6.578.211 1.345-.052 2.615-.102 3.674-.082 3.512.07 6.152 1.469 8.07 4.279 1.178 1.725.753 3.426.079 4.903a1.4 1.4 0 0 1-.231-.222.54.54 0 0 0-.75-.085.535.535 0 0 0-.086.751c.109.137.665.778 1.355.724l.037-.002c.021-.003.042.001.064-.003.472-.086.768-.063 1.045.111.367.232.547.37.511.485-.021.073-.076.125-.168.177M8.19 11.418l-.315.231a1.6 1.6 0 0 1-.243-.32c.123-.038.33.007.558.089m14.733 4.356a1.9 1.9 0 0 0-.81-.27c.632-1.544 1.034-3.565-.336-5.572-2.096-3.072-5.101-4.668-8.93-4.744-1.091-.022-2.377.029-3.737.083-1.58.063-3.683.145-5.112.027.285-.155.588-.304.851-.431 1.006-.49 1.797-.872 1.535-1.548-.137-.396-.547-.603-1.219-.618C3.748 2.669.688 3.489.138 4.872c-.31.779-.361 2.282 2.775 3.61 1.29.548 4.934 1.216 6.341 1.355.397.039.701.119.931.205a75 75 0 0 0-.986.664c-.577-.329-1.521-.718-2.226-.237a.94.94 0 0 0-.435.768c-.01.385.224.763.486 1.066-1.038.83-1.877 1.634-2.175 2.253-.332.762-.467 2.008.153 3.224.786 1.544 2.524 2.62 5.166 3.199 3.454.755 6.437.075 8.411-.966 1.099-.579 1.878-1.27 2.257-1.887l.356.113c.169.051.338.103.496.159.522.181 1.1.157 1.545-.068l.025-.013c.336-.177.577-.46.683-.803.285-.922-.528-1.432-1.018-1.74';

export const ABOUT_QR_ITEMS: readonly AboutQrItem[] = [
  {
    id: 'community',
    title: '官方 QQ 群',
    subtitle: '交流找图、反馈建议，和同好一起聊天',
    actionLabel: '加入 QQ 群',
    copyAriaLabel: '复制官方 QQ 群链接',
    url: 'https://qm.qq.com/q/760M9Xw5nq',
    version: 4,
    errorCorrection: 'H',
    maskPattern: 3,
    quiet: 4,
    haloSize: 6.45,
    badgeSize: 5.65,
    emblemPath: COMMUNITY_EMBLEM_PATH,
    emblemScale: 0.66,
    emblemOffset: [0, -0.35],
    matrix: QQ_MATRIX,
  },
  {
    id: 'patron',
    title: '在爱发电赞助我们',
    subtitle: '帮助分担服务器开销，支持本站运转',
    actionLabel: '前往爱发电',
    copyAriaLabel: '复制爱发电赞助链接',
    url: 'https://www.ifdian.net/u/d1af2bcac58111ea9fef52540025c377?utm_source=qrpic&utm_medium=link',
    version: 6,
    errorCorrection: 'M',
    maskPattern: 2,
    quiet: 5,
    haloSize: 8,
    badgeSize: 7,
    emblemPath: AFDIAN_EMBLEM_PATH,
    emblemScale: 0.77,
    emblemOffset: [0.1, 0.2],
    emblemStroke: 0.4,
    matrix: AFDIAN_MATRIX,
  },
] as const;

export interface AboutQrArtworkGeometry {
  readonly viewBox: number;
  readonly dataPath: string;
  readonly eyeRingPath: string;
  readonly eyeCorePath: string;
  readonly center: number;
  readonly haloSize: number;
  readonly haloRx: number;
  readonly badgeSize: number;
  readonly badgeRx: number;
  readonly iconSize: number;
  readonly iconOffsetX: number;
  readonly iconOffsetY: number;
  readonly iconScale: number;
  readonly emblemPath: string;
  readonly emblemStroke: number;
}

export interface AboutQrSvgColors {
  readonly paper: string;
  readonly ink: string;
  readonly eyeRing: string;
  readonly eyeCore: string;
  readonly badgeBg: string;
  readonly badgeFg: string;
}

function fmt(value: number): string {
  const fixed = value.toFixed(3).replace(/\.?0+$/, '');
  return fixed === '-0' ? '0' : fixed;
}

/**
 * Rounded rectangle with four independent corner radii.
 * `ccw: true` winds the path counter-clockwise so inner cutouts pair cleanly with CW outer frames.
 */
function roundedRectPath(
  x: number,
  y: number,
  w: number,
  h: number,
  rtl: number,
  rtr: number,
  rbr: number,
  rbl: number,
  ccw = false,
): string {
  if (!ccw) {
    const parts = [`M${fmt(x + rtl)} ${fmt(y)}`, `H${fmt(x + w - rtr)}`];
    if (rtr > 0) parts.push(`A${fmt(rtr)} ${fmt(rtr)} 0 0 1 ${fmt(x + w)} ${fmt(y + rtr)}`);
    parts.push(`V${fmt(y + h - rbr)}`);
    if (rbr > 0) parts.push(`A${fmt(rbr)} ${fmt(rbr)} 0 0 1 ${fmt(x + w - rbr)} ${fmt(y + h)}`);
    parts.push(`H${fmt(x + rbl)}`);
    if (rbl > 0) parts.push(`A${fmt(rbl)} ${fmt(rbl)} 0 0 1 ${fmt(x)} ${fmt(y + h - rbl)}`);
    parts.push(`V${fmt(y + rtl)}`);
    if (rtl > 0) parts.push(`A${fmt(rtl)} ${fmt(rtl)} 0 0 1 ${fmt(x + rtl)} ${fmt(y)}`);
    parts.push('Z');
    return parts.join('');
  }
  const parts = [`M${fmt(x + rtl)} ${fmt(y)}`];
  if (rtl > 0) parts.push(`A${fmt(rtl)} ${fmt(rtl)} 0 0 0 ${fmt(x)} ${fmt(y + rtl)}`);
  parts.push(`V${fmt(y + h - rbl)}`);
  if (rbl > 0) parts.push(`A${fmt(rbl)} ${fmt(rbl)} 0 0 0 ${fmt(x + rbl)} ${fmt(y + h)}`);
  parts.push(`H${fmt(x + w - rbr)}`);
  if (rbr > 0) parts.push(`A${fmt(rbr)} ${fmt(rbr)} 0 0 0 ${fmt(x + w)} ${fmt(y + h - rbr)}`);
  parts.push(`V${fmt(y + rtr)}`);
  if (rtr > 0) parts.push(`A${fmt(rtr)} ${fmt(rtr)} 0 0 0 ${fmt(x + w - rtr)} ${fmt(y)}`);
  parts.push('Z');
  return parts.join('');
}

const DIRS: readonly (readonly [number, number])[] = [
  [1, 0], // East
  [0, 1], // South
  [-1, 0], // West
  [0, -1], // North
];

/**
 * Traces connected orthogonal QR modules into a single seam-free closed SVG path.
 *
 * Outer convex turns receive `rOut` (0.40) so isolated cells become soft squircles and runs
 * fuse into smooth capsules; true inner L-junctions receive `rIn` (0.22) concave liquid fillets.
 * At diagonal kissing vertices (two outgoing edges), preferring the CW right turn splits both
 * cells into clean convex corners so diagonal checkerboards never bridge visually or optically.
 */
function traceLiquidPath(active: readonly (readonly boolean[])[], offset: number, rOut = 0.4, rIn = 0.22): string {
  const n = active.length;
  const isOn = (r: number, c: number) => r >= 0 && r < n && c >= 0 && c < n && active[r][c];
  const outgoing = new Map<string, number[]>();
  const keyOf = (x: number, y: number) => `${x},${y}`;
  const addEdge = (x: number, y: number, dir: number) => {
    const key = keyOf(x, y);
    const list = outgoing.get(key);
    if (list) list.push(dir);
    else outgoing.set(key, [dir]);
  };

  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!isOn(r, c)) continue;
      if (!isOn(r - 1, c)) addEdge(c, r, 0);
      if (!isOn(r, c + 1)) addEdge(c + 1, r, 1);
      if (!isOn(r + 1, c)) addEdge(c + 1, r + 1, 2);
      if (!isOn(r, c - 1)) addEdge(c, r + 1, 3);
    }
  }

  const loops: [number, number][][] = [];
  while (outgoing.size > 0) {
    const firstEntry = outgoing.entries().next().value;
    if (!firstEntry) break;
    const [startKey, startDirs] = firstEntry;
    const startDir = startDirs.shift()!;
    if (startDirs.length === 0) outgoing.delete(startKey);
    const [sx, sy] = startKey.split(',').map(Number);

    const pts: [number, number][] = [[sx, sy]];
    let dir = startDir;
    let vx = sx + DIRS[dir][0];
    let vy = sy + DIRS[dir][1];

    while (vx !== sx || vy !== sy) {
      pts.push([vx, vy]);
      const vKey = keyOf(vx, vy);
      const cands = outgoing.get(vKey);
      if (!cands || cands.length === 0) break;
      const prefs = [(dir + 1) % 4, dir, (dir + 3) % 4];
      let chosen = cands[0];
      for (const pref of prefs) {
        if (cands.includes(pref)) {
          chosen = pref;
          break;
        }
      }
      cands.splice(cands.indexOf(chosen), 1);
      if (cands.length === 0) outgoing.delete(vKey);
      dir = chosen;
      vx += DIRS[dir][0];
      vy += DIRS[dir][1];
    }

    const simplified: [number, number][] = [];
    const m = pts.length;
    for (let i = 0; i < m; i++) {
      const p0 = pts[(i - 1 + m) % m];
      const p1 = pts[i];
      const p2 = pts[(i + 1) % m];
      const cross = (p1[0] - p0[0]) * (p2[1] - p1[1]) - (p1[1] - p0[1]) * (p2[0] - p1[0]);
      if (cross !== 0) simplified.push(p1);
    }
    if (simplified.length >= 3) loops.push(simplified);
  }

  const pathParts: string[] = [];
  for (const poly of loops) {
    const m = poly.length;
    const segs: { ax: number; ay: number; bx: number; by: number; r: number; sweep: number }[] = [];
    for (let i = 0; i < m; i++) {
      const p0 = poly[(i - 1 + m) % m];
      const p1 = poly[i];
      const p2 = poly[(i + 1) % m];
      const dx1 = p1[0] - p0[0];
      const dy1 = p1[1] - p0[1];
      const dx2 = p2[0] - p1[0];
      const dy2 = p2[1] - p1[1];
      const l1 = Math.hypot(dx1, dy1);
      const l2 = Math.hypot(dx2, dy2);
      const ux1 = dx1 / l1;
      const uy1 = dy1 / l1;
      const ux2 = dx2 / l2;
      const uy2 = dy2 / l2;
      const isConvex = ux1 * uy2 - uy1 * ux2 > 0;
      const r = Math.min(isConvex ? rOut : rIn, l1 * 0.49, l2 * 0.49);
      segs.push({
        ax: p1[0] - ux1 * r,
        ay: p1[1] - uy1 * r,
        bx: p1[0] + ux2 * r,
        by: p1[1] + uy2 * r,
        r,
        sweep: isConvex ? 1 : 0,
      });
    }
    const last = segs[segs.length - 1];
    const parts = [`M${fmt(last.bx + offset)} ${fmt(last.by + offset)}`];
    for (const seg of segs) {
      parts.push(`L${fmt(seg.ax + offset)} ${fmt(seg.ay + offset)}`);
      parts.push(`A${fmt(seg.r)} ${fmt(seg.r)} 0 0 ${seg.sweep} ${fmt(seg.bx + offset)} ${fmt(seg.by + offset)}`);
    }
    parts.push('Z');
    pathParts.push(parts.join(''));
  }
  return pathParts.join('');
}

/**
 * Botanical leaf-seal finder eyes: the outer bounding vertex (0.3) and inward timing-pattern
 * vertex (0.6) stay crisp so every camera homography locks cleanly at any distance or tilt,
 * while the two flanking corners sweep into symmetric petal arcs (1.8 outer / 0.8 inner).
 */
function buildFinderEyes(size: number, quiet: number): { ringPath: string; corePath: string } {
  const specs: readonly (readonly [number, number, number, number])[] = [
    [quiet, quiet, 0, 2],
    [quiet + size - 7, quiet, 1, 3],
    [quiet, quiet + size - 7, 3, 1],
  ];
  const rings: string[] = [];
  const cores: string[] = [];
  for (const [ex, ey, outerCorner, innerCorner] of specs) {
    const rOut: [number, number, number, number] = [1.8, 1.8, 1.8, 1.8];
    rOut[outerCorner] = 0.3;
    rOut[innerCorner] = 0.6;
    const rIn: [number, number, number, number] = [
      Math.max(0, rOut[0] - 1),
      Math.max(0, rOut[1] - 1),
      Math.max(0, rOut[2] - 1),
      Math.max(0, rOut[3] - 1),
    ];
    const rCore: [number, number, number, number] = [0.95, 0.95, 0.95, 0.95];
    rCore[outerCorner] = 0.35;
    rCore[innerCorner] = 0.35;
    rings.push(
      roundedRectPath(ex, ey, 7, 7, rOut[0], rOut[1], rOut[2], rOut[3]) +
        roundedRectPath(ex + 1, ey + 1, 5, 5, rIn[0], rIn[1], rIn[2], rIn[3], true),
    );
    cores.push(roundedRectPath(ex + 2, ey + 2, 3, 3, rCore[0], rCore[1], rCore[2], rCore[3]));
  }
  return { ringPath: rings.join(''), corePath: cores.join('') };
}

const geometryCache = new WeakMap<AboutQrItem, AboutQrArtworkGeometry>();

/** Returns the cached vector geometry for one `/about` QR code. */
export function getAboutQrGeometry(item: AboutQrItem): AboutQrArtworkGeometry {
  const cached = geometryCache.get(item);
  if (cached) return cached;

  const size = item.matrix.length;
  const cx = size / 2;
  const cy = size / 2;
  const haloRx = item.haloSize * 0.28;
  const innerHalf = item.haloSize / 2 - haloRx;
  const clearance = 0.12;

  const active: boolean[][] = Array.from({ length: size }, (_, r) =>
    Array.from({ length: size }, (__, c) => {
      if (item.matrix[r][c] !== '1') return false;
      // Exclude the three 7×7 finder eyes (drawn as custom leaf-seal paths).
      if ((r < 7 && c < 7) || (r < 7 && c >= size - 7) || (r >= size - 7 && c < 7)) return false;
      // Exclude modules intersecting the centred badge halo plus breathing clearance.
      const px = Math.min(Math.max(cx, c), c + 1);
      const py = Math.min(Math.max(cy, r), r + 1);
      const dx = Math.max(Math.abs(px - cx) - innerHalf, 0);
      const dy = Math.max(Math.abs(py - cy) - innerHalf, 0);
      const dist = Math.hypot(dx, dy) - haloRx;
      return dist >= clearance;
    }),
  );

  const viewBox = size + item.quiet * 2;
  const center = viewBox / 2;
  const badgeRx = item.badgeSize * 0.26;
  const iconSize = item.badgeSize * item.emblemScale;
  const iconScale = iconSize / 24;
  const [nudgeX, nudgeY] = item.emblemOffset ?? [0, 0];
  const { ringPath, corePath } = buildFinderEyes(size, item.quiet);

  const geometry: AboutQrArtworkGeometry = {
    viewBox,
    dataPath: traceLiquidPath(active, item.quiet),
    eyeRingPath: ringPath,
    eyeCorePath: corePath,
    center,
    haloSize: item.haloSize,
    haloRx,
    badgeSize: item.badgeSize,
    badgeRx,
    iconSize,
    iconOffsetX: center - iconSize / 2 + nudgeX * iconScale,
    iconOffsetY: center - iconSize / 2 + nudgeY * iconScale,
    iconScale,
    emblemPath: item.emblemPath,
    emblemStroke: item.emblemStroke ?? 0,
  };
  geometryCache.set(item, geometry);
  return geometry;
}

/**
 * Serializes a standalone SVG document with concrete resolved colours for automated decoder
 * verification.
 */
export function serializeAboutQrSvg(item: AboutQrItem, colors: AboutQrSvgColors, pixelSize = 512): string {
  const g = getAboutQrGeometry(item);
  const hx = fmt(g.center - g.haloSize / 2);
  const bx = fmt(g.center - g.badgeSize / 2);
  const strokeAttrs =
    g.emblemStroke > 0
      ? ` stroke="${colors.badgeFg}" stroke-width="${fmt(g.emblemStroke)}" stroke-linejoin="round" stroke-linecap="round"`
      : '';
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${g.viewBox} ${g.viewBox}" width="${pixelSize}" height="${pixelSize}" shape-rendering="geometricPrecision">`,
    `<rect width="${g.viewBox}" height="${g.viewBox}" fill="${colors.paper}"/>`,
    `<path d="${g.dataPath}" fill="${colors.ink}"/>`,
    `<path d="${g.eyeRingPath}" fill="${colors.eyeRing}" fill-rule="evenodd"/>`,
    `<path d="${g.eyeCorePath}" fill="${colors.eyeCore}"/>`,
    `<rect x="${hx}" y="${hx}" width="${fmt(g.haloSize)}" height="${fmt(g.haloSize)}" rx="${fmt(g.haloRx)}" fill="${colors.paper}"/>`,
    `<rect x="${bx}" y="${bx}" width="${fmt(g.badgeSize)}" height="${fmt(g.badgeSize)}" rx="${fmt(g.badgeRx)}" fill="${colors.badgeBg}"/>`,
    `<g transform="translate(${fmt(g.iconOffsetX)} ${fmt(g.iconOffsetY)}) scale(${fmt(g.iconScale)})" fill="${colors.badgeFg}"${strokeAttrs}><path d="${g.emblemPath}"/></g>`,
    '</svg>',
  ].join('');
}
