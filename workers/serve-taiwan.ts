import { readFileSync } from 'node:fs';
import { createMediaQuota, REMOTE_RELAY_MONTHLY_BYTES } from '@/lib/mediaQuota.server';
import { createRemoteMediaRelay } from './taiwan-media';

const directory = process.env.PICPONY_MEDIA_STATE_DIR ?? '/var/lib/picpony-media';
const token = readFileSync('/etc/picpony-media/control.key', 'utf8').trim();
const quota = createMediaQuota(directory, Date.now, REMOTE_RELAY_MONTHLY_BYTES);
createRemoteMediaRelay(quota, token).listen(Number(process.env.PORT ?? 8787), process.env.HOST ?? '127.0.0.1');
