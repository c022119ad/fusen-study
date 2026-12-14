#!/bin/bash
# 毎日のバックアップ。cron から実行する（docs/operations.md の「バックアップ」参照）
# パスはすべてアプリのディレクトリ（このスクリプトの1つ上）を基準にする
set -euo pipefail
umask 077

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$APP_DIR"

BACKUP_DIR="$APP_DIR/data/backups"
COPY_DIR="$APP_DIR/data/backups-copy"
mkdir -p "$BACKUP_DIR" "$COPY_DIR"
chmod 700 "$BACKUP_DIR" "$COPY_DIR"

RECIPIENT="$(grep -E '^BACKUP_GPG_RECIPIENT=' .env | cut -d= -f2- || true)"
KEEP_DAYS="$(grep -E '^BACKUP_KEEP_DAYS=' .env | cut -d= -f2- || true)"
[[ "$KEEP_DAYS" =~ ^[0-9]+$ ]] || KEEP_DAYS=30
d=$(date +%F)

# ツリーにも履歴にも無い図などの中身を消す（アップロードしたが反映しなかったもの。1日以上前のものだけ）
docker compose exec -T db sh -c 'psql -q -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "delete from blobs b where b.created_at < now() - interval '"'"'1 day'"'"' and not exists (select 1 from group_files f where f.sha256 = b.sha256) and not exists (select 1 from group_file_history h where h.sha256 = b.sha256)"' \
  || echo "警告: 使われていないファイルの削除に失敗しました（バックアップは続けます）" >&2

# db コンテナの中で、読み取り専用のDBユーザ（backup_ro）でダンプする
dump() {
  docker compose exec -T db sh -c 'PGPASSWORD="$BACKUP_DB_PASSWORD" pg_dump -h 127.0.0.1 -U backup_ro -Fc "$POSTGRES_DB"'
}

if [ -n "$RECIPIENT" ]; then
  out="$BACKUP_DIR/studyapp-$d.dump.gpg"
  dump | gpg --batch --yes --trust-model always --encrypt --recipient "$RECIPIENT" > "$out.tmp"
else
  echo "警告: BACKUP_GPG_RECIPIENT が空なので暗号化せずに保存します" >&2
  out="$BACKUP_DIR/studyapp-$d.dump"
  dump > "$out.tmp"
fi
# 途中で失敗したときに壊れたファイルを残さない
mv "$out.tmp" "$out"

# 残す日数より古いものを削除し、コピー先にも反映する
find "$BACKUP_DIR" -name 'studyapp-*.dump*' -mtime +"$KEEP_DAYS" -delete
rsync -a --delete "$BACKUP_DIR/" "$COPY_DIR/"

echo "バックアップしました: $out"
