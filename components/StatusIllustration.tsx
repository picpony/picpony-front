'use client';

import Image from 'next/image';
import { useState } from 'react';
import { MdSearchOff } from 'react-icons/md';
import { MdErrorOutline } from '@/components/icons/common';
import { ICON } from '@/lib/icons';

type Artwork = '404' | 'search-empty' | 'page-error' | 'offline';

/** Only the large route and search states opt in. Keep the title and action independent of the asset. */
export default function StatusIllustration({ artwork }: { artwork: Artwork }) {
  const [failed, setFailed] = useState<Artwork | null>(null);
  if (failed === artwork) {
    if (artwork === '404')
      return (
        <span className="text-display-l" aria-hidden="true">
          404
        </span>
      );
    const Fallback = artwork === 'search-empty' ? MdSearchOff : MdErrorOutline;
    return <Fallback size={ICON.display} aria-hidden="true" />;
  }

  return (
    <Image
      src={`/img/caicai/${artwork}.svg`}
      alt=""
      width={288}
      height={192}
      unoptimized
      loading="eager"
      className="h-auto w-60 max-w-full sm:w-72"
      onError={() => setFailed(artwork)}
    />
  );
}
