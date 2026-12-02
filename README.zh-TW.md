# 浮鑰 Mayfly

[简体中文](README.md) ｜ **繁體中文** ｜ [English](README.en.md) ｜ [日本語](README.ja.md)

> 蜉蝣，朝生暮死。名字就是設計：憑證只活一個 TTL。中文名叫**浮鑰**——需要時浮起來一把，用完就沉下去。

發給你租來的雲端電腦、CI，以及自己的 Linux 伺服器**短命憑證**的經紀層。

Agent 拿到的是一個 15 分鐘後自動失效的句柄，而不是你的 GitHub token。長期金鑰只在你自己的 broker 上，從不進入租來的算力。

## 安裝前你需要的東西

- 一台**屬於你自己的**機器：VPS、舊筆電、NAS 都可以。broker 跑在這裡。
- Node.js 22 或更新版本。
- 一個瀏覽器，加上系統裡已設定好的指紋 / 臉部 / PIN（Windows Hello、Touch ID、Android 生物辨識都可以）。

安裝 Node：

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

確認：`node -v` 應該印出 v22 或更高。

## 安裝

```bash
git clone https://github.com/qiangsi/mayfly.git
cd mayfly
node bin/mayfly.mjs serve --port 7419
```

零依賴，不需要 `npm install`。終端機出現 `MAYFLY broker running` 就代表起來了。

資料全部落在 `~/.mayfly/`。第一次啟動會自動產生 `master.key`，**這個檔案一丟，已存的憑證就解不開了**，請和 `secrets.enc` 一起備份。

## 第一次跑通

開第二個終端機，逐條執行。每一條都會告訴你要做什麼。

**1. 註冊一把鑰匙**

```bash
node bin/mayfly.mjs init
```

終端機會印出一個本機連結。在瀏覽器打開，按下按鈕，按指紋。這就是之後所有授權的憑證。

建議再註冊一枚，放在另一台裝置上——手機丟了還能進。

**2. 寫入一個憑證**

```bash
node bin/mayfly.mjs secret add \
  --ref local/github-ro \
  --value ghp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx \
  --dest api.github.com \
  --roles repo:read
```

`--dest` 是這份憑證唯一允許去的地方，`--roles` 是允許的用途。**這兩項別留空**，留空等於不設防。

**3. 登記一台要使用它的機器**

```bash
node bin/mayfly.mjs enroll --name claude-01
```

同樣會印出連結，瀏覽器打開、按指紋。這台機器從此有了身分，但仍然拿不到任何長期金鑰。

雲端電腦上的 CLI 要指回你的 broker：

```bash
node bin/mayfly.mjs enroll --name claude-01 --server https://mayfly.example.com
```

**4. 提出一次請求**

```bash
node bin/mayfly.mjs request \
  --ref local/github-ro \
  --to api.github.com \
  --scope repo:read \
  --reason "讀 PR 列表"
```

這次的批准頁會把引用、目的地、範圍、有效期、理由全部列出來——簽章綁定的是這一整份摘要，改動任何一項都會失效。

**5. 用一次**

```bash
node bin/mayfly.mjs call GET https://api.github.com/repos/owner/repo/pulls
```

回包裡你的憑證是 `[REDACTED]`。真正的值在 broker 上被注入到 `Authorization` 標頭裡，Agent 全程看不到。

**6. 用完就丟**

```bash
node bin/mayfly.mjs revoke
```

不用等 TTL 到點，立刻失效。

## 在本機示範（不用伺服器）

想先在自己電腦上把整條鏈路走一遍，不需要網域和 VPS。

```bash
# 終端機一
export MAYFLY_UPSTREAM_SCHEME=http        # PowerShell: $env:MAYFLY_UPSTREAM_SCHEME="http"
node examples/echo-server.mjs 7420        # 假的「企業目標服務」
```

```bash
# 終端機二
node bin/mayfly.mjs serve --port 7419
node bin/mayfly.mjs init
node bin/mayfly.mjs secret add --ref local/demo \
  --value ghp_demo000000000000000000000000000000 \
  --dest 127.0.0.1:7420 --roles demo:read
node bin/mayfly.mjs enroll --name local-demo
node bin/mayfly.mjs request --ref local/demo --to 127.0.0.1:7420 --scope demo:read --reason "本機示範"
node bin/mayfly.mjs call GET http://127.0.0.1:7420/echo
```

需要授權時會印出連結。嫌太長就直接開這三個無參數短鏈，它們永遠指向最新一筆待辦：

- `http://localhost:7419/go/passkey`
- `http://localhost:7419/go/enroll`
- `http://localhost:7419/go/credential`

`call` 的回包裡是 `Bearer [REDACTED]`，而 `echo-server.mjs` 自己的終端機印的是真值。兩邊對照，就是這套東西在證明的那件事。

## 指令一覽

| 指令 | 做什麼 |
|---|---|
| `serve` | 啟動 broker |
| `init` | 註冊一枚 passkey |
| `secret add` | 寫入憑證引用（只在 broker 本機，不經過 HTTP） |
| `secret list` | 列出引用，不含值 |
| `enroll` | 登記一台裝置 |
| `request` | 請求一個句柄 |
| `call` | 用句柄發請求 |
| `revoke` | 立即撤銷目前句柄 |
| `status` | 看裝置與句柄狀態 |

通用參數：`--server http://host:7419`、`--port`、`--host`。

## 常見問題

**終端機裡找不到 `node`**
裝完 Node 22 後重開終端機。Windows 上用 `winget install OpenJS.NodeJS.LTS` 最省事。

**瀏覽器打開連結顯示「已失效」**
先確認終端機剛跑過 `init` / `enroll` / `request`。票券會過期（註冊 30 分鐘，其餘 10 分鐘）。最穩的是直接用 `/go/...` 短鏈。

**按下按鈕沒反應，或跳出「沒有可用的驗證器」**
這台機器沒設定 Windows Hello / 指紋。先去系統設定加一個 PIN 或指紋，再回來。

**一定要用 localhost，不能用 127.0.0.1**
WebAuthn 只認 `localhost` 或 HTTPS。CLI 印出的連結已經幫你換好了，手動拼位址時要注意。

**`git push` / `git clone` 連線被重置**
直連 GitHub 常被重置。走代理：`git -c http.proxy=http://127.0.0.1:7890 clone ...`。

**連接埠被占用**
`--port 7420` 換一個。

**手機丟了**
用另一枚 passkey 批准。兩枚都丟，只能到 broker 本機重新 `init`，歷史裝置會失效。

## 安全邊界

能保證：雲端電腦磁碟裡沒有長期金鑰；每次使用都要一次綁定具體內容的簽章；句柄與目的地綁定；撤銷即時生效；全程審計。

不能保證：沒有 attestation，裝置身分靠一次性登記（拿到裝置檔案就能冒充）；broker 是單點；只涵蓋 HTTP 類憑證；回包脫敏是黑名單，認不出的格式可能漏。

完整清單和上線前檢查項見 [`skill/mayfly/references/security.md`](skill/mayfly/references/security.md)。部署到 Linux 見 [`skill/mayfly/references/deploy-linux.md`](skill/mayfly/references/deploy-linux.md)。

## 裝成 Agent Skill

`skill/mayfly/` 是一個標準 Skill 目錄。複製到你的 skills 根目錄即可：

```bash
# Claude Code
cp -r skill/mayfly ~/.claude/skills/

# 其他 Agent：放到它讀取的 skills 目錄
```

之後 Agent 在需要存取受控資源時，會自己走這套流程：先 `request`，再由你按一次指紋。

四份文件對應四種語言：`README.md`（簡中）、`README.zh-TW.md`、`README.en.md`、`README.ja.md`。

## 架構

```mermaid
flowchart TB
  subgraph untrusted["不可信：雲端電腦 / CI / 自有 Linux"]
    agent["Agent 行程"]
    cli["mayfly CLI<br/>只有 client.json + session.json"]
  end

  subgraph edge["你的邊界：自有 VPS"]
    broker["mayfly broker<br/>7419 只監聽本機"]
    store[("state.json<br/>secrets.enc<br/>audit.jsonl")]
  end

  phone["手機 / 筆電<br/>Passkey + Face ID"]
  target["企業 API / SaaS"]

  agent -->|提出請求| cli
  cli -->|裝置憑證<br/>發請求| broker
  phone -->|WebAuthn 簽章<br/>綁定請求摘要| broker
  broker --> store
  broker -->|注入憑證後出站| target
```

## 與設計文件的關係

`docs/P0-技术方案.md` 是完整設計。倉庫實作的是它，但有兩處有意簡化：裝置身分用 bearer secret 而非 mTLS 憑證；出口注入用 `mayfly call` 而非 `HTTP_PROXY`。兩處都標成了 P1 升級項。

## License

MIT
