#!/usr/bin/env bash
# Pune clona de pe server să tragă din repo-ul ales: GIT_REPO din .env, altfel REPO din ecosystem.config.js. Îl apelează deploy.sh și auto-deploy.sh.
# Un token deja salvat în adresa existentă (https://token@github.com/…) rămâne, cât timp repo-ul e același.
set -euo pipefail
cd "$(dirname "$0")/.."

repo=$(node -p 'require("./ecosystem.config.js").apps[0].env.GIT_REPO')
[ -n "$repo" ] || exit 0

bare() { printf '%s' "$1" | sed -E 's#^(https?://)[^/@]*@#\1#; s#/$##; s#\.git$##'; }
current=$(git remote get-url origin 2>/dev/null || true)

if [ -z "$current" ]; then
  git remote add origin "$repo"
elif [ "$current" = "$repo" ] || { [ "$(bare "$repo")" = "$(bare "$current")" ] && [[ ! "$repo" =~ ^https?://[^/]*@ ]]; }; then
  exit 0
else
  git remote set-url origin "$repo"
fi
echo "[$(date -Is)] repo-ul de unde se trage codul: $(bare "$repo")"
