#!/usr/bin/env bash
# Restauration de la base FinancePilot depuis une sauvegarde.
# Usage : ./scripts/restore-mongodb.sh <fichier> [--yes]
#   <fichier> : backups/financepilot-*.archive.gz (format actuel)
#               ou backups/financepilot-*.tar.gz  (ancien format)
#   --yes     : sans confirmation interactive
#
# ⚠️ Écrase la base actuelle. Une sauvegarde de sécurité est faite juste avant.
# Les données restaurées restent chiffrées avec ENCRYPTION_KEY : la clé de
# .env.docker doit être celle en vigueur lors de la sauvegarde.
set -euo pipefail

DB_NAME="financepilot"
CONTAINER="financepilot-mongodb"
FILE="${1:-}"
ASSUME_YES=false
[ "${2:-}" = "--yes" ] && ASSUME_YES=true

if [ -z "$FILE" ]; then
  echo "Usage : $0 <fichier de sauvegarde> [--yes]"
  echo "Sauvegardes disponibles :"
  ls -lht backups/$DB_NAME-*.archive.gz backups/$DB_NAME-*.tar.gz 2>/dev/null | head -10 || echo "  (aucune)"
  exit 1
fi
[ -f "$FILE" ] || { echo "❌ Fichier introuvable : $FILE" >&2; exit 1; }
docker ps --format '{{.Names}}' | grep -qx "$CONTAINER" || { echo "❌ Le conteneur $CONTAINER n'est pas démarré" >&2; exit 1; }

if ! $ASSUME_YES; then
  echo "⚠️  La base « $DB_NAME » va être ÉCRASÉE par : $FILE"
  read -r -p "Tapez « yes » pour continuer : " answer
  [ "$answer" = "yes" ] || { echo "Restauration annulée"; exit 0; }
fi

echo "📦 Sauvegarde de sécurité de l'état actuel…"
./scripts/backup-mongodb.sh

# Exécute mongorestore dans le conteneur MongoDB, authentifié avec le compte root
# (identifiants lus dans l'environnement du conteneur, jamais affichés sur l'hôte)
mongorestore_in_container() {
  docker exec -i "$CONTAINER" sh -c 'exec mongorestore -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --quiet "$@"' _ "$@"
}

case "$FILE" in
  *.archive.gz)
    mongorestore_in_container --archive --gzip --drop --nsInclude "$DB_NAME.*" < "$FILE"
    ;;
  *.tar.gz)
    # Ancien format : répertoire mongodump compressé
    TEMP_DIR="$(mktemp -d)"
    trap 'rm -r "$TEMP_DIR"' EXIT
    tar -xzf "$FILE" -C "$TEMP_DIR"
    DUMP_DIR="$(find "$TEMP_DIR" -mindepth 1 -maxdepth 1 -type d | head -n1)"
    docker cp "$DUMP_DIR" "$CONTAINER:/tmp/restore"
    mongorestore_in_container --db "$DB_NAME" --drop --gzip /tmp/restore
    docker exec "$CONTAINER" rm -r /tmp/restore
    ;;
  *)
    echo "❌ Format non reconnu (attendu : .archive.gz ou .tar.gz)" >&2
    exit 1
    ;;
esac

echo "✅ Restauration terminée depuis $FILE"
