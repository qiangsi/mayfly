# Mayfly（浮钥）

[简体中文](README.md) ｜ [繁體中文](README.zh-TW.md) ｜ [English](README.en.md) ｜ **日本語**

> カゲロウは一日で死にます。名前がそのまま設計です。資格情報は一つの TTL だけ生きます。中国語名は**浮钥**（フー・ヤオ）——必要になれば浮かび、使い終われば沈む、という意味です。

借りたクラウドデスクトップ、CI、そして自分の Linux サーバーに**短命な資格情報**を配るためのブローカーです。

Agent が受け取るのは 15 分で自動的に失効するハンドルであって、あなたの GitHub トークンではありません。長期の秘密鍵は自分のブローカーの中だけにあり、借りた計算資源には決して入りません。

## はじめる前に用意するもの

- **自分が管理する**マシン一台。VPS、古いノート PC、NAS のどれでも構いません。ブローカーはここで動きます。
- Node.js 22 以上。
- ブラウザ、そして OS 側で設定済みの指紋 / 顔 / PIN（Windows Hello、Touch ID、Android の生体認証で動きます）。

Node のインストール：

```powershell
# Windows
winget install OpenJS.NodeJS.LTS
```

```bash
# macOS
brew install node

# Ubuntu / Debian
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
```

確認：`node -v` が v22 以上を表示すれば OK です。

## インストール

```bash
git clone https://github.com/qiangsi/mayfly.git
cd mayfly
node bin/mayfly.mjs serve --port 7419
```

依存パッケージはありません。`npm install` は不要です。`MAYFLY broker running` と出れば起動しています。

データはすべて `~/.mayfly/` に置かれます。初回起動で `master.key` が自動生成されます。**このファイルを失うと、保存済みの資格情報は二度と復号できません**。`secrets.enc` と必ず一緒にバックアップしてください。

## 最初の一周

二つ目のターミナルを開き、一行ずつ実行します。それぞれが次にやることを教えてくれます。

**1. 鍵を一本登録する**

```bash
node bin/mayfly.mjs init
```

ローカルのリンクが表示されます。ブラウザで開き、ボタンを押し、指紋を読み取らせます。これが今後のすべての承認を署名する鍵になります。

もう一本、別のデバイスにも登録しておいてください。端末をなくしても入れなくなります。

**2. 資格情報を一つ保存する**

```bash
node bin/mayfly.mjs secret add \
  --ref local/github-ro \
  --value ghp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx \
  --dest api.github.com \
  --roles repo:read
```

`--dest` はこの資格情報が行ける唯一の場所、`--roles` は許可される用途です。**どちらも空にしないでください**。空は無防備と同じです。

**3. 使う側のマシンを登録する**

```bash
node bin/mayfly.mjs enroll --name claude-01
```

同じ流れです。リンクを開いて passkey で承認します。このマシンは身元を得ますが、長期の秘密鍵は依然として持ちません。

クラウド側の CLI から自分のブローカーを指す場合：

```bash
node bin/mayfly.mjs enroll --name claude-01 --server https://mayfly.example.com
```

**4. アクセスを要求する**

```bash
node bin/mayfly.mjs request \
  --ref local/github-ro \
  --to api.github.com \
  --scope repo:read \
  --reason "PR 一覧を読む"
```

承認ページには参照名、宛先、スコープ、有効期間、理由が並びます。署名はこの要約全体に結び付いていて、どれか一つでも変われば検証は通りません。

**5. 一度使う**

```bash
node bin/mayfly.mjs call GET https://api.github.com/repos/owner/repo/pulls
```

応答の中で資格情報は `[REDACTED]` と表示されます。実際の値はブローカーが `Authorization` ヘッダーに注入します。Agent は最後まで見ません。

**6. 使い終わったら捨てる**

```bash
node bin/mayfly.mjs revoke
```

TTL を待たずに即座に失効します。

## 手元でデモする（サーバー不要）

ドメインも VPS もなしで、ローカルだけで全体を通せます。

```bash
# ターミナル 1
export MAYFLY_UPSTREAM_SCHEME=http        # PowerShell: $env:MAYFLY_UPSTREAM_SCHEME="http"
node examples/echo-server.mjs 7420        # 「社内サービス」の代役
```

```bash
# ターミナル 2
node bin/mayfly.mjs serve --port 7419
node bin/mayfly.mjs init
node bin/mayfly.mjs secret add --ref local/demo \
  --value ghp_demo000000000000000000000000000000 \
  --dest 127.0.0.1:7420 --roles demo:read
node bin/mayfly.mjs enroll --name local-demo
node bin/mayfly.mjs request --ref local/demo --to 127.0.0.1:7420 --scope demo:read --reason "ローカルデモ"
node bin/mayfly.mjs call GET http://127.0.0.1:7420/echo
```

承認が必要な場面でリンクが表示されます。長くて面倒なら、パラメータなしの短縮リンクを開いてください。常に最新の未処理項目を指します。

- `http://localhost:7419/go/passkey`
- `http://localhost:7419/go/enroll`
- `http://localhost:7419/go/credential`

`call` の応答は `Bearer [REDACTED]`、一方 `echo-server.mjs` のターミナルには本当の値が出ます。二つの画面を並べることが、この仕組みの主張そのものです。

## コマンド一覧

| コマンド | 内容 |
|---|---|
| `serve` | ブローカーを起動 |
| `init` | passkey を一本登録 |
| `secret add` | 資格情報の参照を保存（ブローカーのローカルのみ、HTTP は通らない） |
| `secret list` | 参照の一覧（値は含まない） |
| `enroll` | デバイスを登録 |
| `request` | ハンドルを要求 |
| `call` | ハンドル経由でリクエスト |
| `revoke` | 現在のハンドルを即時失効 |
| `status` | デバイスとハンドルの状態 |

共通フラグ：`--server http://host:7419`、`--port`、`--host`。

## よくあるつまずき

**`node` が見つからない**
Node 22 を入れてターミナルを開き直します。Windows なら `winget install OpenJS.NodeJS.LTS` が最短です。

**リンクを開くと「失効」と出る**
直前に `init` / `enroll` / `request` を実行したか確認してください。チケットには期限があります（登録は 30 分、それ以外は 10 分）。`/go/...` の短縮リンクが確実です。

**ボタンを押しても反応しない、または「利用できる認証器がありません」**
このマシンに Windows Hello / 指紋が設定されていません。OS の設定で PIN か指紋を追加してから戻ってください。

**`localhost` を使うこと、`127.0.0.1` は不可**
WebAuthn は `localhost` か HTTPS しか受けません。CLI が出力するリンクは変換済みですが、手で打つときは注意してください。

**`git clone` / `git push` が切断される**
ネットワークによっては GitHub への直通が切られます。プロキシ経由で：`git -c http.proxy=http://127.0.0.1:7890 clone ...`。

**ポートが使用中**
`--port 7420` などに変えてください。

**端末をなくした**
もう一本の passkey で承認します。両方失った場合はブローカーのローカルで `init` をやり直すしかなく、以前のデバイスは使えなくなります。

## セキュリティ境界

保証できること：借りたディスクに長期の秘密鍵は残らない。利用のたびに、その要求内容に結び付いた署名が必要。ハンドルは宛先に固定。失効は即時。全行程を監査。

保証できないこと：attestation がないため、デバイスファイルを盗まれると成り代われる。ブローカーは単一障害点。対象は HTTP 系の資格情報のみ。応答の伏字はパターン方式で、未知の形式は漏れることがある。

完全なリストと公開前チェックリスト：[`skill/mayfly/references/security.md`](skill/mayfly/references/security.md)。Linux への配備：[`skill/mayfly/references/deploy-linux.md`](skill/mayfly/references/deploy-linux.md)。

## Agent Skill として使う

`skill/mayfly/` は標準的な Skill ディレクトリです。skills のルートにコピーしてください。

```bash
# Claude Code
cp -r skill/mayfly ~/.claude/skills/

# その他の Agent：それが読む skills ディレクトリへ
```

以後、Agent は管理された資源が必要になったとき、自分でこの流れを踏みます。`request` のあと、あなたが一度指紋を読ませるだけです。

四つの文書、四つの言語：`README.md`（簡体字）、`README.zh-TW.md`（繁体字）、`README.en.md`、`README.ja.md`。

## アーキテクチャ

```mermaid
flowchart TB
  subgraph untrusted["信頼しない：クラウド / CI / 自分の Linux"]
    agent["Agent プロセス"]
    cli["mayfly CLI<br/>client.json と session.json だけを持つ"]
  end

  subgraph edge["自分の境界：自分の VPS"]
    broker["mayfly broker<br/>7419、ループバックのみ"]
    store[("state.json<br/>secrets.enc<br/>audit.jsonl")]
  end

  phone["スマホ / ノート PC<br/>passkey + Face ID"]
  target["社内 API / SaaS"]

  agent -->|要求| cli
  cli -->|デバイス資格情報<br/>リクエスト| broker
  phone -->|WebAuthn 署名<br/>要求の要約に束縛| broker
  broker --> store
  broker -->|資格情報を注入して外向き| target
```

借りた側が持つのは身元と短命ハンドルの二つだけです。`Authorization` はブローカーで埋められます。

## 設計文書との関係

`docs/P0-技术方案.md` が完全な設計です。このリポジトリはそれを実装していますが、二点は意図的に簡略化しています。デバイス身元は mTLS 証明書ではなく bearer secret、外向きの注入は `HTTP_PROXY` ではなく `mayfly call`。どちらも P1 の改善項目として記録されています。

## License

MIT
