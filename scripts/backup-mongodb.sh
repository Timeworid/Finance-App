#!/usr/bin/env bash
# Sauvegarde immédiate de la base FinancePilot.
# Usage : ./scripts/backup-mongodb.sh   (depuis la racine du projet)
#
# Les sauvegardes QUOTIDIENNES sont automatiques (service « backup » de docker-compose) :
# ce script sert aux sauvegardes ponctuelles (avant déploiement, avant restauration…).
# Même implémentation que le service : scripts/mongo-backup.sh, format .archive.gz.
set -euo pipefail

ENV_FILE="${ENV_FILE:-.env.docker}"
BACKUP_DIR="./backups"

[ -f docker-compose.yml ] || { echo "❌ Lancez ce script depuis la racine du projet" >&2; exit 1; }
mkdir -p "$BACKUP_DIR"

if docker ps --format '{{.Names}}' 2>/dev/null | grep -qx financepilot-mongodb; then
  # Déploiement Docker : conteneur éphémère basé sur le service « backup »
  [ -f "$ENV_FILE" ] || { echo "❌ $ENV_FILE introuvable (identifiants MongoDB)" >&2; exit 1; }
  docker compose --env-file "$ENV_FILE" run --rm --no-deps -T backup once
else
  # Installation locale (développement) : mongodump directement sur l'hôte
  command -v mongodump >/dev/null || { echo "❌ MongoDB n'est ni dans Docker ni accessible localement (mongodump absent)" >&2; exit 1; }
  FILE="$BACKUP_DIR/financepilot-$(date +%Y%m%d_%H%M%S).archive.gz"
  (umask 077 && mongodump --uri "${MONGODB_URI:-mongodb://localhost:27017/financepilot}" --archive="$FILE" --gzip --quiet)
  echo "✅ Sauvegarde créée : $FILE"
fi
