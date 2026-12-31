#!/usr/bin/env bash
# À exécuter sur le VPS après publication et validation de la CI.

set -euo pipefail
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
project_root="$(dirname "$script_dir")"
cd "$project_root"

if [[ $# -ne 0 && ( $# -ne 2 || "$1" != "--applications-only" || ! "$2" =~ ^[0-9a-f]{40}$ ) ]]; then
  echo "Usage: $0 [--applications-only SHA]" >&2
  exit 64
fi
git pull --ff-only origin main
if [[ $# -eq 2 ]]; then
  [[ "$(git rev-parse HEAD)" == "$2" && "$(git rev-parse FETCH_HEAD)" == "$2" ]]
  git diff --quiet HEAD --
fi

# Toute construction, recréation ou migration reste bloquée sans attestation
# récente, signée et vérifiée hors site par GestionVPS.
bash "$script_dir/require-recent-backup.sh"

# Construire d'abord, migrer avec un conteneur ponctuel, puis seulement démarrer
# la nouvelle API afin qu'elle ne voie jamais un schéma incomplet.
if [[ $# -eq 2 ]]; then
  # Mise à jour applicative sur une base déjà en service. Conserver le conteneur PostgreSQL.
  compose=(docker compose -f docker-compose.prod.yml)
  db="$("${compose[@]}" ps -q postgres)"
  [[ -n "$db" && "$(docker inspect --format '{{.State.Health.Status}}' "$db")" == healthy ]]
  "${compose[@]}" build api
  "${compose[@]}" build frontend
  "${compose[@]}" run --rm --no-deps -T api npx prisma migrate deploy
  "${compose[@]}" up -d --no-build --no-deps --wait --wait-timeout 150 api frontend
  [[ "$("${compose[@]}" ps -q postgres)" == "$db" ]]
else
  docker compose -f docker-compose.prod.yml build
  docker compose -f docker-compose.prod.yml run --rm api npx prisma migrate deploy
  docker compose -f docker-compose.prod.yml up -d
fi
echo "Déploiement terminé."
