'use client';

import { useRef, useState } from 'react';
import { MdGridView } from 'react-icons/md';
import Card from '@/components/Card';
import IconButton from '@/components/IconButton';
import Modal from '@/components/Modal';
import SectionHeading from '@/components/SectionHeading';
import { cn } from '@/lib/utils';
import type { AdminTab, AdminTabId } from './registry';

/** Direct access to distant sections without swiping through the entire horizontal rail. */
export default function SectionPicker({
  tabs,
  value,
  onChange,
}: {
  tabs: AdminTab[];
  value: AdminTabId;
  onChange: (id: AdminTabId) => void;
}) {
  const [open, setOpen] = useState(false);
  const pending = useRef<AdminTabId | null>(null);
  const groups = new Set(tabs.map((tab) => tab.group));
  return (
    <>
      <IconButton
        variant="quiet"
        icon={<MdGridView />}
        aria-label="全部分区"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          pending.current = null;
          setOpen(true);
        }}
      />
      <Modal
        isOpen={open}
        onClose={() => setOpen(false)}
        title="全部分区"
        onExited={() => {
          /* Release the dialog’s Back entry and scroll lock before switching the pane. */
          const next = pending.current;
          pending.current = null;
          if (next) onChange(next);
        }}
      >
        <div className="@container space-y-4">
          {[...groups].map((group) => (
            <section key={group}>
              <SectionHeading level="group">{group}</SectionHeading>
              <div className="grid grid-cols-2 gap-2 @md:grid-cols-3">
                {tabs
                  .filter((tab) => tab.group === group)
                  .map((tab) => (
                    <Card
                      key={tab.id}
                      interactive
                      variant={tab.id === value ? 'filled' : 'outlined'}
                      padding="none"
                      aria-current={tab.id === value ? 'page' : undefined}
                      className={cn(
                        'flex min-h-12 min-w-0 items-center justify-center gap-2 p-2 text-label-l @xs:justify-start @xs:px-3',
                        tab.id === value && 'forced-selected',
                      )}
                      onClick={() => {
                        pending.current = tab.id;
                        setOpen(false);
                      }}
                    >
                      <span
                        aria-hidden="true"
                        className="hidden shrink-0 text-primary-ink forced-colors:text-current @xs:block"
                      >
                        {tab.id === value ? tab.activeIcon : tab.icon}
                      </span>
                      <span className="min-w-0 wrap-anywhere">{tab.label}</span>
                    </Card>
                  ))}
              </div>
            </section>
          ))}
        </div>
      </Modal>
    </>
  );
}
