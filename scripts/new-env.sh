#!/usr/bin/env bash
# Creates .env with random passwords. Never overwrites an existing one.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -e .env ] && { echo ".env already exists. Nothing changed."; exit 1; }
umask 077
while IFS= read -r l; do case "$l" in *_PASSWORD=|AI_SERVICE_TOKEN=|DOMAIN_CONFIG_TOKEN=) echo "$l$(openssl rand -hex 24)";; SECRETS_KEY=) echo "$l$(openssl rand -base64 32)";; *) echo "$l";; esac; done < .env.example > .env
echo "Created .env. Now set APP_URL, APP_HOST and the mail settings in it."
