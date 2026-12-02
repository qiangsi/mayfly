# Mayfly

> 蜉蝣，朝生暮死。名字就是设计：凭据只活一个 TTL。

给 Claude Projects 云电脑、其他 Coding Agent 环境、自有 Linux 服务器发放**短命凭据**的经纪层。

Agent 拿到的是一个 15 分钟后自动失效的句柄，而不是你的 GitHub token。长期密钥只在你自己那台 broker 上，从不进入租来的算力。

## 状态

P0 可用。注册 → 登记 → 请求 → 批准 → 签发 → 注入 → 脱敏 → 吊销 → 审计，全链路跑通，25 项端到端测试全绿。

```bash
node tests/e2e.mjs
# 结果: 25 通过, 0 失败
```

## 快速开始

需要 Node 22+，零依赖，不需要 npm install。

```bash
# 1. 起 broker（你自己控制的机器）
node bin/mayfly.mjs serve --port 7419

# 2. 另开一个终端，注册第一枚 passkey（手机/笔记本的指纹或人脸）
node bin/mayfly.mjs init

# 3. 写入第一个凭据引用（只在 broker 本机，明文不经过 HTTP）
node bin/mayfly.mjs secret add \
  --ref local/github-readonly \
  --value ghp_xxxxxxxx \
  --dest api.github.com \
  --roles repo:read
```

接入一台云电脑：

```bash
node bin/mayfly.mjs enroll --name claude-01 --server http://localhost:7419
```

用一次：

```bash
node bin/mayfly.mjs request --ref local/github-readonly --to api.github.com --scope repo:read --reason "读 PR 列表"
node bin/mayfly.mjs call GET https://api.github.com/repos/owner/repo/pulls
node bin/mayfly.mjs revoke
```

中间那一步会打印一个链接，用手机打开、按一次指纹。这就是全部的"授权"。

## 本地跑一遍（不用 VPS）

想先在自己电脑上把整条链路走通，不需要域名和服务器。

```bash
# 终端一：broker + 一个假的"企业目标服务"
$env:MAYFLY_UPSTREAM_SCHEME = "http"     # 目标服务是本地 http
node bin/mayfly.mjs serve --port 7419
node examples/echo-server.mjs 7420
```

```bash
# 终端二
node bin/mayfly.mjs init
node bin/mayfly.mjs secret add --ref local/demo-token \
  --value ghp_demo_9f3a7c1e5b2d4f6a8c0e \
  --dest 127.0.0.1:7420 --roles demo:read
node bin/mayfly.mjs enroll --name local-demo
node bin/mayfly.mjs request --ref local/demo-token --to 127.0.0.1:7420 \
  --scope demo:read --reason "本地演示"
node bin/mayfly.mjs call GET http://127.0.0.1:7420/echo
```

每次需要授权，都会打印一个本机链接，浏览器打开、按一次指纹。嫌链接长，直接开这三个短链，它们永远指向最新一条待办：

- `http://localhost:7419/go/passkey`
- `http://localhost:7419/go/enroll`
- `http://localhost:7419/go/credential`

`call` 的回包里凭据是 `[REDACTED]`，而 `echo-server.mjs` 自己的终端会打印真实值。两边对照，就是这套东西在证明的那件事。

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

云电脑侧永远只有两样东西：设备身份、短命句柄。`Authorization` 头的值在 broker 上完成注入，Agent 看不到。

## 它保证什么、不保证什么

保证：云电脑磁盘里没有长期密钥；每次使用都要一次绑定具体内容的签名；句柄与目的地绑定；吊销即时生效；全链路审计。

不保证：攻击者拿到设备证书就能冒充（没有 attestation）；broker 是单点；只覆盖 HTTP 凭据；回包脱敏是黑名单。

完整清单见 [`skill/mayfly/references/security.md`](skill/mayfly/references/security.md)。

## 目录

```
bin/mayfly.mjs        CLI：serve / init / secret / enroll / request / call / revoke
src/crypto-core.mjs   b64u、SHA-256、canonical challenge、CBOR、脱敏
src/store.mjs         加密状态、审计、凭据库
src/webauthn.mjs      注册与断言的验签
src/server.mjs        HTTP 服务、批准流程、出口代理
src/ui.mjs            批准页与控制台
tests/e2e.mjs         虚拟认证器 + 全链路
skill/mayfly/         Agent Skill（SKILL.md + references）
docs/                 P0 设计与接口契约
```

## 当 Skill 用

`skill/mayfly/` 是一个标准 Skill 目录。把它放进你的 skills 根目录（或 `~/.claude/skills/`），Agent 就知道在需要访问受控资源时该走这套流程。

## 与设计文档的关系

`docs/P0-技术方案.md` 是完整设计（含端点契约、数据模型、策略、验收用例）。这个仓库实现的是它，但有两处**有意简化**：

1. 设备身份用 bearer secret 而非 mTLS 证书
2. 出口注入用 `mayfly call` 而非 `HTTP_PROXY`

两处都在 security.md 里标成了 P1 升级项。

## License

MIT
