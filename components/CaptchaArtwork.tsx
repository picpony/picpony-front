'use client';

import Image from 'next/image';
import { useState } from 'react';
import { ICON } from '@/lib/icons';
import { MdErrorOutline } from './icons/common';
import { MdCheckCircle } from './icons/shell';

export type CaptchaArtworkKind = 'verified' | 'cooldown' | 'retry';

/** Decorative only. Warm the success image behind the challenge, never wait for it. */
export default function CaptchaArtwork({ kind, visible = true }: { kind: CaptchaArtworkKind; visible?: boolean }) {
  const [failed, setFailed] = useState<CaptchaArtworkKind | null>(null);

  return (
    <div
      aria-hidden="true"
      className={
        visible
          ? 'absolute inset-0 grid place-items-center overflow-hidden rounded-md bg-surface-container-highest'
          : 'hidden'
      }
    >
      {failed === kind ? (
        kind === 'verified' ? (
          <MdCheckCircle size={ICON.display} className="text-success" />
        ) : (
          <MdErrorOutline size={ICON.display} className="text-error" />
        )
      ) : (
        <Image
          key={kind}
          src={`/img/caicai/guard/${kind}.webp`}
          alt=""
          width={620}
          height={310}
          unoptimized
          draggable={false}
          loading="eager"
          className="h-full w-full object-contain"
          onError={() => setFailed(kind)}
        />
      )}
    </div>
  );
}
