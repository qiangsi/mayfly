# 浮钥 Mayfly

**简体中文** ｜ [繁體中文](README.zh-TW.md) ｜ [English](README.en.md) ｜ [日本語](README.ja.md)

> 蜉蝣，朝生暮死。名字就是设计：凭据只活一个 TTL。中文名叫**浮钥**——需要时浮起来一把，用完就沉下去。

给你租来的云电脑、CI、以及自己的 Linux 服务器发放**短命凭据**的经纪层。

Agent 拿到的是一个 15 分钟后自动失效的句柄，而不是你的 GitHub token。长期密钥只在你自己的 broker 上，从不进入租来的算力。

## 安装前你需要

- 一台**属于你自己的**机器：VPS、旧笔记本、NAS 都行。broker 跑在这里。
- Node.js 22 或更高。
- 一个浏览器，加上系统里已设好的指纹 / 人脸 / PIN（Windows Hello、Touch ID、Android 生物识别都行）。

装 Node：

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

验证：`node -v` 应输出 v22 或更高。

## 安装

```bash
git clone https://github.com/qiangsi/mayfly.git
cd mayfly
node bin/mayfly.mjs serve --port 7419
```

零依赖，不需要 `npm install`。终端出现 `MAYFLY broker running` 就说明起来了。

数据全部落在 `~/.mayfly/`。第一次启动会自动生成 `master.key`，**这个文件丢了，已存的凭据就解不开了**，请和 `secrets.enc` 一起备份。

## 第一次跑通

打开第二个终端，逐条执行。每一条都会告诉你要做什么。

**1. 注册一把钥匙**

```bash
node bin/mayfly.mjs init
```

终端会打印一个本机链接。在浏览器里打开，点按钮，按指纹。这就是以后所有授权的凭据。

建议再注册一枚，放在另一台设备上——手机丢了还能进。

**2. 写入一个凭据**

```bash
node bin/mayfly.mjs secret add \
  --ref local/github-ro \
  --value ghp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx \
  --dest api.github.com \
  --roles repo:read
```

`--dest` 是这份凭据唯一允许去的地方，`--roles` 是允许的用途。**这两项别留空**，留空等于不设防。

**3. 登记一台要使用它的机器**

```bash
node bin/mayfly.mjs enroll --name claude-01
```

同样会打印链接，浏览器打开、按指纹。这台机器从此有了身份，但仍然拿不到任何长期密钥。

云电脑上的 CLI 需要指回你的 broker：

```bash
node bin/mayfly.mjs enroll --name claude-01 --server https://mayfly.example.com
```

**4. 提出一次请求**

```bash
node bin/mayfly.mjs request \
  --ref local/github-ro \
  --to api.github.com \
  --scope repo:read \
  --reason "读 PR 列表"
```

这次批准页会把引用、目的地、范围、有效期、理由全部列出来——签名绑定的是这一整份摘要，改动任何一项都会失效。

**5. 用一次**

```bash
node bin/mayfly.mjs call GET https://api.github.com/repos/owner/repo/pulls
```

回包里你的凭据是 `[REDACTED]`。真正的值在 broker 上被注入到 `Authorization` 头里，Agent 全程看不到。

**6. 用完就扔**

```bash
node bin/mayfly.mjs revoke
```

不等 TTL 到点，立刻失效。

## 在本机演示（不用服务器）

想先在自己电脑上把整条链路走一遍，不需要域名和 VPS。

```bash
# 终端一
export MAYFLY_UPSTREAM_SCHEME=http        # PowerShell: $env:MAYFLY_UPSTREAM_SCHEME="http"
node examples/echo-server.mjs 7420        # 假的"企业目标服务"
```

```bash
# 终端二
node bin/mayfly.mjs serve --port 7419
node bin/mayfly.mjs init
node bin/mayfly.mjs secret add --ref local/demo \
  --value ghp_demo000000000000000000000000000000 \
  --dest 127.0.0.1:7420 --roles demo:read
node bin/mayfly.mjs enroll --name local-demo
node bin/mayfly.mjs request --ref local/demo --to 127.0.0.1:7420 --scope demo:read --reason "本地演示"
node bin/mayfly.mjs call GET http://127.0.0.1:7420/echo
```

需要授权时会打印链接。嫌长就直接开这三个无参数短链，它们永远指向最新一条待办：

- `http://localhost:7419/go/passkey`
- `http://localhost:7419/go/enroll`
- `http://localhost:7419/go/credential`

`call` 的回包里是 `Bearer [REDACTED]`，而 `echo-server.mjs` 自己的终端打印的是真值。两屏对照，就是这套东西在证明的那件事。

## 命令一览

| 命令 | 做什么 |
|---|---|
| `serve` | 启动 broker |
| `init` | 注册一枚 passkey |
| `secret add` | 写入凭据引用（只在 broker 本机，不经过 HTTP） |
| `secret list` | 列出引用，不含值 |
| `enroll` | 登记一台设备 |
| `request` | 请求一个句柄 |
| `call` | 用句柄发请求 |
| `revoke` | 立即吊销当前句柄 |
| `status` | 看设备与句柄状态 |

通用参数：`--server http://host:7419`、`--port`、`--host`。

## 常见问题

**终端里 `node` 找不到**
装 Node 22 后重开终端。Windows 上 `winget install OpenJS.NodeJS.LTS` 最省事。

**浏览器打开链接显示"已失效"**
先确认终端里刚跑过 `init` / `enroll` / `request`。票据会过期（注册 30 分钟，其余 10 分钟）。最稳的是直接用 `/go/...` 短链。

**页面点按钮没反应，或弹出"没有可用的认证器"**
这台机器没配 Windows Hello / 指纹。先去系统设置里加一个 PIN 或指纹，再回来。

**必须用 localhost，不能用 127.0.0.1**
WebAuthn 只认 `localhost` 或 HTTPS。CLI 打印的链接已经帮你换好了，手动拼地址时注意。

**`git push` / `git clone` 连接被重置**
国内直连 GitHub 常被重置。走代理：`git -c http.proxy=http://127.0.0.1:7890 clone ...`。

**端口被占用**
`--port 7420` 换一个。

**手机丢了**
用另一枚 passkey 批准。两枚都丢，只能到 broker 本机重新 `init`，历史设备会失效。

## 安全边界

能保证：云电脑磁盘里没有长期密钥；每次使用都要一次绑定具体内容的签名；句柄与目的地绑定；吊销即时生效；全链路审计。

不能保证：没有 attestation，设备身份靠一次性注册（拿到设备文件就能冒充）；broker 是单点；只覆盖 HTTP 类凭据；回包脱敏是黑名单，认不出的格式可能漏。

完整清单和上线前检查项见 [`skill/mayfly/references/security.md`](skill/mayfly/references/security.md)。部署到 Linux 见 [`skill/mayfly/references/deploy-linux.md`](skill/mayfly/references/deploy-linux.md)。

## 装成 Agent Skill

`skill/mayfly/` 是一个标准 Skill 目录。复制到你的 skills 根目录即可：

```bash
# Claude Code
cp -r skill/mayfly ~/.claude/skills/

# 其他 Agent：放到它读取的 skills 目录
```

之后 Agent 在需要访问受控资源时，会自己走这套流程：先 `request`，再由你按一次指纹。

四份文档对应四种语言：`README.md`（简中）、`README.zh-TW.md`、`README.en.md`、`README.ja.md`。

## 架构

```mermaid
flowchart TB
  subgraph untrusted["不可信：云电脑 / CI / 自有 Linux"]
    agent["Agent 进程"]
    cli["mayfly CLI<br/>只有 client.json + session.json"]
  end

  subgraph edge["你的边界：自有 VPS"]
    broker["mayfly broker<br/>7419 只监听本机"]
    store[("state.json<br/>secrets.enc<br/>audit.jsonl")]
  end

  phone["手机 / 笔记本<br/>Passkey + Face ID"]
  target["企业 API / SaaS"]

  agent -->|提出请求| cli
  cli -->|设备凭据<br/>发请求| broker
  phone -->|WebAuthn 签名<br/>绑定请求摘要| broker
  broker --> store
  broker -->|注入凭据后出站| target
```

## 与设计文档的关系

`docs/P0-技术方案.md` 是完整设计。仓库实现的是它，但有两处有意简化：设备身份用 bearer secret 而非 mTLS 证书；出口注入用 `mayfly call` 而非 `HTTP_PROXY`。两处都标成了 P1 升级项。

## License

MIT
