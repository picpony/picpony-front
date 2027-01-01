#!/usr/bin/env bash
# Server half of the deploy: replace the BaoTa-managed app directory with a release the CI job
# already uploaded, restart the Node project through the panel's own CLI, and roll back if the
# health check fails.
#
# This file is piped over SSH as `RELEASE_ID=… bash -s`; it runs as root on the Ubuntu host.
# The workflow uploads the unpacked artifact to $RELEASES_DIR/$RELEASE_ID before calling it.
#
# BaoTa restarts a Node project with:
#   /www/server/panel/pyenv/bin/python3 /www/server/panel/script/nodejs-service.py <name> stop|start
# so no panel API token is involved. The project's `path` column in site.db is the working
# directory the panel `cd`s into, which is why the app lives directly in $APP_DIR.
set -uo pipefail
set +x
media_key=${MEDIA_DEPLOY_INPUT:-}
unset MEDIA_DEPLOY_INPUT

APP_DIR=${APP_DIR:-/www/wwwroot/picpony-front}
RELEASES_DIR=${RELEASES_DIR:-/www/wwwroot/picpony-front-releases}
PROJECT=${PROJECT:-picpony-front}
PORT=${PORT:-3100}
HEALTH_URL=${HEALTH_URL:-http://127.0.0.1:$PORT/sw.js}
LOG_FILE=${LOG_FILE:-/www/wwwlogs/nodejs/$PROJECT.log}
KEEP_RELEASES=${KEEP_RELEASES:-3}
RELEASE_ID=${RELEASE_ID:?RELEASE_ID is required}
RELEASE_DIR="$RELEASES_DIR/$RELEASE_ID"
CLI=(/www/server/panel/pyenv/bin/python3 /www/server/panel/script/nodejs-service.py)

log() { printf '[deploy] %s\n' "$*"; }
fail() { log "ERROR: $*"; exit 1; }

[ -d "$RELEASE_DIR" ] || fail "release directory $RELEASE_DIR is missing"
[ -f "$RELEASE_DIR/server.js" ] || fail "$RELEASE_ID has no server.js"
[ -d "$RELEASE_DIR/.next/static" ] || fail "$RELEASE_ID has no .next/static"
[ -d "$RELEASE_DIR/node_modules" ] || fail "$RELEASE_ID has no node_modules"

free_kb=$(df -Pk "$RELEASES_DIR" | awk 'NR==2 {print $4}')
[ "${free_kb:-0}" -ge 524288 ] || fail 'less than 512MB free on the releases filesystem'

prev=$(readlink -f "$RELEASES_DIR/current" 2>/dev/null || true)
log "release=$RELEASE_ID previous=${prev:-none} app=$APP_DIR"

# Verify the management endpoint before stopping the running release. The stable
# credential is outside both the web root and the rotating release directories.
install_media_token() {
  [ -n "$media_key" ] || return 0
  [[ $media_key =~ ^[0-9a-f]{64}$ ]] || fail 'invalid media secret'
  local pid uid dir tmp code
  pid=$(ss -H -ltnp "sport = :$PORT" | awk -F'pid=' 'NR==1 {split($2, a, ","); print a[1]}') || return 1
  [[ $pid =~ ^[0-9]+$ ]] || return 1
  [ "$(readlink -f "/proc/$pid/cwd")" = "$(readlink -f "$APP_DIR")" ] || return 1
  uid=$(ps -o euid= -p "$pid" | tr -d '[:space:]') || return 1
  [[ $uid =~ ^[0-9]+$ ]] || return 1
  dir=/etc/picpony-front
  [ ! -L "$dir" ] || return 1
  if [ ! -d "$dir" ]; then install -d -o root -g root -m 0711 "$dir" || return 1; fi
  [ "$(stat -c %u "$dir")" = 0 ] && [ -z "$(find "$dir" -maxdepth 0 -perm /022 -print)" ] || return 1
  if [ -f "$dir/taiwan-media.token" ] && [ ! -L "$dir/taiwan-media.token" ] &&
     [ "$(stat -c %u:%a "$dir/taiwan-media.token")" = "$uid:400" ] &&
     printf '%s\n' "$media_key" | cmp -s - "$dir/taiwan-media.token"; then
    return 0
  fi
  # A transient relay outage must not block unrelated releases once provisioned.
  code=$(printf 'Authorization: Bearer %s\n' "$media_key" | curl -q -sS --noproxy '*' --max-time 12 \
    -H @- -o /dev/null -w '%{http_code}' https://api.picponycdn.top:14705/_picpony/traffic) || return 1
  [ "$code" = 200 ] || return 1
  tmp=$(mktemp "$dir/.taiwan.XXXXXXXX") || return 1
  if printf '%s\n' "$media_key" > "$tmp" && chmod 0400 "$tmp" && chown "$uid" "$tmp" &&
     mv -fT "$tmp" "$dir/taiwan-media.token"; then
    log 'verified and installed Taiwan media credential outside the release'
  else
    rm -f -- "$tmp"
    return 1
  fi
}
install_media_token || fail 'media preflight failed; current release left running'
unset media_key

wait_for_port_free() {
  for _ in $(seq 1 10); do
    if ! ss -ltn 2>/dev/null | grep -Eq ":$PORT([[:space:]]|$)"; then return 0; fi
    sleep 1
  done
  return 1
}

stop_app() {
  "${CLI[@]}" "$PROJECT" stop >/dev/null 2>&1 || true
  wait_for_port_free && return 0
  log "panel stop did not free :$PORT; killing the listener"
  mapfile -t pids < <(ss -ltnp 2>/dev/null | grep -E ":$PORT([[:space:]]|$)" | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u)
  if [ "${#pids[@]}" -gt 0 ]; then
    kill "${pids[@]}" 2>/dev/null || true
  fi
  sleep 2
  wait_for_port_free
}

start_app() {
  "${CLI[@]}" "$PROJECT" start >/dev/null 2>&1 || true
  for _ in $(seq 1 30); do
    if curl -fsS --max-time 3 "$HEALTH_URL" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  return 1
}

# `.next/cache` holds the image optimiser's output and is deliberately not part of a release; keep
# whatever the previous run filled it with. `.env*` is deployment configuration, not build output.
sync_release() {
  rsync -a --no-owner --no-group --delete \
    --exclude '.next/cache' \
    --exclude '.env' \
    --exclude '.env.*' \
    "$1/" "$APP_DIR/" || return 1
  # Open tabs can still request chunks from the previous build. Copy from the immutable
  # release, not the merged app directory, so older generations expire on the next sync.
  if [ "$1" = "$RELEASE_DIR" ] && [ -n "$prev" ] && [ -d "$prev/.next/static" ]; then
    rsync -a --no-owner --no-group --ignore-existing "$prev/.next/static/" "$APP_DIR/.next/static/"
  fi
}

log 'stopping the project'
stop_app || fail "port $PORT is still in use"

log "syncing $RELEASE_ID into $APP_DIR"
if ! sync_release "$RELEASE_DIR"; then
  if [ -n "$prev" ] && [ -d "$prev" ]; then
    log "rsync failed; restoring $(basename "$prev")"
    sync_release "$prev" || true
  fi
  start_app || true
  fail 'rsync failed'
fi

log 'starting the project'
if start_app; then
  ln -sfn "$RELEASE_DIR" "$RELEASES_DIR/current"
  log "healthy at $HEALTH_URL"
else
  log 'health check failed; last log lines:'
  tail -n 30 "$LOG_FILE" 2>/dev/null || true
  if [ -n "$prev" ] && [ -d "$prev" ]; then
    log "rolling back to $(basename "$prev")"
    sync_release "$prev" && { start_app || log 'rollback start failed'; }
  fi
  fail 'deploy failed'
fi

current=$(readlink -f "$RELEASES_DIR/current" 2>/dev/null || true)
log 'pruning old releases'
kept=0
while IFS= read -r dir; do
  [ -n "$dir" ] || continue
  dir=${dir%/}
  [ -L "$dir" ] && continue
  [ "$dir" = "$current" ] && continue
  [ "$dir" = "$prev" ] && continue
  kept=$((kept + 1))
  [ "$kept" -le "$KEEP_RELEASES" ] && continue
  log "removing $dir"
  rm -rf "$dir"
done < <(find "$RELEASES_DIR" -mindepth 1 -maxdepth 1 -type d -printf '%T@ %p\n' 2>/dev/null | sort -rn | cut -d' ' -f2-)

log 'done'
