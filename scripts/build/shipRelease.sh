#!/usr/bin/env bash
# Deployment step only. Never pass this token to a build, artifact, command argument or log.
set +x
set -euo pipefail
[[ $RELEASE_ID =~ ^[0-9]+$ ]] || exit 1
key=${PICPONY_TAIWAN_MEDIA_TOKEN:-}
key=${key%$'\r'}
unset PICPONY_TAIWAN_MEDIA_TOKEN
case ${NEXT_PUBLIC_PICPONY_TAIWAN_MEDIA_ORIGIN:-} in
  ''|https://api.picponycdn.top:14705|https://api.picponycdn.top:14705/)
    [[ $key =~ ^[0-9a-f]{64}$ ]] || { echo 'Missing or invalid Taiwan management secret' >&2; exit 1; }
    ;;
  *) key='' ;;
esac

# The first line is data, not shell source. Read it separately before bash consumes the script.
{
  printf '%s\n' "$key"
  cat scripts/build/deployServer.sh
} | ssh -p "$PORT" -i "$HOME/.ssh/id_ed25519" -o IdentitiesOnly=yes -o BatchMode=yes \
  "$USER@$HOST" 'IFS= read -r media_key && MEDIA_DEPLOY_INPUT="$media_key" RELEASE_ID='"$RELEASE_ID"' bash -s'
