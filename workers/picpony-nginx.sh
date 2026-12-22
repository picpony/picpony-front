#!/bin/sh
set -eu
[ "${RENEWED_LINEAGE:-}" = /etc/letsencrypt/live/api.picponycdn.top ] || exit 0
/usr/sbin/nginx -t
/sbin/rc-service nginx reload
logger -t picpony-cert "Renewed api.picponycdn.top and reloaded nginx"
