#!/usr/bin/env bash
# Creates the first Super Admin. Asks for the details; the password isn't shown or saved in the shell history.
set -euo pipefail
cd "$(dirname "$0")/.."
read -rp "Your email: " ADMIN_EMAIL
read -rp "Your name: " ADMIN_NAME
while :; do
  read -rsp "Choose a password (12 or more characters): " ADMIN_PASSWORD; echo
  read -rsp "Type it again: " again; echo
  [ "${#ADMIN_PASSWORD}" -ge 12 ] || { echo "Too short."; continue; }
  [ "$ADMIN_PASSWORD" = "$again" ] && break
  echo "They don't match."
done
export ADMIN_EMAIL ADMIN_NAME ADMIN_PASSWORD
docker compose run --rm migrate node packages/server/dist/create-admin.mjs
