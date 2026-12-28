'use client';

import Image from 'next/image';
import Link from 'next/link';
import { Fragment, type ReactNode } from 'react';
import { parseShare } from '@/lib/api/messages';
import type { PonyImage } from '@/lib/types/image';
import { messageTokens, remarkNotificationLinks, type MessageToken } from './messageText';
import ShareCard from './ShareCard';
import MarkdownRenderer from '@/components/MarkdownRenderer';

/** A run of tokens as inline content: text, links and emoji pictures. */
export function MessageTokens({ tokens }: { tokens: readonly MessageToken[] }) {
  return tokens.map((token, index) => {
    switch (token.type) {
      case 'text':
        return <Fragment key={index}>{token.text}</Fragment>;
      case 'emoji':
        return (
          <Image
            key={index}
            src={`/img/emoji/${token.emoji.name}.png`}
            alt={`[${token.emoji.label}]`}
            width={24}
            height={24}
            unoptimized
            draggable={false}
            className="mx-px inline-block size-6 align-text-bottom"
          />
        );
      case 'link':
        return token.internal ? (
          <Link key={index} scroll={false} href={token.href} className="prose-link focus-visible:ring-2 focus-ring">
            {token.text}
          </Link>
        ) : (
          <a
            key={index}
            href={token.href}
            target="_blank"
            rel="noopener noreferrer nofollow ugc"
            className="prose-link focus-visible:ring-2 focus-ring"
          >
            {token.text}
          </a>
        );
    }
  });
}

/** Up to this many emoji, and nothing else, draw large and without a bubble — as messengers do. */
const JUMBO_LIMIT = 3;

/**
 * A message's body, and whether it is an attachment (no bubble around it): a share card, or a
 * message of one to three emoji alone, drawn large.
 */
export function renderMessageBody(
  content: string,
  previews: ReadonlyMap<number, PonyImage>,
): { attachment: boolean; node: ReactNode } {
  const share = parseShare(content);
  if (share) {
    const preview = share.kind === 'image' && share.thumbUrl ? previews.get(share.imageId) : undefined;
    return { attachment: true, node: <ShareCard target={share} preview={preview} /> };
  }
  const origin = typeof window === 'undefined' ? undefined : window.location.origin;
  const tokens = messageTokens(content, origin);
  const emoji = tokens.filter((token) => token.type === 'emoji');
  const onlyEmoji =
    emoji.length > 0 &&
    emoji.length <= JUMBO_LIMIT &&
    tokens.every((token) => token.type === 'emoji' || (token.type === 'text' && token.text.trim() === ''));
  if (onlyEmoji) {
    return {
      attachment: true,
      node: (
        <span className="flex gap-1">
          {emoji.map((token, index) =>
            token.type === 'emoji' ? (
              <Image
                key={index}
                src={`/img/emoji/${token.emoji.name}.png`}
                alt={`[${token.emoji.label}]`}
                width={48}
                height={48}
                unoptimized
                draggable={false}
                className="size-12 object-contain"
              />
            ) : null,
          )}
        </span>
      ),
    };
  }
  return { attachment: false, node: <MessageTokens tokens={tokens} /> };
}

const NOTIFICATION_PLUGINS = [remarkNotificationLinks];

/** A notification's body: Markdown, with its bare URLs and canonical in-app paths clickable too. */
export function NotificationBody({ content }: { content: string }) {
  return <MarkdownRenderer content={content} remarkPlugins={NOTIFICATION_PLUGINS} />;
}
