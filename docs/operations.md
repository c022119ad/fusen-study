# 導入と運用

研究室などのサーバに Docker で置いて使うための手順です。機能の説明は [usage.md](usage.md) を見てください。

## 導入

必要なもの: Docker（Compose を含む）。データ・バックアップを含め、すべてアプリのディレクトリの中で完結します。

```
studyapp/              ← このディレクトリをどこに置いてもよい
                         （DBのデータだけは Docker のボリューム studyapp-db-data に保存）
├── compose.yaml
├── .env               設定（自分で作る。Git に入れない）
├── deploy/backup.sh   バックアップのスクリプト
└── data/              自動で作られる（Git にも Docker のビルドにも入らない）
    ├── backups/       毎日のバックアップ（既定は30日分）
    └── backups-copy/  バックアップのコピー
```

```bash
cd studyapp

# 1. 設定ファイルを作る（パスワード類は英数字で）
cp .env.example .env
openssl rand -hex 24      # POSTGRES_PASSWORD / APP_DB_PASSWORD / BACKUP_DB_PASSWORD 用（3回）
nano .env                 # 上の値と、Cloudflare の CF_ACCESS_TEAM_DOMAIN・CF_ACCESS_AUD、APP_BIND・APP_PORT を書き込む
chmod 600 .env

# 2. DBのデータの保存場所（Docker のボリューム）を作る。最初の1回だけ
docker volume create studyapp-db-data

# 3. DBを起動し、テーブルを作り、アプリを起動する（この順番で）
docker compose up -d db
docker compose run --rm migrate
docker compose up -d app
```

Cloudflare で公開した URL を開くと、Cloudflare のログインのあと、アプリの勉強会の一覧が出ます。勉強会を作り、ほかの人には一覧の「参加する」から入ってもらいます。サンプルを試すなら、勉強会のページの「フォルダを上げる」から `samples/contents` フォルダをアップロードしてください（md と図がまとめて入ります）。

## Cloudflare の認証

ログインは Cloudflare Access（Zero Trust）に任せていて、このアプリにはパスワードのログインはありません。

- Cloudflare のダッシュボードで、公開する URL に Access Application（誰がログインできるかのポリシー）を設定します
- `.env` に次を書きます
  - `CF_ACCESS_TEAM_DOMAIN`（必須）: チーム名（例: `your-team`）か、チームのドメイン（`your-team.cloudflareaccess.com`）。Cloudflare のログイン画面のアドレス欄の `〇〇.cloudflareaccess.com` の部分です
  - `CF_ACCESS_AUD`（任意）: その Access Application の「Application Audience (AUD) Tag」。書くと「このアプリ宛ての証明か」も確かめます。空のときは照合を省きます（署名と発行元のチームは確かめるので、偽造やなりすましは防げますが、同じチームのほかの Access アプリ宛ての証明でも入れます）
- アプリは、Cloudflare が付ける署名つきの証明（`Cf-Access-Jwt-Assertion`）を Cloudflare の公開鍵で検証し、中のメールアドレスで本人を決めます。メールアドレスのヘッダだけでは信用しないので、研究室内から直接アプリに届く経路があっても、なりすましはできません
- 公開鍵を `https://<チームのドメイン>/cdn-cgi/access/certs` から取るので、サーバ（app コンテナ）からインターネットに出られる必要があります
- `CF_ACCESS_TEAM_DOMAIN` が未設定のあいだは、誰もログインできません（画面に案内が出ます）
- ログアウトは Cloudflare のログアウト（`/cdn-cgi/access/logout`）です

## 別の PC から開くとき

アプリが待ち受ける場所は `.env` の `APP_BIND`（IP）と `APP_PORT`（サーバ側のポート）で決めます。既定はサーバ自身からだけ開ける `127.0.0.1:3000` です。Cloudflare の中継役（cloudflared）が別のマシンで動いているときは、`APP_BIND` をこのサーバの IP にし、ダッシュボードの Service を `http://<サーバのIP>:<APP_PORT>` にします。変えたら `docker compose up -d app` で反映します。

サーバの Docker に「ポートは 127.0.0.1 にだけ開く」設定（`/etc/docker/daemon.json` の `"ip": "127.0.0.1"`）があると、`APP_BIND` を書かない限り外から届きません。

## 更新するとき

```bash
git pull
docker compose build app migrate
docker compose run --rm migrate
docker compose up -d app
```

Next.js と React は重大な脆弱性が出ることがあるので、`npm audit` で定期的に確認し、修正版が出たら早めに更新してください。

## データの保存場所

付箋・履歴・ユーザ・勉強会などはすべて PostgreSQL にあり、Docker のボリューム `studyapp-db-data` に保存されます。コンテナを止めたり作り直したり、`studyapp/` を別の場所に移したりしても消えません。`app` コンテナは何も保存しないので、読み取り専用で動かしています。

サーバのフォルダを直接マウントしないのは、ホームディレクトリがネットワーク上にある環境や rootless の Docker では、PostgreSQL がフォルダの所有者を変えられず起動できないためです。

ボリュームは `external` 指定なので、`docker compose down -v` でも消えません。消えるのは `docker volume rm studyapp-db-data` を明示的に実行したときだけです（中身はすべて失われます）。別のサーバに移すときは、バックアップからリストアします。

## バックアップ

`deploy/backup.sh` が、db コンテナの中で読み取り専用ユーザ（backup_ro）でダンプを取り、`data/backups/` に保存して `data/backups-copy/` にコピーします。`.env` の `BACKUP_KEEP_DAYS`（既定は30）日より古いものは消します。図や実験結果のファイルもダンプに入るので、ディスクの空きに合わせて日数を決めてください。ダンプの前に、アップロードしたが登録しなかったファイル（1日以上どこからも使われていないもの）を DB から消します。サーバに PostgreSQL のツールを入れる必要はありません（`rsync` は必要。暗号化するなら `gpg` も）。

```bash
# 手動で1回試す
./deploy/backup.sh

# 毎日3時に実行するよう cron に登録する（このディレクトリで実行）
(crontab -l 2>/dev/null; echo "0 3 * * * $PWD/deploy/backup.sh >> $PWD/data/backup.log 2>&1") | crontab -
```

**暗号化（推奨）**: バックアップにはユーザ情報が含まれます。GPG の公開鍵をサーバに取り込み、その名前を `.env` の `BACKUP_GPG_RECIPIENT` に書くと、暗号化して保存します。秘密鍵はサーバの外で保管してください。空のままだと暗号化せずに保存し、警告を出します。

```bash
gpg --import studyapp-backup.pub.asc
# .env に BACKUP_GPG_RECIPIENT=studyapp-backup
```

**注意**: `data/backups-copy/` は同じディスク上にあるので、誤削除には効きますが、ディスク故障には効きません。

**リストア**: 別名の DB に戻して中身を確認してから切り替えます。

```bash
gpg --decrypt data/backups/studyapp-2026-11-16.dump.gpg > restore.dump   # 暗号化している場合（秘密鍵のある環境で）
docker compose exec db createdb -U studyapp_owner studyapp_restore
docker compose exec -T db pg_restore -U studyapp_owner -d studyapp_restore < restore.dump
```

## DB ユーザ

| ユーザ | 用途 | 権限 |
| --- | --- | --- |
| `POSTGRES_USER`（studyapp_owner） | マイグレーション | テーブルの所有者 |
| studyapp_app | アプリ | 必要なテーブルの読み書きのみ。版は追記のみ、履歴は読むだけ |
| backup_ro | バックアップ | 読み取りのみ |

`studyapp_app` と `backup_ro` は、DB を初めて作るときに `db/init/01-roles.sh` が作ります。権限は `drizzle/0001_history_and_grants.sql` で付与します。DB のポートはサーバにも公開しておらず、コンテナ同士でだけつながります。

## 開発（Docker なし）

```bash
npm install
# ローカルの PostgreSQL にDBを作り、db/init/01-roles.sh 相当のユーザを作っておく
export MIGRATE_DATABASE_URL=postgres://studyapp_owner:...@localhost:5432/studyapp
npm run db:migrate
export DATABASE_URL=postgres://studyapp_app:...@localhost:5432/studyapp
export CF_ACCESS_TEAM_DOMAIN=<チーム名>.cloudflareaccess.com CF_ACCESS_AUD=<AUD>
npm run dev   # Cloudflare を通さずに開くとログインできないので、手元で試すときはテスト用に署名した証明をヘッダで付ける
```

スキーマを変えたら `npm run db:generate` でマイグレーションを作ります。
