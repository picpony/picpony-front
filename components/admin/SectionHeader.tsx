'use client';

import type { ReactNode } from 'react';
import { ICON } from '@/lib/icons';
import RefreshButton from './RefreshButton';
import { ADMIN_SECTIONS, type AdminSectionId } from './sections';

interface SectionHeaderProps {
  /** The section this panel is: its name and mark are the rail tab's own (`ADMIN_SECTIONS`). */
  section: AdminSectionId;
  subtitle?: ReactNode;
  /** Re-reads the panel's list. Omit where there is nothing to re-read (a form-only section). */
  onRefresh?: () => void;
  refreshLabel?: string;
  /** The refresh is itself running — its spinner, never a second label. */
  isLoading?: boolean;
  actions?: ReactNode;
}

/** The title and refresh stay together. Secondary commands get a full row until the pane
 * can fit the whole toolbar (including the glossary’s three actions) without moving the title. */
export default function SectionHeader({
  section,
  subtitle,
  onRefresh,
  refreshLabel,
  isLoading,
  actions,
}: SectionHeaderProps) {
  const { label, glyph: Glyph } = ADMIN_SECTIONS[section];
  return (
    <header className="flex min-w-0 flex-wrap items-center gap-3">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span
          aria-hidden="true"
          className="grid size-10 shrink-0 place-items-center rounded-md bg-primary-container text-on-primary-container"
        >
          <Glyph size={ICON.standard} />
        </span>
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 className="text-title-l text-on-surface">{label}</h2>
          {subtitle && <p className="text-body-m tabular-nums text-on-surface-variant wrap-anywhere">{subtitle}</p>}
        </div>
      </div>
      {onRefresh && <RefreshButton onClick={onRefresh} label={refreshLabel} loading={isLoading} />}
      {actions && <div className="flex w-full min-w-0 flex-wrap items-center gap-2 @2xl/pane:w-auto">{actions}</div>}
    </header>
  );
}
