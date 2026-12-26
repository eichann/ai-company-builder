# セルフホスティングガイド

> **Language**: [English version](./README.md)

このガイドでは、AI Company Builder を自分のサーバーにデプロイする手順を解説します。完了すると、HTTPS対応・ユーザー認証・Gitファイル同期・管理パネルが全て動作する環境が手に入ります。

**所要時間**: 30〜60分（新規 Ubuntu サーバーの場合）

---

## 目次

- [アーキテクチャ概要](#アーキテクチャ概要)
- [前提条件](#前提条件)
- [クイックスタート（5ステップ）](#クイックスタート5ステップ)
- [詳細セットアップガイド](#詳細セットアップガイド)
  - [ステップ 1: サーバーの準備](#ステップ-1-サーバーの準備)
  - [ステップ 2: アプリケーションのデプロイ](#ステップ-2-アプリケーションのデプロイ)
  - [ステップ 3: リバースプロキシの設定（Caddy）](#ステップ-3-リバースプロキシの設定caddy)
  - [ステップ 4: Electronクライアントの接続](#ステップ-4-electronクライアントの接続)
  - [ステップ 5: 最初の会社を作成する](#ステップ-5-最初の会社を作成する)
- [設定リファレンス](#設定リファレンス)
- [セキュリティ強化](#セキュリティ強化)
- [バックアップと復元](#バックアップと復元)
- [アップデート方法](#アップデート方法)
- [トラブルシューティング](#トラブルシューティング)

---

## アーキテクチャ概要

```
インターネット
  │
  └── :443 → Caddy（Let's Encrypt で自動 HTTPS）
              ├── /api/*          → Docker: Hono API     (localhost:3001)
              ├── /api/git-http/* → Docker: Hono API     (Git Smart HTTP)
              └── /*              → Docker: Next.js Admin (localhost:3100)

データ構成:
  ./data/
  ├── app.sqlite       ← アプリDB（会社・メンバー・部署）
  ├── auth.sqlite      ← 認証DB（ユーザー・セッション）
  └── repos/           ← Git ベアリポジトリ（会社ごとに1つ）
```

**仕組み**: Electronデスクトップアプリは、全て **HTTPS** 経由でサーバーに接続します：
1. **REST API** — 認証、会社管理、各種 API 呼び出し
2. **Git Smart HTTP** — ファイル同期（`git http-backend` 経由の Git push/pull）

Git 操作に SSH は不要です。ユーザーは Web ログインの認証情報をそのまま使用します。セッショントークンが `GIT_ASKPASS` を通じて Git に自動的に渡されます。

Caddy が TLS 終端とリバースプロキシを担当します。Docker のポートは `127.0.0.1` にのみバインドされるため、インターネットに直接公開されることはありません。

---

## 前提条件

| 要件 | 最低 | 推奨 | 理由 |
|------|------|------|------|
| **OS** | Ubuntu 22.04+ / Debian 12+ | Ubuntu 24.04 LTS | テスト済み |
| **CPU** | 2コア | 4コア | Docker ビルド + Next.js SSR |
| **RAM** | 2 GB | 4 GB | Docker + Node.js + SQLite |
| **ディスク** | 20 GB | 50 GB+ | Git リポジトリは時間とともに増加 |
| **ドメイン** | 必須 | — | Caddy の自動 HTTPS に必要 |
| **ポート** | 80, 443 | — | HTTP（リダイレクト）、HTTPS |

**セットアップ中にインストールされるソフトウェア:**
- Docker Engine 24+ および Docker Compose v2
- Caddy 2.x（Web サーバー / リバースプロキシ）

> **注意**: 固定のパブリック IP アドレスが必要です。ダイナミック DNS は未検証です。

---

## クイックスタート（5ステップ）

経験者向けの簡易手順です。各ステップの詳細は下のセクションを参照してください。

```bash
# 1. サーバーに SSH 接続し、deploy ユーザーを作成
ssh root@your-server-ip
useradd -m -s /bin/bash -G sudo deploy
# ...（ステップ 1 の詳細を参照）

# 2. リポジトリをクローンして設定
su - deploy
git clone https://github.com/eichann/ai-company-builder.git
cd ai-company-builder
cp docs/self-hosting/.env.example .env
sed -i "s|AUTH_SECRET=|AUTH_SECRET=$(openssl rand -hex 32)|" .env
# .env をドメインに合わせて編集

# 3. ビルドと起動
docker compose --project-directory . -f docs/self-hosting/docker-compose.production.yml up -d --build

# 4. Caddy で HTTPS を設定
sudo apt install -y caddy
# /etc/caddy/Caddyfile を設定（ステップ 3 参照）
sudo systemctl reload caddy

# 5. 動作確認
curl https://your-domain.com/api/me
# 期待される出力: {"error":"Unauthorized"} ← API が動作しています！
```

---

## 詳細セットアップガイド

### ステップ 1: サーバーの準備

#### 1.1 システムアップデート

```bash
ssh root@your-server-ip
apt-get update && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y
```

#### 1.2 deploy ユーザーの作成

アプリケーション実行専用のユーザーを作成します。Docker コンテナを root で実行しないでください。

```bash
# sudo 権限付きでユーザー作成
useradd -m -s /bin/bash -G sudo deploy

# SSH 鍵認証の設定（公開鍵をコピー）
mkdir -p /home/deploy/.ssh
cp ~/.ssh/authorized_keys /home/deploy/.ssh/
chown -R deploy:deploy /home/deploy/.ssh
chmod 700 /home/deploy/.ssh
chmod 600 /home/deploy/.ssh/authorized_keys

# パスワードなし sudo（Docker セットアップに必要）
echo 'deploy ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/deploy
chmod 440 /etc/sudoers.d/deploy
```

deploy ユーザーで SSH 接続できることを確認：

```bash
ssh deploy@your-server-ip
```

#### 1.3 SSH の強化

```bash
sudo sed -i 's/^#\?PermitRootLogin.*/PermitRootLogin no/' /etc/ssh/sshd_config
sudo sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config
sudo systemctl restart ssh
```

> **補足**: root ログインとパスワード認証を無効化します。SSH 鍵認証のみ許可されます（サーバー管理用）。

#### 1.4 ファイアウォールの設定

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow 22/tcp    # SSH（サーバー管理のみ）
sudo ufw allow 80/tcp    # HTTP（HTTPS へリダイレクト）
sudo ufw allow 443/tcp   # HTTPS（Caddy）
sudo ufw --force enable
```

> **ポート 22 について**: SSH はサーバー管理専用です。Git 同期は全て HTTPS（ポート 443）で行われます。

#### 1.5 Docker のインストール

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker deploy
newgrp docker
```

確認：

```bash
docker --version
docker compose version
```

---

### ステップ 2: アプリケーションのデプロイ

#### 2.1 ソースコードの取得

```bash
cd ~
git clone https://github.com/eichann/ai-company-builder.git
cd ai-company-builder
```

> **WSL2 をお使いの場合**: 必ず WSL2 側のファイルシステム（例: `~/`）に clone してください。`/mnt/c/...`（Windows ドライブ側）では SQLite のロックやファイル監視（ホットリロード）が壊れ、動作も大幅に遅くなります。

#### 2.2 環境変数の設定

```bash
cp docs/self-hosting/.env.example .env
sed -i "s|AUTH_SECRET=|AUTH_SECRET=$(openssl rand -hex 32)|" .env
```

`.env` を編集：

```bash
nano .env
```

必須の変更：

```ini
# ドメイン（https:// 付き）
PUBLIC_URL=https://your-domain.com

# 本番モード（セキュア Cookie を有効化）
NODE_ENV=production
```

> **AUTH_SECRET** は非常に重要です。ユーザーがログインした後に変更すると、全セッションが無効化されます。安全に保管してください。

#### 2.3 データディレクトリの作成

```bash
mkdir -p data/repos
```

api コンテナは root では動きません。uid/gid `ACB_UID`:`ACB_GID`（既定 `1000:1000`）で動くので、
`data/` はこのユーザーの持ち物にします。サーバーを動かすユーザーで `id -u; id -g` を実行し、
どちらも `1000` なら作業は不要です。違う場合は `.env` の `ACB_UID` / `ACB_GID` をその値にするか、
フォルダーを 1000 に渡します:

```bash
sudo chown -R 1000:1000 data
```

以前 root で動いていた環境（`data/` の中に root のファイルがある）では、新しいイメージで最初に
起動する前に、コンテナを止めた状態でこの `chown -R` を一度だけ実行してください。

#### 2.4 ビルドと起動

```bash
docker compose --project-directory . -f docs/self-hosting/docker-compose.production.yml up -d --build
```

初回は 2〜5 分かかります。

確認：

```bash
docker compose --project-directory . -f docs/self-hosting/docker-compose.production.yml ps
curl http://127.0.0.1:3001/api/me
```

期待される出力: `{"error":"Unauthorized"}` — API は正常に動作しています。

---

### ステップ 3: リバースプロキシの設定（Caddy）

Caddy の役割:
1. **自動 HTTPS** — Let's Encrypt 証明書の取得と更新を自動化
2. **リバースプロキシ** — `/api/*` を API サーバーに、それ以外を管理パネルにルーティング

#### 3.1 Caddy のインストール

```bash
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update
sudo apt install -y caddy
```

#### 3.2 Caddy の設定

```bash
sudo tee /etc/caddy/Caddyfile > /dev/null << 'EOF'
your-domain.com {
    # ブラウザがこの住所を 1 年間 https だけで開くようにします。
    header Strict-Transport-Security "max-age=31536000"

    handle /api/* {
        reverse_proxy localhost:3001
    }

    handle {
        reverse_proxy localhost:3100
    }
}
EOF
```

`your-domain.com` を実際のドメインに置き換えてください。

> **アプリへの即時のお知らせ**: デスクトップアプリは、管理者の緊急停止がすぐ届くように
> `/api/companies/<id>/me/events` へ長くつながる接続（Server-Sent Events、25 秒ごとに生存の合図）を
> 1 本保ちます。Caddy の `reverse_proxy` はこの種類の応答をためずにそのまま流します。`/api/*` の前に
> `encode`（圧縮）を入れないでください。Caddy の手前にさらにプロキシやロードバランサーを置く場合は、
> 無通信で切る時間を 60 秒より長くしてください。接続が切れても、アプリは 60 秒ごとに確かめ直します。

#### 3.3 DNS の設定

Caddy をリロードする前に、ドメインの A レコードがサーバーの IP を指していることを確認：

| タイプ | 名前 | 値 | TTL |
|--------|------|-----|-----|
| A | @ | your-server-ip | 3600 |

#### 3.4 Caddy の起動

```bash
sudo systemctl reload caddy
```

確認：

```bash
curl -sI https://your-domain.com/api/me 2>&1 | head -5
```

期待される出力: `HTTP/2 401` — HTTPS 経由で API が動作しています。

---

### ステップ 4: Electronクライアントの接続

1. Electron アプリをダウンロード（またはソースからビルド: `cd client && pnpm install && pnpm build && npx electron-builder --mac`）
2. アプリを起動
3. 初回起動時にサーバー URL を入力: `https://your-domain.com`
4. サインアップして最初の管理者アカウントを作成
5. Git 認証は自動的に処理されます — SSH 鍵やトークンの設定は不要

> **Git 認証の仕組み**: Web ログインのセッションを使って Git 操作を認証します。「同期」ボタンを押すと、セッショントークンが `GIT_ASKPASS` 経由で Git に渡されます。追加の設定は一切不要です。

---

### ステップ 5: 最初の会社を作成する

1. `https://your-domain.com` の管理パネルにログイン
2. **会社を作成** — 以下が自動的に行われます：
   - データベースに会社レコードを作成
   - Git ベアリポジトリを初期化
   - デフォルトの部署を作成
3. 会社の詳細ページで **招待リンクを作成**
4. チームメンバーに招待リンクを共有

すでにアカウントを持っている人（このサーバーの別の会社の人など）も、ログインした状態で招待リンクを開いて受け入れると参加できます。会社が本人の同意なしにアカウントを直接追加することはできません。

最初の会社は、新しいサーバーの最初のアカウントが作成できます。2社目以降を作るには、運用担当者のユーザー ID を `OPERATOR_USER_IDS` に書き（下の表。ログインした状態で `https://your-domain.com/api/me` を開くと `id` が分かります）、api を再起動します（`docker compose up -d api`）。それ以外の人には「新しい会社を作れるのは、このサーバーの運用担当者だけです」と表示されます。

---

## 設定リファレンス

### 環境変数

| 変数 | 必須 | デフォルト | 説明 |
|------|------|-----------|------|
| `AUTH_SECRET` | **はい** | — | セッション署名キー。`openssl rand -hex 32` で生成。 |
| `PUBLIC_URL` | **はい** | — | ドメインの完全 URL（例: `https://example.com`）。CORS、Cookie、管理パネルで使用。 |
| `NODE_ENV` | **はい** | `development` | `production` でセキュア Cookie と HTTPS を有効化。 |
| `PORT` | いいえ | `3001` | API サーバーのポート。 |
| `DATA_DIR` | いいえ | `./data` | SQLite データベースのディレクトリ。 |
| `REPOS_DIR` | いいえ | `${DATA_DIR}/repos` | Git ベアリポジトリのディレクトリ。 |
| `BROKER_KEK_HOST_FILE` | いいえ | — | API キーを預かる機能（キーブローカー）の「鍵の鍵」のホスト上のパス（api コンテナには読み取り専用で `BROKER_KEK_FILE` として渡ります）。未設定なら機能はオフ。 |
| `BROKER_KEK_SOURCE` | いいえ | `file` | `kms` にすると、鍵の鍵を AWS KMS に置きます。`BROKER_KMS_KEY_ARN` と `BROKER_KMS_CREDENTIALS_HOST_FILE` も要ります（「鍵の鍵（KEK）を AWS KMS に置く」）。 |
| `BROKER_TOKEN_TTL_MINUTES` | いいえ | `30` | キーブローカーの短命の通行証の有効期間（15〜60分）。 |
| `BROKER_MAX_REQUEST_MB` | いいえ | `100` | キーブローカーの中継（`/api/broker/…`）が送る内容の上限（MB）。 |
| `BROKER_UPSTREAM_TIMEOUT_SECONDS` | いいえ | `600` | 中継が送り先の返事を待つ時間（秒）。 |
| `BROKER_DAY_UTC_OFFSET_MINUTES` | いいえ | `540` | API キーの1日の上限の区切り（UTC からの分。540 = 日本時間）。 |
| `OPERATOR_USER_IDS` | いいえ | — | サーバーの運用担当者のユーザー ID（カンマ区切り）。最初の会社ができたあとは、この人たちだけが会社を作れます。 |
| `COMPANY_CREATION_POLICY` | いいえ | `operator` | 会社を作れる人の決め方。いまは `operator` だけです（`approved`・`self_serve` は予定のみで、設定するとサーバーが起動しません）。 |
| `BROKER_KEY_CHECK` | いいえ | `on` | 鍵を登録・差し替えたとき、発行元に無料の読み取り専用の問い合わせを1回して、使える鍵か確かめます。インターネットに出られないサーバーでは `off`（確かめずに保存）。 |
| `APP_DOWNLOAD_URL` | いいえ | — | メンバーがアプリを落とす場所（https だけ）。招待のページに出ます。未設定なら、招待した人から受け取るよう案内します。 |
| `MIN_APP_VERSION` | いいえ | — | サーバーが応じる、いちばん古いアプリの版（例 `0.8.0`）。それより古いアプリには更新の案内が出て、ほかの事ができなくなります。未設定なら、どの版でも使えます。設定する前に、管理画面の「メンバー」で全員のアプリの版を確かめてください。 |

### API キーの預かり（任意）

サーバーが会社の API キーを暗号化して預かり、AI には短命の通行証だけを渡せます。キーはホスト上のファイルにある「鍵の鍵」（KEK）で暗号化されます。

```bash
sudo install -d -m 700 /etc/acb
docker compose run --rm --no-deps --user 0:0 -v /etc/acb:/kek api \
  node --import tsx src/cli/generate-broker-kek.ts /kek/broker-kek
sudo chown 1000:1000 /etc/acb/broker-kek   # ACB_UID:ACB_GID。モードは 600 のまま
echo 'BROKER_KEK_HOST_FILE=/etc/acb/broker-kek' >> .env
docker compose up -d api   # ログに "Key broker: on" と出ます
```

- ファイルはチェックアウトの外、`data/` の外（`data/` のバックアップに含めない）、root だけが入れるフォルダーに置き、api の uid（`ACB_UID`）の持ち物・モード `600` にします。グループや他人が読める・`DATA_DIR` の中にある場合、サーバーは使いません。root の持ち物のままだとサーバーが読めず、ログに `cannot be opened (EACCES)` と出て預かりは止まったままになります。
- 中身の控えをサーバーの外（パスワード管理ツール）に1つ保管してください。失うと、預けたキーはすべて読めなくなります。

#### 鍵の鍵（KEK）の入れ替え

漏れたおそれがあるとき、または決めた周期で行います。これで暗号化しているもの（API キー、Webhook の秘密、Google・Slack のつなぎの秘密とメンバーの許可）がすべて新しい KEK に移り、登録し直す必要はありません。

```bash
( set -eu                                                       # どれかが失敗したらそこで止まり、後ろは動きません
  unset BROKER_KEK_HOST_FILE                                    # シェルで export した値ではなく .env の値を使う
  DC="docker compose --project-directory . -f docs/self-hosting/docker-compose.production.yml"
  OLD=$(grep '^BROKER_KEK_HOST_FILE=' .env | cut -d= -f2- | tr -d '"'"'"' ')
  NEW=/etc/acb/broker-kek-$(date +%Y%m%d)                       # 毎回新しい名前（作るコマンドは上書きしません）
  $DC run --rm --no-deps --user 0:0 -v /etc/acb:/kek api \
    node --import tsx src/cli/generate-broker-kek.ts "/kek/$(basename "$NEW")"
  sudo chown --reference="$OLD" "$NEW"                          # 古いものと同じ持ち主（ACB_UID:ACB_GID）、mode 600
  $DC stop api                                                  # 動いている api は古い KEK しか知らないため止める
  sudo cp -a data "data.before-kek-rotation-$(date +%Y%m%d)"    # 控え（古い KEK でしか開けません）
  $DC run --rm --no-deps -v "$OLD:/run/kek/previous:ro" -v "$NEW:/run/kek/next:ro" api \
    node --import tsx src/cli/rotate-broker-kek.ts /run/kek/previous /run/kek/next
  sed -i "s|^BROKER_KEK_HOST_FILE=.*|BROKER_KEK_HOST_FILE=$NEW|" .env
  $DC up -d api                                                 # 「0 failed」のときだけここまで来ます。ログに新しい id が出ます
)
```

- 2つのファイルは1つずつ読み取り専用で渡します（api のユーザーは root だけの `/etc/acb` に入れないため）。
- 本番用の compose ファイル（ステップ 2）向けに書いています。リポジトリ直下の `docker-compose.yml` で動かしているなら、`DC` から `--project-directory . -f …` を外します。
- **`rotate-broker-kek.ts` が失敗を出したら**（終了コード 1）、`.env` も api もそのままですが、一部の秘密はもう新しい KEK に移っています。**api を起動しないでください。** 2つのファイルを残したまま、そのコマンドを（`OLD` は `.env` にあるファイル、`NEW` は今日の `/etc/acb/broker-kek-<日付>`）もう一度実行し、`0 failed` になってから `sed` と `up` の行を実行します（2回目は残りだけを移します）。直らなければ `data/` を控えから戻し、古い KEK のまま起動します。それより前（作る・止める・控え）で止まったときは何も移っていません。原因を直し、止めていたら api を起動し直し、作りかけの新しい KEK ファイルを消してから最初からやり直します。
- ちょうどそのとき Google・Slack の許可をしていたメンバーは、もう一度ボタンを押します。
- 新しいファイルの控えをパスワード管理ツールに保管します。古いものは、入れ替え前のバックアップを残している間は残し（それを開くのに要ります）、その後に消します。

#### 鍵の鍵（KEK）を AWS KMS に置く（任意）

`BROKER_KEK_SOURCE=kms` にすると、鍵の鍵は [AWS KMS](https://docs.aws.amazon.com/kms/latest/developerguide/overview.html) の中の鍵になります。サーバーから写し取れず、使うたびに AWS の記録（CloudTrail）に残り、AWS 側で無効にすると預けたキーが開かなくなります。標準はこれまでどおりファイルで、設定しなければ何も変わりません。サーバーは秘密を開くたびに KMS に尋ねるので、KMS につながらない間は預けたキーを使えません。

1. AWS で、対称の暗号化キー（`ENCRYPT_DECRYPT`）と、このサーバー専用の IAM ユーザーを作ります。アクセスキーを1つ作り、権限は次だけにします（`aws:SourceIp` はサーバーの公開アドレス）。

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [{
       "Effect": "Allow",
       "Action": ["kms:Encrypt", "kms:Decrypt"],
       "Resource": "<キーの ARN>",
       "Condition": {
         "StringLike": { "kms:EncryptionContext:purpose": "acb-*" },
         "IpAddress": { "aws:SourceIp": "<サーバーのアドレス>/32" }
       }
     }]
   }
   ```

2. アクセスキーをファイルに入れます。持ち主・モード・置き場所の決まりは KEK のファイルと同じです。

   ```bash
   sudo install -m 600 -o 1000 -g 1000 /dev/null /etc/acb/broker-kms-credentials   # ACB_UID、ACB_GID
   sudo nano /etc/acb/broker-kms-credentials
   # AWS_ACCESS_KEY_ID=...
   # AWS_SECRET_ACCESS_KEY=...
   ```

3. `data/` の控えを取り、`.env` に次を書いて起動し直します。**`BROKER_KEK_HOST_FILE` はそのまま残します**（これまでの分はファイルで開きます）。ログに `Key broker: on` と `kek=kms:…` が出て、`cannot be used now` の行が出ないことを確かめます。

   ```bash
   # BROKER_KEK_SOURCE=kms
   # BROKER_KMS_KEY_ARN=arn:aws:kms:<リージョン>:<アカウント>:key/<キーの ID>     （別名ではなく完全な ARN）
   # BROKER_KMS_CREDENTIALS_HOST_FILE=/etc/acb/broker-kms-credentials
   docker compose up -d api
   ```

4. api を動かしたまま、預けてあるものを移します。途中で止めても、もう一度実行してもかまいません。すべてを新しい鍵の鍵で開けたら `Every stored secret is under kms:…` と出て終わります（終了コード 0）。

   ```bash
   docker compose exec api node --import tsx src/cli/rewrap-broker-secrets.ts --check   # 数えるだけ
   docker compose exec api node --import tsx src/cli/rewrap-broker-secrets.ts
   ```

5. 手順3の起動から10分以上たってから、`BROKER_KEK_HOST_FILE` をコメントにして起動し直し、もう一度 `--check` を実行します。サーバーからファイルを消すのは、この最後の確かめにも通ってからです（手順4の最中に動いていた処理が、古い形の写しを残すことがあるため）。通らなければ `BROKER_KEK_HOST_FILE` を戻して起動し直し、手順4をもう一度行います。パスワード管理ツールの控えは、移す前のバックアップを残している間は残します。

**ファイルに戻すとき**：両方を設定したまま `BROKER_KEK_SOURCE=file` にして起動し直し、手順4を実行します（`under local:…` で終わります）。この設定がない古い版のサーバーに戻すなら、**その前に**行ってください。古い版は KMS で包んだものを開けません（なくなりはせず、この版に戻せばまた開きます）。バックアップを含め、使っているものが残っている間は、KMS のキーの削除を予約しないでください。元に戻せません。

### ポート

| ポート | サービス | バインド | 用途 |
|--------|---------|---------|------|
| 22 | SSH | パブリック | サーバー管理のみ |
| 80 | Caddy | パブリック | HTTP → HTTPS リダイレクト |
| 443 | Caddy | パブリック | HTTPS（API + Git Smart HTTP + 管理パネル） |
| 3001 | API (Hono) | 127.0.0.1 のみ | REST API + Git HTTP バックエンド |
| 3100 | Admin (Next.js) | 127.0.0.1 のみ | Web 管理パネル |

### データベース

両データベースは初回起動時に自動作成されます。手動マイグレーションは不要です。

| ファイル | 用途 |
|---------|------|
| `data/app.sqlite` | アプリデータ（会社・メンバー・部署・招待） |
| `data/auth.sqlite` | 認証（ユーザー・セッション — Better Auth が管理） |

---

## セキュリティ強化

### チェックリスト

- [ ] SSH: root ログイン無効、パスワード認証無効
- [ ] ファイアウォール: ポート 22, 80, 443 のみ開放
- [ ] Docker: ポートは `127.0.0.1` にバインド（`0.0.0.0` ではない）
- [ ] Caddy: 自動証明書更新付き HTTPS
- [ ] `AUTH_SECRET`: ユニーク、ランダム生成、32文字以上
- [ ] `NODE_ENV=production`: セキュア Cookie を有効化
- [ ] コンテナ: api と admin は特権なしのユーザー・ケーパビリティなし（`cap_drop: [ALL]`、`no-new-privileges`）・読み取り専用のルートファイルシステムで動く（compose ファイルのこの行を消さない）。`data/` は `ACB_UID` の持ち物（ステップ 2.3）
- [ ] どのコンテナにも Docker ソケット（`/var/run/docker.sock`）をそのまま渡さない（ホストの root と同じ）。リポジトリの `docker-compose.yml` の `autoheal` は、コンテナの一覧と再起動だけを通す中継（`deploy/docker-api-proxy.cfg`）しか使わない

### 推奨オプション

**fail2ban** — SSH ブルートフォース攻撃の防御:

```bash
sudo apt install -y fail2ban
sudo systemctl enable fail2ban
sudo systemctl start fail2ban
```

**自動セキュリティアップデート**:

```bash
sudo apt install -y unattended-upgrades
sudo dpkg-reconfigure -plow unattended-upgrades
```

---

## バックアップと復元

### バックアップ対象

| 項目 | パス | 重要度 |
|------|------|--------|
| アプリDB | `data/app.sqlite` | **最重要** |
| 認証DB | `data/auth.sqlite` | **最重要** |
| Git リポジトリ | `data/repos/` | **最重要** |
| 預かり中のファイル（ある場合） | `data/holding/` | **最重要** |
| 消した非公開フォルダの控え（ある場合） | `data/backups/` | 重要 |
| 環境変数ファイル | `.env` | **最重要** |
| キーブローカーの鍵の鍵（使う場合） | 例 `/etc/acb/broker-kek` | **最重要**。控えはパスワード管理ツールに。DB のバックアップと同じ場所に置かない |

以前のバージョンは `data/workdirs/` に作業用のコピーを置いていました。現在のバージョンは使わないため、
バックアップは不要で、削除してかまいません。

### バックアップスクリプト

```bash
#!/bin/bash
# backup.sh - cron で毎日実行
set -euo pipefail   # 途中で失敗したら止まる（「完了」と出さず、古いバックアップも消さない）
BACKUP_DIR="/home/deploy/backups/$(date +%Y-%m-%d_%H%M%S)"
DATA_DIR="/home/deploy/ai-company-builder/data"

mkdir -p "$BACKUP_DIR"

# SQLite: .backup コマンドで一貫性のあるバックアップ（WAL モード対応）
sqlite3 "$DATA_DIR/app.sqlite" ".backup '$BACKUP_DIR/app.sqlite'"
sqlite3 "$DATA_DIR/auth.sqlite" ".backup '$BACKUP_DIR/auth.sqlite'"

# Git リポジトリと、預かり中のファイル・消した非公開フォルダの控え（あれば）
for dir in repos holding backups; do
  if [ -d "$DATA_DIR/$dir" ]; then cp -a "$DATA_DIR/$dir" "$BACKUP_DIR/$dir"; fi
done

# 環境変数
cp /home/deploy/ai-company-builder/.env "$BACKUP_DIR/.env"

# 30日以上前のバックアップを削除
find /home/deploy/backups -mindepth 1 -maxdepth 1 -type d -mtime +30 -exec rm -rf {} +

echo "バックアップ完了: $BACKUP_DIR"
```

> **重要**: サーバー稼働中の SQLite ファイルに `cp` を使わないでください。常に `sqlite3 ... ".backup"` を使用してください。

自動バックアップの設定:

```bash
chmod +x backup.sh
crontab -e
# 追加: 0 3 * * * /home/deploy/ai-company-builder/backup.sh >> /home/deploy/backups/backup.log 2>&1
```

### 復元

```bash
cd ~/ai-company-builder
BACKUP=/path/to/backup   # 戻すバックアップのフォルダ
COMPOSE="docker compose --project-directory . -f docs/self-hosting/docker-compose.production.yml"

# 今の data は消さずに別の名前で残し、空の data に戻す。どこかで失敗したら、そこで止まる（起動しない）
ls "$BACKUP/app.sqlite" "$BACKUP/auth.sqlite" "$BACKUP/repos" > /dev/null &&
  $COMPOSE down &&
  mv data "data.before-restore-$(date +%Y%m%d%H%M%S)" &&
  mkdir data &&
  cp -a "$BACKUP/." data/ &&
  rm -f data/.env &&
  $COMPOSE run --rm --no-deps api node --import tsx src/cli/company-archive.ts pause-after-restore --all &&
  $COMPOSE up -d
```

- **新しいサーバーに戻すとき**は、先にバックアップの `.env` をチェックアウトに置き、`mkdir -p data` を実行してください。キーブローカーを使っている場合は、鍵の鍵のファイルも要ります。
- `pause-after-restore` が「書き込めない」と言って止まったら、`data/` の持ち主が `ACB_UID` と違います。ステップ 2.3 の `chown` をしてから、`$COMPOSE run …` の行から続けてください。
- `pause-after-restore --all` は、起動する**前**に実行します。戻したデータは、バックアップのあとに外へ送った物や、自動の仕事が済んだ事を覚えていません。そのまま起動すると、同じ物をもう一度送るおそれがあります。このコマンドは、全社の自動の仕事と AI を止め、オーナーと管理者に知らせます。
- 起動したら、外のサービスで済んでいる事を確かめてから、オーナーか管理者が AI と自動の仕事を再開してください。
- 正しく戻ったと確かめるまで、`data.before-restore-…` は消さないでください。

---

## アップデート方法

```bash
cd ~/ai-company-builder
git pull origin main
./backup.sh
docker compose --project-directory . -f docs/self-hosting/docker-compose.production.yml up -d --build
curl -s https://your-domain.com/api/me
# 期待される出力: {"error":"Unauthorized"}
```

データベースマイグレーションは起動時に自動実行されます（`CREATE TABLE IF NOT EXISTS`）。

標準の型（`.acb/types/task.md` など）に会社で **状態** を足している場合: 標準の型に足せるのは、欄・つながりと、その欄を書く操作だけです。足した状態と、本体の欄や状態を変える操作は使われなくなり、その状態にある記録は動かせなくなります。更新したあと、次のコマンドで確かめてください（会社の id を付けなければ全社。読むだけで、何も変えません）。

```bash
docker compose --project-directory . -f docs/self-hosting/docker-compose.production.yml exec api \
  node --import tsx src/cli/type-extensions.ts
```

`unused state <状態> records <件数>` と出た記録は、本体の状態へ移すと、また動かせるようになります。移した記録には履歴が1行ずつ残り、値は変わらず、だれにも知らせません。先にバックアップを取ってください。

```bash
docker compose --project-directory . -f docs/self-hosting/docker-compose.production.yml exec api \
  node --import tsx src/cli/type-extensions.ts --move <会社の id> task <足した状態> todo
```

更新の前に自分たちで移すなら、会社で足した操作（「再開」など）で、記録を本体の状態に戻しておきます。

api が root で動いていた版からの更新: コンテナを止め（`... down`）、`sudo chown -R 1000:1000 data`（または自分の `ACB_UID:ACB_GID`）、API キーの預かりを使っていれば `sudo chown 1000:1000 /etc/acb/broker-kek` を実行してから、上の手順で起動します（ステップ 2.3、「API キーの預かり」）。

---

## トラブルシューティング

### ログイン時に「Invalid origin」エラー

`.env` の `PUBLIC_URL` がアクセスしているドメインと完全一致しているか確認してください（`https://` を含む）。変更後は API コンテナを再起動。

### Caddy が SSL 証明書の取得に失敗する

1. **DNS 未反映**: `dig +short your-domain.com A` でサーバー IP が返ることを確認
2. **ポートがブロック**: ファイアウォールとクラウドプロバイダのセキュリティグループでポート 80, 443 が開放されているか確認
3. **Caddy ログ**: `sudo journalctl -u caddy --since '10 min ago' --no-pager`

### Docker コンテナが再起動を繰り返す

```bash
docker compose --project-directory . -f docs/self-hosting/docker-compose.production.yml logs --tail=50 api
```

よくある原因:
- `.env` に `AUTH_SECRET` がない
- データディレクトリの権限: `data/` は `ACB_UID`:`ACB_GID`（既定 `1000:1000`）の持ち物にする（`sudo chown -R 1000:1000 data`、ステップ 2.3）。違うとログに `EACCES` / `SQLITE_READONLY` / `attempt to write a readonly database` が出る
- ポートが使用中

### Electron クライアントから Git 同期が失敗する

Git 同期はセッショントークン認証付きの HTTPS を使用します。よくある問題:

1. **セッション切れ**: ログアウトして再ログインしてセッションを更新
2. **CORS エラー**: `PUBLIC_URL` がドメインと完全一致しているか確認
3. **証明書の問題**: Caddy が動作し HTTPS が有効であることを確認

### 「useSecureCookies」エラー

以前 HTTP でサーバーを動かし、その後 HTTPS に切り替えた場合、ブラウザの Cookie をクリアしてください。`.env` に `NODE_ENV=production` が設定されていることを確認。

---

## ヘルプ

- **Issues**: [GitHub Issues](https://github.com/eichann/ai-company-builder/issues)
- **Discussions**: [GitHub Discussions](https://github.com/eichann/ai-company-builder/discussions)

問題を報告する際は以下を含めてください：
1. OS と Docker のバージョン
2. 関連するコンテナログ（`docker compose logs --tail=50 api`）
3. 再現手順
