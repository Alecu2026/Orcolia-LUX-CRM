#!/usr/bin/env bash
# Instalează WAHA (WhatsApp HTTP API) lângă CRM, în Docker, și o leagă de aplicație.
# Rulează o singură dată, pe server, din folderul aplicației:   bash deploy/waha/install.sh
# Poți să-l rulezi din nou oricând: nu schimbă cheia și nu pierde sesiunea WhatsApp.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP="$(cd "$HERE/../.." && pwd)"
ENVF="$APP/.env"
PORT="${WAHA_PORT:-3001}"
# Al doilea CRM pe același server: WAHA_PORT=3011 WAHA_CONTAINER=waha-altul WAHA_PROJECT=waha-altul bash deploy/waha/install.sh  (fiecare CRM își conectează numărul lui)
CONTAINER="${WAHA_CONTAINER:-waha}"
PROJECT="${WAHA_PROJECT:-waha}"
# SKIP_PM2=1: nu repornește aplicația (o repornești tu)
die() { echo "!! $*" >&2; exit 1; }
SUDO=""; [ "$(id -u)" -ne 0 ] && SUDO="sudo"

[ -f "$ENVF" ] || die "Nu găsesc $ENVF — rulează scriptul din folderul aplicației (cel cu .env)."

# 1. Docker
if ! command -v docker >/dev/null 2>&1; then
  echo "→ Instalez Docker…"
  command -v curl >/dev/null 2>&1 || die "Lipsește curl (apt install curl)."
  curl -fsSL https://get.docker.com | $SUDO sh
fi
if $SUDO docker compose version >/dev/null 2>&1; then DC="$SUDO docker compose"
elif command -v docker-compose >/dev/null 2>&1; then DC="$SUDO docker-compose"
else die "Docker e instalat, dar fără «docker compose». Instalează pachetul docker-compose-plugin."; fi
$SUDO systemctl enable --now docker >/dev/null 2>&1 || true

# 2. Cheia API (generată o dată, păstrată în deploy/waha/.env, accesibilă doar proprietarului)
if [ ! -f "$HERE/.env" ] || ! grep -q '^WAHA_API_KEY=.' "$HERE/.env"; then
  if command -v openssl >/dev/null 2>&1; then KEY="$(openssl rand -hex 24)"; else KEY="$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"; fi
  ( umask 077; printf 'WAHA_API_KEY=%s\nWAHA_PORT=%s\nWAHA_CONTAINER=%s\nWAHA_PROJECT=%s\n' "$KEY" "$PORT" "$CONTAINER" "$PROJECT" > "$HERE/.env" )
fi
KEY="$(grep '^WAHA_API_KEY=' "$HERE/.env" | head -1 | cut -d= -f2-)"
PORT="$(grep '^WAHA_PORT=' "$HERE/.env" | head -1 | cut -d= -f2- || true)"; PORT="${PORT:-3001}"
CONTAINER="$(grep '^WAHA_CONTAINER=' "$HERE/.env" | head -1 | cut -d= -f2- || true)"; CONTAINER="${CONTAINER:-waha}"
PROJECT="$(grep '^WAHA_PROJECT=' "$HERE/.env" | head -1 | cut -d= -f2- || true)"; PROJECT="${PROJECT:-waha}"

# 3. Pornește WAHA
echo "→ Pornesc WAHA (prima dată descarcă imaginea, ~1–2 minute)…"
( cd "$HERE" && $DC -p "$PROJECT" --env-file "$HERE/.env" up -d )

# 4. Așteaptă să răspundă
echo -n "→ Aștept WAHA"
ok=""
for _ in $(seq 1 60); do
  if curl -fsS -m 3 -H "X-Api-Key: $KEY" "http://127.0.0.1:$PORT/api/sessions" >/dev/null 2>&1; then ok=1; break; fi
  echo -n "."; sleep 2
done
echo
[ -n "$ok" ] || die "WAHA nu răspunde pe portul $PORT. Vezi:  $SUDO docker logs $CONTAINER --tail 50"

# 5. Leagă CRM-ul de WAHA (WAHA_URL și WAHA_API_KEY în .env; copia veche rămâne în .env.bak-waha)
cp -p "$ENVF" "$ENVF.bak-waha" 2>/dev/null || true
setenv() { # setenv NUME valoare: înlocuiește linia dacă există, altfel o adaugă
  if grep -q "^$1=" "$ENVF"; then
    local tmp; tmp="$(mktemp)"; awk -v k="$1" -v v="$2" 'BEGIN{FS=OFS="="} $1==k {print k"="v; next} {print}' "$ENVF" > "$tmp" && cat "$tmp" > "$ENVF"; rm -f "$tmp"
  else
    [ -n "$(tail -c1 "$ENVF")" ] && echo >> "$ENVF"
    echo "$1=$2" >> "$ENVF"
  fi
}
setenv WAHA_URL "http://127.0.0.1:$PORT"
setenv WAHA_API_KEY "$KEY"

# 6. Repornește aplicația ca să citească .env
if [ -n "${SKIP_PM2:-}" ]; then
  echo "→ SKIP_PM2: repornește tu aplicația ca să citească .env."
elif command -v pm2 >/dev/null 2>&1 && [ -f "$APP/ecosystem.config.js" ]; then
  echo "→ Repornesc aplicația (pm2)…"
  ( cd "$APP" && pm2 reload ecosystem.config.js --update-env ) || echo "!! pm2 reload a eșuat: repornește aplicația manual."
else
  echo "→ Repornește aplicația (pm2 reload ecosystem.config.js --update-env), ca să citească .env."
fi

echo
echo "Gata. WAHA rulează pe 127.0.0.1:$PORT (nu e vizibil din rețea)."
echo "Acum deschide în CRM pagina «WhatsApp» și scanează codul QR cu telefonul."
echo "Cheia e în $HERE/.env și în $ENVF (nu o da nimănui)."
