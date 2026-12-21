'use client';

import { useId, useState, type ReactNode } from 'react';
import { MdAdd, MdExpandLess } from 'react-icons/md';
import Button from '@/components/Button';
import Collapse from '@/components/Collapse';
import SectionHeading from '@/components/SectionHeading';

/** Keep records immediately reachable, without discarding the creation draft when collapsed. */
export default function RecordListHeader({
  id,
  title,
  addLabel,
  children,
}: {
  id: string;
  title: string;
  addLabel: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const form = useId();
  return (
    <div>
      <SectionHeading
        as="h3"
        className="mb-0"
        actions={
          <Button
            variant={open ? 'tonal' : 'filled'}
            icon={open ? <MdExpandLess /> : <MdAdd />}
            aria-expanded={open}
            aria-controls={form}
            onClick={() => setOpen(!open)}
          >
            {open ? '收起表单' : addLabel}
          </Button>
        }
      >
        <span id={id}>{title}</span>
      </SectionHeading>
      <Collapse open={open} id={form}>
        <div className="pt-4">{children}</div>
      </Collapse>
    </div>
  );
}
