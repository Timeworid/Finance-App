#!/usr/bin/env bash
# =============================================================================
# Sauvegardes MongoDB de FinancePilot — exécuté DANS le conteneur « backup »
# (image mongo, outils mongodump disponibles). Monté en lecture seule.
#
#   mongo-backup.sh once     → une sauvegarde immédiate (avant déploiement, manuelle)
#   mongo-backup.sh daemon   → sauvegarde quotidienne à BACKUP_TIME (fuseau TZ),
#                              avec rattrapage au démarrage si la dernière a plus de 24 h
#
# Variables : MONGO_ROOT_USER, MONGO_ROOT_PASSWORD (obligatoires),
#             BACKUP_TIME (défaut 03:00), BACKUP_RETENTION_DAYS (défaut 30), TZ.
# Fichiers  : /backups/financepilot-AAAAMMJJ_HHMMSS.archive.gz (+ .last-success)
# =============================================================================
set -euo pipefail

BACKUP_DIR="/backups"
DB_NAME="financepilot"
BACKUP_TIME="${BACKUP_TIME:-03:00}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-30}"
STAMP_FILE="$BACKUP_DIR/.last-success"

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') [backup] $*"; }

[[ "$BACKUP_TIME" =~ ^([01][0-9]|2[0-3]):[0-5][0-9]$ ]] || { log "BACKUP_TIME invalide ($BACKUP_TIME), format HH:MM attendu"; exit 1; }
[[ "$RETENTION_DAYS" =~ ^[0-9]+$ ]] || { log "BACKUP_RETENTION_DAYS invalide ($RETENTION_DAYS)"; exit 1; }
: "${MONGO_ROOT_USER:?MONGO_ROOT_USER requis}" "${MONGO_ROOT_PASSWORD:?MONGO_ROOT_PASSWORD requis}"

umask 077 # sauvegardes lisibles uniquement par leur propriétaire

# Identifiants passés via un fichier de configuration temporaire (600) :
# le mot de passe n'apparaît pas dans la liste des processus.
CONFIG_FILE="$(mktemp)"
trap 'rm -f "$CONFIG_FILE"' EXIT
printf 'password: "%s"\n' "${MONGO_ROOT_PASSWORD//\"/\\\"}" > "$CONFIG_FILE"

# Effectue une sauvegarde complète de la base, de façon atomique (fichier temporaire puis renommage)
backup_once() {
  local ts final tmp
  ts="$(date +%Y%m%d_%H%M%S)"
  final="$BACKUP_DIR/$DB_NAME-$ts.archive.gz"
  tmp="$BACKUP_DIR/.$DB_NAME-$ts.archive.gz.partial"

  if mongodump --host mongodb --username "$MONGO_ROOT_USER" --config "$CONFIG_FILE" \
       --authenticationDatabase admin --db "$DB_NAME" --archive="$tmp" --gzip --quiet; then
    mv "$tmp" "$final"
    date +%s > "$STAMP_FILE"
    log "Sauvegarde créée : $(basename "$final") ($(du -h "$final" | cut -f1))"
  else
    rm -f "$tmp"
    log "ÉCHEC de la sauvegarde"
    return 1
  fi

  # Rétention : suppression des sauvegardes plus anciennes que RETENTION_DAYS jours
  find "$BACKUP_DIR" -maxdepth 1 -name "$DB_NAME-*.archive.gz" -mtime +"$RETENTION_DAYS" -print -delete \
    | while read -r f; do log "Supprimée (rétention ${RETENTION_DAYS} j) : $(basename "$f")"; done
}

# Secondes jusqu'à la prochaine occurrence de BACKUP_TIME
seconds_until_next_run() {
  local now target
  now="$(date +%s)"
  target="$(date -d "today $BACKUP_TIME" +%s)"
  [ "$target" -le "$now" ] && target="$(date -d "tomorrow $BACKUP_TIME" +%s)"
  echo $((target - now))
}

case "${1:-}" in
  once)
    backup_once
    ;;
  daemon)
    log "Planification : tous les jours à $BACKUP_TIME (${TZ:-UTC}), rétention ${RETENTION_DAYS} jours"
    # Rattrapage : sauvegarde immédiate si aucune réussie depuis 24 h (premier démarrage, serveur éteint…)
    last="$(cat "$STAMP_FILE" 2>/dev/null || echo 0)"
    if [ $(( $(date +%s) - last )) -ge 86400 ]; then
      backup_once || true
    fi
    while true; do
      sleep "$(seconds_until_next_run)" &
      wait $! # permet l'arrêt immédiat sur SIGTERM (docker stop)
      # En cas d'échec, nouvel essai dans 15 min (au plus 4 fois) avant la prochaine échéance
      for attempt in 1 2 3 4 5; do
        backup_once && break
        [ "$attempt" -lt 5 ] && { sleep 900 & wait $!; }
      done
    done
    ;;
  *)
    echo "Usage : $0 once|daemon" >&2
    exit 2
    ;;
esac
