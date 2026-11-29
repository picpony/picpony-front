/** Desktop navigation states; the phone's modal drawer is independent.
 * See docs/design/layout.md#navigation-geometry. */
export type SidebarMode = 'expanded' | 'icons' | 'hidden';

export function parseSidebarMode(value: string | null | undefined): SidebarMode {
  if (value === 'icons' || value === 'hidden') return value;
  return 'expanded';
}
