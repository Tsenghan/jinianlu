#!/bin/sh
set -eu

DATA_PATH="${DATA_DIR:-/app/data}"

# Ensure bind-mounted host data directory and subdirectories exist
mkdir -p "$DATA_PATH" "$DATA_PATH/attachments" "$DATA_PATH/backups"

# When started as root (default Docker bind mount often creates host dir owned by root),
# make the mounted directory writable by the non-root `node` user and drop privileges.
if [ "$(id -u)" = "0" ]; then
  if ! su -s /bin/sh node -c "test -w \"$DATA_PATH\" && test -w \"$DATA_PATH/attachments\" && test -w \"$DATA_PATH/backups\"" 2>/dev/null; then
    chown -R node:node "$DATA_PATH"
  fi
  exec su -s /bin/sh node -c 'exec "$0" "$@"' -- "$@"
fi

exec "$@"
