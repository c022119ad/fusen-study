# 付箋勉強会

Markdown の教材の本文に、箇所を選んで「付箋」（疑問・修正・補足・宿題）を貼り、勉強会ではその付箋を節ごとに見ながら議論を進めるための Web アプリです。輪読会で実際に使っています。

![本文と全員の付箋。選んだ箇所が付箋の色でハイライトされ、右のパネルに節ごとの付箋が並ぶ](docs/images/reader.png)

紹介動画（39秒）: 
https://github.com/user-attachments/assets/03ebe886-a30c-44c1-b3c0-418124b3e179



## 解決したかったこと

輪読会では、教材の md を GitHub に置き、疑問は issue で集めていました。しかし issue は本文と離れているので「どの文への疑問か」が追いにくく、節ごとに整理することも、誤字の指摘を本文の修正までつなげることもできませんでした。

このアプリでは、付箋が本文の箇所に直接付きます。予習で各自が付箋を貼り、当日は付箋一覧を画面共有して未解決の疑問から話し、結論を返信に残します。修正の付箋は、アプリ内で本文を直すと「反映済み」になります。

| 予習 | 勉強会当日 | 後日 |
| --- | --- | --- |
| 本文を読み、分からない所に疑問、誤りに修正を貼る | 付箋一覧を節ごとに見て議論し、結論を返信して解決済みにする | 修正モードで本文を直し、修正付箋を反映済みにする |

## 主な機能

- **本文に付箋を貼る**: テキストを選んで種類を選ぶだけ。数式（KaTeX）の途中から選んでも式全体に付きます。同じ箇所に付箋が重なると色が混ざり、枚数が多いほど濃くなります
- **付箋一覧**: 見出しの階層ごとに付箋をまとめ、種類・状態・投稿者で絞り込み。同じ箇所に複数人が貼った付箋は1枚にまとめ、何人が引っかかったかを出します
- **返信と状態**: 疑問は「未解決 → 解決済み」、修正は「未対応 → 反映済み」。返信と同時に解決済みにできます
- **リアルタイム反映**: 勉強会中に誰かが貼った付箋や返信が、ほかの人の画面に再読み込みなしで出ます
- **修正モードと版履歴**: アプリ内で md を編集（左右のスクロールは md の行単位で同期）。保存のたびに版ができ、差分を見たり戻したりできます。同時編集は上書きせずに知らせます
- **勉強会ごとのファイルツリー**: GitHub の `contents/` と同じように md と図を置き、md の中の相対パスの図をそのまま表示します。図などのファイルにも1つずつ履歴があります
- **目次・スマホ表示**: 章・節の目次（今読んでいる節を表示）、付箋パネルを畳んで本文だけを読む表示、スマホ用の表示

| 付箋一覧（勉強会の進行表） | 修正モード |
| --- | --- |
| ![付箋一覧。章・節ごとに付箋が並び、見出しの横に種類別の件数が出る](docs/images/board.png) | ![修正モード。修正付箋にチェックし、変更内容のメモを書いて保存する](docs/images/edit.png) |

機能の詳しい説明は [docs/usage.md](docs/usage.md) にあります。

## 技術的に工夫したところ

**本文を直しても付箋が外れない位置づけ**
付箋の位置は行番号ではなく、選んだ文字列と前後32文字で記録し、表示のたびに本文から探し直します（W3C Web Annotation の TextQuoteSelector と同じ考え方）。完全に一致しなければ diff-match-patch のあいまい検索で近い文章に付け直し、「位置を推定」と表示します。数式は TeX のソースを1つの塊として扱うので、式の中の一部だけが選ばれることはありません（[`src/lib/anchoring.ts`](src/lib/anchoring.ts)）。

**ログインを持たない認証**
パスワードや招待リンクは持たず、Cloudflare Access に任せています。Cloudflare が付ける署名つきの JWT を公開鍵（JWKS）で検証し、発行元のチームと（設定すれば）宛先のアプリも確かめたうえで、中のメールアドレスをユーザとします。メールアドレスのヘッダだけは信用しないので、Cloudflare を通らずにサーバへ直接届く経路があってもなりすましはできません（[`src/lib/cf-access.ts`](src/lib/cf-access.ts)）。

**権限はすべてサーバと DB で守る**
画面からの操作はすべて Server Actions を通り、勉強会のメンバーかどうかとロール（owner / editor / メンバー）を、サーバ側の1か所（[`src/lib/authz.ts`](src/lib/authz.ts)）で確かめます。DB もユーザを分けています。アプリ用のユーザは必要なテーブルしか触れず、本文の版は追記だけ、付箋の変更履歴（DB トリガーが記録）は読むだけです。バックアップ用は読み取りだけです。

**アップロードされたファイルの扱い**
図などのファイルは中身の SHA-256 で管理し、同じ中身は1回しか送らず、1回しか保存しません。サーバでハッシュを計算し直し、拡張子と先頭のバイト列が合わないものは受け付けません。配信時は `nosniff` を付け、SVG と PDF は CSP の `sandbox` で開くので、ファイルに仕込まれたスクリプトは動きません。

**リアルタイム反映を外部サービスなしで**
付箋・返信・本文が変わると PostgreSQL のトリガーが `pg_notify` を送り、アプリは1本の接続で `LISTEN` して、その資料を開いている画面へ Server-Sent Events で知らせます。Redis などは使っていません（[`src/lib/realtime.ts`](src/lib/realtime.ts)）。

## 構成

```mermaid
flowchart LR
  B[ブラウザ] -->|HTTPS| CF[Cloudflare Access<br>ログイン]
  CF -->|JWT 付きで中継| APP[Next.js アプリ<br>権限確認・md の描画]
  APP -->|アプリ用ユーザ| DB[(PostgreSQL<br>本文・版・付箋・ファイル)]
  DB -.->|pg_notify| APP
  APP -.->|Server-Sent Events| B
  BK[バックアップ<br>cron] -->|読み取り専用ユーザ| DB
```

| 分類 | 使っているもの |
| --- | --- |
| フロントエンド・サーバ | Next.js 16（App Router、Server Actions）、React 19、TypeScript、Tailwind CSS 4 |
| Markdown・数式 | react-markdown、remark-gfm、remark-math、KaTeX 0.16 |
| DB | PostgreSQL 17、Drizzle ORM（マイグレーションは SQL で管理） |
| 認証 | Cloudflare Access（JWT を jose で検証） |
| 実行環境 | Docker Compose（db / app / migrate）。app は読み取り専用のコンテナで動かす |

## 動かしてみる

Docker（Compose を含む）と、Cloudflare Access を設定したドメインが必要です。

```bash
cp .env.example .env        # DB のパスワード、Cloudflare のチーム名などを書く
docker volume create studyapp-db-data
docker compose up -d db
docker compose run --rm migrate
docker compose up -d app
```

Cloudflare の設定、別のマシンから開くとき、バックアップとリストア、Docker なしでの開発は [docs/operations.md](docs/operations.md) にあります。

## ディレクトリ

```
src/
├── app/              画面と Server Actions、API（ファイルの受け取り・配信、Server-Sent Events）
├── components/       本文と付箋パネル（doc-reader.tsx）、Markdown の表示（markdown.tsx）、目次（toc.tsx）
├── db/               スキーマと接続
└── lib/
    ├── anchoring.ts  付箋の位置の記録と復元
    ├── authz.ts      ログインユーザの特定と権限チェック
    ├── cf-access.ts  Cloudflare Access の JWT の検証
    ├── documents.ts  md・版・ゴミ箱
    ├── notes.ts      付箋と返信
    ├── tree.ts       勉強会のファイルツリー（アップロード・移動・削除・履歴）
    ├── files.ts      ファイルの保存と検査
    └── realtime.ts   DB の変更通知を画面へ配る
drizzle/              マイグレーション（SQL）
db/init/              DB を初めて作るときのユーザ作成
deploy/               バックアップのスクリプト
samples/              サンプル教材（線形回帰入門の md と図）と、勉強会の進め方
docs/                 使い方（usage.md）、導入と運用（operations.md）、画面の画像
```

## 今後の予定

- 図への付箋
- 付箋の変更履歴とゴミ箱の画面
