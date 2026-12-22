import { readFileSync } from 'node:fs';
import { createMediaQuota, TAIWAN_MONTHLY_BYTES } from '@/lib/mediaQuota.server';
import { createTaiwanRelay } from './taiwan-media';

const directory = process.env.PICPONY_MEDIA_STATE_DIR ?? '/var/lib/picpony-media';
const token = readFileSync('/etc/picpony-media/control.key', 'utf8').trim();
const quota = createMediaQuota(directory, Date.now, TAIWAN_MONTHLY_BYTES);
createTaiwanRelay(quota, token).listen(Number(process.env.PORT ?? 8787), process.env.HOST ?? '127.0.0.1');
