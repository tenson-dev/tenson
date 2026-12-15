#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ $# != 1 ]]; then
  echo "Usage: ops/backup.sh NEW_BACKUP_DIRECTORY" >&2
  exit 2
fi

: "${PGDATABASE:?Set PGDATABASE and the PostgreSQL libpq connection environment}"
: "${REDIS_HOST:?Set REDIS_HOST and provide REDISCLI_AUTH for a protected Redis instance}"
: "${S3_SOURCE:?Set S3_SOURCE to the rclone remote and bucket containing the Files}"
: "${S3_BACKUP_ROOT:?Set S3_BACKUP_ROOT to a separate private backup bucket or prefix}"

backup_dir=$1
backup_id=$(basename -- "$backup_dir")
if [[ ! $backup_id =~ ^[[:alnum:]][[:alnum:]._-]*$ ]]; then
  echo "Use a backup directory name containing letters, digits, dots, underscores or hyphens" >&2
  exit 2
fi
s3_backup="${S3_BACKUP_ROOT%/}/$backup_id"
redis_args=(-h "$REDIS_HOST" -p "${REDIS_PORT:-6379}")
if [[ -n ${REDIS_USER:-} ]]; then redis_args+=(--user "$REDIS_USER"); fi
if [[ -n ${REDIS_CA_FILE:-} ]]; then redis_args+=(--tls --cacert "$REDIS_CA_FILE"); fi

# A fresh destination and a manifest written last keep interrupted backups out of recovery.
mkdir -- "$backup_dir"
backup_prefixes=$(rclone lsf --dirs-only --max-depth 1 "$S3_BACKUP_ROOT")
if [[ $'\n'"$backup_prefixes"$'\n' == *$'\n'"$backup_id/"$'\n'* ]]; then
  echo "The S3 backup prefix already contains objects" >&2
  exit 1
fi
pg_dump --format=custom --file="$backup_dir/postgres.dump"
redis-cli "${redis_args[@]}" --rdb "$backup_dir/redis.rdb"
redis-check-rdb "$backup_dir/redis.rdb" >/dev/null
rclone hashsum sha256 --download "$S3_SOURCE" > "$backup_dir/objects.sha256"
rclone copy --metadata --immutable "$S3_SOURCE" "$s3_backup"
rclone checksum sha256 --download "$backup_dir/objects.sha256" "$s3_backup"

printf '%s\n' "$s3_backup" > "$backup_dir/objects.location"
(
  cd -- "$backup_dir"
  shasum -a 256 postgres.dump redis.rdb objects.location objects.sha256 > SHA256SUMS.tmp
  mv -- SHA256SUMS.tmp SHA256SUMS
)
