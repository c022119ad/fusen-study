#!/bin/bash
# DB初回作成時だけ実行される。アプリ用と読み取り専用（バックアップ用）のユーザを作る。
set -euo pipefail

psql -v ON_ERROR_STOP=1 \
  -v app_pw="$APP_DB_PASSWORD" \
  -v backup_pw="$BACKUP_DB_PASSWORD" \
  --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'EOSQL'
CREATE ROLE studyapp_app LOGIN PASSWORD :'app_pw';
CREATE ROLE backup_ro   LOGIN PASSWORD :'backup_pw';
GRANT pg_read_all_data TO backup_ro;
GRANT CONNECT ON DATABASE :"DBNAME" TO studyapp_app, backup_ro;
GRANT USAGE ON SCHEMA public TO studyapp_app;
EOSQL
