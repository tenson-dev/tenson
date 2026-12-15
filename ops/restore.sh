#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ $# != 2 ]]; then
  echo "Usage: ops/restore.sh BACKUP_DIRECTORY NEW_REDIS_DATA_DIRECTORY" >&2
  exit 2
fi

: "${PGDATABASE:?Set PGDATABASE to an empty recovery database}"
: "${S3_RESTORE_TARGET:?Set S3_RESTORE_TARGET to an empty recovery bucket}"

backup_dir=$1
redis_data_dir=$2
(
  cd -- "$backup_dir"
  shasum -a 256 -c SHA256SUMS
)
IFS= read -r s3_backup < "$backup_dir/objects.location"
pg_restore --list "$backup_dir/postgres.dump" >/dev/null
redis-check-rdb "$backup_dir/redis.rdb" >/dev/null

existing_objects=$(psql -XAt --set=ON_ERROR_STOP=1 --command="
  SELECT count(*)
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
    AND n.nspname NOT LIKE 'pg_%'
")
if [[ $existing_objects != 0 || -e $redis_data_dir || -L $redis_data_dir ]]; then
  echo "Restore requires an empty PostgreSQL database and a new Redis data directory" >&2
  exit 1
fi
target_objects=$(rclone lsf --max-depth 1 "$S3_RESTORE_TARGET")
if [[ -n $target_objects ]]; then
  echo "Restore requires an empty S3 recovery bucket" >&2
  exit 1
fi
rclone checksum sha256 --download "$backup_dir/objects.sha256" "$s3_backup"

# The stores can be promoted together after verification because this script touches only recovery targets.
mkdir -- "$redis_data_dir"
cp -- "$backup_dir/redis.rdb" "$redis_data_dir/dump.rdb"
pg_restore --exit-on-error --single-transaction --no-owner --no-privileges --dbname="$PGDATABASE" "$backup_dir/postgres.dump"
rclone copy --metadata --immutable "$s3_backup" "$S3_RESTORE_TARGET"
rclone checksum sha256 --download "$backup_dir/objects.sha256" "$S3_RESTORE_TARGET"
