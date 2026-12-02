---
name: mayfly
version: 0.1.0
description: 用 Mayfly（中文名「浮钥」）给云电脑、CI 和 Agent 发放短命凭据。当用户需要让 Claude Projects 云电脑、其他 Coding Agent 环境或自有 Linux 服务器访问企业 API / SaaS，但不愿把长期密钥放到这些机器上时使用；也用于在多个云环境之间共享凭据访问权、随时吊销、留下审计。触发词：Mayfly、浮钥、短命凭据、凭据经纪、密钥不进云电脑、passkey 批准、临时 token、TTL 句柄。
---

# Mayfly

一句话：**Agent 拿不到钥匙，只拿到一把几分钟后自己消失的钥匙。**

长期密钥只存在你自己的 broker 上。云电脑那边只持有一张设备证书和一个短命句柄，句柄过期即废，随时可吊销。

## 什么时候该用它

- 云电脑 / 服务器需要调企业 API，但不该在磁盘或环境变量里放 token
- 多台环境要用同一批凭据，又要能单独掐断某一台
- 用户明确说"别把 key 放到那台机器上""要能审计""要能随时吊销"

**不该用它**：单机本地开发、一次性脚本、需要 SSH 私钥或数据库密码的场景（P0 只覆盖 HTTP 凭据，见 `references/security.md`）。

## 语言

按用户使用的语言回应（简中、繁中、日文、英文都可以）。仓库文档四语齐备：`README.md`（简中）、`README.zh-TW.md`、`README.en.md`、`README.ja.md`。

## 术语

| 词 | 含义 |
|---|---|
| broker | 持有真相源的进程，跑在你自己的机器上 |
| workload / device | 一台被批准接入的云电脑或服务器 |
| secret_ref | 真相源里的一个引用，例如 `local/github-readonly` |
| request | 一次"我要访问 X"的申请，等人在手机上批准 |
| session / 句柄 | 批准后签发的短命 token，默认 15 分钟 |
| passkey | 人的认证器（Face ID / 指纹 / Windows Hello），批准动作由它签名 |

## 部署（broker 侧，一次）

需要 Node 22+，零依赖。

```bash
git clone <this repo> && cd mayfly
node bin/mayfly.mjs serve --port 7419
```

另开一个终端：

```bash
node bin/mayfly.mjs init
# 打印一个链接，用手机或笔记本浏览器打开，注册第一枚 passkey
```

注册**两枚以上**（手机 + 笔记本）。只剩一枚的时候，设备一丢就进不去。

写入第一个凭据（只在 broker 本机执行，明文不进 HTTP）：

```bash
node bin/mayfly.mjs secret add \
  --ref local/github-readonly \
  --value ghp_xxxxxxxx \
  --dest api.github.com \
  --roles repo:read
```

`--dest` 与 `--roles` 是硬约束：这个引用只能用在那个域名、那个 scope。

### 先在本机把链路走通（不用 VPS）

```bash
# 终端一：假的企业目标服务
export MAYFLY_UPSTREAM_SCHEME=http
node examples/echo-server.mjs 7420
```

```bash
# 终端二
node bin/mayfly.mjs secret add --ref local/demo --value ghp_demo000000000000000000000000000000 \
  --dest 127.0.0.1:7420 --roles demo:read
```

授权链接嫌长，可以直接开这三个无参数短链，它们永远指向最新一条待办：

- `http://localhost:7419/go/passkey`
- `http://localhost:7419/go/enroll`
- `http://localhost:7419/go/credential`

## 接入（客户端侧，每台云电脑一次）

```bash
node bin/mayfly.mjs enroll --name claude-01 --server http://<broker>:7419
# 打印链接 → 手机上用 passkey 批准 → 设备密钥落到 ~/.mayfly/client.json (600)
```

云电脑上只多了两样东西：`client.json`（设备身份）和 `session.json`（当前句柄）。没有长期密钥。

## 一次完整调用

```bash
# 1. 提出请求（会打印一个批准链接）
node bin/mayfly.mjs request \
  --ref local/github-readonly \
  --to api.github.com \
  --scope repo:read \
  --reason "读取 PR 列表用于代码审查"

# 2. 人在手机上按一次指纹

# 3. 用句柄发请求（CLI 负责注入，你看不到 token）
node bin/mayfly.mjs call GET https://api.github.com/repos/owner/repo/pulls

# 4. 用完就掐
node bin/mayfly.mjs revoke
```

## Agent 该怎么做

当本任务需要访问受控资源时：

1. 先 `mayfly status` 看有没有活着的句柄
2. 没有就 `mayfly request`，把返回的批准链接**原样交给用户**，并说明"需要在手机上批准"
3. 等用户确认批准后 `mayfly call`
4. 任务结束若不再需要，`mayfly revoke`

**不要**把 `mayfly request` 打印的链接当成普通 URL 去 fetch；它是给人点的。

**不要**尝试从 `~/.mayfly/` 里读凭据——那里本来就没有。读不到是设计如此，不是故障。

## 常见问题

| 现象 | 原因 / 处理 |
|---|---|
| `连不上 broker` | broker 没起，或 `--server` 写错；先 `mayfly serve` |
| 批准页点不动 / 没弹指纹 | 必须用 `localhost` 或 HTTPS 打开，`127.0.0.1` 的 IP 形式 WebAuthn 不认 |
| `句柄只对 api.github.com 有效` | 目的地绑定生效了；换域名就要重新申请 |
| `challenge 不匹配` | 请求内容被改过，或签名来自另一个请求；重新发起 |
| `这台机器还没登记` | 先 `mayfly enroll --name <名字>` |
| 手机丢了 | 用另一枚 passkey 进；两枚都没有就只能到 broker 本机用 `mayfly secret`/重建 state，见 security.md |

## 上线到公网

本机演示用 `localhost` 就够。要让手机从外网打开批准页，需要 HTTPS + 反向代理，步骤见 `references/deploy-linux.md`。

## 更多

- `references/deploy-linux.md` — systemd、Caddy、Tailscale ACL
- `references/security.md` — 威胁模型、P0 不承诺什么、上线前清单
- `docs/P0-技术方案.md` — 完整设计与接口契约
- 仓库根 `README*.md` — 四种语言的自助安装指南
