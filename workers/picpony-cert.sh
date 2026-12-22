#!/bin/sh
set -eu
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
certbot renew --cert-name api.picponycdn.top --quiet --non-interactive || {
    logger -t picpony-cert "Automatic renewal check failed for api.picponycdn.top"
    exit 1
}
