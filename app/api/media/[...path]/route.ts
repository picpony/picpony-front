import { relayMedia } from '@/lib/mediaRelay.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = relayMedia;
export const HEAD = relayMedia;
