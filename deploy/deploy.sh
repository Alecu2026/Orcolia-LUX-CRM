#!/usr/bin/env bash
# Deploy pe server, din repo-ul clonat:   bash deploy/deploy.sh      (îl pornește și deploy/auto-deploy.sh la fiecare commit nou)
#  - un singur deploy odată (lock): push-uri rapide una după alta nu se calcă;
#  - `npm ci` doar dacă s-au schimbat dependențele (sau lipsește node_modules); `prisma generate` la fiecare deploy (schema poate avea câmpuri noi);
#  - după build, aplicația se reîncarcă și se verifică (GET /login); dacă build-ul pică sau aplicația nu răspunde, revine automat la commit-ul anterior
#    și îl reține în logs/.failed-commit, ca deploy-ul automat să nu-l mai reîncerce în buclă (un commit nou îl reîncearcă);
#  - schema Prisma schimbată: `prisma db push` rulează singur doar cu AUTO_DB_PUSH=1 în .env; altfel doar te avertizează.
# Atenție: build-ul (`rimraf .next` + `next build`) durează câteva minute, timp în care aplicația răspunde cu erori — pune push-urile în afara orelor de lucru.
set -euo pipefail
cd "$(dirname "$0")/.."

die() { echo "$*" >&2; exit 1; }

# valoarea unei variabile din .env.local sau .env (primul fișier care o definește câștigă, ca în Next); fără ghilimele și fără comentariul de după
env_get() {
  local f line v
  for f in .env.local .env; do
    [ -f "$f" ] || continue
    line=$(grep -E "^[[:space:]]*$1[[:space:]]*=" "$f" | tail -1 || true)
    [ -n "$line" ] || continue
    v=${line#*=}
    printf '%s' "$v" | tr -d '\r' | sed -E "s/^[[:space:]]+//; s/[[:space:]]+#.*\$//; s/[[:space:]]+\$//; s/^\"(.*)\"\$/\\1/; s/^'(.*)'\$/\\1/"
    return 0
  done
  return 0
}

[ -f .env ] || [ -f .env.local ] || die "Lipsește .env — copiază .env.example și completează-l (cel puțin DATABASE_URL și SESSION_SECRET)."
for k in DATABASE_URL SESSION_SECRET; do
  [ -n "$(env_get "$k")" ] || die "$k e gol în .env — fără el aplicația pornește în mod DEMO (fără bază de date și fără autentificare)."
done
[ -n "$(env_get NEXT_PUBLIC_APP_URL)" ] || echo "ATENȚIE: NEXT_PUBLIC_APP_URL e gol în .env (se coace la build: linkurile din emailuri și PWA ies greșit)."
for c in git npm npx pm2 flock curl; do command -v "$c" >/dev/null || die "$c nu e instalat (pm2:  npm i -g pm2;  flock vine cu util-linux)."; done

# numele și portul vin din ecosystem.config.js (o singură sursă): dacă deploy-ul ar folosi alt nume decât procesul pm2, reload-ul n-ar reporni nimic
read_cfg() {
  NAME=$(node -p 'require("./ecosystem.config.js").apps[0].name')
  PORT=$(node -p 'require("./ecosystem.config.js").apps[0].env.PORT')   # portul se schimbă doar în ecosystem.config.js
}
read_cfg
BUILD_HEAP=$(env_get BUILD_HEAP_MB); BUILD_HEAP=${BUILD_HEAP:-4096}

exec 9>/tmp/"$NAME"-deploy.lock
flock -n 9 || { echo "Alt deploy rulează deja."; exit 0; }

# la reload pm2 nu schimbă modul (fork / cluster) și nici numărul de procese: true dacă ce rulează diferă de ecosystem.config.js
needs_recreate() {
  pm2 jlist 2>/dev/null | node -e '
    const text = require("node:fs").readFileSync(0, "utf8");
    const at = text.search(/\[\s*[{\]]/);
    const want = require("./ecosystem.config.js").apps[0];
    const have = (at < 0 ? [] : JSON.parse(text.slice(at))).filter((p) => p.name === want.name);
    const differs = have.length !== want.instances || have.some((p) => p.pm2_env.exec_mode !== want.exec_mode + "_mode");
    process.exit(have.length && differs ? 0 : 1);'
}

# pornește / reîncarcă DOAR aplicația (nu și watcher-ul care a pornit acest script)
start_or_reload() {
  mkdir -p logs
  if needs_recreate; then
    echo "modul sau numărul de procese s-a schimbat → recreez $NAME (câteva secunde de pauză)"
    pm2 delete "$NAME" >/dev/null
  fi
  STARTED_MS=$(node -p 'Date.now()')
  pm2 startOrReload ecosystem.config.js --only "$NAME" --update-env
  pm2 save >/dev/null
}

# toate instanțele aplicației noastre sunt online și au fost (re)pornite de acest deploy — altfel un alt proiect de pe același port ar trece verificarea
restarted() {
  pm2 jlist 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const a=JSON.parse(s.slice(s.indexOf("[{"))).filter(p=>p.name===process.argv[1]);process.exit(a.length&&a.every(p=>p.pm2_env.status==="online"&&p.pm2_env.pm_uptime>=Number(process.argv[2]))?0:1)}catch{process.exit(1)}})' "$NAME" "${STARTED_MS:-0}"
}

install_and_build() {
  if [ ! -d node_modules ] || [ "${1:-}" = "force" ]; then npm ci || return 1; fi
  npx prisma generate || return 1
  NODE_OPTIONS="--max-old-space-size=$BUILD_HEAP" npm run build || return 1
}

# aplicația răspunde pe portul ei? (pagina de login, fără autentificare)
healthy() {
  local i
  for ((i = 1; i <= ${HEALTH_TRIES:-45}; i++)); do
    restarted && curl -fsS -o /dev/null --max-time 5 "http://127.0.0.1:$PORT/login" 2>/dev/null && return 0
    sleep "${HEALTH_WAIT:-2}"
  done
  return 1
}

# revine la commit-ul dinainte de deploy, îl reconstruiește și îl pornește; commit-ul eșuat se reține (nu se mai reîncearcă automat)
rollback() {
  echo "!! $1 — revin la ${PREV:0:7}"
  mkdir -p logs
  echo "$NEW" > logs/.failed-commit
  git reset --hard "$PREV"
  install_and_build force || { echo "!! Nici versiunea anterioară nu se construiește: aplicația poate fi oprită. Verifică logurile și rulează din nou deploy/deploy.sh."; exit 1; }
  start_or_reload
  if healthy; then echo "Versiunea anterioară (${PREV:0:7}) rulează din nou."; else echo "!! Nici versiunea anterioară nu răspunde pe portul $PORT — verifică:  pm2 logs $NAME"; fi
  exit 1
}

PREV=$(git rev-parse HEAD)
BRANCH=$(git rev-parse --abbrev-ref HEAD)
[ "$BRANCH" != "HEAD" ] || die "Clona de pe server e pe un commit, nu pe un branch (git checkout main)."
echo "[$(date -Is)] git pull origin $BRANCH (acum: ${PREV:0:7})"
bash deploy/set-origin.sh
# npm de pe server rescrie uneori package-lock.json; fără restaurare, git pull se oprește la „modificări locale”
git checkout --quiet -- package-lock.json 2>/dev/null || true
git pull --ff-only origin "$BRANCH" || die "git pull a eșuat (modificări locale pe server sau istoric divergent). Rezolvă pe server, apoi rulează din nou."
NEW=$(git rev-parse HEAD)
read_cfg # ecosystem.config.js se poate să se fi schimbat prin pull

NEED_CI=""
if [ "$PREV" != "$NEW" ] && git diff --name-only "$PREV" "$NEW" | grep -Eq '^package(-lock)?\.json$'; then NEED_CI=force; fi

if ! install_and_build "$NEED_CI"; then
  [ "$PREV" != "$NEW" ] || die "!! Build eșuat pe ${NEW:0:7}, iar înainte de acest deploy nu era alt commit de restaurat. Aplicația poate fi oprită."
  rollback "Build eșuat pe ${NEW:0:7}"
fi

# schema Prisma s-a schimbat: câmpurile noi opționale merg fără pași în plus; indexurile și modelele noi cer `prisma db push`
if [ "$PREV" != "$NEW" ] && ! git diff --quiet "$PREV" "$NEW" -- prisma/schema.prisma; then
  if [ "$(env_get AUTO_DB_PUSH)" = "1" ]; then
    echo "prisma/schema.prisma s-a schimbat → prisma db push"
    npx prisma db push --skip-generate || echo "!! db push a eșuat — rulează-l manual:  npm run db:push"
  else
    echo "ATENȚIE: prisma/schema.prisma s-a schimbat. Pentru indexuri sau modele noi rulează:  npm run db:push   (sau pune AUTO_DB_PUSH=1 în .env)."
  fi
fi

echo "pm2 reload (${NEW:0:7})"
start_or_reload
if ! healthy; then
  [ "$PREV" != "$NEW" ] || die "!! Aplicația nu răspunde pe portul $PORT după reload — verifică:  pm2 logs $NAME"
  rollback "Aplicația nu răspunde după reload pe ${NEW:0:7}"
fi

rm -f logs/.failed-commit
echo "Gata (${NEW:0:7}). Verifică:  pm2 status  |  pm2 logs $NAME  |  curl -I http://localhost:$PORT/login"
