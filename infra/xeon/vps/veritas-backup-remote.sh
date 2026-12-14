#!/usr/bin/env bash
# VERITAS: lado VPS do backup puxado pelo Xeon.
#
# Instalado em /opt/veritas-backup/veritas-backup-remote.sh e chamado SOMENTE como
# forced command da chave do Xeon em /root/.ssh/authorized_keys:
#   restrict,port-forwarding,permitlisten="127.0.0.1:47865",command="/opt/veritas-backup/veritas-backup-remote.sh" ssh-ed25519 AAAA... veritas-xeon-backup
#
# O Xeon abre o túnel reverso -R 127.0.0.1:47865 -> rest-server dele (append-only) e
# manda a senha do repositório restic na 1a linha do stdin. A senha nunca fica gravada
# na VPS nem aparece na linha de comando.
#
# Verbos (SSH_ORIGINAL_COMMAND): db | full | status | counts | fence-check | fence | alerta
# Este script NÃO reinicia nada do VERITAS. "fence" só existe para a promoção do Xeon
# (Fase 2) e exige o token literal "fence CONFIRMO-PARAR-VPS".
set -uo pipefail
umask 077

VERB="${SSH_ORIGINAL_COMMAND:-${1:-}}"
APP=/var/www/VERITAS
SNAP=/var/backups/veritas-snap
REPO="rest:http://127.0.0.1:47865/"
HOSTTAG=veritas-vps
export RESTIC_CACHE_DIR=/var/cache/veritas-restic

DBS=(
  "$APP/backend/whaticket.sqlite|whaticket.sqlite"
  "$APP/Gestão de celulares/database.sqlite|celulares-database.sqlite"
  "$APP/Gestão de celulares/sessions.sqlite|celulares-sessions.sqlite"
)

log() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*"; }

connected_count() {
  python3 - <<'PY'
import sqlite3
c = sqlite3.connect("file:/var/www/VERITAS/backend/whaticket.sqlite?mode=ro", uri=True, timeout=30)
print(c.execute("select count(*) from Whatsapps where status='CONNECTED'").fetchone()[0])
PY
}

read_password() {
  IFS= read -r RESTIC_PASSWORD || true
  if [ -z "${RESTIC_PASSWORD:-}" ]; then log "ERRO: senha do repositório não recebida no stdin"; exit 2; fi
  export RESTIC_PASSWORD
}

# Snapshot consistente dos SQLite pela API de backup (nunca copia o arquivo aberto).
snapshot_dbs() {
  rm -rf "$SNAP.tmp"; mkdir -p "$SNAP.tmp/db" "$SNAP.tmp/env"
  local spec src name
  for spec in "${DBS[@]}"; do
    src="${spec%%|*}"; name="${spec##*|}"
    [ -f "$src" ] || { log "aviso: banco ausente $src"; continue; }
    SRC="$src" DST="$SNAP.tmp/db/$name" nice -n 10 python3 - <<'PY' || { log "ERRO: sqlite backup falhou em $src"; return 1; }
import os, sqlite3
src = sqlite3.connect("file:%s?mode=ro" % os.environ["SRC"], uri=True, timeout=60)
dst = sqlite3.connect(os.environ["DST"])
src.backup(dst)
ok = dst.execute("pragma quick_check").fetchone()[0]
dst.close(); src.close()
if ok != "ok":
    raise SystemExit("quick_check: " + ok)
PY
  done
  # .env de todos os componentes (com estrutura de pastas)
  ( cd / && find var/www/VERITAS var/www/veritas-preview opt/veritas-share -maxdepth 4 \
      -name '.env*' -not -path '*/node_modules/*' -type f -print0 2>/dev/null \
      | xargs -0 -r cp --parents -p -t "$SNAP.tmp/env" )
  cp -p /root/.pm2/dump.pm2 "$SNAP.tmp/pm2-dump.pm2" 2>/dev/null || true
  crontab -l > "$SNAP.tmp/crontab-root.txt" 2>/dev/null || true
  # Para reconstruir a VPS do zero: unidade systemd do pm2 e lista de pacotes do sistema.
  cp -p /etc/systemd/system/pm2-root.service "$SNAP.tmp/" 2>/dev/null || true
  dpkg-query -W -f '${Package} ${Version}\n' > "$SNAP.tmp/dpkg-packages.txt" 2>/dev/null || true
  # Manifesto: contagens do banco VIVO e da CÓPIA no mesmo instante, para o teste de restauração.
  SNAPDIR="$SNAP.tmp" python3 - <<'PY'
import json, os, sqlite3, subprocess, datetime, hashlib
d = os.environ["SNAPDIR"]
def counts(path, ro=True):
    uri = "file:%s?mode=ro" % path if ro else path
    c = sqlite3.connect(uri, uri=ro, timeout=30)
    r = {t: c.execute("select count(*) from %s" % t).fetchone()[0] for t in ("Messages", "Tickets", "Contacts")}
    r["connected"] = c.execute("select count(*) from Whatsapps where status='CONNECTED'").fetchone()[0]
    r["max_message_created"] = c.execute("select max(createdAt) from Messages").fetchone()[0]
    c.close(); return r
def sha(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""): h.update(b)
    return h.hexdigest()
m = {"utc": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
     "snapshot_counts": counts(os.path.join(d, "db", "whaticket.sqlite"), ro=False),
     "files": {f: {"bytes": os.path.getsize(os.path.join(d, "db", f)), "sha256": sha(os.path.join(d, "db", f))}
               for f in sorted(os.listdir(os.path.join(d, "db")))}}
try:
    m["git_head"] = subprocess.run(["git", "-C", "/var/www/VERITAS", "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
except Exception: pass
try:
    procs = json.loads(subprocess.run(["pm2", "jlist"], capture_output=True, text=True).stdout or "[]")
    m["pm2"] = [{"name": p["name"], "status": p["pm2_env"]["status"], "cwd": p["pm2_env"].get("pm_cwd")} for p in procs]
except Exception: pass
m["node"] = subprocess.run(["node", "-v"], capture_output=True, text=True).stdout.strip()
json.dump(m, open(os.path.join(d, "manifest.json"), "w"), indent=1, default=str)
PY
  rm -rf "$SNAP"; mv "$SNAP.tmp" "$SNAP"
  log "snapshot sqlite ok: $(python3 -c 'import json;m=json.load(open("'"$SNAP"'/manifest.json"));print(m["snapshot_counts"])')"
}

restic_backup() { # $1=tag, resto=paths
  local tag="$1"; shift
  nice -n 19 ionice -c3 restic -r "$REPO" backup --host "$HOSTTAG" --tag "$tag" \
    --exclude-caches --one-file-system --no-scan --compression auto \
    --exclude "$APP/backend/whaticket.sqlite" \
    --exclude "$APP/backend/whaticket.sqlite-wal" \
    --exclude "$APP/backend/whaticket.sqlite-shm" \
    --exclude "$APP/Gestão de celulares/database.sqlite" \
    --exclude "$APP/Gestão de celulares/database.sqlite-wal" \
    --exclude "$APP/Gestão de celulares/database.sqlite-shm" \
    --exclude "$APP/Gestão de celulares/sessions.sqlite" \
    --exclude "$APP/Gestão de celulares/sessions.sqlite-wal" \
    --exclude "$APP/Gestão de celulares/sessions.sqlite-shm" \
    --exclude "/root/.pm2/logs" --exclude "/root/.pm2/*.sock" --exclude "/root/.pm2/pids" \
    "$@" 2>&1 | grep -v -E '^(open repository|lock repository|load index files|using parent snapshot|start scan|start backup|scan finished)'
  return "${PIPESTATUS[0]}"
}

case "$VERB" in
  db)
    read_password
    snapshot_dbs || exit 3
    restic_backup db "$SNAP"; rc=$?
    log "fim db rc=$rc"; exit $rc ;;
  full)
    read_password
    snapshot_dbs || exit 3
    restic_backup full "$SNAP" "$APP" /var/www/veritas-preview /opt/veritas-share /var/digisac_import \
      /etc/nginx /etc/letsencrypt /etc/cron.d /var/spool/cron /root/.pm2 /etc/hosts /etc/fstab \
      /etc/systemd/system/pm2-root.service /opt/veritas-backup; rc=$?
    log "fim full rc=$rc"; exit $rc ;;
  counts|status)
    # Somente leitura: usado pelo monitor do Xeon.
    python3 - <<'PY'
import json, sqlite3, subprocess
out = {}
try:
    c = sqlite3.connect("file:/var/www/VERITAS/backend/whaticket.sqlite?mode=ro", uri=True, timeout=30)
    out["connected"] = c.execute("select count(*) from Whatsapps where status='CONNECTED'").fetchone()[0]
    out["messages"] = c.execute("select count(*) from Messages").fetchone()[0]
    out["tickets"] = c.execute("select count(*) from Tickets").fetchone()[0]
except Exception as e:
    out["db_error"] = str(e)
try:
    procs = json.loads(subprocess.run(["pm2", "jlist"], capture_output=True, text=True, timeout=30).stdout or "[]")
    out["pm2"] = {p["name"]: p["pm2_env"]["status"] for p in procs if p["name"].startswith(("veritas", "crm-celulares"))}
except Exception as e:
    out["pm2_error"] = str(e)
print(json.dumps(out))
PY
    ;;
  fence-check)
    # Diz se o backend da VPS está rodando (para a trava anti split-brain).
    pm2 jlist 2>/dev/null | python3 -c 'import sys,json;p={x["name"]:x["pm2_env"]["status"] for x in json.load(sys.stdin)};print(p.get("veritas-backend","absent"))' ;;
  "fence CONFIRMO-PARAR-VPS")
    # Usado APENAS pela promoção do Xeon quando a VPS responde por SSH mas o site está fora.
    # Para (não reinicia, não apaga) backend, sync-agent e crm-celulares da VPS para liberar as sessões do WhatsApp.
    log "FENCE solicitado pelo Xeon: CONNECTED antes=$(connected_count 2>/dev/null || echo '?')"
    # crm-celulares também: o reserva do Xeon assume o database.sqlite do CRM e não pode haver escrita dos dois lados.
    pm2 stop veritas-backend veritas-sync-agent crm-celulares >/dev/null 2>&1; rc=$?
    log "FENCE rc=$rc backend=$(pm2 jlist 2>/dev/null | python3 -c 'import sys,json;p={x["name"]:x["pm2_env"]["status"] for x in json.load(sys.stdin)};print(p.get("veritas-backend","absent"))')"
    exit $rc ;;
  alerta)
    # Alertas do backup e do monitor do Xeon por WhatsApp (1722 -> 2539 do dono), pelo enviador único
    # /usr/local/sbin/veritas-alerta (destino fixo, deduplicação e teto de frequência; ele lê a chave da
    # Evolution na hora). stdin: 1a linha severidade, 2a título, resto o texto. Nada é interpretado pelo shell.
    SENDER=/usr/local/sbin/veritas-alerta
    IFS= read -r SEV || true; IFS= read -r TITLE || true; TEXT="$(head -c 3000)"
    # Severidade do Xeon -> do enviador (info/baixa/media lá não são enviados: o "info" daqui vira "resumo").
    EXTRA=()
    case "$SEV" in
      critico) SEV=critica ;;
      info)    SEV=resumo ;;
      teste)   SEV=alta; EXTRA=(--teste) ;;
      *)       SEV=alta ;;
    esac
    TITLE="$(printf '%s' "$TITLE" | tr -d '\000-\037' | head -c 120)"
    TEXT="$(printf '%s' "$TEXT" | tr -d '\000-\010\013-\037' | head -c 2500)"
    if [ ! -x "$SENDER" ]; then log "alerta: enviador $SENDER ausente"; exit 75; fi
    # Saída do enviador: 0 enviado, 2 duplicado/de propósito, 3 retido no teto (vai no resumo), 5 falha WhatsApp.
    "$SENDER" "$SEV" "[backup Xeon] $TITLE" "$TEXT" "${EXTRA[@]}"; rc=$?
    log "alerta: enviado rc=$rc"; exit $rc ;;
  *)
    echo "verbo não permitido" >&2; exit 64 ;;
esac
